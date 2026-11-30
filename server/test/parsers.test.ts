import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ClaudeParser, claudeCommand } from '../src/agents/claude.ts';
import { CodexParser, codexCommand } from '../src/agents/codex.ts';
import type { ItemInput, RunSink } from '../src/agents/types.ts';

function collect() {
  const items = new Map<string, ItemInput>();
  const order: string[] = [];
  const sessions: string[] = [];
  const drafts: string[] = [];
  const sink: RunSink = {
    item: (i) => {
      if (!items.has(i.id)) order.push(i.id);
      items.set(i.id, i);
    },
    session: (id) => sessions.push(id),
    draft: (t) => drafts.push(t),
  };
  return { sink, sessions, drafts, list: () => order.map((id) => items.get(id)!) };
}

test('claude: comando com modelo, esforço, acesso e retomada', () => {
  const { args } = claudeCommand({
    runId: 'r',
    sessionId: 'abc',
    settings: { agent: 'claude', accountId: null, model: 'opus', effort: 'high', access: 'readonly' },
  });
  assert.deepEqual(args.slice(-8), ['--model', 'opus', '--effort', 'high', '--permission-mode', 'plan', '--resume', 'abc']);
  assert.ok(args.includes('stream-json'));
});

test('claude: stream-json vira itens normalizados', () => {
  const c = collect();
  const p = new ClaudeParser(c.sink, 'r1');
  p.handle({ type: 'system', subtype: 'init', session_id: 'sess-1', model: 'claude-opus-5-5' });
  p.handle({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'text' } } });
  p.handle({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Ol' } } });
  p.handle({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'á' } } });
  p.handle({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'Olá' }] } });
  // mensagem repetida não duplica
  p.handle({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'Olá' }] } });
  p.handle({
    type: 'assistant',
    message: { id: 'm1', content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'ls' } }] },
  });
  p.handle({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: [{ type: 'text', text: 'a.txt' }] }] },
  });
  p.handle({ type: 'result', subtype: 'success', is_error: false, session_id: 'sess-1', total_cost_usd: 0.01, duration_ms: 900 });
  p.finalize(false);

  assert.deepEqual(c.sessions, ['sess-1', 'sess-1']);
  assert.ok(c.drafts.includes('Olá'));
  assert.equal(c.drafts.at(-1), '');
  const items = c.list();
  assert.deepEqual(
    items.map((i) => i.kind),
    ['assistant', 'tool', 'result'],
  );
  assert.equal(items[1].tool?.output, 'a.txt');
  assert.equal(items[1].tool?.status, 'done');
  assert.equal(items[2].meta?.model, 'claude-opus-5-5');
  assert.ok(p.reportedFinal);
});

test('claude: erro no resultado vira item de erro', () => {
  const c = collect();
  const p = new ClaudeParser(c.sink, 'r2');
  p.handle({ type: 'assistant', message: { id: 'm', content: [{ type: 'tool_use', id: 't', name: 'Edit', input: {} }] } });
  p.handle({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'limite atingido' });
  p.finalize(true);
  const items = c.list();
  assert.equal(items.at(-1)?.kind, 'error');
  assert.equal(items.at(-1)?.text, 'limite atingido');
  assert.equal(items[0].tool?.status, 'error');
});

test('codex: comando novo e retomada', () => {
  const settings = { agent: 'codex' as const, accountId: null, model: 'gpt-6.2-sol', effort: 'high', access: 'edit' as const };
  const a = codexCommand({ runId: 'r', sessionId: null, settings }).args;
  assert.deepEqual(a.slice(0, 3), ['exec', '--json', '--skip-git-repo-check']);
  assert.ok(a.includes('model="gpt-6.2-sol"'));
  assert.ok(a.includes('model_reasoning_effort="high"'));
  assert.ok(a.includes('sandbox_mode="workspace-write"'));
  assert.equal(a.at(-1), '-');
  const b = codexCommand({ runId: 'r', sessionId: 'th-1', settings }).args;
  assert.deepEqual(b.slice(-3), ['resume', 'th-1', '-']);
});

test('codex: eventos JSONL viram itens normalizados', () => {
  const c = collect();
  const p = new CodexParser(c.sink, 'r3');
  p.handle({ type: 'thread.started', thread_id: 'th-9' });
  p.handle({ type: 'turn.started' });
  p.handle({ type: 'item.completed', item: { id: 'item_0', type: 'reasoning', text: 'pensando' } });
  p.handle({
    type: 'item.started',
    item: { id: 'item_1', type: 'command_execution', command: 'npm test', aggregated_output: '', status: 'in_progress' },
  });
  p.handle({
    type: 'item.completed',
    item: { id: 'item_1', type: 'command_execution', command: 'npm test', aggregated_output: 'ok', exit_code: 0, status: 'completed' },
  });
  p.handle({ type: 'error', message: 'Reconnecting... 1/5' });
  p.handle({ type: 'error', message: 'Reconnecting... 2/5' });
  p.handle({
    type: 'item.completed',
    item: { id: 'item_2', type: 'file_change', changes: [{ path: 'a.ts', kind: 'update' }], status: 'completed' },
  });
  p.handle({ type: 'item.completed', item: { id: 'item_3', type: 'agent_message', text: 'Pronto!' } });
  p.handle({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } });

  assert.deepEqual(c.sessions, ['th-9']);
  const items = c.list();
  assert.deepEqual(
    items.map((i) => i.kind),
    ['thinking', 'tool', 'system', 'tool', 'assistant', 'result'],
  );
  assert.equal(items[1].tool?.status, 'done');
  assert.equal(items[1].tool?.output, 'ok');
  assert.equal(items[2].text, 'Reconnecting... 2/5');
  assert.ok(p.reportedFinal);
});

test('codex: comando com falha e turno falho', () => {
  const c = collect();
  const p = new CodexParser(c.sink, 'r4');
  p.handle({
    type: 'item.completed',
    item: { id: 'item_0', type: 'command_execution', command: 'false', aggregated_output: '', exit_code: 1, status: 'failed' },
  });
  p.handle({ type: 'turn.failed', error: { message: 'usage limit' } });
  const items = c.list();
  assert.equal(items[0].tool?.status, 'error');
  assert.equal(items[1].kind, 'error');
  assert.equal(items[1].text, 'usage limit');
});
