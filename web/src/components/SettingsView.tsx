import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api, errMsg } from '../api.ts';
import { useAppState } from '../state.tsx';
import { AgentBadge, timeAgo, TopBar } from './ui.tsx';
import type { Account, AccountMethod, AgentKind, DeviceSession } from '../../../shared/types.ts';

const METHOD_INFO: Record<AgentKind, { method: AccountMethod; title: string; help: ReactNode; secret?: string }[]> = {
  claude: [
    {
      method: 'token',
      title: 'Token da assinatura (Pro/Max)',
      help: (
        <>
          Em qualquer computador com o Claude Code, rode <code>claude setup-token</code>, faça login no navegador e cole aqui o
          token gerado. Repita com outra conta para conectar várias assinaturas.
        </>
      ),
      secret: 'Token (sk-ant-oat…)',
    },
    {
      method: 'api_key',
      title: 'Chave de API (Console Anthropic)',
      help: <>Cobrança por uso via console.anthropic.com.</>,
      secret: 'Chave de API (sk-ant-api…)',
    },
    {
      method: 'login',
      title: 'Login pelo terminal do servidor',
      help: <>Cria uma configuração isolada; depois você roda um comando no terminal do servidor para fazer login.</>,
    },
    {
      method: 'system',
      title: 'Login já existente na máquina',
      help: <>Usa o login que o Claude Code já tem no servidor (~/.claude).</>,
    },
  ],
  codex: [
    {
      method: 'device',
      title: 'Conta ChatGPT (código de dispositivo)',
      help: <>Mostramos um link e um código: abra o link em qualquer dispositivo, entre na sua conta e digite o código.</>,
    },
    {
      method: 'api_key',
      title: 'Chave de API da OpenAI',
      help: <>Cobrança por uso via platform.openai.com.</>,
      secret: 'Chave de API (sk-…)',
    },
    {
      method: 'login',
      title: 'Login pelo terminal do servidor',
      help: <>Cria uma configuração isolada (CODEX_HOME); depois você roda um comando no terminal do servidor.</>,
    },
    {
      method: 'system',
      title: 'Login já existente na máquina',
      help: <>Usa o login que o Codex já tem no servidor (~/.codex).</>,
    },
  ],
};

const METHOD_LABEL: Record<AccountMethod, string> = {
  token: 'Token de assinatura',
  api_key: 'Chave de API',
  login: 'Login pelo terminal',
  system: 'Login da máquina',
  device: 'Conta ChatGPT',
};

export function SettingsView({ onMenu }: { onMenu: () => void }) {
  const { state } = useAppState();
  const accounts = Object.values(state.accounts).sort((a, b) => a.createdAt - b.createdAt);
  const [adding, setAdding] = useState(accounts.length === 0);

  return (
    <div className="view">
      <TopBar onMenu={onMenu}>
        <span className="title-btn">Contas e configurações</span>
      </TopBar>
      <div className="page">
        <section className="card">
          <div className="card-head">
            <h3>Contas conectadas</h3>
            {!adding && (
              <button className="btn primary small" onClick={() => setAdding(true)}>
                + Conectar conta
              </button>
            )}
          </div>
          <p className="muted small">
            Cada conta roda isolada. Em cada conversa você escolhe qual conta usar — útil para alternar quando uma atinge o limite.
          </p>
          {adding && <AddAccount onDone={() => setAdding(false)} />}
          <div className="account-list">
            {accounts.map((a) => (
              <AccountCard key={a.id} account={a} />
            ))}
            {accounts.length === 0 && !adding && <p className="muted">Nenhuma conta conectada.</p>}
          </div>
        </section>

        <AgentsSection />
        <DevicesSection />
        <SecuritySection />
      </div>
    </div>
  );
}

function AddAccount({ onDone }: { onDone: () => void }) {
  const { dispatch } = useAppState();
  const [agent, setAgent] = useState<AgentKind>('claude');
  const [method, setMethod] = useState<AccountMethod>('token');
  const [name, setName] = useState('');
  const [secret, setSecret] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const info = METHOD_INFO[agent].find((m) => m.method === method) ?? METHOD_INFO[agent][0];

  const pickAgent = (a: AgentKind) => {
    setAgent(a);
    setMethod(METHOD_INFO[a][0].method);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const acc = await api<Account>('/api/accounts', { body: { agent, method: info.method, name, secret } });
      if (acc.agent === 'codex' && acc.method === 'device') {
        dispatch({ type: 'login.start', accountId: acc.id });
        await api(`/api/accounts/${acc.id}/device-login`, { body: {} });
      }
      onDone();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="form add-account" onSubmit={submit}>
      <div className="segmented">
        <button type="button" className={agent === 'claude' ? 'on' : ''} onClick={() => pickAgent('claude')}>
          Claude Code
        </button>
        <button type="button" className={agent === 'codex' ? 'on' : ''} onClick={() => pickAgent('codex')}>
          Codex
        </button>
      </div>

      <div className="methods">
        {METHOD_INFO[agent].map((m) => (
          <label key={m.method} className={`method ${info.method === m.method ? 'on' : ''}`}>
            <input type="radio" name="method" checked={info.method === m.method} onChange={() => setMethod(m.method)} />
            <div>
              <strong>{m.title}</strong>
              <div className="muted small">{m.help}</div>
            </div>
          </label>
        ))}
      </div>

      <label>
        Nome da conta
        <input placeholder="Ex.: Pessoal, Trabalho, Max #2" value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      {info.secret && (
        <label>
          {info.secret}
          <input
            type="password"
            autoComplete="off"
            className="mono"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
          />
          <span className="muted tiny">Guardado só no servidor (arquivo com permissão restrita); nunca volta para o navegador.</span>
        </label>
      )}
      {error && <div className="form-error">{error}</div>}
      <div className="form-actions">
        <button type="button" className="btn" onClick={onDone}>
          Cancelar
        </button>
        <button className="btn primary" disabled={busy || (!!info.secret && !secret.trim())}>
          {busy ? 'Conectando…' : 'Conectar'}
        </button>
      </div>
    </form>
  );
}

function CopyField({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="row">
      <input className="mono small" readOnly value={value} onFocus={(e) => e.target.select()} />
      <button
        type="button"
        className="btn small"
        onClick={() =>
          navigator.clipboard
            ?.writeText(value)
            .then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            })
            .catch(() => {})
        }
      >
        {copied ? 'Copiado' : 'Copiar'}
      </button>
    </div>
  );
}

/** Transforma URLs da saída do login em links clicáveis. */
function Linkify({ text }: { text: string }) {
  const parts = text.split(/(https?:\/\/\S+)/g);
  return (
    <>
      {parts.map((p, i) =>
        /^https?:\/\//.test(p) ? (
          <a key={i} href={p} target="_blank" rel="noopener noreferrer">
            {p}
          </a>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  );
}

function AccountCard({ account }: { account: Account }) {
  const { state, dispatch } = useAppState();
  const [busy, setBusy] = useState('');
  const login = state.loginOutput[account.id];

  const act = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    try {
      await fn();
    } catch (e) {
      alert(errMsg(e));
    } finally {
      setBusy('');
    }
  };

  const rename = () => {
    const name = prompt('Nome da conta:', account.name);
    if (name?.trim()) void act('rename', () => api(`/api/accounts/${account.id}`, { method: 'PATCH', body: { name } }));
  };
  const updateSecret = () => {
    const secret = prompt(account.method === 'token' ? 'Novo token:' : 'Nova chave de API:');
    if (secret?.trim()) void act('secret', () => api(`/api/accounts/${account.id}`, { method: 'PATCH', body: { secret } }));
  };
  const remove = () => {
    if (!confirm(`Remover a conta "${account.name}"? As conversas que a usam passam para o login da máquina.`)) return;
    void act('remove', () => api(`/api/accounts/${account.id}`, { method: 'DELETE' }));
  };
  const deviceLogin = () =>
    act('device', async () => {
      dispatch({ type: 'login.start', accountId: account.id });
      await api(`/api/accounts/${account.id}/device-login`, { body: {} });
    });

  const st = account.status;
  return (
    <div className="account">
      <div className="account-head">
        <AgentBadge agent={account.agent} />
        <button className="title-btn" onClick={rename}>
          {account.name}
        </button>
        <span className={`pill ${st?.loggedIn ? 'ok' : 'bad'}`}>{st ? (st.loggedIn ? 'Conectada' : 'Desconectada') : '…'}</span>
      </div>
      <div className="muted small">
        {METHOD_LABEL[account.method]}
        {st?.detail ? ` · ${st.detail}` : ''}
        {st ? ` · verificada ${timeAgo(st.checkedAt)}` : ''}
      </div>

      {account.method === 'login' && account.loginCommand && !st?.loggedIn && (
        <div className="login-help">
          <div className="small">Rode no terminal do servidor e depois clique em “Verificar”:</div>
          <CopyField value={account.loginCommand} />
        </div>
      )}

      {login && (
        <div className="login-output">
          <pre className="mono small">
            {login.lines.length ? login.lines.map((l, i) => (
              <div key={i}>
                <Linkify text={l} />
              </div>
            )) : 'Iniciando…'}
          </pre>
          {login.running ? (
            <div className="row">
              <span className="spinner" /> <span className="small">Aguardando você concluir o login no navegador…</span>
              <button className="btn small" onClick={() => api(`/api/accounts/${account.id}/cancel-login`, { body: {} })}>
                Cancelar
              </button>
            </div>
          ) : (
            <div className={`small ${login.ok ? 'ok-text' : 'bad-text'}`}>{login.ok ? 'Login concluído.' : 'Login não concluído.'}</div>
          )}
        </div>
      )}

      <div className="row wrap">
        <button className="btn small" disabled={!!busy} onClick={() => act('check', () => api(`/api/accounts/${account.id}/check`, { body: {} }))}>
          {busy === 'check' ? 'Verificando…' : 'Verificar'}
        </button>
        {account.agent === 'codex' && account.method !== 'system' && account.method !== 'api_key' && (
          <button className="btn small" disabled={!!busy || login?.running} onClick={deviceLogin}>
            {st?.loggedIn ? 'Refazer login' : 'Fazer login'}
          </button>
        )}
        {(account.method === 'token' || account.method === 'api_key') && (
          <button className="btn small" disabled={!!busy} onClick={updateSecret}>
            Trocar {account.method === 'token' ? 'token' : 'chave'}
          </button>
        )}
        <button className="btn small danger" disabled={!!busy} onClick={remove}>
          Remover
        </button>
      </div>
    </div>
  );
}

function AgentsSection() {
  const { state } = useAppState();
  const [busy, setBusy] = useState(false);
  const refresh = async () => {
    setBusy(true);
    await api('/api/catalog?refresh=1').catch((e) => alert(errMsg(e)));
    setBusy(false);
  };
  return (
    <section className="card">
      <div className="card-head">
        <h3>Agentes no servidor</h3>
        <button className="btn small" onClick={refresh} disabled={busy}>
          {busy ? 'Verificando…' : 'Verificar de novo'}
        </button>
      </div>
      <ul className="agent-list">
        {state.catalogs.map((c) => (
          <li key={c.agent}>
            <AgentBadge agent={c.agent} />
            <span className={`pill ${c.available ? 'ok' : 'bad'}`}>{c.available ? 'Instalado' : 'Não encontrado'}</span>
            <span className="muted small mono">
              {c.available ? c.version : `${c.bin}: ${c.error ?? ''}`} · {c.models.length} modelos
            </span>
          </li>
        ))}
      </ul>
      <p className="muted tiny">
        Instalação: <code>npm i -g @anthropic-ai/claude-code</code> e <code>npm i -g @openai/codex</code>. Caminhos personalizados:
        variáveis CLAUDE_BIN e CODEX_BIN.
      </p>
    </section>
  );
}

function DevicesSection() {
  const [devices, setDevices] = useState<DeviceSession[]>([]);
  const load = useCallback(() => api<DeviceSession[]>('/api/auth/devices').then(setDevices).catch(() => {}), []);
  useEffect(() => {
    void load();
  }, [load]);

  const revoke = async (d: DeviceSession) => {
    if (!confirm(`Desconectar "${d.name}"?`)) return;
    await api(`/api/auth/devices/${d.id}`, { method: 'DELETE' }).catch((e) => alert(errMsg(e)));
    void load();
  };
  const revokeOthers = async () => {
    if (!confirm('Desconectar todos os outros dispositivos?')) return;
    await api('/api/auth/devices/revoke-others', { body: {} }).catch((e) => alert(errMsg(e)));
    void load();
  };

  return (
    <section className="card">
      <div className="card-head">
        <h3>Dispositivos conectados</h3>
        {devices.length > 1 && (
          <button className="btn small" onClick={revokeOthers}>
            Desconectar os outros
          </button>
        )}
      </div>
      <ul className="device-list">
        {devices.map((d) => (
          <li key={d.id}>
            <span>
              {d.name} {d.current && <span className="pill ok">este</span>}
            </span>
            <span className="muted small">ativo {timeAgo(d.lastSeenAt)}</span>
            {!d.current && (
              <button className="btn small" onClick={() => revoke(d)}>
                Desconectar
              </button>
            )}
          </li>
        ))}
      </ul>
      <p className="muted tiny">
        Para acessar de outros dispositivos, abra o endereço do servidor (na mesma rede, ou de qualquer lugar via Tailscale / Cloudflare
        Tunnel — veja o README) e entre com a sua senha.
      </p>
    </section>
  );
}

function SecuritySection() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [msg, setMsg] = useState('');

  const change = async (e: FormEvent) => {
    e.preventDefault();
    setMsg('');
    try {
      await api('/api/auth/password', { body: { current, next } });
      setCurrent('');
      setNext('');
      setMsg('Senha alterada.');
    } catch (err) {
      setMsg(errMsg(err));
    }
  };

  const logout = async () => {
    await api('/api/auth/logout', { body: {} }).catch(() => {});
    location.reload();
  };

  return (
    <section className="card">
      <h3>Segurança</h3>
      <form className="form inline-form" onSubmit={change}>
        <input type="password" autoComplete="current-password" placeholder="Senha atual" value={current} onChange={(e) => setCurrent(e.target.value)} />
        <input type="password" autoComplete="new-password" placeholder="Nova senha (mín. 8)" value={next} onChange={(e) => setNext(e.target.value)} />
        <button className="btn" disabled={!current || next.length < 8}>
          Trocar senha
        </button>
      </form>
      {msg && <div className="small pad-t">{msg}</div>}
      <div className="pad-t">
        <button className="btn danger" onClick={logout}>
          Sair deste dispositivo
        </button>
      </div>
    </section>
  );
}
