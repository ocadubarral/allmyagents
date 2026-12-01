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
// "~/.claude" e "~/.codex" falsos, com sessões criadas fora da plataforma
const claudeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ama-claudehome-'));
const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ama-codexhome-'));
// pasta de dados do app Claude Desktop (Cowork guarda conversas lá dentro)
const desktopHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ama-claudedesktop-'));
const termProject = fs.mkdtempSync(path.join(os.tmpdir(), 'ama-term-'));
const codexProject = fs.mkdtempSync(path.join(os.tmpdir(), 'ama-codexproj-'));
const CLAUDE_SESSION = '11111111-2222-4333-8444-555555555555';
const CODEX_SESSION = '019a0000-aaaa-7bbb-8ccc-dddddddddddd';
const claudeSessionDir = path.join(claudeHome, 'projects', termProject.replace(/[^a-zA-Z0-9]/g, '-'));
const claudeSessionFile = path.join(claudeSessionDir, `${CLAUDE_SESSION}.jsonl`);
const jl = (...lines: unknown[]) => lines.map((l) => JSON.stringify(l)).join('\n') + '\n';

function writeFixtures() {
  // conversa do Cowork (Claude Desktop), com o título que o Claude gerou, e um cache que deve ser ignorado
  const cowork = path.join(desktopHome, 'local-agent-mode-sessions', 'conta1', 'org1', 'local_abc', '.claude', 'projects', '-sessions-zap');
  fs.mkdirSync(cowork, { recursive: true });
  fs.writeFileSync(
    path.join(cowork, 'aaaa1111-2222-4333-8444-555555555555.jsonl'),
    jl(
      { type: 'user', cwd: '/sessions/zap/mnt/outputs', entrypoint: 'local-agent', uuid: 'z1', timestamp: '2026-11-20T10:00:00Z', message: { role: 'user', content: 'quero criar um app de mensagens parecido com o whatsapp' } },
      { type: 'assistant', cwd: '/sessions/zap/mnt/outputs', uuid: 'z2', timestamp: '2026-11-20T10:00:10Z', message: { content: [{ type: 'text', text: 'Vamos começar.' }] } },
      { type: 'ai-title', aiTitle: 'App WhatsApp' },
    ),
  );
  fs.mkdirSync(path.join(desktopHome, 'Code Cache', 'projects', 'x'), { recursive: true });
  fs.writeFileSync(path.join(desktopHome, 'Code Cache', 'projects', 'x', 'lixo.jsonl'), '{}\n');

  fs.mkdirSync(claudeSessionDir, { recursive: true });
  const base = { cwd: termProject, sessionId: CLAUDE_SESSION, isSidechain: false };
  fs.writeFileSync(
    claudeSessionFile,
    jl(
      { type: 'queue-operation', operation: 'enqueue' },
      { ...base, type: 'user', uuid: 'u1', timestamp: '2026-11-01T10:00:00Z', message: { role: 'user', content: 'Crie um README para o projeto' } },
      { ...base, type: 'user', uuid: 'u0', isMeta: true, timestamp: '2026-11-01T10:00:00Z', message: { role: 'user', content: 'Caveat: interno' } },
      { ...base, type: 'assistant', uuid: 'a1', timestamp: '2026-11-01T10:00:05Z', message: { content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'Vou criar.' }, { type: 'tool_use', id: 'tu1', name: 'Write', input: { file_path: 'README.md' } }] } },
      { ...base, type: 'user', uuid: 'u2', timestamp: '2026-11-01T10:00:06Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'arquivo criado' }] } },
      { ...base, type: 'user', uuid: 'u3', timestamp: '2026-11-01T10:00:07Z', message: { role: 'user', content: '<command-name>/clear</command-name>' } },
      { ...base, type: 'assistant', uuid: 'a2', timestamp: '2026-11-01T10:00:08Z', message: { content: [{ type: 'text', text: 'README criado!' }] } },
      { type: 'custom-title', customTitle: 'Criar README', sessionId: CLAUDE_SESSION },
    ),
  );
  // sessões automáticas (SDK, rotina agendada do Cowork, codex exec): não podem virar conversas
  for (const [id, entrypoint] of [
    ['22222222-2222-4333-8444-555555555555', 'sdk-ts'],
    // rotina agendada do Claude Desktop: agente local, sempre o mesmo texto
    ['33333333-2222-4333-8444-555555555555', 'local-agent'],
    ['33333334-2222-4333-8444-555555555555', 'local-agent'],
    ['33333335-2222-4333-8444-555555555555', 'local-agent'],
  ]) {
    fs.writeFileSync(
      path.join(claudeSessionDir, `${id}.jsonl`),
      jl({ cwd: termProject, sessionId: id, entrypoint, type: 'user', uuid: `x${id}`, timestamp: '2026-11-05T10:00:00Z', message: { role: 'user', content: 'Scheduled routine: Check in' } }),
    );
  }
  const codexDir = path.join(codexHome, 'sessions', '2026', '11', '02');
  fs.mkdirSync(codexDir, { recursive: true });
  fs.writeFileSync(
    path.join(codexDir, 'rollout-2026-11-02T08-00-00-019a0000-eeee-7bbb-8ccc-dddddddddddd.jsonl'),
    jl(
      { timestamp: '2026-11-02T08:00:00Z', type: 'session_meta', payload: { id: '019a0000-eeee-7bbb-8ccc-dddddddddddd', cwd: codexProject, source: 'exec', originator: 'codex_exec' } },
      { timestamp: '2026-11-02T08:00:01Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'tarefa automática' }] } },
    ),
  );
  fs.mkdirSync(codexDir, { recursive: true });
  fs.writeFileSync(
    path.join(codexDir, `rollout-2026-11-02T09-00-00-${CODEX_SESSION}.jsonl`),
    jl(
      { timestamp: '2026-11-02T09:00:00Z', type: 'session_meta', payload: { id: CODEX_SESSION, cwd: codexProject, source: 'cli' } },
      { timestamp: '2026-11-02T09:00:01Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>x</environment_context>' }] } },
      { timestamp: '2026-11-02T09:00:02Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Rode os testes' }] } },
      { timestamp: '2026-11-02T09:00:03Z', type: 'response_item', payload: { type: 'function_call', name: 'shell', call_id: 'c1', arguments: '{"command":["npm","test"]}' } },
      { timestamp: '2026-11-02T09:00:04Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: 'ok 3 testes' } },
      { timestamp: '2026-11-02T09:00:05Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Todos passaram.' }] } },
    ),
  );
}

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
  writeFixtures();
  server = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: path.join(here, '..'),
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: '127.0.0.1',
      ALLMYAGENTS_DATA: dataDir,
      CLAUDE_BIN: path.join(here, 'fakes/claude.mjs'),
      CODEX_BIN: path.join(here, 'fakes/codex.mjs'),
      ALLMYAGENTS_CLAUDE_HOME: claudeHome,
      ALLMYAGENTS_IMPORT_ALLOW_TMP: '1', // os projetos de teste ficam em /tmp
      ALLMYAGENTS_CLAUDE_DESKTOP_DIR: desktopHome,
      ALLMYAGENTS_CODEX_HOME: codexHome,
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
  for (const d of [projectDir, claudeHome, codexHome, desktopHome, termProject, codexProject]) fs.rmSync(d, { recursive: true, force: true });
});

test('autenticação: primeiro acesso, login e proteção das rotas', async () => {
  assert.equal((await call('/api/bootstrap')).status, 401);
  assert.deepEqual((await call('/api/auth/state')).data, { needsSetup: true, authenticated: false, cloud: false });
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
  ws.on('message', (m) => {
    const msg = JSON.parse(String(m));
    if (msg.type === 'host.event') events.push(msg.event);
  });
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

test('importação automática de projetos e conversas criados fora da plataforma', async () => {
  await call('/api/import/scan', { body: {} });
  let { data } = await call<Bootstrap>('/api/bootstrap');
  const real = (p: string) => (fs.existsSync(p) ? fs.realpathSync(p) : path.resolve(p));
  const same = (a: string, b: string) => real(a) === real(b);
  const term = data.projects.find((p) => same(p.path, termProject))!;
  const cdx = data.projects.find((p) => same(p.path, codexProject))!;
  assert.ok(term && cdx, 'projetos do terminal não foram importados');
  assert.equal(term.name, path.basename(termProject));

  const ct = data.threads.find((t) => t.sessionId === CLAUDE_SESSION)!;
  assert.equal(ct.projectId, term.id);
  assert.equal(ct.title, 'Criar README');
  assert.equal(ct.importedFrom, 'claude');
  let items = (await call<ChatItem[]>(`/api/threads/${ct.id}/items`)).data;
  assert.deepEqual(
    items.map((i) => i.kind),
    ['system', 'user', 'assistant', 'tool', 'assistant'],
  );
  assert.equal(items[3].tool!.output, 'arquivo criado');

  const xt = data.threads.find((t) => t.sessionId === CODEX_SESSION)!;
  assert.equal(xt.projectId, cdx.id);
  assert.equal(xt.title, 'Rode os testes');
  const xitems = (await call<ChatItem[]>(`/api/threads/${xt.id}/items`)).data;
  assert.deepEqual(
    xitems.map((i) => i.kind),
    ['system', 'user', 'tool', 'assistant'],
  );
  assert.equal(xitems[2].tool!.output, 'ok 3 testes');

  // sessões automáticas ficaram de fora
  assert.ok(!data.threads.some((t) => t.title === 'Scheduled routine: Check in'), 'sessão automática do Claude foi importada');
  assert.ok(!data.threads.some((t) => t.title === 'tarefa automática'), 'codex exec foi importado');
  assert.equal(data.threads.filter((t) => t.projectId === term.id).length, 1);

  // robô que abre várias conversas com o mesmo texto: fica de fora, mesmo vindo do terminal
  const bot = fs.mkdtempSync(path.join(os.tmpdir(), 'ama-bot-'));
  const botDir = path.join(claudeHome, 'projects', bot.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(botDir, { recursive: true });
  for (let i = 0; i < 3; i++) {
    const id = `5555555${i}-2222-4333-8444-555555555555`;
    fs.writeFileSync(
      path.join(botDir, `${id}.jsonl`),
      jl({ cwd: bot, sessionId: id, entrypoint: 'cli', type: 'user', uuid: `b${i}`, timestamp: '2026-11-06T10:00:00Z', message: { role: 'user', content: "[You were just added to the user's account, with your job being X]" } }),
    );
  }
  await call('/api/import/scan', { body: {} });
  data = (await call<Bootstrap>('/api/bootstrap')).data;
  assert.ok(!data.projects.some((p) => same(p.path, bot)), 'conversas repetidas de robô foram importadas');
  fs.rmSync(bot, { recursive: true, force: true });

  // busca: diz por que uma conversa ficou de fora, e "trazer mesmo assim" traz
  const found = (await call<any[]>('/api/import/search?q=scheduled')).data;
  assert.ok(found.length >= 3 && found.every((f) => f.status === 'fora' && f.reason), JSON.stringify(found));
  const one = found.find((f) => f.sessionId === '33333333-2222-4333-8444-555555555555');
  const forced = (await call('/api/import/force', { body: { agent: 'claude', sessionId: one.sessionId } })).data;
  assert.ok(forced.threadId, 'trazer mesmo assim não trouxe');
  assert.equal((await call<any[]>('/api/import/search?q=scheduled')).data.find((f) => f.sessionId === one.sessionId).status, 'importada');
  await call(`/api/threads/${forced.threadId}`, { method: 'DELETE' });

  // conversa do Cowork guardada na pasta do Claude Desktop: encontrada e importada com o título certo
  const zap = (await call<any[]>('/api/import/search?q=app%20whatsapp')).data;
  assert.equal(zap.length, 1, JSON.stringify(zap));
  assert.equal(zap[0].status, 'importada');
  data = (await call<Bootstrap>('/api/bootstrap')).data;
  assert.ok(data.threads.some((t) => t.title === 'App WhatsApp'), 'conversa do Cowork não apareceu');
  const srcs = (await call('/api/import/status')).data.sources.map((x: any) => x.path);
  assert.ok(srcs.some((p: string) => p.includes('local-agent-mode-sessions')) && !srcs.some((p: string) => p.includes('Code Cache')), JSON.stringify(srcs));

  // varrer de novo não duplica nada
  await call('/api/import/scan', { body: {} });
  assert.equal((await call<Bootstrap>('/api/bootstrap')).data.threads.length, data.threads.length);

  // a pessoa continua a conversa no terminal: o histórico acompanha
  fs.appendFileSync(
    claudeSessionFile,
    jl({ cwd: termProject, sessionId: CLAUDE_SESSION, type: 'user', uuid: 'u9', timestamp: '2026-11-03T10:00:00Z', message: { role: 'user', content: 'Agora traduza para inglês' } }),
  );
  await call('/api/import/scan', { body: {} });
  items = (await call<ChatItem[]>(`/api/threads/${ct.id}/items`)).data;
  assert.equal(items.at(-1)!.text, 'Agora traduza para inglês');
  assert.ok(events.some((e) => e.type === 'items.replace' && e.threadId === ct.id));
  // a busca acha a conversa por uma palavra que só aparece dentro dela
  const inside = (await call<any[]>('/api/import/search?q=traduza%20ingl%C3%AAs')).data;
  assert.ok(inside.some((f) => f.sessionId === CLAUDE_SESSION && f.match === 'conteúdo' && f.status === 'importada'), JSON.stringify(inside));

  // um projeto novo criado no terminal aparece sozinho
  const novo = fs.mkdtempSync(path.join(os.tmpdir(), 'ama-novo-'));
  const novoDir = path.join(claudeHome, 'projects', novo.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(novoDir, { recursive: true });
  fs.writeFileSync(
    path.join(novoDir, '99999999-2222-4333-8444-555555555555.jsonl'),
    jl({ cwd: novo, type: 'user', uuid: 'n1', timestamp: '2026-11-04T10:00:00Z', message: { role: 'user', content: 'Oi, projeto novo' } }),
  );
  await call('/api/import/scan', { body: {} });
  data = (await call<Bootstrap>('/api/bootstrap')).data;
  const np = data.projects.find((p) => same(p.path, novo))!;
  assert.ok(np, 'projeto novo não apareceu');

  // conversa feita numa cópia de trabalho do Claude (já apagada) conta no projeto original
  const WT = '77777777-2222-4333-8444-555555555555';
  const wtCwd = path.join(termProject, '.claude', 'worktrees', 'feature-x');
  const wtDir = path.join(claudeHome, 'projects', wtCwd.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(wtDir, { recursive: true });
  fs.writeFileSync(
    path.join(wtDir, `${WT}.jsonl`),
    jl({ cwd: wtCwd, sessionId: WT, entrypoint: 'claude-desktop', type: 'user', uuid: 'w1', timestamp: '2026-11-07T10:00:00Z', message: { role: 'user', content: 'Implemente o login social' } }),
  );
  // conversa de uma pasta que não existe mais: entra mesmo assim, com o projeto marcado
  const goneCwd = path.join(os.tmpdir(), 'ama-pasta-apagada-xyz');
  const goneDir = path.join(claudeHome, 'projects', goneCwd.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(goneDir, { recursive: true });
  fs.writeFileSync(
    path.join(goneDir, '88888888-2222-4333-8444-555555555555.jsonl'),
    jl({ cwd: goneCwd, entrypoint: 'cli', type: 'user', uuid: 'g1', timestamp: '2026-11-08T10:00:00Z', message: { role: 'user', content: 'Projeto antigo que apaguei' } }),
  );
  await call('/api/import/scan', { body: {} });
  data = (await call<Bootstrap>('/api/bootstrap')).data;
  const wtThread = data.threads.find((t) => t.sessionId === WT)!;
  assert.ok(wtThread, 'conversa da cópia de trabalho não foi importada');
  assert.equal(wtThread.projectId, term.id, 'conversa da cópia de trabalho virou outro projeto');
  const gone = data.projects.find((p) => p.path === goneCwd)!;
  assert.ok(gone && gone.exists === false, 'conversa de pasta apagada não entrou');
  const st0 = (await call('/api/import/status')).data;
  assert.ok(st0.breakdown.imported >= 4 && st0.breakdown.automated >= 2 && st0.breakdown.repeated >= 3, JSON.stringify(st0.breakdown));

  // retomar a conversa da cópia apagada a partir da pasta do projeto
  await call(`/api/threads/${wtThread.id}`, { method: 'PATCH', body: { settings: { ...wtThread.settings, accountId: acc.claudeToken.id } } });
  const wtReply = (await sendAndWait(wtThread.id, 'Continue')).at(-2)!.text!;
  assert.ok(wtReply.includes('retomada: sim'), wtReply);
  assert.ok(
    fs.existsSync(path.join(dataDir, 'shared', 'claude-projects', path.resolve(termProject).replace(/[^a-zA-Z0-9]/g, '-'), `${WT}.jsonl`)),
    'sessão não foi copiada para a pasta do projeto',
  );

  // continuar pela plataforma com uma conta conectada: a sessão é copiada para essa conta e retomada
  await call(`/api/threads/${ct.id}`, { method: 'PATCH', body: { settings: { ...ct.settings, accountId: acc.claudeToken.id } } });
  const after = await sendAndWait(ct.id, 'Continue daqui');
  const reply = after.at(-2)!.text!;
  assert.ok(reply.includes('retomada: sim') && reply.includes('config: isolada'), reply);
  const copied = path.join(dataDir, 'shared', 'claude-projects', path.basename(claudeSessionDir), `${CLAUDE_SESSION}.jsonl`);
  assert.ok(fs.existsSync(copied), 'sessão não foi copiada para a conta');
  assert.equal(threadState(ct.id)!.syncFromFile, false);

  // removido pelo usuário: não volta na próxima varredura
  await call(`/api/projects/${np.id}`, { method: 'DELETE' });
  await call('/api/import/scan', { body: {} });
  data = (await call<Bootstrap>('/api/bootstrap')).data;
  assert.ok(!data.projects.some((p) => same(p.path, novo)), 'projeto removido voltou');
  const st = (await call('/api/import/status')).data;
  assert.equal(st.ignoredProjects, 1);
  fs.rmSync(novo, { recursive: true, force: true });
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
  assert.ok(!data.projects.some((p) => p.id === project.id));
  assert.ok(!data.threads.some((t) => t.projectId === project.id));
  assert.ok(fs.existsSync(projectDir), 'os arquivos do projeto não podem ser apagados');
});
