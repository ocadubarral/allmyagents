import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isTempDir, parseClaude, parseCodex } from '../src/importer.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ama-imp-'));
const write = (name: string, lines: unknown[]) => {
  const f = path.join(tmp, name);
  fs.writeFileSync(f, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return f;
};

test('pastas temporárias não viram projetos', () => {
  assert.equal(isTempDir('/var/folders/ab/xyz123/T'), true);
  assert.equal(isTempDir('/private/var/folders/ab/xyz123/T/abc'), true);
  assert.equal(isTempDir('/tmp/qualquer'), true);
  assert.equal(isTempDir(os.tmpdir()), true);
  assert.equal(isTempDir('/Users/cadu/projetos/app'), false);
  assert.equal(isTempDir(os.homedir()), false);
});

test('origem da sessão do Claude: pessoa x automática', () => {
  const msg = (entrypoint?: string) => [{ type: 'user', cwd: '/x', entrypoint, uuid: 'u', message: { role: 'user', content: 'oi' } }];
  for (const e of ['cli', 'claude-vscode', 'claude-desktop', 'local-agent', undefined]) {
    assert.equal(parseClaude(write(`${e}.jsonl`, msg(e))).automated, false, String(e));
  }
  for (const e of ['sdk-ts', 'sdk-py', 'sdk-cli', 'mcp']) {
    assert.equal(parseClaude(write(`${e}.jsonl`, msg(e))).automated, true, e);
  }
});

test('origem da sessão do Codex: CLI/IDE x exec', () => {
  const meta = (source: string) => [{ type: 'session_meta', payload: { id: 'id-' + source, cwd: '/x', source } }];
  assert.equal(parseCodex(write('rollout-cli.jsonl', meta('cli'))).automated, false);
  assert.equal(parseCodex(write('rollout-vscode.jsonl', meta('vscode'))).automated, false);
  assert.equal(parseCodex(write('rollout-exec.jsonl', meta('exec'))).automated, true);
});

test('título: o definido pela pessoa vence o gerado pelo Claude, que vence a primeira mensagem', () => {
  const base = { type: 'user', cwd: '/x', uuid: 'u', message: { role: 'user', content: 'quero um app de mensagens' } };
  assert.equal(parseClaude(write('t1.jsonl', [base])).title, 'quero um app de mensagens');
  assert.equal(parseClaude(write('t2.jsonl', [base, { type: 'ai-title', aiTitle: 'App WhatsApp' }])).title, 'App WhatsApp');
  assert.equal(parseClaude(write('t3.jsonl', [base, { type: 'ai-title', aiTitle: 'App WhatsApp' }, { type: 'custom-title', customTitle: 'Meu zap' }])).title, 'Meu zap');
});
