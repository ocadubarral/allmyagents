import fs from 'node:fs';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { config } from './config.ts';
import { HttpError } from './auth.ts';
import { newId, type Store } from './store.ts';
import { isWindows, killTree, run, spawnCli, stripAnsi, type Bus } from './util.ts';
import type { Account, AccountMethod, AccountStatus, AgentKind } from '../../shared/types.ts';

const METHODS: Record<AgentKind, AccountMethod[]> = {
  claude: ['system', 'login', 'token', 'api_key'],
  codex: ['system', 'login', 'api_key', 'device'],
};

/** Variáveis que poderiam "vazar" a credencial do servidor para uma conta isolada. */
const AUTH_ENV = /^(ANTHROPIC_|CLAUDE_|CODEX_|OPENAI_)/;

export class Accounts {
  private logins = new Map<string, ChildProcess>();

  constructor(
    private store: Store,
    private bus: Bus,
  ) {}

  binFor(agent: AgentKind) {
    return agent === 'claude' ? config.claudeBin : config.codexBin;
  }

  /** Visão pública da conta (sem segredos). */
  view(a: Account): Account {
    return { ...a, loginCommand: a.method === 'login' ? this.loginCommand(a) : undefined };
  }

  list() {
    return this.store.accounts.map((a) => this.view(a));
  }

  private isManaged(a: Account | undefined): a is Account {
    return !!a && a.method !== 'system';
  }

  /**
   * Ambiente de execução do CLI para uma conta.
   * Contas isoladas recebem um diretório de configuração próprio e nenhuma
   * credencial herdada do processo do servidor.
   */
  envFor(account: Account | undefined, agent: AgentKind): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env };
    // evita que o CLI ache que está rodando dentro de outra sessão do Claude Code
    delete env.CLAUDECODE;
    delete env.CLAUDE_CODE_ENTRYPOINT;
    if (!this.isManaged(account)) return env;

    for (const k of Object.keys(env)) if (AUTH_ENV.test(k)) delete env[k];
    const dir = this.store.accountDir(account.id);
    const secret = this.store.secret(account.id);
    if (agent === 'claude') {
      env.CLAUDE_CONFIG_DIR = dir;
      if (account.method === 'token' && secret.token) env.CLAUDE_CODE_OAUTH_TOKEN = secret.token;
      if (account.method === 'api_key' && secret.apiKey) env.ANTHROPIC_API_KEY = secret.apiKey;
    } else {
      env.CODEX_HOME = dir;
    }
    return env;
  }

  /**
   * Prepara o diretório da conta. No Claude, a pasta de sessões é compartilhada
   * entre as contas isoladas, então uma conversa pode continuar mesmo trocando de conta
   * (ex.: quando uma conta atinge o limite de uso).
   */
  private ensureDirs(a: Account) {
    const dir = this.store.accountDir(a.id);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (a.agent === 'claude') {
      const shared = this.store.sharedDir('claude-projects');
      fs.mkdirSync(shared, { recursive: true });
      const link = path.join(dir, 'projects');
      if (!fs.existsSync(link)) {
        try {
          fs.symlinkSync(shared, link, process.platform === 'win32' ? 'junction' : 'dir');
        } catch {
          /* sem symlink: as sessões ficam por conta */
        }
      }
    }
  }

  /** Duas contas do mesmo agente compartilham o histórico de sessões? */
  canShareSession(agent: AgentKind, fromId: string | null, toId: string | null) {
    if (fromId === toId) return true;
    if (agent !== 'claude') return false;
    const a = this.store.account(fromId);
    const b = this.store.account(toId);
    return this.isManaged(a) && this.isManaged(b);
  }

  /** Comando para o terminal do servidor (PowerShell no Windows, shell POSIX no resto). */
  loginCommand(a: Account) {
    const dir = this.store.accountDir(a.id);
    const [envVar, bin, sub] =
      a.agent === 'claude'
        ? ['CLAUDE_CONFIG_DIR', config.claudeBin, 'auth login']
        : ['CODEX_HOME', config.codexBin, 'login'];
    if (isWindows) {
      const restore = `Remove-Item Env:${envVar}`;
      return `$env:${envVar}='${dir.replace(/'/g, "''")}'; ${bin} ${sub}; ${restore}`;
    }
    return `${envVar}="${dir}" ${bin} ${sub}`;
  }

  async create(input: { name?: string; agent: AgentKind; method: AccountMethod; secret?: string }) {
    const { agent, method } = input;
    if (agent !== 'claude' && agent !== 'codex') throw new HttpError(400, 'Agente inválido.');
    if (!METHODS[agent].includes(method)) throw new HttpError(400, 'Método de conexão inválido para este agente.');
    const secret = input.secret?.trim();
    if ((method === 'token' || method === 'api_key') && !secret) {
      throw new HttpError(400, method === 'token' ? 'Cole o token.' : 'Cole a chave de API.');
    }
    if (method === 'system' && this.store.accounts.some((a) => a.agent === agent && a.method === 'system')) {
      throw new HttpError(400, 'Já existe uma conta usando o login da máquina para este agente.');
    }

    const account: Account = {
      id: newId('acc_'),
      name: input.name?.trim() || defaultName(agent, method, this.store.accounts.length + 1),
      agent,
      method,
      createdAt: Date.now(),
    };
    if (method !== 'system') this.ensureDirs(account);

    if (agent === 'claude' && method === 'token') this.store.setSecret(account.id, { token: secret });
    if (agent === 'claude' && method === 'api_key') this.store.setSecret(account.id, { apiKey: secret });
    if (agent === 'codex' && method === 'api_key') {
      const r = await run(config.codexBin, ['login', '--with-api-key'], {
        env: this.envFor(account, 'codex'),
        input: secret + '\n',
        timeoutMs: 60_000,
      });
      if (r.code !== 0) {
        fs.rmSync(this.store.accountDir(account.id), { recursive: true, force: true });
        throw new HttpError(400, `O Codex recusou a chave: ${cleanOutput(r.stderr || r.stdout) || `código ${r.code}`}`);
      }
    }

    this.store.upsertAccount(account);
    await this.check(account.id);
    return this.view(this.store.account(account.id)!);
  }

  rename(id: string, name: string) {
    const a = this.store.account(id);
    if (!a) throw new HttpError(404, 'Conta não encontrada.');
    a.name = name.trim() || a.name;
    this.store.upsertAccount(a);
    this.bus.emit({ type: 'account.upsert', account: this.view(a) });
    return this.view(a);
  }

  /** Atualiza o token / chave de uma conta existente. */
  async updateSecret(id: string, secret: string) {
    const a = this.store.account(id);
    if (!a) throw new HttpError(404, 'Conta não encontrada.');
    if (a.agent === 'claude' && a.method === 'token') this.store.setSecret(id, { token: secret.trim() });
    else if (a.agent === 'claude' && a.method === 'api_key') this.store.setSecret(id, { apiKey: secret.trim() });
    else if (a.agent === 'codex' && a.method === 'api_key') {
      const r = await run(config.codexBin, ['login', '--with-api-key'], {
        env: this.envFor(a, 'codex'),
        input: secret.trim() + '\n',
        timeoutMs: 60_000,
      });
      if (r.code !== 0) throw new HttpError(400, `O Codex recusou a chave: ${cleanOutput(r.stderr || r.stdout)}`);
    } else throw new HttpError(400, 'Esta conta não usa token nem chave.');
    return this.check(id);
  }

  remove(id: string) {
    this.cancelLogin(id);
    this.store.deleteAccount(id);
    this.bus.emit({ type: 'account.delete', id });
  }

  async check(id: string): Promise<Account> {
    const a = this.store.account(id);
    if (!a) throw new HttpError(404, 'Conta não encontrada.');
    a.status = await this.status(a);
    this.store.upsertAccount(a);
    const view = this.view(a);
    this.bus.emit({ type: 'account.upsert', account: view });
    return view;
  }

  private async status(a: Account): Promise<AccountStatus> {
    const env = this.envFor(a, a.agent);
    const now = Date.now();
    if (a.agent === 'claude') {
      const r = await run(config.claudeBin, ['auth', 'status', '--json'], { env, timeoutMs: 20_000 });
      try {
        const j = JSON.parse(r.stdout) as Record<string, unknown>;
        const parts = [j.authMethod, j.email ?? j.emailAddress, j.subscriptionType].filter((x) => x && x !== 'none');
        return { loggedIn: !!j.loggedIn, detail: parts.join(' · ') || undefined, checkedAt: now };
      } catch {
        return { loggedIn: false, detail: cleanOutput(r.stderr || r.stdout) || 'CLI não encontrado', checkedAt: now };
      }
    }
    const r = await run(config.codexBin, ['login', 'status'], { env, timeoutMs: 20_000 });
    return {
      loggedIn: r.code === 0,
      detail: cleanOutput(r.stdout + '\n' + r.stderr) || undefined,
      checkedAt: now,
    };
  }

  /**
   * Login com a conta (assinatura), conduzido pela interface; a saída aparece ao vivo.
   * - Claude: `claude auth login` mostra um link; quem não está na máquina do servidor
   *   cola de volta o código exibido pelo site (ver submitLoginCode).
   * - Codex: `codex login --device-auth` mostra um link e um código para digitar no site.
   */
  startLogin(id: string) {
    const a = this.store.account(id);
    if (!a) throw new HttpError(404, 'Conta não encontrada.');
    if (a.method === 'system' || a.method === 'api_key' || a.method === 'token') {
      throw new HttpError(400, 'Esta conta não usa login pela interface.');
    }
    this.cancelLogin(id);
    const [bin, args] =
      a.agent === 'claude'
        ? [config.claudeBin, ['auth', 'login', '--claudeai']]
        : [config.codexBin, ['login', '--device-auth']];
    const child = spawnCli(bin, args, {
      env: this.envFor(a, a.agent),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdin!.on('error', () => {});
    this.logins.set(id, child);
    const onData = (d: Buffer) => {
      for (const line of stripAnsi(d.toString()).split(/\r?\n/)) {
        if (line.trim() && !line.startsWith('WARNING: proceeding')) {
          this.bus.emit({ type: 'login.output', accountId: id, line });
        }
      }
    };
    child.stdout!.on('data', onData);
    child.stderr!.on('data', onData);
    const timer = setTimeout(() => killTree(child), 15 * 60_000);
    const finish = async (ok: boolean) => {
      clearTimeout(timer);
      if (this.logins.get(id) === child) this.logins.delete(id);
      await this.check(id).catch(() => {});
      this.bus.emit({ type: 'login.done', accountId: id, ok });
    };
    child.on('error', (e) => {
      this.bus.emit({ type: 'login.output', accountId: id, line: `Erro ao iniciar o ${bin}: ${e.message}` });
      void finish(false);
    });
    child.on('close', (code) => void finish(code === 0));
  }

  /** Envia ao `claude auth login` o código que o site mostrou depois do login. */
  submitLoginCode(id: string, code: string) {
    const child = this.logins.get(id);
    if (!child || child.exitCode !== null) throw new HttpError(400, 'Nenhum login em andamento. Clique em “Fazer login” de novo.');
    if (!code.trim()) throw new HttpError(400, 'Cole o código.');
    child.stdin!.write(code.trim() + '\n');
  }

  cancelLogin(id: string) {
    const c = this.logins.get(id);
    if (c) {
      this.logins.delete(id);
      killTree(c);
    }
  }
}

function cleanOutput(s: string) {
  return stripAnsi(s)
    .split('\n')
    .filter((l) => l.trim() && !l.startsWith('WARNING: proceeding'))
    .join('\n')
    .trim()
    .slice(0, 500);
}

function defaultName(agent: AgentKind, method: AccountMethod, n: number) {
  const base = agent === 'claude' ? 'Claude' : 'Codex';
  if (method === 'system') return `${base} (login da máquina)`;
  if (method === 'api_key') return `${base} API #${n}`;
  return `${base} #${n}`;
}
