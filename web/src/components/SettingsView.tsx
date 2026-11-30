import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api, errMsg } from '../api.ts';
import { useAppState } from '../state.tsx';
import { AgentBadge, timeAgo, TopBar } from './ui.tsx';
import type { Account, AccountMethod, AgentKind, DeviceSession, ImportStatus } from '../../../shared/types.ts';

const METHOD_INFO: Record<AgentKind, { method: AccountMethod; title: string; help: ReactNode; secret?: string }[]> = {
  claude: [
    {
      method: 'login',
      title: 'Entrar com a conta Claude (Pro/Max) — recomendado',
      help: (
        <>
          Mostramos um link: abra em qualquer dispositivo, entre na sua conta e cole aqui o código que aparecer. Repita com outra
          conta para conectar várias assinaturas.
        </>
      ),
    },
    {
      method: 'system',
      title: 'Login já existente na máquina',
      help: <>Usa a conta em que o Claude Code já está logado no servidor (~/.claude).</>,
    },
    {
      method: 'token',
      title: 'Token da assinatura (alternativa)',
      help: (
        <>
          Gerado com <code>claude setup-token</code> em qualquer computador; também usa a assinatura, sem API.
        </>
      ),
      secret: 'Token (sk-ant-oat…)',
    },
    {
      method: 'api_key',
      title: 'Chave de API (cobrança por uso)',
      help: <>Só se você quiser pagar por uso via console.anthropic.com.</>,
      secret: 'Chave de API (sk-ant-api…)',
    },
  ],
  codex: [
    {
      method: 'device',
      title: 'Entrar com a conta ChatGPT — recomendado',
      help: <>Mostramos um link e um código: abra o link em qualquer dispositivo, entre na sua conta e digite o código.</>,
    },
    {
      method: 'system',
      title: 'Login já existente na máquina',
      help: <>Usa a conta em que o Codex já está logado no servidor (~/.codex).</>,
    },
    {
      method: 'api_key',
      title: 'Chave de API da OpenAI (cobrança por uso)',
      help: <>Só se você quiser pagar por uso via platform.openai.com.</>,
      secret: 'Chave de API (sk-…)',
    },
  ],
};

const METHOD_LABEL: Record<AccountMethod, string> = {
  token: 'Token de assinatura',
  api_key: 'Chave de API',
  login: 'Conta Claude',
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

        <ImportSection />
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
  const [method, setMethod] = useState<AccountMethod>('login');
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
      if (acc.method === 'device' || acc.method === 'login') {
        dispatch({ type: 'login.start', accountId: acc.id });
        await api(`/api/accounts/${acc.id}/login`, { body: {} });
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
  const startLogin = () =>
    act('login', async () => {
      dispatch({ type: 'login.start', accountId: account.id });
      await api(`/api/accounts/${account.id}/login`, { body: {} });
    });
  const [code, setCode] = useState('');
  const sendCode = () =>
    act('code', async () => {
      await api(`/api/accounts/${account.id}/login-code`, { body: { code } });
      setCode('');
    });
  const canLogin = account.method === 'login' || account.method === 'device';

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

      {login && (
        <div className="login-output">
          {login.running && (
            <ol className="login-steps small">
              <li>Abra o link abaixo (em qualquer dispositivo) e entre na sua conta.</li>
              {account.agent === 'claude' ? (
                <li>Se o site mostrar um código, cole aqui embaixo. Se você estiver no próprio computador do servidor, o login pode concluir sozinho.</li>
              ) : (
                <li>Digite no site o código mostrado abaixo.</li>
              )}
            </ol>
          )}
          <pre className="mono small">
            {login.lines.length
              ? login.lines.map((l, i) => (
                  <div key={i}>
                    <Linkify text={l} />
                  </div>
                ))
              : 'Iniciando…'}
          </pre>
          {login.running && account.agent === 'claude' && (
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault();
                void sendCode();
              }}
            >
              <input className="mono small" placeholder="Cole o código aqui" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" />
              <button className="btn small primary" disabled={!code.trim() || busy === 'code'}>
                Enviar código
              </button>
            </form>
          )}
          {login.running ? (
            <div className="row">
              <span className="spinner" /> <span className="small">Aguardando você concluir o login…</span>
              <button className="btn small" onClick={() => api(`/api/accounts/${account.id}/cancel-login`, { body: {} })}>
                Cancelar
              </button>
            </div>
          ) : (
            <div className={`small ${login.ok ? 'ok-text' : 'bad-text'}`}>
              {login.ok ? 'Login concluído.' : 'Login não concluído. Clique em “Fazer login” para tentar de novo.'}
            </div>
          )}
        </div>
      )}

      {account.method === 'login' && account.loginCommand && !st?.loggedIn && !login?.running && (
        <details className="login-help small">
          <summary>Prefere fazer o login pelo terminal do servidor?</summary>
          <div className="pad-t">Rode este comando no servidor e depois clique em “Verificar”:</div>
          <CopyField value={account.loginCommand} />
        </details>
      )}

      <div className="row wrap">
        <button className="btn small" disabled={!!busy} onClick={() => act('check', () => api(`/api/accounts/${account.id}/check`, { body: {} }))}>
          {busy === 'check' ? 'Verificando…' : 'Verificar'}
        </button>
        {canLogin && (
          <button className={`btn small ${st?.loggedIn ? '' : 'primary'}`} disabled={!!busy || login?.running} onClick={startLogin}>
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

function ImportSection() {
  const [st, setSt] = useState<ImportStatus | null>(null);
  const [busy, setBusy] = useState('');
  const load = useCallback(() => api<ImportStatus>('/api/import/status').then(setSt).catch(() => {}), []);
  useEffect(() => {
    void load();
    const t = setInterval(load, 20_000);
    return () => clearInterval(t);
  }, [load]);

  const run = async (label: string, path: string) => {
    setBusy(label);
    try {
      setSt(await api<ImportStatus>(path, { body: {} }));
    } catch (e) {
      alert(errMsg(e));
    } finally {
      setBusy('');
    }
  };

  if (!st) return null;
  const ignored = st.ignoredProjects + st.ignoredSessions;
  return (
    <section className="card">
      <div className="card-head">
        <h3>Importação automática</h3>
        <button className="btn small" disabled={!!busy || !st.enabled} onClick={() => run('scan', '/api/import/scan')}>
          {busy === 'scan' ? 'Verificando…' : 'Verificar agora'}
        </button>
      </div>
      {st.enabled ? (
        <>
          <p className="muted small">
            Projetos e conversas que você cria direto no Claude Code ou no Codex (terminal, IDE) aparecem aqui sozinhos, verificados a cada 20
            segundos. Conversas importadas podem ser continuadas com qualquer conta conectada.
          </p>
          <p className="small">
            {st.threadsImported} conversa(s) importada(s) de {st.sessionsFound} sessão(ões) encontrada(s)
            {st.lastScanAt ? ` · última verificação ${timeAgo(st.lastScanAt)}` : ''}
          </p>
          <ul className="agent-list">
            {st.sources.map((s) => (
              <li key={s.path}>
                <AgentBadge agent={s.agent} />
                <span className="muted small mono">{s.path}</span>
                {!s.exists && <span className="muted tiny">(ainda não existe)</span>}
              </li>
            ))}
          </ul>
          {ignored > 0 && (
            <p className="small">
              {st.ignoredProjects} projeto(s) e {st.ignoredSessions} conversa(s) que você removeu não são importados de novo.{' '}
              <button className="link" disabled={!!busy} onClick={() => run('clear', '/api/import/clear-ignored')}>
                Importar de novo
              </button>
            </p>
          )}
        </>
      ) : (
        <p className="muted small">Desativada (ALLMYAGENTS_IMPORT=0).</p>
      )}
    </section>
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
