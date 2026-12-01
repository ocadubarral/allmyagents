import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api, errMsg, hostApi } from '../api.ts';
import { useAppState, useCatalogs } from '../state.tsx';
import { AgentBadge, platformLabel, timeAgo, TopBar } from './ui.tsx';
import type { Account, AccountMethod, AgentKind, DeviceSession, Host, ImportStatus, RelayStatus } from '../../../shared/types.ts';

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
  const { state, cloud } = useAppState();
  const accounts = Object.values(state.accounts).sort((a, b) => a.createdAt - b.createdAt);
  const multi = state.hosts.length > 1;
  const online = state.hosts.filter((h) => h.online);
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
            {multi
              ? state.hosts.map((h) => {
                  const list = accounts.filter((a) => a.hostId === h.id);
                  return list.length ? (
                    <div key={h.id} className="account-group">
                      <div className="host-head">
                        <span className={`conn ${h.online ? 'on' : 'idle'}`} />
                        <span className="host-name">{h.name}</span>
                      </div>
                      {list.map((a) => (
                        <AccountCard key={a.id} account={a} offline={!h.online} />
                      ))}
                    </div>
                  ) : null;
                })
              : accounts.map((a) => <AccountCard key={a.id} account={a} />)}
            {accounts.length === 0 && !adding && <p className="muted">Nenhuma conta conectada.</p>}
          </div>
        </section>

        <UpdatesSection />
        <ComputersSection cloud={cloud} />
        {online.map((h) => (
          <ImportSection key={`imp-${h.id}`} host={h} multi={multi} />
        ))}
        {online.map((h) => (
          <AgentsSection key={`ag-${h.id}`} host={h} multi={multi} />
        ))}
        {/* no app desktop o servidor só aceita este computador: a lista de dispositivos não se aplica */}
        {(cloud || !window.amaDesktop) && <DevicesSection />}
        <SecuritySection />
      </div>
    </div>
  );
}

function AddAccount({ onDone }: { onDone: () => void }) {
  const { state, dispatch } = useAppState();
  const onlineHosts = state.hosts.filter((h) => h.online);
  const [hostId, setHostId] = useState(onlineHosts[0]?.id ?? 'local');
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
      const acc = await hostApi<Account>(hostId, '/api/accounts', { body: { agent, method: info.method, name, secret } });
      if (acc.method === 'device' || acc.method === 'login') {
        dispatch({ type: 'login.start', accountId: acc.id });
        await hostApi(hostId, `/api/accounts/${acc.id}/login`, { body: {} });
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
      {onlineHosts.length > 1 && (
        <label>
          Em qual computador?
          <select value={hostId} onChange={(e) => setHostId(e.target.value)}>
            {onlineHosts.map((h) => (
              <option key={h.id} value={h.id}>
                {h.name}
              </option>
            ))}
          </select>
          <span className="muted tiny">Cada computador tem as próprias contas, porque é nele que o agente roda.</span>
        </label>
      )}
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

function AccountCard({ account, offline }: { account: Account; offline?: boolean }) {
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
    if (name?.trim()) void act('rename', () => hostApi(account.hostId, `/api/accounts/${account.id}`, { method: 'PATCH', body: { name } }));
  };
  const updateSecret = () => {
    const secret = prompt(account.method === 'token' ? 'Novo token:' : 'Nova chave de API:');
    if (secret?.trim()) void act('secret', () => hostApi(account.hostId, `/api/accounts/${account.id}`, { method: 'PATCH', body: { secret } }));
  };
  const remove = () => {
    if (!confirm(`Remover a conta "${account.name}"? As conversas que a usam passam para o login da máquina.`)) return;
    void act('remove', () => hostApi(account.hostId, `/api/accounts/${account.id}`, { method: 'DELETE' }));
  };
  const startLogin = () =>
    act('login', async () => {
      dispatch({ type: 'login.start', accountId: account.id });
      await hostApi(account.hostId, `/api/accounts/${account.id}/login`, { body: {} });
    });
  const [code, setCode] = useState('');
  const sendCode = () =>
    act('code', async () => {
      await hostApi(account.hostId, `/api/accounts/${account.id}/login-code`, { body: { code } });
      setCode('');
    });
  const canLogin = (account.method === 'login' || account.method === 'device') && !offline;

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
              <button className="btn small" onClick={() => hostApi(account.hostId, `/api/accounts/${account.id}/cancel-login`, { body: {} })}>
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
        <button className="btn small" disabled={!!busy} onClick={() => act('check', () => hostApi(account.hostId, `/api/accounts/${account.id}/check`, { body: {} }))}>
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

interface Found {
  agent: AgentKind;
  sessionId: string;
  title: string;
  folder: string;
  status: 'importada' | 'fora';
  reason?: string;
  threadId?: string;
}

/** "Cadê a minha conversa?": procura nos arquivos deste computador e explica. */
function FindConversation({ hostId }: { hostId: string }) {
  const [q, setQ] = useState('');
  // veio do atalho "Não achou uma conversa?" da tela inicial
  const inputRef = useCallback((el: HTMLInputElement | null) => {
    if (!el || sessionStorage.getItem('ama.focusFind') !== '1') return;
    sessionStorage.removeItem('ama.focusFind');
    setTimeout(() => {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.focus();
    }, 150);
  }, []);
  const [results, setResults] = useState<Found[] | null>(null);
  const [busy, setBusy] = useState('');

  const search = async (e?: FormEvent) => {
    e?.preventDefault();
    if (q.trim().length < 2) return;
    setResults(await hostApi<Found[]>(hostId, `/api/import/search?q=${encodeURIComponent(q.trim())}`).catch(() => []));
  };
  const bring = async (f: Found) => {
    setBusy(f.sessionId);
    try {
      const r = await hostApi<{ threadId: string | null }>(hostId, '/api/import/force', { body: { agent: f.agent, sessionId: f.sessionId } });
      if (r.threadId) location.hash = `/t/${r.threadId}`;
      else await search();
    } catch (err) {
      alert(errMsg(err));
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="find">
      <form className="row" onSubmit={search}>
        <input ref={inputRef} placeholder="Não achou uma conversa? Digite parte do nome ou da pasta" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn small" disabled={q.trim().length < 2}>
          Procurar
        </button>
      </form>
      {results && results.length === 0 && (
        <p className="muted small">
          Não encontrei “{q}” nas conversas guardadas neste computador. Se ela foi feita na nuvem (claude.ai/code), ela não fica aqui.
        </p>
      )}
      {results && results.length > 0 && (
        <ul className="find-list">
          {results.map((f) => (
            <li key={f.sessionId}>
              <div className="find-main">
                <strong>{f.title}</strong>
                <span className="muted tiny mono">{f.folder}</span>
                {f.status === 'fora' && <span className="small bad-text">Fora da lista: {f.reason}</span>}
              </div>
              {f.status === 'importada' ? (
                <a className="btn small" href={`#/t/${f.threadId}`}>
                  Abrir
                </a>
              ) : (
                <button className="btn small primary" disabled={busy === f.sessionId} onClick={() => bring(f)}>
                  {busy === f.sessionId ? 'Trazendo…' : 'Trazer mesmo assim'}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ImportSection({ host, multi }: { host: Host; multi: boolean }) {
  const [st, setSt] = useState<ImportStatus | null>(null);
  const [busy, setBusy] = useState('');
  const load = useCallback(() => hostApi<ImportStatus>(host.id, '/api/import/status').then(setSt).catch(() => {}), [host.id]);
  useEffect(() => {
    void load();
    const t = setInterval(load, 20_000);
    return () => clearInterval(t);
  }, [load]);

  const run = async (label: string, path: string) => {
    setBusy(label);
    try {
      setSt(await hostApi<ImportStatus>(host.id, path, { body: {} }));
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
        <h3>Importação automática{multi ? ` · ${host.name}` : ''}</h3>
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
          {st.breakdown ? (
            <div className="breakdown">
              <div>
                <strong>{st.breakdown.imported}</strong> conversa(s) suas aparecem aqui
                {st.lastScanAt ? <span className="muted"> · verificado {timeAgo(st.lastScanAt)}</span> : null}
              </div>
              {st.breakdown.automated + st.breakdown.repeated + st.breakdown.temp > 0 && (
                <div className="muted small">
                  Ficaram de fora por não serem conversas suas:{' '}
                  {[
                    st.breakdown.automated && `${st.breakdown.automated} de programas, rotinas agendadas ou Cowork`,
                    st.breakdown.repeated && `${st.breakdown.repeated} de robôs (o mesmo texto repetido várias vezes)`,
                    st.breakdown.temp && `${st.breakdown.temp} em pastas temporárias`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              )}
              {st.breakdown.hidden > 0 && <div className="muted small">{st.breakdown.hidden} de projetos ou conversas que você ocultou.</div>}
            </div>
          ) : (
            <p className="small">Verificando…</p>
          )}
          <FindConversation hostId={host.id} />
          <p className="muted tiny">
            Só aparecem conversas guardadas neste computador. Sessões do Claude Code na nuvem (claude.ai/code) ficam na sua conta da
            Anthropic e não podem ser importadas.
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

const UPDATE_TEXT: Record<string, string> = {
  idle: 'Você está na versão mais recente.',
  checking: 'Procurando atualizações…',
  downloading: 'Baixando a versão nova…',
  waiting: 'Atualização pronta: será aplicada quando os agentes terminarem o que estão fazendo.',
  restarting: 'Atualizando… a tela recarrega em instantes.',
  'needs-app': 'Há uma versão nova do app completo: ele vai se reinstalar sozinho em breve.',
  error: 'Não consegui verificar agora.',
};

function UpdatesSection() {
  const { state } = useAppState();
  const hostId = state.hosts.find((h) => h.local)?.id ?? 'local';
  const st = state.appStatus[hostId];
  const [busy, setBusy] = useState(false);
  if (!st || !st.canUpdate) return null;
  const check = async () => {
    setBusy(true);
    await hostApi(hostId, '/api/app/check', { body: {} }).catch(() => {});
    setBusy(false);
  };
  return (
    <section className="card">
      <div className="card-head">
        <h3>Atualizações</h3>
        <button className="btn small" disabled={busy || ['checking', 'downloading', 'restarting'].includes(st.state)} onClick={check}>
          {busy || st.state === 'checking' ? 'Procurando…' : 'Procurar atualizações'}
        </button>
      </div>
      <p className="small">
        Versão <strong>{st.version}</strong>
        {st.latest && st.latest !== st.version ? ` · nova versão ${st.latest}` : ''}
      </p>
      <p className={`small ${st.state === 'error' ? 'bad-text' : 'muted'}`}>
        {UPDATE_TEXT[st.state]} {st.state === 'error' && st.error}
      </p>
      <p className="muted tiny">O app procura sozinho a cada 10 minutos e se atualiza sem reinstalar.</p>
    </section>
  );
}

const DEFAULT_RELAY = (import.meta.env.VITE_DEFAULT_RELAY as string | undefined) ?? '';

function ComputersSection({ cloud }: { cloud: boolean }) {
  const { state } = useAppState();
  if (!cloud) return <RelaySection />;
  const rename = (h: Host) => {
    const name = prompt('Nome do computador:', h.name);
    if (name?.trim()) void api(`/api/hosts/${h.id}`, { method: 'PATCH', body: { name } }).catch((e) => alert(errMsg(e)));
  };
  const remove = (h: Host) => {
    if (!confirm(`Remover "${h.name}" da nuvem? O app nesse computador vai precisar ser conectado de novo.`)) return;
    void api(`/api/hosts/${h.id}`, { method: 'DELETE' }).catch((e) => alert(errMsg(e)));
  };
  return (
    <section className="card">
      <h3>Computadores</h3>
      <p className="muted small">
        Cada computador roda os agentes nos projetos dele. Para adicionar outro, instale o app AllMyAgents nele e conecte com este
        endereço e a sua senha:
      </p>
      <CopyField value={location.origin} />
      <ul className="device-list">
        {state.hosts.map((h) => (
          <li key={h.id}>
            <span>
              <span className={`conn ${h.online ? 'on' : 'idle'}`} /> {h.name}{' '}
              <span className="muted small">{platformLabel(h.platform)}</span>
            </span>
            <span className="muted small">{h.online ? 'online' : h.lastSeenAt ? `visto ${timeAgo(h.lastSeenAt)}` : 'offline'}</span>
            <button className="btn small" onClick={() => rename(h)}>
              Renomear
            </button>
            <button className="btn small danger" onClick={() => remove(h)}>
              Remover
            </button>
          </li>
        ))}
        {state.hosts.length === 0 && <li className="muted small">Nenhum computador conectado ainda.</li>}
      </ul>
    </section>
  );
}

/** Na interface local (app desktop / servidor local): conectar este computador à nuvem. */
function RelaySection() {
  const [st, setSt] = useState<RelayStatus | null>(null);
  const [url, setUrl] = useState(DEFAULT_RELAY);
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(() => hostApi<RelayStatus>('local', '/api/relay').then(setSt).catch(() => {}), []);
  useEffect(() => {
    void load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load]);

  const connect = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      setSt(await hostApi<RelayStatus>('local', '/api/relay/connect', { body: { url, password, name } }));
      setPassword('');
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  const disconnect = async () => {
    if (!confirm('Desconectar este computador da nuvem?')) return;
    setSt(await hostApi<RelayStatus>('local', '/api/relay/disconnect', { body: {} }));
  };

  if (!st) return null;
  return (
    <section className="card">
      <h3>Nuvem</h3>
      {st.configured ? (
        <>
          <p className="small">
            <span className={`conn ${st.connected ? 'on' : 'off'}`} /> {st.connected ? 'Conectado' : 'Reconectando'} a{' '}
            <a href={st.url} target="_blank" rel="noreferrer">
              {st.url}
            </a>{' '}
            como <strong>{st.name}</strong>.
          </p>
          {st.error && <div className="form-error">{st.error}</div>}
          <p className="muted small">Abra esse endereço em qualquer dispositivo para ver os projetos de todos os seus computadores.</p>
          <button className="btn small danger" onClick={disconnect}>
            Desconectar da nuvem
          </button>
        </>
      ) : (
        <form className="form" onSubmit={connect}>
          <p className="muted small">
            Conecte este computador à sua nuvem para acessar os projetos dele de qualquer lugar, junto com os seus outros computadores.
          </p>
          <label>
            Endereço da nuvem
            <input className="mono" placeholder="https://allmyagents.seu-usuario.workers.dev" value={url} onChange={(e) => setUrl(e.target.value)} />
          </label>
          <label>
            Senha da nuvem
            <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <label>
            Nome deste computador (opcional)
            <input placeholder="Ex.: MacBook, PC do escritório" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          {(error || st.error) && <div className="form-error">{error || st.error}</div>}
          <div className="form-actions">
            <button className="btn primary" disabled={busy || !url || !password}>
              {busy ? 'Conectando…' : 'Conectar à nuvem'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

function AgentsSection({ host, multi }: { host: Host; multi: boolean }) {
  const catalogs = useCatalogs(host.id);
  const [busy, setBusy] = useState(false);
  const refresh = async () => {
    setBusy(true);
    await hostApi(host.id, '/api/catalog?refresh=1').catch((e) => alert(errMsg(e)));
    setBusy(false);
  };
  return (
    <section className="card">
      <div className="card-head">
        <h3>Agentes instalados{multi ? ` · ${host.name}` : ''}</h3>
        <button className="btn small" onClick={refresh} disabled={busy}>
          {busy ? 'Verificando…' : 'Verificar de novo'}
        </button>
      </div>
      <ul className="agent-list">
        {catalogs.map((c) => (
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
