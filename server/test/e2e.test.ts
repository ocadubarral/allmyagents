/**
 * Teste ponta a ponta: sobe o servidor de verdade com CLIs falsos (test/fakes)
 * e percorre o fluxo completo pela API HTTP + WebSocket.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import type { Account, Bootstrap, ChatItem, Project, ServerEvent, Thread } from '../../shared/types.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = 43000 + Math.floor(Math.random() * 1000);
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ama-data-'));
const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ama-proj-'));

let server: ChildProcess;
let cookie = '';
let ws: WebSocket;
const events: ServerEvent[] = [];

async function call<T = any>(p: string, init: { method?: string; body?: unknown; cookie?: string } = {}) {
  const res = await fetch(BASE + p, {
    method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'),
    headers: {
      ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      Cookie: init.cookie ?? cookie,
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const data = (await res.json().catch(() => null)) as T & { error?: string };
  return { status: res.status, data, setCookie: res.headers.get('set-cookie') };
}

async function waitFor<T>(fn: () => T | undefined | false, ms = 10_000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - start > ms) throw new Error('tempo esgotado esperando condição');
    await new Promise((r) => setTimeout(r, 25));
  }
}

const threadState = (id: string) =>
  [...events].reverse().find((e): e is Extract<ServerEvent, { type: 'thread.upsert' }> => e.type === 'thread.upsert' && e.thread.id === id)
    ?.thread;

async function sendAndWait(threadId: string, text: string) {
  const before = events.length;
  const r = await call(`/api/threads/${threadId}/messages`, { body: { text } });
  assert.equal(r.status, 200, r.data?.error);
  await waitFor(() =>
    events.slice(before).some((e) => e.type === 'thread.upsert' && e.thread.id === threadId && e.thread.status !== 'running'),
  );
  return (await call<ChatItem[]>(`/api/threads/${threadId}/items`)).data;
}

before(async () => {
  server = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: path.join(here, '..'),
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: '127.0.0.1',
      ALLMYAGENTS_DATA: dataDir,
      CLAUDE_BIN: path.join(here, 'fakes/claude.mjs'),
      CODEX_BIN: path.join(here, 'fakes/codex.mjs'),
      // credencial "do servidor" que NÃO pode vazar para contas isoladas
      CLAUDE_CODE_OAUTH_TOKEN: 'token-do-servidor',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr!.on('data', (d) => process.stderr.write(`[server] ${d}`));
  const start = Date.now();
  for (;;) {
    try {
      const r = await fetch(`${BASE}/api/auth/state`);
      if (r.ok) break;
    } catch {
      /* ainda subindo */
    }
    if (Date.now() - start > 20_000) throw new Error('servidor não subiu');
    await new Promise((r) => setTimeout(r, 100));
  }
});

after(() => {
  ws?.close();
  server?.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(projectDir, { recursive: true, force: true });
});

test('autenticação: primeiro acesso, login e proteção das rotas', async () => {
  assert.equal((await call('/api/bootstrap')).status, 401);
  assert.deepEqual((await call('/api/auth/state')).data, { needsSetup: true, authenticated: false });
  assert.equal((await call('/api/auth/setup', { body: { password: 'curta' } })).status, 400);

  const setup = await call('/api/auth/setup', { body: { password: 'senha-forte-123' } });
  assert.equal(setup.status, 200);
  cookie = setup.setCookie!.split(';')[0];
  assert.match(setup.setCookie!, /HttpOnly/);

  assert.equal((await call('/api/auth/setup', { body: { password: 'outra-senha-1' } })).status, 400);
  assert.equal((await call('/api/auth/login', { body: { password: 'errada' }, cookie: '' })).status, 401);
  const second = await call('/api/auth/login', { body: { password: 'senha-forte-123' }, cookie: '' });
  assert.equal(second.status, 200);

  const devices = await call<any[]>('/api/auth/devices');
  assert.equal(devices.data.length, 2);
  assert.equal(devices.data.filter((d) => d.current).length, 1);

  ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { Cookie: cookie } });
  ws.on('message', (m) => events.push(JSON.parse(String(m))));
  await new Promise((r, j) => {
    ws.once('open', r);
    ws.once('error', j);
  });
});

test('catálogo detecta os CLIs e os modelos do Codex', async () => {
  const { data } = await call<Bootstrap>('/api/bootstrap');
  const claude = data.catalogs.find((c) => c.agent === 'claude')!;
  const codex = data.catalogs.find((c) => c.agent === 'codex')!;
  assert.equal(claude.available, true);
  assert.match(claude.version!, /9\.9\.9/);
  assert.deepEqual(
    codex.models.map((m) => m.id),
    ['gpt-fake-sol', 'gpt-fake-luna'],
  );
  assert.deepEqual(codex.models[1].efforts, ['low', 'medium']);
});

const acc: Record<string, Account> = {};

test('contas: login da assinatura Claude pela interface, token, API key e login ChatGPT por dispositivo', async () => {
  const token = await call<Account>('/api/accounts', {
    body: { agent: 'claude', method: 'token', name: 'Max pessoal', secret: 'sk-ant-oat-teste' },
  });
  assert.equal(token.status, 200, token.data.error);
  assert.equal(token.data.status?.loggedIn, true);
  assert.equal((token.data as any).secret, undefined);
  acc.claudeToken = token.data;

  const login = await call<Account>('/api/accounts', { body: { agent: 'claude', method: 'login', name: 'Trabalho' } });
  assert.equal(login.data.status?.loggedIn, false, 'o token do servidor vazou para a conta isolada');
  assert.match(login.data.loginCommand!, /CLAUDE_CONFIG_DIR.*auth login/);
  acc.claudeLogin = login.data;

  // login da assinatura Claude pela interface: link + colar o código
  const loginDone = async (id: string, from: number) =>
    waitFor(() =>
      events.slice(from).find((e): e is Extract<ServerEvent, { type: 'login.done' }> => e.type === 'login.done' && e.accountId === id),
    );
  let mark = events.length;
  assert.equal((await call(`/api/accounts/${login.data.id}/login-code`, { body: { code: 'x' } })).status, 400, 'sem login em andamento');
  await call(`/api/accounts/${login.data.id}/login`, { body: {} });
  await waitFor(() => events.slice(mark).some((e) => e.type === 'login.output' && /claude\.ai\/oauth\/authorize/.test(e.line)));
  await call(`/api/accounts/${login.data.id}/login-code`, { body: { code: 'codigo-errado' } });
  assert.equal((await loginDone(login.data.id, mark)).ok, false);

  mark = events.length;
  await call(`/api/accounts/${login.data.id}/login`, { body: {} });
  await waitFor(() => events.slice(mark).some((e) => e.type === 'login.output' && /Paste code/.test(e.line)));
  await call(`/api/accounts/${login.data.id}/login-code`, { body: { code: 'CODIGO-OK' } });
  assert.equal((await loginDone(login.data.id, mark)).ok, true);
  const loggedIn = await call<Account>(`/api/accounts/${login.data.id}/check`, { body: {} });
  assert.equal(loggedIn.data.status?.loggedIn, true);
  assert.match(loggedIn.data.status?.detail ?? '', /claude\.ai/);

  const bad = await call('/api/accounts', { body: { agent: 'codex', method: 'api_key', secret: 'invalida' } });
  assert.equal(bad.status, 400);
  const key = await call<Account>('/api/accounts', { body: { agent: 'codex', method: 'api_key', secret: 'sk-openai-teste' } });
  assert.equal(key.data.status?.loggedIn, true);
  acc.codexKey = key.data;

  const device = await call<Account>('/api/accounts', { body: { agent: 'codex', method: 'device', name: 'ChatGPT' } });
  assert.equal(device.data.status?.loggedIn, false);
  await call(`/api/accounts/${device.data.id}/login`, { body: {} });
  const done = await waitFor(() =>
    events.find((e): e is Extract<ServerEvent, { type: 'login.done' }> => e.type === 'login.done' && e.accountId === device.data.id),
  );
  assert.equal(done.ok, true);
  assert.ok(events.some((e) => e.type === 'login.output' && /ABCD-1234/.test(e.line)));
  const checked = await call<Account>(`/api/accounts/${device.data.id}/check`, { body: {} });
  assert.equal(checked.data.status?.loggedIn, true);

  const secrets = JSON.parse(fs.readFileSync(path.join(dataDir, 'secrets.json'), 'utf8'));
  assert.equal(secrets[acc.claudeToken.id].token, 'sk-ant-oat-teste');
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(path.join(dataDir, 'secrets.json')).mode & 0o077, 0, 'secrets.json deve ser privado');
  }
});

let project: Project;
let thread: Thread;

test('projeto e conversa com Claude: modelo, esforço, acesso e continuidade da sessão', async () => {
  assert.equal((await call('/api/projects', { body: { path: '/nao/existe' } })).status, 400);
  project = (await call<Project>('/api/projects', { body: { path: projectDir, name: 'Meu App' } })).data;
  assert.equal(project.name, 'Meu App');

  thread = (
    await call<Thread>('/api/threads', {
      body: {
        projectId: project.id,
        settings: { agent: 'claude', accountId: acc.claudeToken.id, model: 'opus', effort: 'high', access: 'readonly' },
      },
    })
  ).data;
  assert.equal(thread.title, 'Nova conversa');

  const items = await sendAndWait(thread.id, 'Liste os arquivos');
  assert.deepEqual(
    items.map((i) => i.kind),
    ['user', 'tool', 'assistant', 'result'],
  );
  const tool = items[1].tool!;
  assert.equal(tool.status, 'done');
  assert.equal(tool.output, 'README.md\nsrc');
  const text = items[2].text!;
  for (const s of ['modelo: opus', 'esforço: high', 'permissão: plan', 'retomada: não', 'config: isolada', 'token: sim', `cwd: ${fs.realpathSync(projectDir)}`]) {
    assert.ok(text.includes(s), `faltou "${s}" em:\n${text}`);
  }
  assert.equal(items[3].meta?.costUsd, 0.0123);
  assert.ok(events.some((e) => e.type === 'draft' && e.threadId === thread.id && e.text.length > 0), 'sem streaming');

  const t1 = threadState(thread.id)!;
  assert.equal(t1.title, 'Liste os arquivos');
  assert.equal(t1.status, 'idle');
  assert.ok(t1.sessionId);

  // segunda mensagem continua a mesma sessão
  const again = await sendAndWait(thread.id, 'E agora?');
  assert.ok(again.at(-2)!.text!.includes('retomada: sim'));

  // trocar para outra conta Claude isolada mantém a sessão (pasta de sessões compartilhada)
  await call(`/api/threads/${thread.id}`, { method: 'PATCH', body: { settings: { ...t1.settings, accountId: acc.claudeLogin.id, effort: 'max' } } });
  const switched = await sendAndWait(thread.id, 'Com a outra conta');
  const last = switched.at(-2)!.text!;
  assert.ok(last.includes('retomada: sim') && last.includes('token: não') && last.includes('esforço: max'), last);

  // o padrão do projeto acompanha a última escolha
  const { data } = await call<Bootstrap>('/api/bootstrap');
  assert.equal(data.projects.find((p) => p.id === project.id)!.defaults.effort, 'max');
});

test('mesma conversa trocando para o Codex', async () => {
  const t = threadState(thread.id)!;
  // o navegador manda as configurações inteiras: modelo/esforço/conta do Claude não podem ir para o Codex
  const naive = await call<Thread>(`/api/threads/${thread.id}`, {
    method: 'PATCH',
    body: { settings: { ...t.settings, agent: 'codex' } },
  });
  assert.equal(naive.data.settings.model, '');
  assert.equal(naive.data.settings.effort, '');
  assert.equal(naive.data.settings.accountId, acc.codexKey.id);

  const patched = await call<Thread>(`/api/threads/${thread.id}`, {
    method: 'PATCH',
    body: { settings: { ...t.settings, agent: 'codex', accountId: acc.codexKey.id, model: 'gpt-fake-sol', effort: 'xhigh', access: 'edit' } },
  });
  assert.equal(patched.data.settings.agent, 'codex');

  const items = await sendAndWait(thread.id, 'Oi Codex');
  const tail = items.slice(-7);
  assert.deepEqual(
    tail.map((i) => i.kind),
    ['system', 'user', 'thinking', 'tool', 'tool', 'assistant', 'result'],
  );
  assert.match(tail[0].text!, /Nova sessão/);
  const msg = tail[5].text!;
  for (const s of ['model="gpt-fake-sol"', 'model_reasoning_effort="xhigh"', 'sandbox_mode="workspace-write"', 'retomada: não', 'home: isolada']) {
    assert.ok(msg.includes(s), `faltou "${s}" em:\n${msg}`);
  }
  assert.equal(tail[3].tool!.output, 'README.md\n');
  const again = await sendAndWait(thread.id, 'De novo');
  assert.ok(again.at(-2)!.text!.includes('retomada: sim'));

  // trocar o agente sem informar a conta escolhe uma conta daquele agente
  const back = await call<Thread>(`/api/threads/${thread.id}`, { method: 'PATCH', body: { settings: { agent: 'claude' } } });
  assert.equal(back.data.settings.accountId, acc.claudeToken.id);
  assert.equal(back.data.settings.model, '');
});

test('parar, mensagem durante execução e falha do CLI', async () => {
  const before = events.length;
  assert.equal((await call(`/api/threads/${thread.id}/messages`, { body: { text: 'DEMORAR bastante' } })).status, 200);
  await waitFor(() => events.slice(before).some((e) => e.type === 'item.upsert' && e.item.threadId === thread.id && e.item.kind === 'tool'));
  assert.equal((await call(`/api/threads/${thread.id}/messages`, { body: { text: 'outra' } })).status, 409);
  assert.equal((await call(`/api/threads/${thread.id}/stop`, { body: {} })).data.stopped, true);
  await waitFor(() => threadState(thread.id)?.status === 'idle');
  let items = (await call<ChatItem[]>(`/api/threads/${thread.id}/items`)).data;
  assert.equal(items.at(-1)!.text, 'Interrompido.');
  assert.equal(items.at(-2)!.tool?.status, 'error');

  items = await sendAndWait(thread.id, 'FALHAR agora');
  assert.equal(items.at(-1)!.kind, 'error');
  assert.match(items.at(-1)!.text!, /limite de uso/);
  assert.equal(threadState(thread.id)!.status, 'error');
});

test('remover conta, dispositivo e projeto', async () => {
  await call(`/api/accounts/${acc.claudeLogin.id}`, { method: 'DELETE' });
  assert.ok(!fs.existsSync(path.join(dataDir, 'accounts', acc.claudeLogin.id)));

  const devices = (await call<any[]>('/api/auth/devices')).data;
  const other = devices.find((d) => !d.current);
  await call(`/api/auth/devices/${other.id}`, { method: 'DELETE' });
  assert.equal((await call<any[]>('/api/auth/devices')).data.length, 1);

  await call(`/api/projects/${project.id}`, { method: 'DELETE' });
  const { data } = await call<Bootstrap>('/api/bootstrap');
  assert.equal(data.projects.length, 0);
  assert.equal(data.threads.length, 0);
  assert.ok(fs.existsSync(projectDir), 'os arquivos do projeto não podem ser apagados');
});
