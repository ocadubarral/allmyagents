/**
 * App desktop do AllMyAgents (Mac e Windows).
 *
 * - Roda o servidor do AllMyAgents em segundo plano (processo utilitário do Electron).
 * - Fica perto do relógio (bandeja / barra de menus) e pode iniciar junto com o sistema.
 * - A janela abre a interface: a da nuvem, se este computador estiver conectado a ela
 *   (todos os seus computadores numa tela só), ou a local.
 */
const { app, BrowserWindow, Menu, Tray, dialog, ipcMain, nativeImage, screen, shell, utilityProcess } = require('electron');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { Updater } = require('./updater.cjs');
const SHELL_VERSION = require('./package.json').shellVersion || 1;

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

const DATA_DIR = process.env.ALLMYAGENTS_DATA || path.join(os.homedir(), '.allmyagents');
const APP_DIR = path.join(__dirname, 'app').replace('app.asar', 'app.asar.unpacked');
const LOG_DIR = path.join(app.getPath('userData'), 'logs');
const desktopToken = crypto.randomBytes(24).toString('hex');
const startedHidden = process.argv.includes('--hidden') || app.getLoginItemSettings().wasOpenedAsHidden;

let win = null;
let tray = null;
let server = null;
let port = 0;
let quitting = false;
let restarts = 0;
let serverDir = null;
let serverStartedAt = 0;
let updater = null;
let updateLabel = '';

// ---------------- ambiente ----------------

/**
 * Apps abertos pelo Finder/Dock não herdam o PATH do terminal, então o `claude` e o `codex`
 * instalados via npm/Homebrew não seriam encontrados. Lemos o PATH do shell de login.
 */
function resolvePath() {
  const extra =
    process.platform === 'win32'
      ? [path.join(os.homedir(), '.local', 'bin'), process.env.APPDATA && path.join(process.env.APPDATA, 'npm')]
      : ['/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local', 'bin'), path.join(os.homedir(), '.npm-global', 'bin'), path.join(os.homedir(), '.claude', 'local')];
  let base = process.env.PATH || '';
  if (process.platform !== 'win32') {
    try {
      const shellBin = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
      const out = execFileSync(shellBin, ['-ilc', 'printf "__AMA__%s__AMA__" "$PATH"'], { encoding: 'utf8', timeout: 8000 });
      const m = out.match(/__AMA__(.*)__AMA__/);
      if (m) base = m[1];
    } catch {
      /* usa o PATH atual */
    }
  }
  const sep = process.platform === 'win32' ? ';' : ':';
  return [...new Set([...base.split(sep), ...extra.filter(Boolean)])].filter(Boolean).join(sep);
}

function freePort(preferred) {
  const tryPort = (p) =>
    new Promise((resolve) => {
      const s = net.createServer();
      s.once('error', () => resolve(null));
      s.listen(p, '127.0.0.1', () => {
        const got = s.address().port;
        s.close(() => resolve(got));
      });
    });
  return tryPort(preferred).then((p) => p ?? tryPort(0));
}

function relayUrl() {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'relay.json'), 'utf8'));
    return cfg && cfg.url ? cfg.url : null;
  } catch {
    return null;
  }
}

const localUrl = () => `http://127.0.0.1:${port}`;

// ---------------- servidor ----------------

let envPathCache = null;
let log = null;
function writeLog(msg) {
  log?.write(`[${new Date().toISOString()}] ${msg}\n`);
}

function startServer(dir) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  log ??= fs.createWriteStream(path.join(LOG_DIR, 'server.log'), { flags: 'a' });
  serverDir = dir;
  serverStartedAt = Date.now();
  const version = updater ? updater.active().version : app.getVersion();
  writeLog(`[app] iniciando servidor ${version} (${dir})`);
  const proc = utilityProcess.fork(path.join(dir, 'server.cjs'), [], {
    serviceName: 'AllMyAgents',
    stdio: 'pipe',
    env: {
      ...process.env,
      PATH: envPathCache,
      PORT: String(port),
      HOST: '127.0.0.1',
      ALLMYAGENTS_DATA: DATA_DIR,
      ALLMYAGENTS_WEB_DIST: path.join(dir, 'web'),
      ALLMYAGENTS_DESKTOP_TOKEN: desktopToken,
      // evita que o servidor ache que está dentro de outra sessão do Claude Code
      CLAUDECODE: '',
    },
  });
  server = proc;
  proc.stdout?.on('data', (d) => log.write(d));
  proc.stderr?.on('data', (d) => log.write(d));
  proc.on('exit', (code) => {
    writeLog(`[app] servidor saiu com código ${code}`);
    if (server === proc) server = null;
    if (quitting || proc.replaced) return;
    // versão baixada que não sobe: volta para a anterior
    const active = updater?.active();
    if (active && active.dir === dir && dir !== APP_DIR && code !== 3 && Date.now() - serverStartedAt < 20_000) {
      updater.markBad(active.version);
      startServer(updater.active().dir);
      return;
    }
    if (code === 3) {
      dialog.showErrorBox(
        'AllMyAgents já está rodando',
        'Outro AllMyAgents já está rodando neste computador (por exemplo, pelo iniciar.cmd). Feche-o e abra o app de novo.',
      );
      quitting = true;
      app.quit();
      return;
    }
    if (restarts++ < 5) setTimeout(() => startServer(updater ? updater.active().dir : APP_DIR), 2000);
  });
}

/** Troca o servidor pelo de outro pacote (atualização) e recarrega a janela. */
async function restartServer(dir) {
  const old = server;
  if (old) {
    old.replaced = true;
    await new Promise((resolve) => {
      old.once('exit', resolve);
      old.kill();
      setTimeout(resolve, 5000);
    });
  }
  startServer(dir);
  if (!(await waitForServer())) throw new Error('o servidor novo não respondeu');
  if (win && win.webContents.getURL().startsWith(localUrl())) win.webContents.reload();
}

async function serverBusy() {
  const r = await fetch(`${localUrl()}/api/desktop/status`, { headers: { 'x-ama-desktop': desktopToken } });
  return r.ok ? (await r.json()).busy : false;
}

async function waitForServer() {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`${localUrl()}/api/auth/state`);
      if (r.ok) return true;
    } catch {
      /* ainda subindo */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

// ---------------- janela ----------------

async function loadUi() {
  if (!win) return;
  const cloud = relayUrl();
  if (cloud) {
    try {
      await win.loadURL(cloud);
      return;
    } catch {
      /* sem internet: cai para a interface local */
    }
  }
  await win.loadURL(`${localUrl()}/api/auth/desktop?token=${desktopToken}`);
}

/** Mac: botões de fechar/minimizar/ampliar escondidos; aparecem com o mouse no canto superior esquerdo. */
function hoverTrafficLights(w) {
  let visible = false;
  w.setWindowButtonVisibility(false);
  const timer = setInterval(() => {
    if (w.isDestroyed()) return clearInterval(timer);
    if (!w.isVisible() || w.isFullScreen()) return;
    const p = screen.getCursorScreenPoint();
    const b = w.getBounds();
    const inside = p.x >= b.x && p.x <= b.x + 96 && p.y >= b.y && p.y <= b.y + 48;
    if (inside !== visible) {
      visible = inside;
      w.setWindowButtonVisibility(inside);
      w.webContents.send('ama:controls', inside);
    }
  }, 100);
}

// botões desenhados pela interface (Windows/Linux)
ipcMain.on('ama:window', (e, action) => {
  const w = BrowserWindow.fromWebContents(e.sender);
  if (!w) return;
  if (action === 'minimize') w.minimize();
  else if (action === 'maximize') (w.isMaximized() ? w.unmaximize() : w.maximize());
  else if (action === 'close') w.close(); // fecha a janela; o app continua perto do relógio
});

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 380,
    minHeight: 500,
    title: 'AllMyAgents',
    backgroundColor: '#0f1115',
    show: false,
    autoHideMenuBar: true,
    // sem barra de título: no Mac os botões nativos aparecem só com o mouse no canto;
    // no Windows/Linux a janela não tem moldura e a interface desenha os botões
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 18 } }
      : { frame: false }),
    webPreferences: { contextIsolation: true, sandbox: true, preload: path.join(__dirname, 'preload.cjs') },
  });
  if (process.platform === 'darwin') hoverTrafficLights(win);

  // links externos (login do Claude/ChatGPT, GitHub…) abrem no navegador padrão
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    const allowed = [localUrl(), relayUrl()].filter(Boolean).map((u) => new URL(u).origin);
    if (!allowed.includes(new URL(url).origin)) {
      e.preventDefault();
      void shell.openExternal(url);
    }
  });

  win.once('ready-to-show', () => {
    if (!startedHidden) win.show();
  });
  // fechar a janela só esconde: os agentes continuam trabalhando
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
      if (process.platform === 'darwin') app.dock?.hide();
    }
  });
  void loadUi();
}

function showWindow() {
  if (process.platform === 'darwin') app.dock?.show();
  if (!win) createWindow();
  win.show();
  win.focus();
}

// ---------------- bandeja ----------------

function trayIcon() {
  const dir = path.join(__dirname, 'build');
  if (process.platform === 'darwin') {
    const img = nativeImage.createFromPath(path.join(dir, 'trayTemplate.png'));
    img.setTemplateImage(true);
    return img;
  }
  return nativeImage.createFromPath(path.join(dir, 'tray.png'));
}

function buildTrayMenu() {
  const login = app.getLoginItemSettings().openAtLogin;
  const cloud = relayUrl();
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Abrir AllMyAgents', click: showWindow },
      ...(cloud ? [{ label: 'Abrir no navegador', click: () => shell.openExternal(cloud) }] : []),
      {
        label: 'Abrir só este computador',
        click: () => {
          showWindow();
          void win.loadURL(`${localUrl()}/api/auth/desktop?token=${desktopToken}`);
        },
      },
      { type: 'separator' },
      {
        label: 'Iniciar com o computador',
        type: 'checkbox',
        checked: login,
        click: (item) => {
          setOpenAtLogin(item.checked);
          buildTrayMenu();
        },
      },
      { type: 'separator' },
      { label: `Versão ${updater ? updater.active().version : app.getVersion()}${updateLabel ? ` · ${updateLabel}` : ''}`, enabled: false },
      {
        label: 'Procurar atualizações',
        enabled: !!updater,
        click: async () => {
          const msg = await updater.check();
          dialog.showMessageBox({ type: 'info', message: 'AllMyAgents', detail: msg });
        },
      },
      { label: 'Ver registros', click: () => shell.openPath(LOG_DIR) },
      { type: 'separator' },
      {
        label: 'Sair',
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
}

function setOpenAtLogin(enabled) {
  app.setLoginItemSettings({ openAtLogin: enabled, openAsHidden: true, args: ['--hidden'] });
}

// ---------------- ciclo de vida ----------------

app.on('second-instance', showWindow);
app.on('activate', showWindow);
app.on('before-quit', () => {
  quitting = true;
  server?.kill();
});
app.on('window-all-closed', () => {
  /* continua na bandeja */
});

app.whenReady().then(async () => {
  // primeira abertura: liga o "iniciar com o computador"
  const flag = path.join(app.getPath('userData'), 'first-run-done');
  if (!fs.existsSync(flag)) {
    setOpenAtLogin(true);
    fs.mkdirSync(path.dirname(flag), { recursive: true });
    fs.writeFileSync(flag, new Date().toISOString());
  }

  port = await freePort(4317);
  envPathCache = resolvePath();

  // atualizações automáticas (no app instalado, ou com ALLMYAGENTS_UPDATE_URL para testes)
  if (app.isPackaged || process.env.ALLMYAGENTS_UPDATE_URL) {
    updater = global.__amaUpdater = new Updater({
      bundledDir: APP_DIR,
      shellVersion: SHELL_VERSION,
      log: writeLog,
      isBusy: serverBusy,
      restartServer,
      quitForInstall: () => {
        quitting = true;
        server?.kill();
        app.quit();
      },
      onState: ({ status, target }) => {
        updateLabel =
          status === 'downloading' ? `baixando ${target}…` : status === 'waiting' ? 'atualização aguardando os agentes terminarem' : status === 'updated' ? 'atualizado' : '';
        if (tray) buildTrayMenu();
      },
    });
    setTimeout(() => void updater.check(), Number(process.env.ALLMYAGENTS_UPDATE_DELAY_MS || 15_000));
    setInterval(() => void updater.check(), 30 * 60_000);
  }
  startServer(updater ? updater.active().dir : APP_DIR);

  tray = new Tray(trayIcon());
  tray.setToolTip('AllMyAgents');
  tray.on('click', showWindow);
  buildTrayMenu();

  if (!(await waitForServer())) {
    dialog.showErrorBox('AllMyAgents', `O servidor interno não iniciou. Veja os registros em ${LOG_DIR}.`);
  }
  createWindow();
  if (startedHidden && process.platform === 'darwin') app.dock?.hide();
});
