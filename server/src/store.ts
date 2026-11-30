import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Account, ChatItem, Project, Thread } from '../../shared/types.ts';

export const newId = (prefix = '') => prefix + crypto.randomBytes(9).toString('base64url');

/** Grava de forma atômica (arquivo temporário + rename). */
export function writeJsonAtomic(file: string, data: unknown, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode });
  fs.renameSync(tmp, file);
}

export function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

interface State {
  projects: Project[];
  threads: Thread[];
  accounts: Account[];
}

interface Secrets {
  [accountId: string]: { token?: string; apiKey?: string };
}

/**
 * Persistência simples em arquivos JSON dentro do diretório de dados.
 * - state.json: projetos, conversas e contas
 * - secrets.json: tokens / chaves (permissão 600, nunca enviados ao navegador)
 * - threads/<id>.jsonl: histórico de cada conversa
 */
export class Store {
  private state: State;
  private secrets: Secrets;
  private itemCache = new Map<string, ChatItem[]>();

  constructor(readonly dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.threadsDir, { recursive: true });
    this.state = readJson<State>(this.stateFile, { projects: [], threads: [], accounts: [] });
    this.state.projects ??= [];
    this.state.threads ??= [];
    this.state.accounts ??= [];
    this.secrets = readJson<Secrets>(this.secretsFile, {});
  }

  get stateFile() {
    return path.join(this.dataDir, 'state.json');
  }
  get secretsFile() {
    return path.join(this.dataDir, 'secrets.json');
  }
  get threadsDir() {
    return path.join(this.dataDir, 'threads');
  }
  accountDir(accountId: string) {
    return path.join(this.dataDir, 'accounts', accountId);
  }
  sharedDir(name: string) {
    return path.join(this.dataDir, 'shared', name);
  }

  private save() {
    writeJsonAtomic(this.stateFile, this.state);
  }

  // ---------- projetos ----------
  get projects() {
    return this.state.projects;
  }
  project(id: string) {
    return this.state.projects.find((p) => p.id === id);
  }
  upsertProject(p: Project) {
    const i = this.state.projects.findIndex((x) => x.id === p.id);
    if (i >= 0) this.state.projects[i] = p;
    else this.state.projects.push(p);
    this.save();
    return p;
  }
  deleteProject(id: string) {
    const threads = this.state.threads.filter((t) => t.projectId === id);
    for (const t of threads) this.deleteThread(t.id, false);
    this.state.projects = this.state.projects.filter((p) => p.id !== id);
    this.save();
    return threads.map((t) => t.id);
  }

  // ---------- conversas ----------
  get threads() {
    return this.state.threads;
  }
  thread(id: string) {
    return this.state.threads.find((t) => t.id === id);
  }
  upsertThread(t: Thread) {
    const i = this.state.threads.findIndex((x) => x.id === t.id);
    if (i >= 0) this.state.threads[i] = t;
    else this.state.threads.push(t);
    this.save();
    return t;
  }
  deleteThread(id: string, save = true) {
    this.state.threads = this.state.threads.filter((t) => t.id !== id);
    this.itemCache.delete(id);
    fs.rmSync(path.join(this.threadsDir, `${id}.jsonl`), { force: true });
    if (save) this.save();
  }

  // ---------- itens (mensagens) ----------
  items(threadId: string): ChatItem[] {
    const cached = this.itemCache.get(threadId);
    if (cached) return cached;
    const file = path.join(this.threadsDir, `${threadId}.jsonl`);
    const order: string[] = [];
    const byId = new Map<string, ChatItem>();
    if (fs.existsSync(file)) {
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try {
          const item = JSON.parse(line) as ChatItem;
          if (!byId.has(item.id)) order.push(item.id);
          byId.set(item.id, item);
        } catch {
          /* linha corrompida: ignora */
        }
      }
    }
    const items = order.map((id) => byId.get(id)!);
    this.itemCache.set(threadId, items);
    return items;
  }

  /** Acrescenta ou atualiza um item (o arquivo é append-only; o último registro vence). */
  upsertItem(item: ChatItem) {
    const items = this.items(item.threadId);
    const i = items.findIndex((x) => x.id === item.id);
    if (i >= 0) items[i] = item;
    else items.push(item);
    fs.appendFileSync(path.join(this.threadsDir, `${item.threadId}.jsonl`), JSON.stringify(item) + '\n', {
      mode: 0o600,
    });
    return item;
  }

  /** Substitui todo o histórico de uma conversa (usado na importação). */
  replaceItems(threadId: string, items: ChatItem[]) {
    const file = path.join(this.threadsDir, `${threadId}.jsonl`);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, items.map((i) => JSON.stringify(i)).join('\n') + (items.length ? '\n' : ''), { mode: 0o600 });
    fs.renameSync(tmp, file);
    this.itemCache.set(threadId, [...items]);
  }

  // ---------- contas ----------
  get accounts() {
    return this.state.accounts;
  }
  account(id: string | null | undefined) {
    return id ? this.state.accounts.find((a) => a.id === id) : undefined;
  }
  upsertAccount(a: Account) {
    const i = this.state.accounts.findIndex((x) => x.id === a.id);
    if (i >= 0) this.state.accounts[i] = a;
    else this.state.accounts.push(a);
    this.save();
    return a;
  }
  deleteAccount(id: string) {
    this.state.accounts = this.state.accounts.filter((a) => a.id !== id);
    delete this.secrets[id];
    writeJsonAtomic(this.secretsFile, this.secrets);
    for (const t of this.state.threads) {
      if (t.settings.accountId === id) t.settings.accountId = null;
    }
    for (const p of this.state.projects) {
      if (p.defaults.accountId === id) p.defaults.accountId = null;
    }
    this.save();
    fs.rmSync(this.accountDir(id), { recursive: true, force: true });
  }
  secret(id: string) {
    return this.secrets[id] ?? {};
  }
  setSecret(id: string, value: { token?: string; apiKey?: string }) {
    this.secrets[id] = value;
    writeJsonAtomic(this.secretsFile, this.secrets);
  }
}
