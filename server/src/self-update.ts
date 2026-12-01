/**
 * Atualização feita pelo próprio servidor quando ele roda dentro do app desktop.
 *
 * Procura uma versão nova a cada 10 minutos (e quando a pessoa pede), baixa o pacote do app,
 * confere o sha256 e o guarda onde o app desktop procura (<dados do app>/payloads). Quando
 * nenhum agente está trabalhando, o servidor encerra: o app desktop o inicia de novo já com o
 * pacote novo (e volta para o anterior se o novo não iniciar).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { APP_VERSION, config } from './config.ts';
import type { Bus } from './util.ts';
import type { AppStatus } from '../../shared/types.ts';

const UPDATE_URL =
  process.env.ALLMYAGENTS_UPDATE_URL || 'https://github.com/ocadubarral/allmyagents/releases/latest/download/latest.json';
/** versões da "casca" do app que este pacote conhece; pacotes que exigem casca mais nova ficam para o app */
const KNOWN_SHELL = 3;
const CHECK_EVERY_MS = 10 * 60_000;

function cmpVersion(a: string, b: string) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

/** Pasta onde o app desktop guarda os pacotes baixados. */
function payloadRoot() {
  const web = config.webDist;
  // rodando de um pacote baixado: <raiz>/<versão>/web
  if (path.basename(path.dirname(path.dirname(web))) === 'payloads') return path.dirname(path.dirname(web));
  const home = os.homedir();
  const userData =
    process.platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support', 'AllMyAgents')
      : process.platform === 'win32'
        ? path.join(process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'AllMyAgents')
        : path.join(process.env.XDG_CONFIG_HOME ?? path.join(home, '.config'), 'AllMyAgents');
  return path.join(userData, 'payloads');
}

export class SelfUpdater {
  /** só dentro do app desktop (lá existe quem reinicie o servidor) */
  readonly enabled = !!config.desktopToken && APP_VERSION !== 'dev' && process.env.ALLMYAGENTS_SELF_UPDATE !== '0';
  private st: AppStatus = { version: APP_VERSION, state: 'idle', canUpdate: false };
  private busyCheck: () => boolean = () => false;
  private timer?: NodeJS.Timeout;
  private running: Promise<AppStatus> | null = null;

  constructor(private bus: Bus) {
    this.st.canUpdate = this.enabled;
  }

  status() {
    return this.st;
  }

  private set(patch: Partial<AppStatus>) {
    this.st = { ...this.st, ...patch };
    this.bus.emit({ type: 'app.status', status: this.st });
  }

  start(isBusy: () => boolean) {
    this.busyCheck = isBusy;
    if (!this.enabled) return;
    setTimeout(() => void this.check(), 30_000).unref();
    this.timer = setInterval(() => void this.check(), CHECK_EVERY_MS);
    this.timer.unref();
  }

  check(): Promise<AppStatus> {
    if (!this.enabled) return Promise.resolve(this.st);
    this.running ??= this.doCheck().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async doCheck(): Promise<AppStatus> {
    try {
      this.set({ state: 'checking', error: undefined, checkedAt: Date.now() });
      const res = await fetch(UPDATE_URL, { cache: 'no-store' });
      if (!res.ok) throw new Error(`não consegui consultar atualizações (${res.status})`);
      const latest = (await res.json()) as {
        version: string;
        shellVersion?: number;
        payload?: { url: string; sha256: string };
      };
      this.set({ latest: latest.version });
      if (cmpVersion(latest.version, APP_VERSION) <= 0) {
        this.set({ state: 'idle' });
        return this.st;
      }
      if ((latest.shellVersion ?? 1) > KNOWN_SHELL || !latest.payload) {
        // precisa do app completo: o próprio app desktop cuida disso
        this.set({ state: 'needs-app', error: undefined });
        return this.st;
      }
      const root = payloadRoot();
      const stateFile = path.join(root, 'state.json');
      let st: { current?: { version: string; dir: string } | null; previous?: unknown; bad?: string[] } = {};
      try {
        st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      } catch {
        /* primeira vez */
      }
      if ((st.bad ?? []).includes(latest.version)) {
        this.set({ state: 'idle', error: `a versão ${latest.version} não iniciou neste computador; aguardando a próxima` });
        return this.st;
      }

      this.set({ state: 'downloading' });
      const dl = await fetch(latest.payload.url, { cache: 'no-store' });
      if (!dl.ok) throw new Error(`download falhou (${dl.status})`);
      const buf = Buffer.from(await dl.arrayBuffer());
      if (crypto.createHash('sha256').update(buf).digest('hex') !== latest.payload.sha256) throw new Error('arquivo baixado não confere');
      const pkg = JSON.parse(zlib.gunzipSync(buf).toString('utf8')) as { version: string; files: Record<string, string> };
      if (pkg.version !== latest.version) throw new Error('pacote com versão inesperada');

      const dir = path.join(root, latest.version);
      const tmp = `${dir}.tmp`;
      fs.rmSync(tmp, { recursive: true, force: true });
      for (const [rel, b64] of Object.entries(pkg.files)) {
        const dest = path.resolve(tmp, rel);
        if (!dest.startsWith(path.resolve(tmp) + path.sep)) throw new Error(`caminho inválido no pacote: ${rel}`);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, Buffer.from(b64, 'base64'));
      }
      fs.rmSync(dir, { recursive: true, force: true });
      fs.renameSync(tmp, dir);

      // espera os agentes terminarem
      if (this.busyCheck()) this.set({ state: 'waiting' });
      while (this.busyCheck()) await new Promise((r) => setTimeout(r, 15_000));

      fs.writeFileSync(stateFile, JSON.stringify({ ...st, previous: st.current ?? null, current: { version: latest.version, dir } }, null, 2));
      this.set({ state: 'restarting' });
      console.log(`  Atualizando para ${latest.version}: reiniciando o servidor…`);
      // o app desktop reinicia o servidor com o pacote novo (ele trata como "quebrada" uma
      // versão que encerra nos primeiros 20 s, então só encerramos depois disso)
      const wait = Math.max(800, 25_000 - process.uptime() * 1000);
      setTimeout(() => process.exit(0), wait);
      return this.st;
    } catch (e) {
      this.set({ state: 'error', error: (e as Error).message });
      return this.st;
    }
  }
}
