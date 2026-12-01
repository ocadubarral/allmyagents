/**
 * Teste ponta a ponta da nuvem: sobe o relay com `wrangler dev`, um computador (server/) com
 * CLIs falsos, conecta os dois e usa tudo pela nuvem. Rode: npm run test:relay (na raiz).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const RP = 18000 + Math.floor(Math.random() * 1000);
const HP = RP + 1000;
const R = `http://127.0.0.1:${RP}`;
const H = `http://127.0.0.1:${HP}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ama-relay-'));
const procs = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const ok = (c, m) => {
  console.log(`${c ? '✔' : '✖'} ${m}`);
  if (!c) failures++;
};

function start(cmd, args, opts) {
  const p = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  p.stdout.on('data', (d) => (log += d));
  p.stderr.on('data', (d) => (log += d));
  p.log = () => log;
  procs.push(p);
  return p;
}
async function waitHttp(url, ms = 60_000) {
  const t = Date.now();
  while (Date.now() - t < ms) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {}
    await sleep(250);
  }
  throw new Error(`não respondeu: ${url}`);
}
const j = async (base, p, { method, body, cookie, redirect } = {}) => {
  const r = await fetch(base + p, {
    method: method ?? (body ? 'POST' : 'GET'),
    redirect: redirect ?? 'follow',
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await r.text();
  let d;
  try {
    d = JSON.parse(t);
  } catch {
    d = t;
  }
  return { status: r.status, data: d, cookie: r.headers.get('set-cookie')?.split(';')[0] };
};

try {
  fs.mkdirSync(path.join(tmp, 'proj'));
  // sessão grande importada (> 1 MB) para testar mensagens em pedaços
  const proj = path.join(tmp, 'proj');
  const cdir = path.join(tmp, 'claudehome', 'projects', proj.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(cdir, { recursive: true });
  const L = [{ type: 'user', cwd: proj, uuid: 'u0', timestamp: '2026-11-01T10:00:00Z', message: { role: 'user', content: 'Sessão gigante' } }];
  for (let i = 0; i < 300; i++) {
    L.push({ type: 'assistant', cwd: proj, uuid: `a${i}`, timestamp: '2026-11-01T10:00:01Z', message: { content: [{ type: 'tool_use', id: `t${i}`, name: 'Bash', input: { command: 'cat x' } }] } });
    L.push({ type: 'user', cwd: proj, uuid: `r${i}`, timestamp: '2026-11-01T10:00:02Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: 'x'.repeat(5000) }] } });
  }
  fs.writeFileSync(path.join(cdir, 'aaaaaaaa-2222-4333-8444-555555555555.jsonl'), L.map((l) => JSON.stringify(l)).join('\n') + '\n');

  const relay = start('npx', ['wrangler', 'dev', '--port', String(RP), '--ip', '127.0.0.1', '--persist-to', path.join(tmp, 'wrangler')], {
    cwd: path.join(root, 'relay'),
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' },
  });
  await waitHttp(`${R}/api/auth/state`).catch((e) => {
    console.error(relay.log());
    throw e;
  });
  const fakes = path.join(root, 'server/test/fakes');
  start(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: path.join(root, 'server'),
    env: {
      ...process.env,
      PORT: String(HP),
      HOST: '127.0.0.1',
      HOME: path.join(tmp, 'home'),
      ALLMYAGENTS_DATA: path.join(tmp, 'host'),
      ALLMYAGENTS_DESKTOP_TOKEN: 'tok',
      ALLMYAGENTS_CLAUDE_HOME: path.join(tmp, 'claudehome'),
      ALLMYAGENTS_IMPORT_ALLOW_TMP: '1',
      ALLMYAGENTS_CODEX_HOME: path.join(tmp, 'codexhome'),
      CLAUDE_BIN: path.join(fakes, 'claude.mjs'),
      CODEX_BIN: path.join(fakes, 'codex.mjs'),
    },
  });
  await waitHttp(`${H}/api/auth/state`);

  const setup = await j(R, '/api/auth/setup', { body: { password: 'senha-forte-123' } });
  ok(setup.status === 200 && setup.cookie, 'senha criada na nuvem');
  const C = setup.cookie;
  ok((await j(R, '/api/h/x/bootstrap')).status === 401, 'nuvem exige login');

  const d = await j(H, '/api/auth/desktop?token=tok', { redirect: 'manual' });
  ok(d.status === 302 && d.cookie, 'login automático do app desktop');
  ok((await j(H, '/api/relay/connect', { cookie: d.cookie, body: { url: R, password: 'errada' } })).status === 400, 'senha errada recusada no registro');
  const reg = await j(H, '/api/relay/connect', { cookie: d.cookie, body: { url: R, password: 'senha-forte-123', name: 'PC de teste' } });
  ok(reg.status === 200 && reg.data.hostId, 'computador registrado');
  await sleep(800);
  ok((await j(H, '/api/relay', { cookie: d.cookie })).data.connected, 'computador conectado à nuvem');

  const hosts = (await j(R, '/api/hosts', { cookie: C })).data;
  ok(hosts.length === 1 && hosts[0].online && hosts[0].name === 'PC de teste', 'nuvem lista o computador online');
  const hid = hosts[0].id;

  const events = [];
  const ws = new WebSocket(R.replace('http', 'ws') + '/ws', { headers: { cookie: C } });
  ws.on('message', (m) => events.push(JSON.parse(String(m))));
  await new Promise((r) => ws.on('open', r));
  await sleep(300);
  ok(events.some((e) => e.type === 'hosts'), 'navegador recebe a lista de computadores');

  let boot = (await j(R, `/api/h/${hid}/bootstrap`, { cookie: C })).data;
  for (let i = 0; i < 20 && !boot.threads?.length; i++) {
    await sleep(500);
    boot = (await j(R, `/api/h/${hid}/bootstrap`, { cookie: C })).data;
  }
  ok(boot.catalogs?.length === 2, 'bootstrap do computador pela nuvem');
  const big = boot.threads.find((t) => t.title === 'Sessão gigante');
  ok(big, 'sessão importada aparece pela nuvem');
  const items = await j(R, `/api/h/${hid}/threads/${big?.id}/items`, { cookie: C });
  ok(items.status === 200 && JSON.stringify(items.data).length > 1_000_000, 'histórico de mais de 1 MB chega inteiro (em pedaços)');

  const th = await j(R, `/api/h/${hid}/threads`, { cookie: C, body: { projectId: boot.projects[0].id, settings: { agent: 'claude', model: 'opus' } } });
  ok(th.status === 200, 'conversa criada pela nuvem');
  ok((await j(R, `/api/h/${hid}/threads/${th.data.id}/messages`, { cookie: C, body: { text: 'Olá pela nuvem' } })).status === 200, 'mensagem enviada pela nuvem');
  for (let i = 0; i < 100; i++) {
    if (events.some((e) => e.type === 'host.event' && e.event.type === 'thread.upsert' && e.event.thread.id === th.data.id && e.event.thread.status === 'idle' && e.event.thread.sessionId)) break;
    await sleep(100);
  }
  const evs = events.filter((e) => e.type === 'host.event' && e.hostId === hid);
  ok(evs.some((e) => e.event.type === 'draft' && e.event.text), 'streaming ao vivo pela nuvem');
  ok(evs.some((e) => e.event.type === 'item.upsert' && e.event.item.kind === 'assistant' && e.event.item.text.includes('modelo: opus')), 'resposta do agente pela nuvem');

  await j(H, '/api/relay/disconnect', { cookie: d.cookie, body: {} });
  await sleep(600);
  ok((await j(R, `/api/h/${hid}/bootstrap`, { cookie: C })).status === 503, 'computador offline responde 503');
  ok(events.filter((e) => e.type === 'hosts').at(-1)?.hosts[0].online === false, 'navegador é avisado que o computador saiu');
  const reg2 = await j(H, '/api/relay/connect', { cookie: d.cookie, body: { url: R, password: 'senha-forte-123' } });
  ok(reg2.data.hostId === hid, 'reconectar reaproveita o mesmo computador');

  const devs = (await j(R, '/api/auth/devices', { cookie: C })).data;
  ok(Array.isArray(devs) && devs.length === 1, 'dispositivos listados na nuvem');
  ws.close();
} catch (e) {
  console.error(e);
  failures++;
} finally {
  for (const p of procs) p.kill();
  await sleep(300);
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} falha(s)` : '\nTudo certo.');
process.exit(failures ? 1 : 0);
