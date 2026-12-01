/**
 * Servidor na nuvem do AllMyAgents (Cloudflare Worker + Durable Object).
 *
 * - Serve a interface web e cuida do login (senha + sessões por dispositivo).
 * - Os computadores (app desktop / servidor local) se conectam a ele por WebSocket,
 *   sem precisar abrir portas.
 * - Os pedidos da interface para /api/h/<computador>/... são repassados ao computador
 *   certo pelo WebSocket, e os eventos dos computadores são transmitidos aos navegadores.
 *
 * Tudo vive num único Durable Object ("hub"): é uma instalação pessoal, de um dono só.
 */
import { DurableObject } from 'cloudflare:workers';
import type { ClientMessage, DeviceSession, Host, ServerEvent } from '../../shared/types.ts';

export interface Env {
  HUB: DurableObjectNamespace<Hub>;
  ASSETS: Fetcher;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/') || url.pathname === '/ws' || url.pathname.startsWith('/host/')) {
      return env.HUB.get(env.HUB.idFromName('hub')).fetch(req);
    }
    return env.ASSETS.fetch(req);
  },
} satisfies ExportedHandler<Env>;

// ---------------- utilidades ----------------

const COOKIE = 'ama_session';
const SESSION_TTL = 1000 * 60 * 60 * 24 * 30;
const PBKDF2_ITERATIONS = 100_000;
const RPC_TIMEOUT = 11 * 60_000;
/** limite de mensagem do WebSocket na Cloudflare é 1 MiB; acima disso, a interface rebusca por HTTP */
const MAX_WS_MESSAGE = 900_000;

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data ?? { ok: true }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
const err = (status: number, error: string) => json({ error }, status);

const enc = new TextEncoder();
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const randomToken = (bytes = 32) => {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const sha256 = async (s: string) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));

async function pbkdf2(password: string, salt: string, iterations: number) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations }, key, 256);
  return hex(bits);
}

function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

function parseCookies(header: string | null) {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function deviceName(ua: string | null) {
  ua ??= '';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Dispositivo';
  const app = /Electron\//.test(ua) ? 'App' : /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Navegador';
  return `${app} · ${os}`;
}

// ---------------- dados guardados ----------------

interface StoredSession {
  id: string;
  tokenHash: string;
  name: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
}

interface StoredHost {
  id: string;
  name: string;
  platform?: string;
  version?: string;
  machineId?: string;
  tokenHash: string;
  createdAt: number;
  lastSeenAt: number;
}

interface Pending {
  resolve: (r: { status: number; body: string }) => void;
  hostId: string;
  timer: ReturnType<typeof setTimeout>;
}

type Attachment = { kind: 'host'; hostId: string } | { kind: 'client'; sessionId: string };

// ---------------- o hub ----------------

export class Hub extends DurableObject<Env> {
  private pending = new Map<string, Pending>();
  private frames = new Map<string, string[]>();
  private attempts = new Map<string, { count: number; until: number }>();

  // ----- armazenamento -----
  private async getPassword() {
    return this.ctx.storage.get<{ salt: string; hash: string; iterations: number }>('password');
  }
  private async sessions() {
    return (await this.ctx.storage.get<StoredSession[]>('sessions')) ?? [];
  }
  private async saveSessions(list: StoredSession[]) {
    await this.ctx.storage.put('sessions', list);
  }
  private async hosts() {
    return (await this.ctx.storage.get<StoredHost[]>('hosts')) ?? [];
  }
  private async saveHosts(list: StoredHost[]) {
    await this.ctx.storage.put('hosts', list);
  }

  private async checkPassword(password: string) {
    const p = await this.getPassword();
    if (!p) return false;
    return timingSafeEqual(await pbkdf2(password, p.salt, p.iterations), p.hash);
  }

  private async setPassword(password: string) {
    if (password.length < 8) throw new Error('A senha precisa ter pelo menos 8 caracteres.');
    const salt = randomToken(16);
    await this.ctx.storage.put('password', { salt, iterations: PBKDF2_ITERATIONS, hash: await pbkdf2(password, salt, PBKDF2_ITERATIONS) });
  }

  private guard(ip: string) {
    const a = this.attempts.get(ip);
    return !(a && a.count >= 5 && a.until > Date.now());
  }
  private fail(ip: string) {
    const a = this.attempts.get(ip);
    this.attempts.set(ip, { count: a && a.until > Date.now() ? a.count + 1 : 1, until: Date.now() + 60_000 });
  }

  private async newSession(req: Request) {
    const token = randomToken();
    const now = Date.now();
    const list = (await this.sessions()).filter((s) => s.expiresAt > now);
    list.push({ id: 'dev_' + randomToken(9), tokenHash: await sha256(token), name: deviceName(req.headers.get('user-agent')), createdAt: now, lastSeenAt: now, expiresAt: now + SESSION_TTL });
    await this.saveSessions(list);
    return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_TTL / 1000}`;
  }

  private async sessionFor(req: Request) {
    const token = parseCookies(req.headers.get('cookie'))[COOKIE];
    if (!token) return undefined;
    const hash = await sha256(token);
    const list = await this.sessions();
    const s = list.find((x) => x.tokenHash === hash);
    if (!s || s.expiresAt < Date.now()) return undefined;
    if (Date.now() - s.lastSeenAt > 60_000) {
      s.lastSeenAt = Date.now();
      await this.saveSessions(list);
    }
    return s;
  }

  // ----- computadores conectados -----
  private hostSocket(hostId: string) {
    return this.ctx.getWebSockets(`host:${hostId}`).find((w) => w.readyState === WebSocket.OPEN);
  }

  private async hostViews(): Promise<Host[]> {
    return (await this.hosts())
      .map((h) => ({
        id: h.id,
        name: h.name,
        platform: h.platform,
        version: h.version,
        lastSeenAt: h.lastSeenAt,
        online: !!this.hostSocket(h.id),
      }))
      .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
  }

  private sendToClients(msg: ClientMessage) {
    const text = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets('client')) {
      try {
        ws.send(text);
      } catch {
        /* conexão fechando */
      }
    }
  }

  private async broadcastHosts() {
    this.sendToClients({ type: 'hosts', hosts: await this.hostViews() });
  }

  // ----- HTTP -----
  async fetch(req: Request): Promise<Response> {
    try {
      return await this.route(req);
    } catch (e) {
      return err(400, (e as Error).message);
    }
  }

  private async route(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const p = url.pathname;
    const ip = req.headers.get('cf-connecting-ip') ?? '?';
    const body = async () => (req.headers.get('content-type')?.includes('json') ? ((await req.json()) as any) : {});

    // conexão de um computador
    if (p === '/host/ws') {
      if (req.headers.get('upgrade') !== 'websocket') return err(426, 'WebSocket esperado.');
      const auth = req.headers.get('authorization')?.replace(/^Bearer /, '') ?? url.searchParams.get('token') ?? '';
      const hash = await sha256(auth);
      const host = (await this.hosts()).find((h) => h.tokenHash === hash);
      if (!host) return err(401, 'Computador não autorizado. Conecte-o de novo.');
      for (const old of this.ctx.getWebSockets(`host:${host.id}`)) old.close(4000, 'substituído');
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1], ['host', `host:${host.id}`]);
      pair[1].serializeAttachment({ kind: 'host', hostId: host.id } satisfies Attachment);
      await this.touchHost(host.id, {});
      await this.broadcastHosts();
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    // ---- autenticação (mesmas rotas do servidor local) ----
    if (p === '/api/auth/state') {
      return json({ needsSetup: !(await this.getPassword()), authenticated: !!(await this.sessionFor(req)), cloud: true });
    }
    if (p === '/api/auth/setup' && req.method === 'POST') {
      if (await this.getPassword()) return err(400, 'A senha já foi definida.');
      await this.setPassword(String((await body()).password ?? ''));
      return json({ ok: true }, 200, { 'set-cookie': await this.newSession(req) });
    }
    if (p === '/api/auth/login' && req.method === 'POST') {
      if (!this.guard(ip)) return err(429, 'Muitas tentativas. Aguarde um minuto.');
      if (!(await this.checkPassword(String((await body()).password ?? '')))) {
        this.fail(ip);
        return err(401, 'Senha incorreta.');
      }
      return json({ ok: true }, 200, { 'set-cookie': await this.newSession(req) });
    }
    if (p === '/api/auth/logout' && req.method === 'POST') {
      const s = await this.sessionFor(req);
      if (s) await this.revoke(s.id);
      return json({ ok: true }, 200, { 'set-cookie': `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0` });
    }

    // registro de um computador: o app desktop envia a senha uma vez e recebe um token próprio
    if (p === '/api/hosts/register' && req.method === 'POST') {
      if (!this.guard(ip)) return err(429, 'Muitas tentativas. Aguarde um minuto.');
      const b = await body();
      if (!(await this.getPassword())) return err(400, 'Abra o endereço da nuvem no navegador e crie a senha primeiro.');
      if (!(await this.checkPassword(String(b.password ?? '')))) {
        this.fail(ip);
        return err(401, 'Senha incorreta.');
      }
      const token = randomToken();
      const list = await this.hosts();
      const now = Date.now();
      const machineId = typeof b.machineId === 'string' ? b.machineId.slice(0, 200) : undefined;
      let host = machineId ? list.find((h) => h.machineId === machineId) : undefined;
      if (host) {
        host.tokenHash = await sha256(token);
        host.name = String(b.name || host.name).slice(0, 80);
      } else {
        host = { id: 'h_' + randomToken(9), name: String(b.name || 'Computador').slice(0, 80), platform: b.platform, machineId, tokenHash: await sha256(token), createdAt: now, lastSeenAt: now };
        list.push(host);
      }
      await this.saveHosts(list);
      for (const old of this.ctx.getWebSockets(`host:${host.id}`)) old.close(4000, 'novo token');
      return json({ hostId: host.id, token });
    }

    // ---- daqui para baixo: só com login ----
    const session = await this.sessionFor(req);

    if (p === '/ws') {
      if (!session) return err(401, 'Não autenticado.');
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1], ['client', `sess:${session.id}`]);
      pair[1].serializeAttachment({ kind: 'client', sessionId: session.id } satisfies Attachment);
      pair[1].send(JSON.stringify({ type: 'hosts', hosts: await this.hostViews() } satisfies ClientMessage));
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    if (!session) return err(401, 'Não autenticado.');

    if (p === '/api/auth/devices' && req.method === 'GET') {
      const now = Date.now();
      const list: DeviceSession[] = (await this.sessions())
        .filter((s) => s.expiresAt > now)
        .map((s) => ({ id: s.id, name: s.name, createdAt: s.createdAt, lastSeenAt: s.lastSeenAt, current: s.id === session.id }))
        .sort((a, b) => b.lastSeenAt - a.lastSeenAt);
      return json(list);
    }
    if (p === '/api/auth/devices/revoke-others' && req.method === 'POST') {
      for (const s of await this.sessions()) if (s.id !== session.id) await this.revoke(s.id);
      return json({ ok: true });
    }
    const dev = p.match(/^\/api\/auth\/devices\/([^/]+)$/);
    if (dev && req.method === 'DELETE') {
      await this.revoke(dev[1]);
      return json({ ok: true });
    }
    if (p === '/api/auth/password' && req.method === 'POST') {
      const b = await body();
      if (!(await this.checkPassword(String(b.current ?? '')))) return err(400, 'Senha atual incorreta.');
      await this.setPassword(String(b.next ?? ''));
      return json({ ok: true });
    }

    if (p === '/api/hosts' && req.method === 'GET') return json(await this.hostViews());
    const hostDel = p.match(/^\/api\/hosts\/([^/]+)$/);
    if (hostDel && req.method === 'DELETE') {
      await this.saveHosts((await this.hosts()).filter((h) => h.id !== hostDel[1]));
      for (const ws of this.ctx.getWebSockets(`host:${hostDel[1]}`)) ws.close(4401, 'removido');
      await this.broadcastHosts();
      return json({ ok: true });
    }
    const hostPatch = p.match(/^\/api\/hosts\/([^/]+)$/);
    if (hostPatch && req.method === 'PATCH') {
      const b = await body();
      const list = await this.hosts();
      const h = list.find((x) => x.id === hostPatch[1]);
      if (!h) return err(404, 'Computador não encontrado.');
      if (typeof b.name === 'string' && b.name.trim()) h.name = b.name.trim().slice(0, 80);
      await this.saveHosts(list);
      await this.broadcastHosts();
      return json({ ok: true });
    }

    // repasse para um computador: /api/h/<id>/<resto> → /api/<resto> no computador
    const fwd = p.match(/^\/api\/h\/([^/]+)(\/.*)?$/);
    if (fwd) {
      const ws = this.hostSocket(fwd[1]);
      if (!ws) return err(503, 'Este computador está desligado ou sem internet.');
      const text = req.method === 'GET' || req.method === 'HEAD' ? undefined : await req.text();
      const id = crypto.randomUUID();
      const result = await new Promise<{ status: number; body: string }>((resolve) => {
        const timer = setTimeout(() => {
          this.pending.delete(id);
          resolve({ status: 504, body: JSON.stringify({ error: 'O computador demorou demais para responder.' }) });
        }, RPC_TIMEOUT);
        this.pending.set(id, { resolve, hostId: fwd[1], timer });
        ws.send(JSON.stringify({ type: 'req', id, method: req.method, path: '/api' + (fwd[2] ?? '') + url.search, body: text }));
      });
      return new Response(result.body, { status: result.status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
    }

    return err(404, 'Rota não encontrada.');
  }

  private async revoke(sessionId: string) {
    await this.saveSessions((await this.sessions()).filter((s) => s.id !== sessionId));
    for (const ws of this.ctx.getWebSockets(`sess:${sessionId}`)) ws.close(4401, 'revogado');
  }

  private async touchHost(hostId: string, info: { name?: string; platform?: string; version?: string }) {
    const list = await this.hosts();
    const h = list.find((x) => x.id === hostId);
    if (!h) return;
    h.lastSeenAt = Date.now();
    if (info.platform) h.platform = String(info.platform).slice(0, 20);
    if (info.version) h.version = String(info.version).slice(0, 40);
    if (info.name && h.name === 'Computador') h.name = String(info.name).slice(0, 80);
    await this.saveHosts(list);
  }

  // ----- WebSocket (com hibernação) -----
  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    const att = ws.deserializeAttachment() as Attachment | null;
    if (!att || att.kind !== 'host') return; // navegadores só escutam
    let msg: any;
    try {
      msg = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw));
    } catch {
      return;
    }
    // mensagens grandes chegam em pedaços
    if (msg.type === 'frame') {
      const parts = this.frames.get(msg.fid) ?? new Array(msg.n).fill(undefined);
      parts[msg.i] = msg.d;
      this.frames.set(msg.fid, parts);
      if (parts.every((x: unknown) => typeof x === 'string')) {
        this.frames.delete(msg.fid);
        await this.webSocketMessage(ws, parts.join(''));
      }
      return;
    }
    if (msg.type === 'res') {
      const pend = this.pending.get(msg.id);
      if (pend) {
        clearTimeout(pend.timer);
        this.pending.delete(msg.id);
        pend.resolve({ status: msg.status ?? 200, body: typeof msg.body === 'string' ? msg.body : JSON.stringify(msg.body ?? null) });
      }
    } else if (msg.type === 'event') {
      const event = msg.event as ServerEvent;
      let out: ClientMessage = { type: 'host.event', hostId: att.hostId, event };
      if (JSON.stringify(out).length > MAX_WS_MESSAGE && event.type === 'items.replace') {
        out = { type: 'host.event', hostId: att.hostId, event: { type: 'items.stale', threadId: event.threadId } };
      }
      this.sendToClients(out);
    } else if (msg.type === 'hello') {
      await this.touchHost(att.hostId, msg);
      await this.broadcastHosts();
    } else if (msg.type === 'ping') {
      ws.send(JSON.stringify({ type: 'pong' }));
    }
  }

  async webSocketClose(ws: WebSocket) {
    const att = ws.deserializeAttachment() as Attachment | null;
    if (att?.kind === 'host') {
      for (const [id, pend] of this.pending) {
        if (pend.hostId === att.hostId) {
          clearTimeout(pend.timer);
          this.pending.delete(id);
          pend.resolve({ status: 503, body: JSON.stringify({ error: 'O computador desconectou.' }) });
        }
      }
      await this.touchHost(att.hostId, {});
      await this.broadcastHosts();
    }
  }

  async webSocketError(ws: WebSocket) {
    await this.webSocketClose(ws);
  }
}
