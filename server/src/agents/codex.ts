import { config } from '../config.ts';
import { truncate } from '../util.ts';
import { stringifyContent, ToolTracker, type OutputParser, type RunInput, type RunSink } from './types.ts';
import type { AccessLevel, ToolInfo } from '../../../shared/types.ts';

const SANDBOX: Record<AccessLevel, string> = {
  readonly: 'read-only',
  edit: 'workspace-write',
  full: 'danger-full-access',
};

/** Valor TOML para `-c chave=valor`. */
const toml = (s: string) => JSON.stringify(s);

/** Linha de comando do `codex exec` com eventos JSONL; o prompt vai pelo stdin ("-"). */
export function codexCommand(input: RunInput) {
  const { settings, sessionId } = input;
  const args = ['exec', '--json', '--skip-git-repo-check'];
  if (settings.model) args.push('-c', `model=${toml(settings.model)}`);
  if (settings.effort) args.push('-c', `model_reasoning_effort=${toml(settings.effort)}`);
  args.push('-c', `sandbox_mode=${toml(SANDBOX[settings.access] ?? 'workspace-write')}`);
  args.push('-c', `approval_policy="never"`);
  if (sessionId) args.push('resume', sessionId, '-');
  else args.push('-');
  return { bin: config.codexBin, args };
}

type Obj = Record<string, any>;

export class CodexParser implements OutputParser {
  reportedFinal = false;
  private tools: ToolTracker;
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
      case 'thread.started':
        if (e.thread_id) this.sink.session(e.thread_id);
        break;
      case 'item.started':
      case 'item.updated':
      case 'item.completed':
        if (e.item) this.handleItem(e.item, e.type === 'item.completed');
        break;
      case 'turn.completed':
        this.reportedFinal = true;
        this.sink.item({ id: this.id(), kind: 'result', meta: { usage: e.usage } });
        break;
      case 'turn.failed':
        this.reportedFinal = true;
        this.sink.item({ id: this.id(), kind: 'error', text: e.error?.message ?? 'O turno falhou.' });
        break;
      case 'error': {
        const msg = String(e.message ?? 'Erro');
        if (/^Reconnecting/i.test(msg)) {
          // aviso transitório: atualiza sempre o mesmo item
          this.sink.item({ id: `${this.runId}_reconnect`, kind: 'system', text: msg, meta: { warning: true } });
        } else {
          this.sink.item({ id: this.id(), kind: 'error', text: msg });
        }
        break;
      }
    }
  }

  private handleItem(it: Obj, completed: boolean) {
    const id = `${this.runId}_${it.id ?? this.n++}`;
    const status = (): ToolInfo['status'] =>
      it.status === 'failed' || (typeof it.exit_code === 'number' && it.exit_code !== 0)
        ? 'error'
        : it.status === 'in_progress' || !completed
          ? 'running'
          : 'done';

    switch (it.type) {
      case 'agent_message':
        if (completed && it.text) this.sink.item({ id, kind: 'assistant', text: it.text });
        break;
      case 'reasoning':
        if (completed && it.text) this.sink.item({ id, kind: 'thinking', text: it.text });
        break;
      case 'command_execution':
        this.tools.upsert({
          id,
          kind: 'tool',
          tool: {
            name: 'Shell',
            input: { command: it.command },
            output: it.aggregated_output ? truncate(String(it.aggregated_output)) : undefined,
            status: status(),
          },
          meta: typeof it.exit_code === 'number' ? { exitCode: it.exit_code } : undefined,
        });
        break;
      case 'file_change':
        this.tools.upsert({
          id,
          kind: 'tool',
          tool: { name: 'Edição de arquivos', input: { changes: it.changes }, status: status() },
        });
        break;
      case 'mcp_tool_call':
        this.tools.upsert({
          id,
          kind: 'tool',
          tool: {
            name: `${it.server ?? 'mcp'}.${it.tool ?? '?'}`,
            input: it.arguments,
            output: truncate(stringifyContent(it.result?.content ?? it.error?.message)),
            status: it.error ? 'error' : status(),
          },
        });
        break;
      case 'web_search':
        this.tools.upsert({
          id,
          kind: 'tool',
          tool: { name: 'Busca na web', input: { query: it.query }, status: status() },
        });
        break;
      case 'todo_list':
        this.sink.item({ id, kind: 'tool', tool: { name: 'Plano', input: { items: it.items }, status: 'done' } });
        break;
      case 'error':
        this.sink.item({ id, kind: 'system', text: it.message, meta: { warning: true } });
        break;
    }
  }

  finalize(interrupted: boolean) {
    this.tools.finalize(interrupted);
  }
}
