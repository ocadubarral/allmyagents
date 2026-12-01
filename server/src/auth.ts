import crypto from 'node:crypto';
import path from 'node:path';
import type { IncomingMessage } from 'node:http';
import type { NextFunction, Request, Response } from 'express';
import { config } from './config.ts';
import { newId, readJson, writeJsonAtomic } from './store.ts';
import type { DeviceSession } from '../../shared/types.ts';

const COOKIE = 'ama_session';

interface StoredSession {
  id: string;
  tokenHash: string;
  name: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  /** sessão aberta pelo app desktop (uma por computador) */
  desktop?: boolean;
}

interface AuthFile {
  password?: { salt: string; hash: string };
  sessions: StoredSession[];
}

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

function hashPassword(password: string, salt: string) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function parseCookies(header: string | undefined) {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/** Nome amigável do dispositivo a partir do User-Agent. */
function deviceName(ua: string | undefined) {
  ua ??= '';
  const os = /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua)
      ? 'iPad'
      : /Android/.test(ua)
        ? 'Android'
        : /Mac OS X/.test(ua)
          ? 'Mac'
          : /Windows/.test(ua)
            ? 'Windows'
            : /Linux/.test(ua)
              ? 'Linux'
              : 'Dispositivo';
  const browser = /Electron\//.test(ua)
    ? 'App AllMyAgents'
    : /Edg\//.test(ua)
    ? 'Edge'
    : /Chrome\//.test(ua)
      ? 'Chrome'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Navegador';
  return `${browser} · ${os}`;
}

export class Auth {
  private file: string;
  private data: AuthFile;
  private attempts = new Map<string, { count: number; until: number }>();

  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'auth.json');
    this.data = readJson<AuthFile>(this.file, { sessions: [] });
    this.data.sessions ??= [];
  }

  private save() {
    writeJsonAtomic(this.file, this.data);
  }

  get needsSetup() {
    return !this.data.password;
  }

  setPassword(password: string) {
    if (password.length < 8) throw new HttpError(400, 'A senha precisa ter pelo menos 8 caracteres.');
    const salt = crypto.randomBytes(16).toString('hex');
    this.data.password = { salt, hash: hashPassword(password, salt) };
    this.save();
  }

  checkPassword(password: string) {
    const p = this.data.password;
    if (!p) return false;
    const a = Buffer.from(hashPassword(password, p.salt), 'hex');
    const b = Buffer.from(p.hash, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  /** Limita tentativas de login por IP (5 erros => espera 1 minuto). */
  guardAttempt(ip: string) {
    const a = this.attempts.get(ip);
    if (a && a.count >= 5 && a.until > Date.now()) {
      throw new HttpError(429, 'Muitas tentativas. Aguarde um minuto.');
    }
  }
  recordFailure(ip: string) {
    const a = this.attempts.get(ip);
    const count = a && a.until > Date.now() ? a.count + 1 : 1;
    this.attempts.set(ip, { count, until: Date.now() + 60_000 });
  }

  createSession(req: Request, res: Response, opts: { desktop?: boolean } = {}) {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    // o app desktop abre uma sessão nova a cada abertura. Como o servidor dele só aceita conexões
    // deste computador (127.0.0.1), as sessões anteriores são todas de aberturas antigas do app.
    if (opts.desktop) this.data.sessions = this.data.sessions.filter((s) => !s.desktop && !config.loopbackOnly);
    this.data.sessions.push({
      desktop: opts.desktop,
      id: newId('dev_'),
      tokenHash: sha256(token),
      name: deviceName(req.headers['user-agent']),
      createdAt: now,
      lastSeenAt: now,
      expiresAt: now + config.sessionTtlMs,
    });
    this.save();
    const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
    res.setHeader(
      'Set-Cookie',
      `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(config.sessionTtlMs / 1000)}${secure ? '; Secure' : ''}`,
    );
  }

  /** Retorna a sessão válida associada à requisição (HTTP ou WebSocket). */
  sessionFor(req: IncomingMessage): StoredSession | undefined {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (!token) return undefined;
    const hash = sha256(token);
    const s = this.data.sessions.find((x) => x.tokenHash === hash);
    if (!s || s.expiresAt < Date.now()) return undefined;
    // atualiza "visto por último" no máximo a cada minuto
    if (Date.now() - s.lastSeenAt > 60_000) {
      s.lastSeenAt = Date.now();
      this.save();
    }
    return s;
  }

  destroySession(req: Request, res: Response) {
    const s = this.sessionFor(req);
    if (s) this.revoke(s.id);
    res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  }

  revoke(id: string) {
    this.data.sessions = this.data.sessions.filter((s) => s.id !== id);
    this.save();
  }

  revokeOthers(keepId: string) {
    this.data.sessions = this.data.sessions.filter((s) => s.id === keepId);
    this.save();
  }

  devices(currentId?: string): DeviceSession[] {
    const now = Date.now();
    this.data.sessions = this.data.sessions.filter((s) => s.expiresAt > now);
    return this.data.sessions
      .map((s) => ({
        id: s.id,
        name: s.name,
        createdAt: s.createdAt,
        lastSeenAt: s.lastSeenAt,
        current: s.id === currentId,
      }))
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  }

  middleware = (req: Request, res: Response, next: NextFunction) => {
    const s = this.sessionFor(req);
    if (!s) {
      res.status(401).json({ error: 'Não autenticado.' });
      return;
    }
    res.locals.session = s;
    next();
  };
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
