/**
 * Conexão deste computador com o servidor na nuvem (relay/).
 *
 * O computador abre um WebSocket de saída para a nuvem (sem abrir portas). Pela conexão chegam
 * os pedidos da interface ({type:'req'}), que são executados na API local, e saem as respostas e
 * todos os eventos em tempo real (conversas, contas, projetos).
 */
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { HttpError } from './auth.ts';
import { readJson, writeJsonAtomic } from './store.ts';
import type { Bus } from './util.ts';
import type { RelayStatus } from '../../shared/types.ts';

const FRAME = 700_000; // a Cloudflare aceita mensagens de até 1 MiB
const VERSION = '0.2.0';

interface RelayConfig {
  url: string;
  hostId: string;
  token: string;
  name: string;
}

export function normalizeRelayUrl(input: string) {
  let u = input.trim().replace(/\/+$/, '');
  if (!u) throw new HttpError(400, 'Informe o endereço do servidor na nuvem.');
  if (!/^https?:\/\//.test(u)) u = 'https://' + u;
  try {
    return new URL(u).origin;
  } catch {
    throw new HttpError(400, 'Endereço inválido.');
  }
}

export class RelayClient {
  private file: string;
  private cfg: RelayConfig | null;
  private ws?: WebSocket;
  private retry = 0;
  private timer?: NodeJS.Timeout;
  private ping?: NodeJS.Timeout;
  private connected = false;
  private error?: string;
  private stopped = false;

  constructor(
    dataDir: string,
    bus: Bus,
    private localPort: number,
    private internalSecret: string,
  ) {
    this.file = path.join(dataDir, 'relay.json');
    this.cfg = readJson<RelayConfig | null>(this.file, null);
    bus.on((event) => this.send({ type: 'event', event }));
  }

  get defaultName() {
    const platform = process.platform === 'darwin' ? 'Mac' : process.platform === 'win32' ? 'Windows' : 'Linux';
    return `${os.hostname().replace(/\.local$/, '')} (${platform})`;
  }

  /** Identifica a máquina: reinstalar o app reaproveita o mesmo "computador" na nuvem. */
  private get machineId() {
    return crypto.createHash('sha256').update(`${os.hostname()}|${os.userInfo().username}|${os.homedir()}`).digest('hex');
  }

  status(): RelayStatus {
    return {
      configured: !!this.cfg,
      connected: this.connected,
      url: this.cfg?.url,
      hostId: this.cfg?.hostId,
      name: this.cfg?.name,
      error: this.error,
    };
  }

  get name() {
    return this.cfg?.name ?? this.defaultName;
  }

  start() {
    if (this.cfg) this.open();
  }

  /** Registra este computador na nuvem com a senha da plataforma (só na primeira vez). */
  async register(urlInput: string, password: string, name?: string) {
    const url = normalizeRelayUrl(urlInput);
    let res: Response;
    try {
      res = await fetch(`${url}/api/hosts/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          password,
          name: name?.trim() || this.defaultName,
          platform: process.platform,
          machineId: this.machineId,
        }),
      });
    } catch (e) {
      throw new HttpError(400, `Não consegui falar com ${url}: ${(e as Error).message}`);
    }
    const data = (await res.json().catch(() => ({}))) as { hostId?: string; token?: string; error?: string };
    if (!res.ok || !data.token || !data.hostId) throw new HttpError(400, data.error ?? `A nuvem respondeu ${res.status}.`);
    this.cfg = { url, hostId: data.hostId, token: data.token, name: name?.trim() || this.defaultName };
    writeJsonAtomic(this.file, this.cfg);
    this.error = undefined;
    this.close();
    this.stopped = false;
    this.open();
    return this.status();
  }

  disconnect() {
    this.cfg = null;
    writeJsonAtomic(this.file, null);
    this.close();
    this.error = undefined;
    return this.status();
  }

  stop() {
    this.stopped = true;
    this.close();
  }

  private close() {
    clearTimeout(this.timer);
    clearInterval(this.ping);
    const ws = this.ws;
    this.ws = undefined;
    this.connected = false;
    ws?.removeAllListeners();
    ws?.on('error', () => {});
    ws?.close();
  }

  private open() {
    if (!this.cfg || this.stopped) return;
    const wsUrl = this.cfg.url.replace(/^http/, 'ws') + '/host/ws';
    const ws = new WebSocket(wsUrl, { headers: { Authorization: `Bearer ${this.cfg.token}` } });
    this.ws = ws;

    ws.on('open', () => {
      this.retry = 0;
      this.connected = true;
      this.error = undefined;
      this.send({ type: 'hello', name: this.name, platform: process.platform, version: VERSION });
      this.ping = setInterval(() => this.send({ type: 'ping' }), 25_000);
      console.log(`  Conectado à nuvem: ${this.cfg?.url}`);
    });
    ws.on('message', (data) => {
      let msg: any;
      try {
        msg = JSON.parse(String(data));
      } catch {
        return;
      }
      if (msg.type === 'req') void this.handle(msg);
    });
    ws.on('unexpected-response', (_req, res) => {
      if (res.statusCode === 401) {
        this.error = 'A nuvem não reconhece mais este computador. Conecte de novo com a sua senha.';
        this.stopped = true;
      } else {
        this.error = `A nuvem respondeu ${res.statusCode}.`;
      }
    });
    ws.on('error', (e) => {
      this.error ??= `Sem conexão com a nuvem (${e.message}).`;
    });
    ws.on('close', (code) => {
      clearInterval(this.ping);
      this.connected = false;
      if (this.ws !== ws) return;
      if (code === 4401) {
        this.error = 'Este computador foi removido da nuvem.';
        return;
      }
      if (this.stopped) return;
      const delay = Math.min(30_000, 1000 * 2 ** this.retry++);
      this.timer = setTimeout(() => this.open(), delay);
    });
  }

  /** Executa na API local um pedido que chegou da nuvem. */
  private async handle(msg: { id: string; method: string; path: string; body?: string }) {
    let status = 500;
    let body = '';
    try {
      const res = await fetch(`http://127.0.0.1:${this.localPort}${msg.path}`, {
        method: msg.method,
        headers: { 'content-type': 'application/json', 'x-ama-internal': this.internalSecret },
        body: msg.method === 'GET' || msg.method === 'HEAD' ? undefined : msg.body,
      });
      status = res.status;
      body = await res.text();
    } catch (e) {
      body = JSON.stringify({ error: `Erro no computador: ${(e as Error).message}` });
    }
    this.send({ type: 'res', id: msg.id, status, body });
  }

  private send(obj: unknown) {
    const ws = this.ws;
    if (!ws || !this.connected || ws.readyState !== WebSocket.OPEN) return;
    const text = JSON.stringify(obj);
    if (text.length <= FRAME) {
      ws.send(text);
      return;
    }
    const fid = crypto.randomUUID();
    const n = Math.ceil(text.length / FRAME);
    for (let i = 0; i < n; i++) ws.send(JSON.stringify({ type: 'frame', fid, i, n, d: text.slice(i * FRAME, (i + 1) * FRAME) }));
  }
}
