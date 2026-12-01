import { useEffect, useMemo, useState } from 'react';
import { errMsg, hostApi } from '../api.ts';
import { go, useAppState, type Route } from '../state.tsx';
import { FolderIcon, GearIcon, HideIcon, newThread, platformLabel, PlusIcon, StatusDot, timeAgo } from './ui.tsx';
import { NewProjectDialog } from './NewProjectDialog.tsx';
import type { Host, Project, Thread } from '../../../shared/types.ts';

interface Found {
  agent: 'claude' | 'codex';
  sessionId: string;
  title: string;
  folder: string;
  status: 'importada' | 'fora';
  reason?: string;
  threadId?: string;
  match?: 'título' | 'conteúdo';
}

/** Busca nas conversas da lista e, para o que não está nela, nos arquivos do computador. */
function SearchResults({ query, onPick }: { query: string; onPick: () => void }) {
  const { state } = useAppState();
  const q = query.toLowerCase();
  const byTitle = Object.values(state.threads).filter(
    (t) => t.title.toLowerCase().includes(q) || state.projects[t.projectId]?.name.toLowerCase().includes(q),
  );
  const [outside, setOutside] = useState<(Found & { hostId: string })[]>([]);
  const [byContent, setByContent] = useState<string[]>([]);
  const [searching, setSearching] = useState(true);
  const [bringing, setBringing] = useState('');

  useEffect(() => {
    let cancel = false;
    const t = setTimeout(async () => {
      const hosts = state.hosts.filter((h) => h.online);
      setSearching(true);
      const all = (
        await Promise.all(
          hosts.map((h) =>
            hostApi<Found[]>(h.id, `/api/import/search?q=${encodeURIComponent(query)}`)
              .then((r) => r.map((f) => ({ ...f, hostId: h.id })))
              .catch(() => []),
          ),
        )
      ).flat();
      if (cancel) return;
      setOutside(all.filter((f) => f.status === 'fora'));
      setByContent(all.filter((f) => f.status === 'importada' && f.threadId).map((f) => f.threadId!));
      setSearching(false);
    }, 300);
    return () => {
      cancel = true;
      clearTimeout(t);
    };
  }, [query, state.hosts]);

  const bring = async (f: Found & { hostId: string }) => {
    setBringing(f.sessionId);
    try {
      const r = await hostApi<{ threadId: string | null }>(f.hostId, '/api/import/force', { body: { agent: f.agent, sessionId: f.sessionId } });
      if (r.threadId) {
        onPick();
        go(`/t/${r.threadId}`);
      }
    } catch (e) {
      alert(errMsg(e));
    } finally {
      setBringing('');
    }
  };

  const titleIds = new Set(byTitle.map((t) => t.id));
  const inList = [
    ...byTitle.sort((a, b) => b.updatedAt - a.updatedAt),
    ...byContent.filter((id) => !titleIds.has(id)).map((id) => state.threads[id]).filter(Boolean),
  ].slice(0, 40);
  const contentIds = new Set(byContent.filter((id) => !titleIds.has(id)));

  return (
    <nav className="project-list search-results">
      {inList.length === 0 && outside.length === 0 && (
        <p className="muted small pad">{searching ? 'Procurando dentro das conversas…' : `Nada encontrado para “${query}”.`}</p>
      )}
      {inList.length > 0 && (
        <ul className="thread-list flat">
          {inList.map((t) => (
            <li key={t.id}>
              <a href={`#/t/${t.id}`} onClick={onPick}>
                <StatusDot status={t.status} />
                <span className="thread-title">
                  {t.title}
                  <span className="muted tiny block">
                    {state.projects[t.projectId]?.name}
                    {contentIds.has(t.id) ? ` · contém “${query}”` : ''}
                  </span>
                </span>
                <span className="muted tiny">{timeAgo(t.updatedAt)}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
      {outside.length > 0 && (
        <>
          <div className="host-head">Fora da lista</div>
          <ul className="thread-list flat">
            {outside.map((f) => (
              <li key={f.sessionId} className="outside">
                <div className="outside-main">
                  <span className="thread-title">{f.title}</span>
                  <span className="muted tiny">{f.reason}</span>
                </div>
                <button className="btn small" disabled={bringing === f.sessionId} onClick={() => bring(f)}>
                  {bringing === f.sessionId ? '…' : 'Trazer'}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </nav>
  );
}

/** Aviso discreto quando o app foi atualizado desde a última vez que esta tela foi aberta. */
function UpdatedToast({ version }: { version?: string }) {
  const [shown, setShown] = useState<string | null>(null);
  useEffect(() => {
    if (!version || version === 'dev') return;
    try {
      const last = localStorage.getItem('ama.lastVersion');
      localStorage.setItem('ama.lastVersion', version);
      if (last && last !== version) {
        setShown(version);
        const t = setTimeout(() => setShown(null), 8000);
        return () => clearTimeout(t);
      }
    } catch {
      /* armazenamento indisponível */
    }
  }, [version]);
  if (!shown) return null;
  return (
    <div className="toast" role="status" onClick={() => setShown(null)}>
      ✓ AllMyAgents atualizado para a versão {shown}
    </div>
  );
}

export function Sidebar({ route }: { route: Route }) {
  const { state } = useAppState();
  const [creating, setCreating] = useState(false);
  // projetos começam recolhidos; o aberto fica expandido
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const threadsByProject = useMemo(() => {
    const map: Record<string, Thread[]> = {};
    for (const t of Object.values(state.threads).sort((a, b) => b.updatedAt - a.updatedAt)) (map[t.projectId] ??= []).push(t);
    return map;
  }, [state.threads]);

  // projetos agrupados por computador (o cabeçalho só aparece com mais de um)
  const groups = useMemo(() => {
    const all = Object.values(state.projects).sort((a, b) => b.updatedAt - a.updatedAt);
    const hosts: Host[] = state.hosts.length ? state.hosts : [{ id: 'local', name: '', online: true }];
    return hosts
      .map((h) => ({ host: h, projects: all.filter((p) => p.hostId === h.id) }))
      .filter((g) => g.projects.length || state.hosts.length > 1);
  }, [state.projects, state.hosts]);

  const activeThread = route.name === 'thread' ? state.threads[route.id] : undefined;
  const activeProjectId = route.name === 'project' ? route.id : activeThread?.projectId;
  const multi = state.hosts.length > 1;
  const localId = state.hosts.find((h) => h.local)?.id ?? 'local';
  const version = state.versions[localId] ?? Object.values(state.versions)[0];
  const appSt = state.appStatus[localId];
  const [query, setQuery] = useState('');
  const noProjects = !Object.keys(state.projects).length;

  const hideProject = (p: Project) => {
    if (!confirm(`Ocultar o projeto "${p.name}"?\n\nEle some da lista e não volta sozinho. Nada é apagado do seu computador.`)) return;
    hostApi(p.hostId, `/api/projects/${p.id}`, { method: 'DELETE' })
      .then(() => activeProjectId === p.id && go('/'))
      .catch((e) => alert(errMsg(e)));
  };

  const renderProject = (p: Project, offline: boolean) => {
    const threads = threadsByProject[p.id] ?? [];
    const isCollapsed = !(expanded[p.id] ?? activeProjectId === p.id);
    const running = threads.some((t) => t.status === 'running');
    return (
      <div key={p.id} className={`project ${activeProjectId === p.id ? 'active' : ''} ${offline ? 'offline' : ''}`}>
        <div className="project-row">
          <button className="chevron" onClick={() => setExpanded((c) => ({ ...c, [p.id]: isCollapsed }))} aria-label={isCollapsed ? 'Expandir' : 'Recolher'}>
            {isCollapsed ? '▸' : '▾'}
          </button>
          <a className="project-name" href={`#/p/${p.id}`} title={p.path}>
            <FolderIcon />
            <span>{p.name}</span>
            {running && <span className="status-dot running" />}
            {isCollapsed && threads.length > 0 && <span className="count">{threads.length}</span>}
          </a>
          {!offline && (
            <>
              <button className="icon-btn small row-action" title="Ocultar projeto" onClick={() => hideProject(p)}>
                <HideIcon />
              </button>
              <button className="icon-btn small" title="Nova conversa" onClick={() => newThread(p).catch((e) => alert(errMsg(e)))}>
                <PlusIcon />
              </button>
            </>
          )}
        </div>
        {!isCollapsed && (
          <ul className="thread-list">
            {threads.slice(0, 5).map((t) => (
              <li key={t.id}>
                <a href={`#/t/${t.id}`} className={route.name === 'thread' && route.id === t.id ? 'active' : ''}>
                  <StatusDot status={t.status} />
                  <span className="thread-title">{t.title}</span>
                  <span className="muted tiny">{timeAgo(t.updatedAt)}</span>
                </a>
              </li>
            ))}
            {threads.length > 5 && (
              <li className="tiny pad-l">
                <a className="more-link" href={`#/p/${p.id}`}>
                  Ver todas ({threads.length})
                </a>
              </li>
            )}
            {threads.length === 0 && !offline && (
              <li className="muted tiny pad-l">
                <button className="link" onClick={() => newThread(p).catch((e) => alert(errMsg(e)))}>
                  Começar uma conversa
                </button>
              </li>
            )}
          </ul>
        )}
      </div>
    );
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        <a className="brand" href="#/">
          <img src="/icon.svg" alt="" width={22} height={22} />
          AllMyAgents
        </a>
        <span className={`conn ${state.connected ? 'on' : 'off'}`} title={state.connected ? 'Conectado' : 'Reconectando…'} />
      </div>

      <button className="btn sidebar-new" onClick={() => setCreating(true)} disabled={!state.hosts.some((h) => h.online)}>
        <PlusIcon /> Novo projeto
      </button>

      <div className="sidebar-search">
        <input type="search" placeholder="Buscar conversas" value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>

      {query.trim().length >= 2 ? (
        <SearchResults query={query.trim()} onPick={() => setQuery('')} />
      ) : (
      <nav className="project-list">
        {noProjects && !multi && <p className="muted small pad">Nenhum projeto ainda.</p>}
        {groups.map((g) => (
          <div key={g.host.id} className="host-group">
            {multi && (
              <div className="host-head" title={g.host.online ? 'Online' : 'Offline'}>
                <span className={`conn ${g.host.online ? 'on' : 'idle'}`} />
                <span className="host-name">{g.host.name}</span>
                <span className="muted tiny">{g.host.online ? platformLabel(g.host.platform) : 'offline'}</span>
              </div>
            )}
            {g.projects.map((p) => renderProject(p, !g.host.online))}
            {multi && g.projects.length === 0 && <p className="muted tiny pad-l">Nenhum projeto.</p>}
          </div>
        ))}
      </nav>
      )}

      <div className="sidebar-foot">
        <a className={`foot-link ${route.name === 'settings' ? 'active' : ''}`} href="#/settings">
          <GearIcon /> Contas e configurações
          {version && (
            <span className={`version ${appSt && ['downloading', 'waiting', 'restarting'].includes(appSt.state) ? 'updating' : ''}`}>
              {appSt && ['downloading', 'waiting', 'restarting'].includes(appSt.state) ? 'atualizando…' : `v${version}`}
            </span>
          )}
        </a>
      </div>
      <UpdatedToast version={version} />

      {creating && (
        <NewProjectDialog
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            go(`/p/${id}`);
          }}
        />
      )}
    </aside>
  );
}
