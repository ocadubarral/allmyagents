/**
 * Atualizações automáticas do app, sem reinstalar.
 *
 * 1. "Pacote do app" (servidor + interface, < 1 MB): baixado, conferido (sha256) e guardado em
 *    <dados do app>/payloads/<versão>. O servidor é reiniciado com ele quando nenhum agente está
 *    trabalhando. Se a versão nova não iniciar, o app volta sozinho para a anterior.
 * 2. "Casca" do app (Electron, main.cjs) — raro: baixa a versão completa e se reinstala sozinho
 *    (Windows: instalador silencioso; Mac: troca o .app e reabre).
 */
const { app, net } = require('electron');
const { spawn, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const UPDATE_URL =
  process.env.ALLMYAGENTS_UPDATE_URL || 'https://github.com/ocadubarral/allmyagents/releases/latest/download/latest.json';

/** compara "0.3.12" com "0.3.9" */
function cmpVersion(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

async function download(asset) {
  const res = await net.fetch(asset.url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`download falhou (${res.status}): ${asset.url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (asset.sha256 && sha256(buf) !== asset.sha256) throw new Error('arquivo baixado não confere (sha256)');
  return buf;
}

class Updater {
  /**
   * @param {object} o
   * @param {string} o.bundledDir  pacote que veio com o instalador
   * @param {number} o.shellVersion
   * @param {(msg: string) => void} o.log
   * @param {() => Promise<boolean>} o.isBusy  algum agente trabalhando?
   * @param {(dir: string) => Promise<void>} o.restartServer  reinicia o servidor com outro pacote
   * @param {() => void} o.quitForInstall  fecha o app para a reinstalação
   * @param {(info: object) => void} [o.onState]
   */
  constructor(o) {
    Object.assign(this, o);
    this.root = path.join(app.getPath('userData'), 'payloads');
    this.stateFile = path.join(this.root, 'state.json');
    this.bundledVersion = app.getVersion();
    this.busyChecks = 0;
    this.status = 'idle';
    fs.mkdirSync(this.root, { recursive: true });
  }

  readState() {
    try {
      return JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
    } catch {
      return { current: null, bad: [] };
    }
  }

  writeState(st) {
    fs.writeFileSync(this.stateFile, JSON.stringify(st, null, 2));
  }

  /** Pacote em uso: o baixado mais novo que funciona, ou o que veio com o instalador. */
  active() {
    const st = this.readState();
    if (
      st.current &&
      cmpVersion(st.current.version, this.bundledVersion) > 0 &&
      !(st.bad || []).includes(st.current.version) &&
      fs.existsSync(path.join(st.current.dir, 'server.cjs'))
    ) {
      return st.current;
    }
    return { version: this.bundledVersion, dir: this.bundledDir };
  }

  /** O pacote novo não iniciou: marca como ruim e volta ao anterior. */
  markBad(version) {
    const st = this.readState();
    st.bad = [...new Set([...(st.bad || []), version])];
    if (st.current && st.current.version === version) st.current = st.previous || null;
    this.writeState(st);
    this.log(`[update] versão ${version} não iniciou; voltando para ${this.active().version}`);
  }

  setState(status, extra = {}) {
    this.status = status;
    this.onState?.({ status, version: this.active().version, ...extra });
  }

  /** Verifica e aplica atualizações. Retorna uma mensagem para quem pediu manualmente. */
  async check() {
    if (this.checking) return 'Já estou verificando.';
    this.checking = true;
    try {
      this.setState('checking');
      const res = await net.fetch(UPDATE_URL, { cache: 'no-store' });
      if (!res.ok) throw new Error(`não consegui consultar atualizações (${res.status})`);
      const latest = await res.json();
      const current = this.active().version;

      if ((latest.shellVersion || 1) > this.shellVersion) {
        const key = `${process.platform}-${process.arch}`;
        const asset = latest.installers && latest.installers[key];
        if (asset) {
          await this.updateShell(latest.version, asset);
          return `Atualizando o app para ${latest.version}…`;
        }
      }
      if (cmpVersion(latest.version, current) > 0 && latest.payload && !(this.readState().bad || []).includes(latest.version)) {
        await this.updatePayload(latest.version, latest.payload);
        return `Atualizado para a versão ${latest.version}.`;
      }
      this.setState('idle');
      return `Você já está na versão mais recente (${current}).`;
    } catch (e) {
      this.log(`[update] ${e.message}`);
      this.setState('error', { error: e.message });
      return `Não consegui atualizar: ${e.message}`;
    } finally {
      this.checking = false;
    }
  }

  async waitIdle() {
    // espera os agentes terminarem (no máximo ~6 h; depois aplica mesmo assim)
    for (let i = 0; i < 720; i++) {
      if (!(await this.isBusy().catch(() => false))) return;
      if (i === 0) this.setState('waiting');
      await new Promise((r) => setTimeout(r, 30_000));
    }
  }

  async updatePayload(version, asset) {
    this.setState('downloading', { target: version });
    const pkg = JSON.parse(zlib.gunzipSync(await download(asset)).toString('utf8'));
    if (pkg.version !== version) throw new Error('pacote com versão inesperada');
    if ((pkg.shellVersion || 1) > this.shellVersion) throw new Error('este pacote precisa de um app mais novo');

    const dir = path.join(this.root, version);
    const tmp = `${dir}.tmp`;
    fs.rmSync(tmp, { recursive: true, force: true });
    for (const [rel, b64] of Object.entries(pkg.files)) {
      const dest = path.resolve(tmp, rel);
      if (!dest.startsWith(path.resolve(tmp) + path.sep)) throw new Error(`caminho inválido no pacote: ${rel}`);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, Buffer.from(b64, 'base64'));
    }
    if (!fs.existsSync(path.join(tmp, 'server.cjs'))) throw new Error('pacote sem servidor');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(tmp, dir);

    await this.waitIdle();
    const st = this.readState();
    st.previous = st.current;
    st.current = { version, dir };
    this.writeState(st);
    this.log(`[update] aplicando versão ${version}`);
    await this.restartServer(dir).catch((e) => this.log(`[update] ${e.message}`));
    this.cleanup();
    if (this.active().version !== version) throw new Error(`a versão ${version} não iniciou; mantive a ${this.active().version}`);
    this.setState('updated', { target: version });
  }

  /** Mantém só a versão em uso e a anterior. */
  cleanup() {
    const st = this.readState();
    const keep = new Set([st.current && st.current.dir, st.previous && st.previous.dir].filter(Boolean));
    for (const name of fs.readdirSync(this.root)) {
      const p = path.join(this.root, name);
      if (name !== 'state.json' && !keep.has(p)) fs.rmSync(p, { recursive: true, force: true });
    }
  }

  async updateShell(version, asset) {
    this.setState('downloading', { target: version, full: true });
    const buf = await download(asset);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'allmyagents-update-'));

    if (process.platform === 'win32') {
      const exe = path.join(tmpDir, `AllMyAgents-${version}-setup.exe`);
      fs.writeFileSync(exe, buf);
      await this.waitIdle();
      this.log(`[update] instalando ${version} (instalador silencioso)`);
      spawn(exe, ['/S', '--force-run'], { detached: true, stdio: 'ignore' }).unref();
      this.quitForInstall();
      return;
    }

    if (process.platform === 'darwin') {
      // .../AllMyAgents.app/Contents/MacOS/AllMyAgents → .../AllMyAgents.app
      const bundle = path.resolve(process.execPath, '../../..');
      fs.accessSync(path.dirname(bundle), fs.constants.W_OK);
      const zip = path.join(tmpDir, 'app.zip');
      fs.writeFileSync(zip, buf);
      const out = path.join(tmpDir, 'novo');
      execFileSync('ditto', ['-x', '-k', zip, out]);
      const newApp = fs.readdirSync(out).find((n) => n.endsWith('.app'));
      if (!newApp) throw new Error('pacote do Mac sem o app');
      const script = path.join(tmpDir, 'trocar.sh');
      fs.writeFileSync(
        script,
        [
          '#!/bin/sh',
          `while kill -0 ${process.pid} 2>/dev/null; do sleep 0.5; done`,
          `rm -rf "${bundle}.old" && mv "${bundle}" "${bundle}.old" && mv "${path.join(out, newApp)}" "${bundle}" && rm -rf "${bundle}.old"`,
          `xattr -cr "${bundle}" 2>/dev/null`,
          `open "${bundle}"`,
        ].join('\n'),
      );
      await this.waitIdle();
      this.log(`[update] trocando o app pela versão ${version}`);
      spawn('/bin/sh', [script], { detached: true, stdio: 'ignore' }).unref();
      this.quitForInstall();
      return;
    }
    throw new Error('atualização completa não suportada neste sistema');
  }
}

module.exports = { Updater, cmpVersion };
