import { config } from '../config.ts';
import { truncate } from '../util.ts';
import { stringifyContent, ToolTracker, type OutputParser, type RunInput, type RunSink } from './types.ts';
import type { AccessLevel } from '../../../shared/types.ts';

const PERMISSION: Record<AccessLevel, string> = {
  readonly: 'plan',
  edit: 'acceptEdits',
  full: 'bypassPermissions',
};

/** Linha de comando do Claude Code em modo não interativo com saída JSON em streaming. */
export function claudeCommand(input: RunInput) {
  const { settings, sessionId } = input;
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'];
  if (settings.model) args.push('--model', settings.model);
  if (settings.effort) args.push('--effort', settings.effort);
  args.push('--permission-mode', PERMISSION[settings.access] ?? 'acceptEdits');
  if (sessionId) args.push('--resume', sessionId);
  return { bin: config.claudeBin, args };
}

type Obj = Record<string, any>;

export class ClaudeParser implements OutputParser {
  reportedFinal = false;
  private draftText = '';
  private seen = new Set<string>();
  private tools: ToolTracker;
  private model?: string;
  private n = 0;

  constructor(
    private sink: RunSink,
    private runId: string,
  ) {
    this.tools = new ToolTracker(sink);
  }

  private id() {
    return `${this.runId}_${this.n++}`;
  }

  handle(e: Obj) {
    switch (e.type) {
      case 'system':
        if (e.subtype === 'init') {
          if (e.session_id) this.sink.session(e.session_id);
          this.model = e.model;
        }
        break;

      case 'stream_event': {
        if (e.parent_tool_use_id) break;
        const ev = e.event ?? {};
        if (ev.type === 'content_block_start' && ev.content_block?.type === 'text') {
          this.draftText = '';
        } else if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') {
          this.draftText += ev.delta.text ?? '';
          this.sink.draft(this.draftText);
        }
        break;
      }

      case 'assistant': {
        const msg = e.message ?? {};
        const sub = !!e.parent_tool_use_id;
        for (const block of (msg.content ?? []) as Obj[]) {
          const body = block.text ?? block.thinking ?? '';
          const key = `${msg.id}:${block.type}:${block.id ?? `${body.length}:${body.slice(0, 64)}`}`;
          if (this.seen.has(key)) continue;
          this.seen.add(key);

          if (block.type === 'text' && body.trim()) {
            this.sink.item({ id: this.id(), kind: 'assistant', text: body, meta: sub ? { sub: true } : undefined });
            if (!sub) {
              this.draftText = '';
              this.sink.draft('');
            }
          } else if (block.type === 'thinking' && body.trim()) {
            this.sink.item({ id: this.id(), kind: 'thinking', text: body, meta: sub ? { sub: true } : undefined });
          } else if (block.type === 'tool_use') {
            this.tools.upsert({
              id: `${this.runId}_${block.id}`,
              kind: 'tool',
              tool: { name: block.name, input: block.input, status: 'running' },
              meta: sub ? { sub: true } : undefined,
            });
          }
        }
        break;
      }

      case 'user': {
        const content = e.message?.content;
        if (!Array.isArray(content)) break;
        for (const block of content as Obj[]) {
          if (block.type !== 'tool_result') continue;
          const item = this.tools.get(`${this.runId}_${block.tool_use_id}`);
          if (!item?.tool) continue;
          this.tools.upsert({
            ...item,
            tool: {
              ...item.tool,
              output: truncate(stringifyContent(block.content)),
              status: block.is_error ? 'error' : 'done',
            },
          });
        }
        break;
      }

      case 'result': {
        this.reportedFinal = true;
        if (e.session_id) this.sink.session(e.session_id);
        this.sink.draft('');
        const meta = {
          costUsd: e.total_cost_usd,
          durationMs: e.duration_ms,
          turns: e.num_turns,
          usage: e.usage,
          model: this.model,
        };
        if (e.is_error || e.subtype !== 'success') {
          const errors = Array.isArray(e.errors) ? e.errors.join('\n') : '';
          this.sink.item({
            id: this.id(),
            kind: 'error',
            text: (typeof e.result === 'string' && e.result) || errors || `Falha: ${e.subtype}`,
            meta,
          });
        } else {
          this.sink.item({ id: this.id(), kind: 'result', meta });
        }
        break;
      }
    }
  }

  finalize(interrupted: boolean) {
    this.tools.finalize(interrupted);
    this.sink.draft('');
  }
}
