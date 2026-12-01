import fs from 'node:fs';
import readline from 'node:readline';
import type { ChildProcess } from 'node:child_process';
import { HttpError } from './auth.ts';
import { newId, type Store } from './store.ts';
import { isWindows, killTree, spawnCli, type Bus } from './util.ts';
import type { Accounts } from './accounts.ts';
import type { Importer } from './importer.ts';
import { claudeCommand, ClaudeParser } from './agents/claude.ts';
import { codexCommand, CodexParser } from './agents/codex.ts';
import type { ItemInput, OutputParser, RunSink } from './agents/types.ts';
import type { Project, Thread } from '../../shared/types.ts';

interface ActiveRun {
  child: ChildProcess;
  stopped: boolean;
}

/** Executa os turnos das conversas: um processo do CLI por mensagem enviada. */
export class Runner {
  private runs = new Map<string, ActiveRun>();
  private starting = new Set<string>();
  private importer?: Importer;

  constructor(
    private store: Store,
    private bus: Bus,
    private accounts: Accounts,
  ) {
    // execuções interrompidas por um reinício do servidor
    for (const t of store.threads) {
      if (t.status === 'running') {
        this.addItem(t.id, { id: newId('sys_'), kind: 'system', text: 'O servidor foi reiniciado durante a execução.' });
        this.saveThread({ ...t, status: 'idle' });
      }
    }
  }

  setImporter(importer: Importer) {
    this.importer = importer;
  }

  isRunning(threadId: string) {
    return this.runs.has(threadId);
  }

  get busy() {
    return this.runs.size > 0 || this.starting.size > 0;
  }

  private saveThread(t: Thread) {
    this.store.upsertThread(t);
    this.bus.emit({ type: 'thread.upsert', thread: t });
    return t;
  }

  private addItem(threadId: string, input: ItemInput) {
    const prev = this.store.items(threadId).find((x) => x.id === input.id);
    const item = this.store.upsertItem({ ...input, threadId, ts: prev?.ts ?? input.ts ?? Date.now() });
    this.bus.emit({ type: 'item.upsert', item });
  }

  async send(threadId: string, text: string) {
    const thread = this.store.thread(threadId);
    if (!thread) throw new HttpError(404, 'Conversa não encontrada.');
    const project = this.store.project(thread.projectId);
    if (!project) throw new HttpError(404, 'Projeto não encontrado.');
    if (this.runs.has(threadId) || this.starting.has(threadId)) {
      throw new HttpError(409, 'O agente ainda está trabalhando nesta conversa.');
    }
    if (!text.trim()) throw new HttpError(400, 'Mensagem vazia.');
    this.starting.add(threadId);
    try {
      await this.start(thread, project, text);
    } finally {
      this.starting.delete(threadId);
    }
  }

  private async start(thread: Thread, project: Project, text: string) {
    const threadId = thread.id;
    if (!fs.existsSync(project.path)) throw new HttpError(400, `A pasta do projeto não existe: ${project.path}`);

    const s = thread.settings;
    const account = this.store.account(s.accountId);
    if (account && account.agent !== s.agent) throw new HttpError(400, 'A conta selecionada é de outro agente.');
    const accountId = account?.id ?? null;

    // Continua a sessão nativa do agente quando possível.
    let sessionId: string | null = null;
    if (thread.sessionId) {
      let resumable =
        thread.sessionAgent === s.agent && this.accounts.canShareSession(s.agent, thread.sessionAccountId, accountId);
      // sessão guardada em outra conta ou feita em outra pasta (ex.: importada do terminal,
      // ou feita numa cópia de trabalho): copia para onde o agente vai procurar
      if (thread.sessionAgent === s.agent && this.importer && (!resumable || thread.importedFrom)) {
        resumable = (await this.importer.ensureSessionFor(s.agent, thread.sessionId, account, project.path)) || resumable;
      }
      if (resumable) {
        sessionId = thread.sessionId;
      } else {
        this.addItem(threadId, {
          id: newId('sys_'),
          kind: 'system',
          text: 'Nova sessão do agente iniciada (o agente ou a conta mudou). As mensagens anteriores não estão no contexto dele.',
        });
      }
    }

    this.addItem(threadId, { id: newId('u_'), kind: 'user', text });

    const now = Date.now();
    let current = this.saveThread({
      ...thread,
      title: thread.title === 'Nova conversa' ? deriveTitle(text) : thread.title,
      sessionId,
      sessionAccountId: sessionId ? accountId : thread.sessionAccountId,
      syncFromFile: false,
      status: 'running',
      lastError: undefined,
      updatedAt: now,
    });
    this.store.upsertProject({ ...project, updatedAt: now });
    this.bus.emit({ type: 'project.upsert', project: this.store.project(project.id)! });

    const runId = newId('r');
    const input = { settings: s, sessionId, runId };
    const cmd = s.agent === 'claude' ? claudeCommand(input) : codexCommand(input);

    // rascunho (streaming) limitado a ~12 atualizações/s
    let pendingDraft: string | null = null;
    let draftTimer: NodeJS.Timeout | undefined;
    const flushDraft = () => {
      draftTimer = undefined;
      if (pendingDraft !== null) this.bus.emit({ type: 'draft', threadId, text: pendingDraft });
      pendingDraft = null;
    };

    const sink: RunSink = {
      item: (i) => this.addItem(threadId, i),
      session: (id) => {
        if (current.sessionId === id && current.sessionAccountId === accountId) return;
        const known = new Set([...(current.knownSessionIds ?? []), id]);
        current = this.saveThread({
          ...current,
          sessionId: id,
          sessionAgent: s.agent,
          sessionAccountId: accountId,
          knownSessionIds: [...known],
        });
      },
      draft: (t) => {
        pendingDraft = t;
        if (!t) {
          clearTimeout(draftTimer);
          flushDraft();
        } else if (!draftTimer) draftTimer = setTimeout(flushDraft, 80);
      },
    };
    const parser: OutputParser = s.agent === 'claude' ? new ClaudeParser(sink, runId) : new CodexParser(sink, runId);

    const child = spawnCli(cmd.bin, cmd.args, {
      cwd: project.path,
      env: this.accounts.envFor(account, s.agent),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const active: ActiveRun = { child, stopped: false };
    this.runs.set(threadId, active);

    let stderrTail = '';
    const keepTail = (d: string) => {
      stderrTail = (stderrTail + d).slice(-4000);
    };
    child.stderr!.on('data', (d) => keepTail(String(d)));
    child.stdin!.on('error', () => {});
    child.stdin!.end(text);

    const rl = readline.createInterface({ input: child.stdout! });
    rl.on('line', (line) => {
      const l = line.trim();
      if (!l) return;
      if (l.startsWith('{')) {
        try {
          parser.handle(JSON.parse(l));
          return;
        } catch (e) {
          console.error('[runner] evento inválido', e);
        }
      }
      keepTail(l + '\n');
    });

    let spawnError: string | undefined;
    child.on('error', (e: NodeJS.ErrnoException) => {
      spawnError =
        e.code === 'ENOENT'
          ? `Não encontrei o comando "${cmd.bin}". Instale o CLI do ${s.agent === 'claude' ? 'Claude Code' : 'Codex'} na máquina do servidor (ou defina ${s.agent === 'claude' ? 'CLAUDE_BIN' : 'CODEX_BIN'}).`
          : e.message;
    });

    child.on('close', (code) => {
      rl.close();
      clearTimeout(draftTimer);
      parser.finalize(active.stopped);
      sink.draft('');
      this.runs.delete(threadId);

      let lastError: string | undefined;
      if (active.stopped) {
        this.addItem(threadId, { id: newId('sys_'), kind: 'system', text: 'Interrompido.' });
      } else if (spawnError) {
        lastError = spawnError;
        this.addItem(threadId, { id: newId('err_'), kind: 'error', text: spawnError });
      } else if (!parser.reportedFinal) {
        lastError = cleanTail(stderrTail) || `O agente terminou com código ${code}.`;
        this.addItem(threadId, { id: newId('err_'), kind: 'error', text: lastError });
      }
      const latest = this.store.thread(threadId);
      if (latest) this.saveThread({ ...latest, status: lastError ? 'error' : 'idle', lastError, updatedAt: Date.now() });
    });
  }

  stop(threadId: string) {
    const r = this.runs.get(threadId);
    if (!r) return false;
    r.stopped = true;
    if (isWindows) {
      // sem sinais no Windows: encerra a árvore de processos de uma vez
      killTree(r.child);
      return true;
    }
    r.child.kill('SIGINT');
    const t1 = setTimeout(() => killTree(r.child, 'SIGTERM'), 3000);
    const t2 = setTimeout(() => killTree(r.child, 'SIGKILL'), 8000);
    r.child.once('close', () => {
      clearTimeout(t1);
      clearTimeout(t2);
    });
    return true;
  }

  stopAll() {
    for (const id of this.runs.keys()) this.stop(id);
  }
}

function deriveTitle(text: string) {
  const line = text.trim().split('\n')[0].replace(/\s+/g, ' ');
  return line.length > 60 ? line.slice(0, 57) + '…' : line || 'Nova conversa';
}

function cleanTail(s: string) {
  return s
    .split('\n')
    .filter((l) => l.trim() && !l.startsWith('WARNING: proceeding') && !/^\s+\d+: <unknown>/.test(l) && l.trim() !== 'Stack backtrace:')
    .slice(-15)
    .join('\n')
    .trim();
}
