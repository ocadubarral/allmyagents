/**
 * Importação automática das sessões criadas fora da plataforma.
 *
 * O Claude Code guarda cada conversa em <CLAUDE_CONFIG_DIR>/projects/<pasta-codificada>/<sessão>.jsonl
 * e o Codex em <CODEX_HOME>/sessions/AAAA/MM/DD/rollout-…-<sessão>.jsonl. Este módulo varre essas
 * pastas periodicamente (login da máquina + contas isoladas), cria um projeto para cada pasta de
 * trabalho e uma conversa para cada sessão, e mantém o histórico atualizado enquanto a conversa
 * só é usada fora da plataforma.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newId, readJson, writeJsonAtomic, type Store } from './store.ts';
import { truncate, type Bus } from './util.ts';
import { stringifyContent } from './agents/types.ts';
import type { Account, AgentKind, ChatItem, ImportStatus, Project, Thread } from '../../shared/types.ts';

const SCAN_INTERVAL_MS = 20_000;
const MAX_ITEMS = 400;
/** sessão alterada há pouco enquanto a plataforma roda um agente: pode ser dela; espera a próxima varredura */
const FRESH_MS = 15_000;

interface Source {
  agent: AgentKind;
  /** pasta raiz das sessões (projects/ do Claude ou sessions/ do Codex) */
  root: string;
  /** conta dona dessas sessões (null = login da máquina) */
  accountId: string | null;
}

interface FileMeta {
  mtimeMs: number;
  size: number;
  agent: AgentKind;
  sessionId: string;
  cwd: string | null;
  root: string;
  accountId: string | null;
  userMessages: number;
  /** início da primeira mensagem (para reconhecer robôs que repetem o mesmo texto) */
  firstKey?: string;
  automated?: boolean;
  title?: string;
  origin?: string;
}

/** 3+ conversas na mesma pasta começando com o mesmo texto longo: é um robô/automação. */
const REPEAT_MIN = 3;
const firstKeyOf = (text: string | undefined) => {
  const t = (text ?? '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 120);
  return t.length >= 25 ? t : undefined;
};

interface ImportState {
  rules?: number;
  /** sessões que a pessoa mandou trazer mesmo assim */
  forced?: string[];
  files: Record<string, FileMeta>;
  ignoredPaths: string[];
  ignoredSessions: string[];
  lastScanAt?: number;
}

interface Parsed {
  sessionId: string;
  cwd: string | null;
  title: string;
  items: ChatItem[];
  userMessages: number;
  firstTs: number;
  lastTs: number;
  /** criada por um programa/rotina, não por uma pessoa */
  automated: boolean;
  /** de onde veio (entrypoint do Claude / source do Codex) */
  origin?: string;
}

const samePath = (a: string, b: string) =>
  process.platform === 'win32' ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b);

const sessionKey = (agent: AgentKind, id: string) => `${agent}:${id}`;

/** muda quando as regras de importação mudam: força reler todos os arquivos uma vez */
const RULES_VERSION = 6;

/**
 * De onde a sessão do Claude Code veio. Conversas de pessoas: terminal (cli), VS Code,
 * Claude Desktop (inclusive o agente local/Cowork)… Automáticas: programas usando o SDK e
 * servidores MCP. Rotinas agendadas repetem o mesmo texto e caem no filtro de repetição.
 */
const AUTOMATED_CLAUDE = /^(sdk|mcp)/;

/** Codifica a pasta como o Claude Code faz para guardar as sessões (ex.: /a/b → -a-b). */
export const encodeClaudeProjectDir = (dir: string) => dir.replace(/[^a-zA-Z0-9]/g, '-');

/**
 * Pasta do projeto a que a conversa pertence. Conversas feitas numa cópia de trabalho
 * (`<projeto>/.claude/worktrees/<nome>`, que o Claude apaga depois) contam no projeto original.
 * Se a pasta não existe mais, usa o repositório git mais próximo que ainda existe.
 */
export function projectRootFor(cwd: string) {
  const wt = cwd.match(/^(.*?)[\\/]\.claude[\\/]worktrees[\\/]/);
  let dir = path.resolve(wt ? wt[1] : cwd);
  if (exists(dir)) return dir;
  const home = path.resolve(os.homedir());
  for (let p = path.dirname(dir); p !== path.dirname(p) && p !== home; p = path.dirname(p)) {
    if (exists(path.join(p, '.git'))) return p;
  }
  return dir; // pasta apagada: a conversa entra mesmo assim (dá para ler o histórico)
}

function exists(p: string) {
  try {
    fs.statSync(p);
    return true;
  } catch {
    return false;
  }
}

/** Pastas temporárias (macOS /var/folders/…/T, /tmp, %TEMP% no Windows). */
export function isTempDir(dir: string) {
  if (process.env.ALLMYAGENTS_IMPORT_ALLOW_TMP === '1') return false;
  const p = path.resolve(dir);
  const tmp = path.resolve(os.tmpdir());
  const norm = (x: string) => (process.platform === 'win32' ? x.toLowerCase() : x);
  return (
    norm(p) === norm(tmp) ||
    norm(p).startsWith(norm(tmp) + path.sep) ||
    /^\/(private\/)?var\/folders\//.test(p) ||
    /^\/(private\/)?tmp(\/|$)/.test(p) ||
    /\\AppData\\Local\\Temp(\\|$)/i.test(p)
  );
}

export class Importer {
  private file: string;
  private state: ImportState;
  private timer?: NodeJS.Timeout;
  private scanning: Promise<void> | null = null;
  private breakdown: ImportStatus['breakdown'];
  private repeatedFn: (m: FileMeta) => boolean = () => false;
  readonly enabled = process.env.ALLMYAGENTS_IMPORT !== '0';
  readonly claudeHome = path.resolve(
    process.env.ALLMYAGENTS_CLAUDE_HOME ?? process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude'),
  );
  readonly codexHome = path.resolve(process.env.ALLMYAGENTS_CODEX_HOME ?? process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex'));

  constructor(
    private store: Store,
    private bus: Bus,
    /** a plataforma está rodando algum agente agora? */
    private isBusy: () => boolean,
  ) {
    this.file = path.join(store.dataDir, 'imports.json');
    this.state = readJson<ImportState>(this.file, { files: {}, ignoredPaths: [], ignoredSessions: [] });
    this.state.files ??= {};
    this.state.ignoredPaths ??= [];
    this.state.ignoredSessions ??= [];
    if (this.state.rules !== RULES_VERSION) {
      this.state.files = {}; // regras novas: relê tudo (e limpa o que não deveria ter entrado)
      this.state.rules = RULES_VERSION;
    }
  }

  private save() {
    writeJsonAtomic(this.file, this.state);
  }

  start() {
    if (!this.enabled) return;
    void this.scan();
    this.timer = setInterval(() => void this.scan(), SCAN_INTERVAL_MS);
    this.timer.unref();
  }

  stop() {
    clearInterval(this.timer);
  }

  // ---------- fontes ----------

  private systemAccount(agent: AgentKind) {
    return this.store.accounts.find((a) => a.agent === agent && a.method === 'system')?.id ?? null;
  }

  private managed(agent: AgentKind) {
    return this.store.accounts.filter((a) => a.agent === agent && a.method !== 'system');
  }

  /** Onde a conta guarda as sessões. */
  private rootFor(agent: AgentKind, account: Account | undefined) {
    if (agent === 'claude') {
      return account && account.method !== 'system'
        ? this.store.sharedDir('claude-projects')
        : path.join(this.claudeHome, 'projects');
    }
    return account && account.method !== 'system'
      ? path.join(this.store.accountDir(account.id), 'sessions')
      : path.join(this.codexHome, 'sessions');
  }

  /** Pasta de dados do app Claude Desktop (Cowork e Code guardam conversas lá dentro). */
  readonly claudeDesktopDir = path.resolve(
    process.env.ALLMYAGENTS_CLAUDE_DESKTOP_DIR ??
      (process.platform === 'darwin'
        ? path.join(os.homedir(), 'Library', 'Application Support', 'Claude')
        : process.platform === 'win32'
          ? path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'Claude')
          : path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'), 'Claude')),
  );
  private discovered: string[] = [];
  private discoveredAt = 0;

  /**
   * Procura, dentro da pasta do Claude Desktop, as pastas "projects" onde o Claude grava
   * conversas (ex.: local-agent-mode-sessions/<conta>/<org>/…/projects). Refeito a cada 5 min.
   */
  private discoverDesktopRoots(): string[] {
    if (Date.now() - this.discoveredAt < 5 * 60_000) return this.discovered;
    const SKIP = new Set([
      'Cache', 'Code Cache', 'GPUCache', 'DawnCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GrShaderCache', 'ShaderCache',
      'IndexedDB', 'Local Storage', 'Session Storage', 'WebStorage', 'blob_storage', 'Crashpad', 'Service Worker',
      'node_modules', 'vm_bundles', 'claude-code-vm', 'plugin-cache', 'skills-plugin', 'cowork_plugins', 'remote_cowork_plugins',
      'rpm', 'logs', 'Partitions', 'Dictionaries', '.git',
    ]);
    const found: string[] = [];
    let visited = 0;
    const hasTranscripts = (dir: string) => {
      try {
        return fs.readdirSync(dir, { withFileTypes: true }).some((e) => {
          if (!e.isDirectory()) return false;
          try {
            return fs.readdirSync(path.join(dir, e.name)).some((f) => f.endsWith('.jsonl'));
          } catch {
            return false;
          }
        });
      } catch {
        return false;
      }
    };
    const walk = (dir: string, depth: number) => {
      if (depth > 8 || visited > 20_000) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (!e.isDirectory() || SKIP.has(e.name)) continue;
        visited++;
        const p = path.join(dir, e.name);
        if (e.name === 'projects' && hasTranscripts(p)) found.push(p);
        else walk(p, depth + 1);
      }
    };
    walk(this.claudeDesktopDir, 0);
    this.discovered = found;
    this.discoveredAt = Date.now();
    return found;
  }

  sources(): Source[] {
    const list: Source[] = [
      { agent: 'claude', root: path.join(this.claudeHome, 'projects'), accountId: this.systemAccount('claude') },
      { agent: 'codex', root: path.join(this.codexHome, 'sessions'), accountId: this.systemAccount('codex') },
      // conversas do Claude Desktop (Cowork, Code) guardadas fora do ~/.claude
      ...this.discoverDesktopRoots()
        .filter((root) => !samePath(root, path.join(this.claudeHome, 'projects')))
        .map((root) => ({ agent: 'claude' as const, root, accountId: this.systemAccount('claude') })),
    ];
    const claudeManaged = this.managed('claude')[0];
    if (claudeManaged) list.push({ agent: 'claude', root: this.store.sharedDir('claude-projects'), accountId: claudeManaged.id });
    for (const a of this.managed('codex')) {
      list.push({ agent: 'codex', root: path.join(this.store.accountDir(a.id), 'sessions'), accountId: a.id });
    }
    return list;
  }

  private listFiles(src: Source): string[] {
    const out: string[] = [];
    const walk = (dir: string, depth: number) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const p = path.join(dir, e.name);
        if (e.isDirectory() || e.isSymbolicLink()) {
          if (depth > 0) walk(p, depth - 1);
        } else if (e.name.endsWith('.jsonl')) {
          if (src.agent === 'claude' && e.name.startsWith('agent-')) continue; // subagentes
          if (src.agent === 'codex' && !e.name.startsWith('rollout-')) continue;
          out.push(p);
        }
      }
    };
    // Claude: projects/<pasta>/<sessão>.jsonl  ·  Codex: sessions/AAAA/MM/DD/rollout-*.jsonl
    walk(src.root, src.agent === 'claude' ? 1 : 3);
    return out;
  }

  // ---------- varredura ----------

  scan(): Promise<void> {
    if (!this.enabled) return Promise.resolve();
    this.scanning ??= this.doScan()
      .catch((e) => console.error('[importer]', e))
      .finally(() => {
        this.scanning = null;
      });
    return this.scanning;
  }

  private async doScan() {
    const seen = new Set<string>();
    const changed: { src: Source; file: string; parsed: Parsed | null }[] = [];
    const unchanged: { src: Source; file: string }[] = [];

    // 1) lê o que mudou
    for (const src of this.sources()) {
      for (const file of this.listFiles(src)) {
        seen.add(file);
        let st: fs.Stats;
        try {
          st = fs.statSync(file);
        } catch {
          continue;
        }
        const prev = this.state.files[file];
        const isChanged = !prev || prev.mtimeMs !== st.mtimeMs || prev.size !== st.size;
        if (!isChanged) {
          unchanged.push({ src, file });
          continue;
        }
        // sessão alterada agora há pouco enquanto a plataforma roda um agente: pode ser dela
        if (this.isBusy() && Date.now() - st.mtimeMs < FRESH_MS) continue;
        changed.push({ src, file, parsed: this.parse(src, file, st) });
        await new Promise((r) => setImmediate(r)); // não travar o servidor em históricos grandes
      }
    }
    for (const f of Object.keys(this.state.files)) if (!seen.has(f)) delete this.state.files[f];

    // 2) textos de abertura repetidos na mesma pasta = robô
    const counts = new Map<string, number>();
    for (const m of Object.values(this.state.files)) {
      if (m.firstKey && m.cwd) counts.set(`${m.cwd}|${m.firstKey}`, (counts.get(`${m.cwd}|${m.firstKey}`) ?? 0) + 1);
    }
    const repeated = (m: FileMeta) => !!m.firstKey && !!m.cwd && (counts.get(`${m.cwd}|${m.firstKey}`) ?? 0) >= REPEAT_MIN;

    // 3) decide
    const forced = new Set(this.state.forced ?? []);
    const isForced = (m: FileMeta) => forced.has(sessionKey(m.agent, m.sessionId));
    const excluded = (m: FileMeta) => !isForced(m) && (m.automated || repeated(m) || (!!m.cwd && isTempDir(m.cwd)));
    for (const { src, file, parsed } of changed) this.apply(src, file, parsed, excluded(this.state.files[file]));
    for (const { src, file } of unchanged) {
      const m = this.state.files[file];
      if (!m.cwd || m.userMessages === 0) continue;
      const existing = this.threadFor(m.agent, m.sessionId);
      if (excluded(m)) {
        if (existing) this.removeImported(existing);
      } else if (!existing && this.wanted(m.agent, m.sessionId, m.cwd)) {
        // pode faltar a conversa (ex.: foi criada antes de uma conta existir)
        let st: fs.Stats;
        try {
          st = fs.statSync(file);
        } catch {
          continue;
        }
        this.apply(src, file, this.parse(src, file, st), false);
      }
    }
    // 4) resumo: o que foi encontrado e por que ficou de fora
    const b = { imported: 0, automated: 0, repeated: 0, temp: 0, hidden: 0 };
    for (const m of Object.values(this.state.files)) {
      if (!m.cwd || m.userMessages === 0) continue;
      if (this.threadFor(m.agent, m.sessionId)) b.imported++;
      else if (m.automated) b.automated++;
      else if (repeated(m)) b.repeated++;
      else if (isTempDir(m.cwd)) b.temp++;
      else if (this.threadFor(m.agent, m.sessionId)) b.imported++;
      else b.hidden++;
    }
    this.breakdown = b;
    this.repeatedFn = repeated;
    this.state.lastScanAt = Date.now();
    this.save();
  }

  private wanted(agent: AgentKind, sessionId: string, cwd: string) {
    if (this.state.ignoredSessions.includes(sessionKey(agent, sessionId))) return false;
    const root = projectRootFor(cwd);
    return !this.state.ignoredPaths.some((p) => samePath(p, root) || samePath(p, cwd));
  }

  private threadFor(agent: AgentKind, sessionId: string) {
    return this.store.threads.find(
      (t) => (t.sessionId === sessionId || t.knownSessionIds?.includes(sessionId)) && (t.sessionAgent ?? t.importedFrom) === agent,
    );
  }

  private parse(src: Source, file: string, st: fs.Stats): Parsed | null {
    let parsed: Parsed | null;
    try {
      parsed = src.agent === 'claude' ? parseClaude(file) : parseCodex(file);
    } catch (e) {
      console.error('[importer] falha ao ler', file, e);
      parsed = null;
    }
    this.state.files[file] = {
      mtimeMs: st.mtimeMs,
      size: st.size,
      agent: src.agent,
      sessionId: parsed?.sessionId ?? path.basename(file, '.jsonl'),
      cwd: parsed?.cwd ?? null,
      root: src.root,
      accountId: src.accountId,
      userMessages: parsed?.userMessages ?? 0,
      firstKey: firstKeyOf(parsed?.items.find((i) => i.kind === 'user')?.text),
      automated: parsed?.automated ?? false,
      title: parsed?.title,
      origin: parsed?.origin,
    };
    return parsed;
  }

  private apply(src: Source, file: string, parsed: Parsed | null, excluded: boolean) {
    if (!parsed || !parsed.cwd || parsed.userMessages === 0) return;
    const existing = this.threadFor(src.agent, parsed.sessionId);
    if (excluded) {
      if (existing) this.removeImported(existing);
      return;
    }
    if (existing) {
      // só acompanha o arquivo enquanto a conversa não foi usada pela plataforma
      if (existing.syncFromFile && existing.status !== 'running') {
        const items = withHeader(existing.id, src.agent, parsed);
        this.store.replaceItems(existing.id, items);
        const t = this.store.upsertThread({ ...existing, updatedAt: Math.max(existing.updatedAt, parsed.lastTs) });
        this.bus.emit({ type: 'items.replace', threadId: t.id, items });
        this.bus.emit({ type: 'thread.upsert', thread: t });
      }
      return;
    }
    if (!this.wanted(src.agent, parsed.sessionId, parsed.cwd)) return;

    const project = this.projectFor(projectRootFor(parsed.cwd), src.agent);
    const defaultAccount = this.managed(src.agent)[0]?.id ?? src.accountId;
    const thread: Thread = {
      id: newId('t_'),
      projectId: project.id,
      title: parsed.title,
      settings: { ...project.defaults, agent: src.agent, accountId: defaultAccount, model: '', effort: '' },
      sessionId: parsed.sessionId,
      sessionAgent: src.agent,
      sessionAccountId: src.accountId,
      knownSessionIds: [parsed.sessionId],
      importedFrom: src.agent,
      syncFromFile: true,
      status: 'idle',
      createdAt: parsed.firstTs,
      updatedAt: parsed.lastTs,
    };
    this.store.upsertThread(thread);
    this.store.replaceItems(thread.id, withHeader(thread.id, src.agent, parsed));
    this.bus.emit({ type: 'thread.upsert', thread });
    if (parsed.lastTs > project.updatedAt) {
      const p = this.store.upsertProject({ ...project, updatedAt: parsed.lastTs });
      this.bus.emit({ type: 'project.upsert', project: p });
    }
  }

  /** Retira uma conversa importada que não deveria estar aqui (nunca usada pela plataforma). */
  private removeImported(t: Thread) {
    if (!t.importedFrom || !t.syncFromFile) return;
    this.store.deleteThread(t.id);
    this.bus.emit({ type: 'thread.delete', id: t.id });
    const project = this.store.project(t.projectId);
    if (project && !this.store.threads.some((x) => x.projectId === project.id)) {
      this.store.deleteProject(project.id);
      this.bus.emit({ type: 'project.delete', id: project.id });
    }
  }

  private projectFor(cwd: string, agent: AgentKind): Project {
    const found = this.store.projects.find((p) => samePath(p.path, cwd));
    if (found) {
      // projeto da pasta pessoal criado antes com o nome do usuário
      if (samePath(found.path, os.homedir()) && found.name === path.basename(os.homedir())) {
        const renamed = this.store.upsertProject({ ...found, name: 'Pasta pessoal' });
        this.bus.emit({ type: 'project.upsert', project: renamed });
        return renamed;
      }
      return found;
    }
    const now = Date.now();
    const project: Project = {
      id: newId('p_'),
      name: samePath(cwd, os.homedir()) ? 'Pasta pessoal' : path.basename(path.resolve(cwd)) || cwd,
      path: path.resolve(cwd),
      defaults: {
        agent,
        accountId: this.managed(agent)[0]?.id ?? this.systemAccount(agent),
        model: '',
        effort: '',
        access: 'full',
      },
      createdAt: now,
      updatedAt: 0,
    };
    this.store.upsertProject(project);
    this.bus.emit({ type: 'project.upsert', project });
    return project;
  }

  // ---------- usado pelo resto do servidor ----------

  /** Projeto removido pelo usuário: não importar de novo. */
  ignoreProject(projectPath: string) {
    if (!this.state.ignoredPaths.some((p) => samePath(p, projectPath))) this.state.ignoredPaths.push(projectPath);
    this.save();
  }

  /** Projeto adicionado à mão: volta a ser importado. */
  unignoreProject(projectPath: string) {
    this.state.ignoredPaths = this.state.ignoredPaths.filter((p) => !samePath(p, projectPath));
    this.save();
  }

  ignoreThread(t: Thread) {
    const agent = t.sessionAgent ?? t.importedFrom ?? t.settings.agent;
    const ids = new Set([...(t.knownSessionIds ?? []), ...(t.sessionId ? [t.sessionId] : [])]);
    for (const id of ids) {
      const key = sessionKey(agent, id);
      if (!this.state.ignoredSessions.includes(key)) this.state.ignoredSessions.push(key);
    }
    this.save();
  }

  clearIgnored() {
    this.state.ignoredPaths = [];
    this.state.ignoredSessions = [];
    this.save();
    return this.scan();
  }

  /**
   * Garante que a sessão possa ser continuada com a conta escolhida: se o arquivo da sessão
   * está guardado em outra conta, copia-o para a pasta de sessões dessa conta.
   */
  async ensureSessionFor(agent: AgentKind, sessionId: string, account: Account | undefined, cwd?: string): Promise<boolean> {
    const find = () =>
      Object.entries(this.state.files).find(([f, m]) => m.agent === agent && m.sessionId === sessionId && fs.existsSync(f));
    let entry = find();
    if (!entry) {
      await this.scan();
      entry = find();
    }
    if (!entry) return false;
    const [file, meta] = entry;
    const targetRoot = this.rootFor(agent, account);
    // Claude: a sessão é procurada na pasta do projeto atual; se a conversa foi feita numa
    // cópia de trabalho (já apagada), ela precisa estar também na pasta do projeto
    const dests = [path.join(targetRoot, path.relative(meta.root, file))];
    if (agent === 'claude' && cwd) dests.push(path.join(targetRoot, encodeClaudeProjectDir(path.resolve(cwd)), path.basename(file)));
    try {
      for (const dest of dests) {
        if (samePath(dest, file) || fs.existsSync(dest)) continue;
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(file, dest);
      }
      return true;
    } catch (e) {
      console.error('[importer] não consegui copiar a sessão', e);
      return false;
    }
  }

  /**
   * Procura uma conversa pelo título, pela pasta ou por qualquer palavra dentro dela, e diz se
   * está na lista ou por que ficou de fora. Primeiro os títulos; depois o conteúdo dos arquivos.
   */
  async search(q: string) {
    const needle = q.trim().toLowerCase();
    if (needle.length < 2) return [];
    type Hit = { agent: AgentKind; sessionId: string; title: string; folder: string; origin?: string; status: string; reason?: string; threadId?: string; match: 'título' | 'conteúdo' };
    const out: Hit[] = [];
    const seen = new Set<string>();
    const describe = (m: FileMeta, match: Hit['match']): Hit => {
      const thread = this.threadFor(m.agent, m.sessionId);
      let reason: string | undefined;
      if (!thread) {
        reason = m.automated
          ? `criada por um programa (${m.origin ?? 'automação'})`
          : this.repeatedFn(m)
            ? 'parece de robô: várias conversas nessa pasta começam com o mesmo texto'
            : isTempDir(m.cwd!)
              ? 'está numa pasta temporária'
              : this.state.ignoredSessions.includes(sessionKey(m.agent, m.sessionId)) || this.state.ignoredPaths.some((p) => samePath(p, projectRootFor(m.cwd!)))
                ? 'você ocultou o projeto ou a conversa'
                : 'ainda não verificada';
      }
      return {
        agent: m.agent,
        sessionId: m.sessionId,
        title: thread?.title ?? m.title ?? m.firstKey ?? m.sessionId,
        folder: m.cwd!,
        origin: m.origin,
        status: thread ? 'importada' : 'fora',
        reason,
        threadId: thread?.id,
        match,
      };
    };
    const entries = Object.entries(this.state.files).filter(([, m]) => m.cwd && m.userMessages > 0);
    // 1) título, primeira mensagem ou pasta
    for (const [, m] of entries) {
      const thread = this.threadFor(m.agent, m.sessionId);
      const hay = `${thread?.title ?? ''} ${m.title ?? ''} ${m.firstKey ?? ''} ${m.cwd}`.toLowerCase();
      if (hay.includes(needle)) {
        out.push(describe(m, 'título'));
        seen.add(m.sessionId);
      }
    }
    // 2) dentro das conversas (mais recentes primeiro)
    const words = needle.split(/\s+/).filter(Boolean);
    const recent = entries.filter(([, m]) => !seen.has(m.sessionId)).sort((a, b) => b[1].mtimeMs - a[1].mtimeMs);
    for (const [file, m] of recent) {
      if (out.length >= 40) break;
      let text: string;
      try {
        text = fs.readFileSync(file, 'utf8').toLowerCase();
      } catch {
        continue;
      }
      if (words.every((w) => text.includes(w))) out.push(describe(m, 'conteúdo'));
      await new Promise((r) => setImmediate(r));
    }
    return out;
  }

  /** Traz uma conversa que os filtros deixaram de fora. */
  async force(agent: AgentKind, sessionId: string) {
    const key = sessionKey(agent, sessionId);
    this.state.forced = [...new Set([...(this.state.forced ?? []), key])];
    this.state.ignoredSessions = this.state.ignoredSessions.filter((k) => k !== key);
    for (const m of Object.values(this.state.files)) {
      if (m.agent === agent && m.sessionId === sessionId && m.cwd) {
        this.state.ignoredPaths = this.state.ignoredPaths.filter((p) => !samePath(p, projectRootFor(m.cwd!)));
      }
    }
    this.save();
    await this.scan();
    return this.threadFor(agent, sessionId)?.id ?? null;
  }

  status(): ImportStatus {
    const sessions = Object.values(this.state.files).filter((m) => m.userMessages > 0 && !m.automated);
    return {
      enabled: this.enabled,
      lastScanAt: this.state.lastScanAt,
      scanning: !!this.scanning,
      sessionsFound: sessions.length,
      threadsImported: this.store.threads.filter((t) => t.importedFrom).length,
      ignoredProjects: this.state.ignoredPaths.length,
      ignoredSessions: this.state.ignoredSessions.length,
      breakdown: this.breakdown,
      sources: this.sources().map((s) => ({ agent: s.agent, path: s.root, exists: fs.existsSync(s.root) })),
    };
  }
}

// ---------- leitura dos arquivos de sessão ----------

function readLines(file: string): any[] {
  const out: any[] = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* linha incompleta (arquivo sendo escrito) */
    }
  }
  return out;
}

const ts = (v: unknown, fallback: number) => {
  const n = typeof v === 'string' ? Date.parse(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) ? n : fallback;
};

/** Mensagens que não foram digitadas pela pessoa (lembretes, comandos internos, contexto). */
const isNoise = (text: string) => {
  const t = text.trimStart();
  return !t || t.startsWith('<') || t.startsWith('Caveat:') || t.startsWith('[Request interrupted');
};

const titleFrom = (text: string) => {
  const line = text.trim().split('\n')[0].replace(/\s+/g, ' ');
  return line.length > 60 ? line.slice(0, 57) + '…' : line || 'Conversa importada';
};

function finish(
  sessionId: string,
  cwd: string | null,
  title: string | null,
  items: ChatItem[],
  userMessages: number,
  mtime: number,
  automated: boolean,
): Parsed {
  const firstUser = items.find((i) => i.kind === 'user');
  return {
    sessionId,
    cwd,
    title: title?.trim() ? titleFrom(title) : titleFrom(firstUser?.text ?? ''),
    items,
    userMessages,
    firstTs: items[0]?.ts ?? mtime,
    lastTs: items.at(-1)?.ts ?? mtime,
    automated,
  };
}

export function parseClaude(file: string): Parsed {
  const lines = readLines(file);
  const mtime = fs.statSync(file).mtimeMs;
  const items: ChatItem[] = [];
  const tools = new Map<string, ChatItem>();
  let cwd: string | null = null;
  let title: string | null = null;
  let userMessages = 0;
  let entrypoint: string | null = null;
  let customTitle: string | null = null;
  let aiTitle: string | null = null;
  const sessionId = path.basename(file, '.jsonl');

  for (const l of lines) {
    if (!cwd && typeof l.cwd === 'string') cwd = l.cwd;
    if (!entrypoint && typeof l.entrypoint === 'string') entrypoint = l.entrypoint;
    if (l.type === 'custom-title' && l.customTitle) customTitle = l.customTitle;
    else if (l.type === 'ai-title' && l.aiTitle) aiTitle = l.aiTitle;
    else if (l.type === 'summary' && l.summary && !title) title = l.summary;
    if (l.isSidechain) continue;
    const at = ts(l.timestamp, mtime);
    const content = l.message?.content;

    if (l.type === 'user' && !l.isMeta) {
      if (typeof content === 'string') {
        if (!isNoise(content)) {
          items.push({ id: `imp_${l.uuid ?? items.length}`, threadId: '', ts: at, kind: 'user', text: content });
          userMessages++;
        }
      } else if (Array.isArray(content)) {
        const text = content
          .filter((b: any) => b.type === 'text')
          .map((b: any) => b.text)
          .join('\n');
        if (text && !isNoise(text)) {
          items.push({ id: `imp_${l.uuid ?? items.length}`, threadId: '', ts: at, kind: 'user', text });
          userMessages++;
        }
        for (const b of content) {
          if (b.type !== 'tool_result') continue;
          const tool = tools.get(b.tool_use_id);
          if (tool?.tool) {
            tool.tool = { ...tool.tool, output: truncate(stringifyContent(b.content), 4000), status: b.is_error ? 'error' : 'done' };
          }
        }
      }
    } else if (l.type === 'assistant' && Array.isArray(content)) {
      content.forEach((b: any, n: number) => {
        const id = `imp_${l.uuid ?? items.length}_${n}`;
        if (b.type === 'text' && b.text?.trim()) {
          items.push({ id, threadId: '', ts: at, kind: 'assistant', text: b.text });
        } else if (b.type === 'tool_use') {
          const item: ChatItem = { id, threadId: '', ts: at, kind: 'tool', tool: { name: b.name, input: b.input, status: 'done' } };
          tools.set(b.id, item);
          items.push(item);
        }
      });
    }
  }
  return {
    ...finish(sessionId, cwd, customTitle ?? aiTitle ?? title, items, userMessages, mtime, !!entrypoint && AUTOMATED_CLAUDE.test(entrypoint)),
    origin: entrypoint ?? undefined,
  };
}

export function parseCodex(file: string): Parsed {
  const lines = readLines(file);
  const mtime = fs.statSync(file).mtimeMs;
  const items: ChatItem[] = [];
  const calls = new Map<string, ChatItem>();
  let cwd: string | null = null;
  let sessionId = path.basename(file, '.jsonl').slice(-36);
  let userMessages = 0;
  let automated = false;
  let origin: string | undefined;

  lines.forEach((l, n) => {
    const p = l.payload ?? {};
    const at = ts(l.timestamp, mtime);
    if (l.type === 'session_meta') {
      if (p.id) sessionId = p.id;
      if (p.cwd && !cwd) cwd = p.cwd;
      // `codex exec` (programas e automações); conversas de pessoas vêm da CLI/IDE
      automated = p.source === 'exec' || p.originator === 'codex_exec';
      origin = p.source ?? p.originator;
      return;
    }
    if (l.type === 'turn_context' && p.cwd && !cwd) cwd = p.cwd;
    if (l.type !== 'response_item') return;
    const id = `imp_${l.ordinal ?? n}`;
    if (p.type === 'message') {
      const parts = Array.isArray(p.content) ? p.content : [];
      const text = parts
        .filter((c: any) => c.type === 'input_text' || c.type === 'output_text' || c.type === 'text')
        .map((c: any) => c.text)
        .join('\n');
      if (p.role === 'user' && !isNoise(text)) {
        items.push({ id, threadId: '', ts: at, kind: 'user', text });
        userMessages++;
      } else if (p.role === 'assistant' && text.trim()) {
        items.push({ id, threadId: '', ts: at, kind: 'assistant', text });
      }
    } else if (p.type === 'function_call' || p.type === 'custom_tool_call' || p.type === 'local_shell_call') {
      let input: unknown = p.arguments ?? p.input ?? p.action;
      if (typeof input === 'string') {
        try {
          input = JSON.parse(input);
        } catch {
          /* mantém o texto */
        }
      }
      const name = p.type === 'local_shell_call' ? 'Shell' : p.name === 'shell' || p.name === 'exec_command' ? 'Shell' : (p.name ?? 'Ferramenta');
      const item: ChatItem = { id, threadId: '', ts: at, kind: 'tool', tool: { name, input, status: 'done' } };
      if (p.call_id) calls.set(p.call_id, item);
      items.push(item);
    } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
      const item = calls.get(p.call_id);
      const out = typeof p.output === 'string' ? p.output : stringifyContent(p.output?.content ?? p.output);
      if (item?.tool) item.tool = { ...item.tool, output: truncate(out, 4000) };
    }
  });
  return { ...finish(sessionId, cwd, null, items, userMessages, mtime, automated), origin };
}

function withHeader(threadId: string, agent: AgentKind, parsed: Parsed): ChatItem[] {
  const label = agent === 'claude' ? 'Claude Code' : 'Codex';
  let items = parsed.items;
  const header: ChatItem[] = [
    {
      id: 'imp_header',
      threadId,
      ts: parsed.firstTs,
      kind: 'system',
      text: `Conversa importada do ${label} (criada fora da plataforma). Você pode continuar daqui.`,
    },
  ];
  if (items.length > MAX_ITEMS) {
    header.push({
      id: 'imp_omitted',
      threadId,
      ts: parsed.firstTs,
      kind: 'system',
      text: `${items.length - MAX_ITEMS} mensagens antigas não são exibidas (o agente continua lembrando delas).`,
    });
    items = items.slice(-MAX_ITEMS);
  }
  return [...header, ...items].map((i) => ({ ...i, threadId }));
}
