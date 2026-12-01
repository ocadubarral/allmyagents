import { useEffect, useMemo, useState } from 'react';
import { errMsg, hostApi } from '../api.ts';
import { go, useAppState, type Route } from '../state.tsx';
import { FolderIcon, GearIcon, HideIcon, newThread, platformLabel, PlusIcon, StatusDot, timeAgo } from './ui.tsx';
import { NewProjectDialog } from './NewProjectDialog.tsx';
import type { Host, Project, Thread } from '../../../shared/types.ts';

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
  const version = state.versions[state.hosts.find((h) => h.local)?.id ?? 'local'] ?? Object.values(state.versions)[0];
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

      <div className="sidebar-foot">
        <a className={`foot-link ${route.name === 'settings' ? 'active' : ''}`} href="#/settings">
          <GearIcon /> Contas e configurações
          {version && <span className="version">v{version}</span>}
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
