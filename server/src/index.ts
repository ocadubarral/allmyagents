import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import express, { type NextFunction, type Request, type Response } from 'express';
import { WebSocketServer, type WebSocket } from 'ws';
import { APP_VERSION, config } from './config.ts';
import { Auth, HttpError } from './auth.ts';
import { newId, Store } from './store.ts';
import { Bus, run } from './util.ts';
import { Accounts } from './accounts.ts';
import { Runner } from './runner.ts';
import { Importer } from './importer.ts';
import { RelayClient } from './relay-client.ts';
import { SelfUpdater } from './self-update.ts';
import { getCatalogs } from './agents/catalog.ts';
import type { AccessLevel, AgentKind, ClientMessage, Host, Project, Thread, ThreadSettings } from '../../shared/types.ts';

// Um erro inesperado não derruba o servidor: fica registrado em <dados>/server.log.
const logFile = path.join(config.dataDir, 'server.log');
function logCrash(kind: string, err: unknown) {
  const msg = `[${new Date().toISOString()}] ${kind}: ${err instanceof Error ? err.stack : String(err)}\n`;
  console.error(msg);
  try {
    fs.mkdirSync(config.dataDir, { recursive: true });
    fs.appendFileSync(logFile, msg);
  } catch {
    /* sem log em arquivo */
  }
}
process.on('uncaughtException', (e) => logCrash('uncaughtException', e));
process.on('unhandledRejection', (e) => logCrash('unhandledRejection', e));

const store = new Store(config.dataDir);
const auth = new Auth(config.dataDir);
const bus = new Bus();
const accounts = new Accounts(store, bus);
const runner = new Runner(store, bus, accounts);
const importer = new Importer(store, bus, () => runner.busy);
runner.setImporter(importer);
const selfUpdater = new SelfUpdater(bus);
/** segredo que só a conexão com a nuvem (neste mesmo processo) conhece */
const internalSecret = crypto.randomBytes(32).toString('hex');
const relay = new RelayClient(config.dataDir, bus, config.port, internalSecret);

function localHost(): Host {
  return { id: 'local', name: relay.name, platform: process.platform, online: true, local: true };
}

const app = express();
app.set('trust proxy', 'loopback');
app.use(express.json({ limit: '2mb' }));

// A interface fala com cada computador por /api/h/<computador>/…; aqui o computador é este mesmo.
app.use((req, _res, next) => {
  const m = req.url.match(/^\/api\/h\/[^/?]+(.*)$/);
  if (m) req.url = '/api' + (m[1] || '');
  next();
});

type Handler = (req: Request, res: Response) => unknown;
const h = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => {
  Promise.resolve(fn(req, res))
    .then((out) => {
      if (!res.headersSent) res.json(out ?? { ok: true });
    })
    .catch(next);
};

const ip = (req: Request) => req.ip ?? req.socket.remoteAddress ?? '?';

// ---------------- autenticação ----------------

app.get('/api/auth/state', (req, res) => {
  res.json({ needsSetup: auth.needsSetup, authenticated: !!auth.sessionFor(req), cloud: false });
});

// O app desktop abre a interface já autenticado (token gerado a cada abertura do app).
app.get('/api/auth/desktop', (req, res) => {
  const token = String(req.query.token ?? '');
  const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');
  if (!config.desktopToken || !loopback || token.length !== config.desktopToken.length ||
      !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(config.desktopToken))) {
    res.status(401).send('Não autorizado.');
    return;
  }
  auth.createSession(req, res, { desktop: true });
  res.redirect('/');
});

app.post(
  '/api/auth/setup',
  h((req, res) => {
    if (!auth.needsSetup) throw new HttpError(400, 'A senha já foi definida.');
    auth.setPassword(String(req.body?.password ?? ''));
    auth.createSession(req, res);
  }),
);

app.post(
  '/api/auth/login',
  h((req, res) => {
    auth.guardAttempt(ip(req));
    if (!auth.checkPassword(String(req.body?.password ?? ''))) {
      auth.recordFailure(ip(req));
      throw new HttpError(401, 'Senha incorreta.');
    }
    auth.createSession(req, res);
  }),
);

app.post(
  '/api/auth/logout',
  h((req, res) => {
    auth.destroySession(req, res);
  }),
);

// O app desktop pergunta se algum agente está trabalhando antes de aplicar uma atualização.
app.get('/api/desktop/status', (req, res) => {
  const token = String(req.headers['x-ama-desktop'] ?? '');
  if (!config.desktopToken || token.length !== config.desktopToken.length ||
      !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(config.desktopToken))) {
    res.status(401).json({ error: 'Não autorizado.' });
    return;
  }
  res.json({ busy: runner.busy });
});

app.use('/api', (req, res, next) => {
  // pedidos repassados pela nuvem já foram autenticados lá
  const internal = req.headers['x-ama-internal'];
  if (typeof internal === 'string' && internal.length === internalSecret.length &&
      crypto.timingSafeEqual(Buffer.from(internal), Buffer.from(internalSecret))) {
    res.locals.session = { id: 'cloud' };
    next();
    return;
  }
  auth.middleware(req, res, next);
});

// ---------------- computadores e nuvem ----------------

app.get(
  '/api/hosts',
  h(() => [localHost()]),
);
app.get(
  '/api/relay',
  h(() => relay.status()),
);
app.post(
  '/api/relay/connect',
  h((req) => relay.register(String(req.body?.url ?? ''), String(req.body?.password ?? ''), req.body?.name)),
);
app.post(
  '/api/relay/disconnect',
  h(() => relay.disconnect()),
);

app.get(
  '/api/auth/devices',
  h((_req, res) => auth.devices(res.locals.session.id)),
);
app.delete(
  '/api/auth/devices/:id',
  h((req) => {
    auth.revoke(req.params.id);
    closeSockets(req.params.id);
  }),
);
app.post(
  '/api/auth/devices/revoke-others',
  h((_req, res) => {
    const keep = res.locals.session.id;
    for (const d of auth.devices()) if (d.id !== keep) closeSockets(d.id);
    auth.revokeOthers(keep);
  }),
);
app.post(
  '/api/auth/password',
  h((req) => {
    if (!auth.checkPassword(String(req.body?.current ?? ''))) throw new HttpError(400, 'Senha atual incorreta.');
    auth.setPassword(String(req.body?.next ?? ''));
  }),
);

// ---------------- estado geral ----------------

app.get(
  '/api/bootstrap',
  h(async () => ({
    version: APP_VERSION,
    app: selfUpdater.status(),
    projects: store.projects.map((p) => ({ ...p, exists: fs.existsSync(p.path) })),
    threads: store.threads,
    accounts: accounts.list(),
    catalogs: await getCatalogs(),
  })),
);

app.get(
  '/api/catalog',
  h(async (req) => {
    const catalogs = await getCatalogs(req.query.refresh === '1');
    bus.emit({ type: 'catalog', catalogs });
    return catalogs;
  }),
);

// ---------------- configurações de conversa ----------------

const ACCESS: AccessLevel[] = ['readonly', 'edit', 'full'];

function defaultAccountFor(agent: AgentKind) {
  return store.accounts.find((a) => a.agent === agent)?.id ?? null;
}

function defaultSettings(agent: AgentKind = 'claude'): ThreadSettings {
  return { agent, accountId: defaultAccountFor(agent), model: '', effort: '', access: 'full' };
}

/** Valida e mescla configurações vindas do navegador. */
function mergeSettings(input: any, base: ThreadSettings): ThreadSettings {
  if (!input || typeof input !== 'object') return base;
  const agent: AgentKind = input.agent === 'claude' || input.agent === 'codex' ? input.agent : base.agent;
  const agentChanged = agent !== base.agent;
  // Ao trocar de agente, valores copiados do agente anterior não servem para o novo.
  const inherited = (key: 'accountId' | 'model' | 'effort') =>
    input[key] === undefined || (agentChanged && input[key] === base[key]);

  let accountId: string | null = inherited('accountId')
    ? agentChanged
      ? defaultAccountFor(agent)
      : base.accountId
    : input.accountId || null;
  if (accountId) {
    const acc = store.account(accountId);
    if (!acc || acc.agent !== agent) accountId = defaultAccountFor(agent);
  }
  const str = (key: 'model' | 'effort') =>
    inherited(key) ? (agentChanged ? '' : base[key]) : typeof input[key] === 'string' ? input[key].trim().slice(0, 120) : base[key];
  return {
    agent,
    accountId,
    model: str('model'),
    effort: str('effort'),
    access: ACCESS.includes(input.access) ? input.access : base.access,
  };
}

// ---------------- projetos ----------------

function createProject(name: string, dir: string, settings: unknown) {
  const resolved = path.resolve(expandHome(dir));
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new HttpError(400, `Pasta não encontrada no servidor: ${resolved}`);
  }
  const now = Date.now();
  const project: Project = {
    id: newId('p_'),
    name: name.trim() || path.basename(resolved),
    path: resolved,
    defaults: mergeSettings(settings, defaultSettings()),
    createdAt: now,
    updatedAt: now,
  };
  store.upsertProject(project);
  bus.emit({ type: 'project.upsert', project });
  importer.unignoreProject(project.path);
  void importer.scan(); // traz conversas que já existam nessa pasta
  return project;
}

app.post(
  '/api/projects',
  h((req) => createProject(String(req.body?.name ?? ''), String(req.body?.path ?? ''), req.body?.defaults)),
);

app.post(
  '/api/projects/clone',
  h(async (req) => {
    const url = String(req.body?.url ?? '').trim();
    if (!url || url.startsWith('-')) throw new HttpError(400, 'URL do repositório inválida.');
    const parent = path.resolve(expandHome(String(req.body?.parent ?? '') || os.homedir()));
    const name = (String(req.body?.name ?? '').trim() || path.basename(url).replace(/\.git$/, '')).replace(/[/\\]/g, '');
    if (!name) throw new HttpError(400, 'Nome inválido.');
    const target = path.join(parent, name);
    if (fs.existsSync(target)) throw new HttpError(400, `Já existe uma pasta em ${target}`);
    const r = await run('git', ['clone', '--', url, target], { timeoutMs: 10 * 60_000 });
    if (r.code !== 0) throw new HttpError(400, `git clone falhou: ${(r.stderr || r.stdout).trim().slice(-800)}`);
    return createProject(name, target, req.body?.defaults);
  }),
);

app.patch(
  '/api/projects/:id',
  h((req) => {
    const p = store.project(req.params.id);
    if (!p) throw new HttpError(404, 'Projeto não encontrado.');
    const next: Project = {
      ...p,
      name: typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name.trim() : p.name,
      defaults: mergeSettings(req.body?.defaults, p.defaults),
      updatedAt: p.updatedAt,
    };
    if (typeof req.body?.path === 'string' && req.body.path.trim()) {
      const resolved = path.resolve(expandHome(req.body.path));
      if (!fs.existsSync(resolved)) throw new HttpError(400, `Pasta não encontrada: ${resolved}`);
      next.path = resolved;
    }
    store.upsertProject(next);
    bus.emit({ type: 'project.upsert', project: next });
    return next;
  }),
);

app.delete(
  '/api/projects/:id',
  h((req) => {
    const ids = store.threads.filter((t) => t.projectId === req.params.id).map((t) => t.id);
    for (const id of ids) runner.stop(id);
    const p = store.project(req.params.id);
    if (p) importer.ignoreProject(p.path); // removido: não importar de novo
    store.deleteProject(req.params.id);
    for (const id of ids) bus.emit({ type: 'thread.delete', id });
    bus.emit({ type: 'project.delete', id: req.params.id });
  }),
);

app.get(
  '/api/projects/:id/git',
  h(async (req) => {
    const p = store.project(req.params.id);
    if (!p) throw new HttpError(404, 'Projeto não encontrado.');
    const [b, s] = await Promise.all([
      run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: p.path, timeoutMs: 10_000 }),
      run('git', ['status', '--porcelain'], { cwd: p.path, timeoutMs: 10_000 }),
    ]);
    if (b.code !== 0) return { isRepo: false };
    return { isRepo: true, branch: b.stdout.trim(), changes: s.stdout.split('\n').filter(Boolean).length };
  }),
);

// ---------------- navegador de pastas (para criar projetos pelo celular) ----------------

function expandHome(p: string) {
  return p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p;
}

app.get(
  '/api/fs/list',
  h((req) => {
    const dir = path.resolve(expandHome(String(req.query.path ?? '') || os.homedir()));
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      throw new HttpError(400, `Não foi possível abrir ${dir}: ${(e as Error).message}`);
    }
    const dirs = entries
      .filter((e) => (e.isDirectory() || e.isSymbolicLink()) && !e.name.startsWith('.') && e.name !== 'node_modules')
      .map((e) => ({ name: e.name, path: path.join(dir, e.name) }))
      .filter((d) => {
        try {
          return fs.statSync(d.path).isDirectory();
        } catch {
          return false;
        }
      })
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 500)
      .map((d) => ({ ...d, isGit: fs.existsSync(path.join(d.path, '.git')) }));
    const parent = path.dirname(dir);
    // no Windows, as unidades (C:\, D:\…) para trocar de disco
    const roots =
      process.platform === 'win32'
        ? 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l) => `${l}:\\`).filter((r) => fs.existsSync(r))
        : ['/'];
    return {
      path: dir,
      parent: parent === dir ? null : parent,
      home: os.homedir(),
      roots,
      dirs,
      isGit: fs.existsSync(path.join(dir, '.git')),
    };
  }),
);

app.post(
  '/api/fs/mkdir',
  h((req) => {
    const dir = path.resolve(expandHome(String(req.body?.path ?? '')));
    if (!req.body?.path) throw new HttpError(400, 'Informe a pasta.');
    fs.mkdirSync(dir, { recursive: true });
    return { path: dir };
  }),
);

// ---------------- conversas ----------------

app.post(
  '/api/threads',
  h((req) => {
    const p = store.project(String(req.body?.projectId ?? ''));
    if (!p) throw new HttpError(404, 'Projeto não encontrado.');
    const now = Date.now();
    const thread: Thread = {
      id: newId('t_'),
      projectId: p.id,
      title: 'Nova conversa',
      settings: mergeSettings(req.body?.settings, p.defaults),
      sessionId: null,
      sessionAgent: null,
      sessionAccountId: null,
      status: 'idle',
      createdAt: now,
      updatedAt: now,
    };
    store.upsertThread(thread);
    bus.emit({ type: 'thread.upsert', thread });
    return thread;
  }),
);

app.patch(
  '/api/threads/:id',
  h((req) => {
    const t = store.thread(req.params.id);
    if (!t) throw new HttpError(404, 'Conversa não encontrada.');
    const next: Thread = {
      ...t,
      title: typeof req.body?.title === 'string' && req.body.title.trim() ? req.body.title.trim().slice(0, 120) : t.title,
      settings: mergeSettings(req.body?.settings, t.settings),
    };
    store.upsertThread(next);
    bus.emit({ type: 'thread.upsert', thread: next });
    // lembra as últimas escolhas como padrão do projeto
    if (req.body?.settings) {
      const p = store.project(t.projectId);
      if (p) {
        const updated = { ...p, defaults: next.settings };
        store.upsertProject(updated);
        bus.emit({ type: 'project.upsert', project: updated });
      }
    }
    return next;
  }),
);

app.delete(
  '/api/threads/:id',
  h((req) => {
    runner.stop(req.params.id);
    const t = store.thread(req.params.id);
    if (t) importer.ignoreThread(t); // apagada: não importar de novo
    store.deleteThread(req.params.id);
    bus.emit({ type: 'thread.delete', id: req.params.id });
  }),
);

app.get(
  '/api/threads/:id/items',
  h((req) => {
    if (!store.thread(req.params.id)) throw new HttpError(404, 'Conversa não encontrada.');
    return store.items(req.params.id);
  }),
);

app.post(
  '/api/threads/:id/messages',
  h(async (req) => {
    await runner.send(req.params.id, String(req.body?.text ?? ''));
  }),
);

app.post(
  '/api/threads/:id/stop',
  h((req) => ({ stopped: runner.stop(req.params.id) })),
);

// ---------------- contas ----------------

app.get(
  '/api/accounts',
  h(() => accounts.list()),
);
app.post(
  '/api/accounts',
  h((req) =>
    accounts.create({
      name: req.body?.name,
      agent: req.body?.agent,
      method: req.body?.method,
      secret: req.body?.secret,
    }),
  ),
);
app.patch(
  '/api/accounts/:id',
  h(async (req) => {
    if (typeof req.body?.secret === 'string' && req.body.secret.trim()) {
      await accounts.updateSecret(req.params.id, req.body.secret);
    }
    return accounts.rename(req.params.id, String(req.body?.name ?? ''));
  }),
);
app.delete(
  '/api/accounts/:id',
  h((req) => {
    accounts.remove(req.params.id);
    for (const t of store.threads) bus.emit({ type: 'thread.upsert', thread: t });
    for (const p of store.projects) bus.emit({ type: 'project.upsert', project: p });
  }),
);
app.post(
  '/api/accounts/:id/check',
  h((req) => accounts.check(req.params.id)),
);
app.post(
  '/api/accounts/:id/login',
  h((req) => {
    accounts.startLogin(req.params.id);
  }),
);
app.post(
  '/api/accounts/:id/login-code',
  h((req) => {
    accounts.submitLoginCode(req.params.id, String(req.body?.code ?? ''));
  }),
);
app.post(
  '/api/accounts/:id/cancel-login',
  h((req) => {
    accounts.cancelLogin(req.params.id);
  }),
);

// ---------- atualização do app ----------

app.get(
  '/api/app/status',
  h(() => selfUpdater.status()),
);
app.post(
  '/api/app/check',
  h(() => selfUpdater.check()),
);

// ---------- importação automática ----------

app.get(
  '/api/import/status',
  h(() => importer.status()),
);
app.post(
  '/api/import/scan',
  h(async () => {
    await importer.scan();
    return importer.status();
  }),
);
app.get(
  '/api/import/search',
  h(async (req) => importer.search(String(req.query.q ?? ''))),
);
app.post(
  '/api/import/force',
  h(async (req) => ({ threadId: await importer.force(req.body?.agent === 'codex' ? 'codex' : 'claude', String(req.body?.sessionId ?? '')) })),
);
app.post(
  '/api/import/clear-ignored',
  h(async () => {
    await importer.clearIgnored();
    return importer.status();
  }),
);

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Rota não encontrada.' });
});

// ---------------- interface web ----------------

if (fs.existsSync(path.join(config.webDist, 'index.html'))) {
  app.use(express.static(config.webDist, { index: false, maxAge: '1h' }));
  app.get('*', (_req, res) => res.sendFile(path.join(config.webDist, 'index.html')));
} else {
  app.get('/', (_req, res) =>
    res
      .type('text')
      .send('Interface não compilada. Rode "npm run build" (produção) ou "npm run dev" e abra a porta do Vite (5173).'),
  );
}

// erros
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  console.error(err);
  res.status(500).json({ error: (err as Error)?.message ?? 'Erro interno.' });
});

// ---------------- WebSocket (tempo real em todos os dispositivos) ----------------

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });
const sockets = new Map<WebSocket, string>();

function closeSockets(sessionId: string) {
  for (const [ws, sid] of sockets) if (sid === sessionId) ws.close(4401, 'revogado');
}

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const session = auth.sessionFor(req);
  if (url.pathname !== '/ws' || !session) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    sockets.set(ws, session.id);
    let alive = true;
    ws.on('pong', () => (alive = true));
    const ping = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, 30_000);
    const send = (m: ClientMessage) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(m));
    send({ type: 'hosts', hosts: [localHost()] });
    const off = bus.on((event) => send({ type: 'host.event', hostId: 'local', event }));
    ws.on('close', () => {
      clearInterval(ping);
      off();
      sockets.delete(ws);
    });
  });
});

server.on('error', (e: NodeJS.ErrnoException) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`\n  A porta ${config.port} já está em uso: o AllMyAgents provavelmente já está rodando em outra janela.`);
    console.error(`  Abra http://localhost:${config.port} ou feche a outra janela. Para usar outra porta, defina PORT.\n`);
    process.exit(3); // o iniciar.cmd entende 3 como "não reiniciar"
  }
  logCrash('server', e);
});

// Só um AllMyAgents por pasta de dados (ex.: iniciar.cmd e o app desktop ao mesmo tempo).
const lockFile = path.join(config.dataDir, 'server.lock');
async function otherInstanceRunning(): Promise<string | null> {
  try {
    const [pid, port] = fs.readFileSync(lockFile, 'utf8').trim().split(':').map(Number);
    if (!pid || pid === process.pid) return null;
    process.kill(pid, 0); // lança se o processo não existe
    const alive = await new Promise<boolean>((resolve) => {
      const s = net.connect(port, '127.0.0.1', () => {
        s.destroy();
        resolve(true);
      });
      s.on('error', () => resolve(false));
      s.setTimeout(1500, () => {
        s.destroy();
        resolve(false);
      });
    });
    return alive ? `${pid} na porta ${port}` : null;
  } catch {
    return null;
  }
}

async function start() {
  const other = await otherInstanceRunning();
  if (other) {
    console.error(`\n  O AllMyAgents já está rodando neste computador (processo ${other}).`);
    console.error('  Feche a outra janela/app antes de abrir de novo.\n');
    process.exit(3);
  }
  fs.writeFileSync(lockFile, `${process.pid}:${config.port}`);
  process.on('exit', () => {
    try {
      if (fs.readFileSync(lockFile, 'utf8').startsWith(`${process.pid}:`)) fs.rmSync(lockFile);
    } catch {
      /* já removido */
    }
  });

  server.listen(config.port, config.host, () => {
    console.log(`\n  AllMyAgents rodando em http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}`);
    if (config.host === '0.0.0.0') {
      for (const list of Object.values(os.networkInterfaces())) {
        for (const n of list ?? []) {
          if (n.family === 'IPv4' && !n.internal) console.log(`  Na rede:  http://${n.address}:${config.port}`);
        }
      }
    }
    console.log(`  Dados em ${config.dataDir}`);
    if (auth.needsSetup) console.log('  Primeiro acesso: abra o endereço acima e crie sua senha.\n');
    importer.start();
    relay.start();
    selfUpdater.start(() => runner.busy);
    if (importer.enabled) console.log(`  Importando sessões de ${importer.claudeHome} e ${importer.codexHome}`);
    void getCatalogs().then((c) =>
      c.forEach((x) => console.log(`  ${x.label}: ${x.available ? x.version : `não encontrado (${x.bin})`}`)),
    );
  });
}

void start();

function shutdown() {
  importer.stop();
  relay.stop();
  runner.stopAll();
  setTimeout(() => process.exit(0), 1500).unref();
  server.close(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
