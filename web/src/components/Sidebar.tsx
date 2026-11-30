import { useMemo, useState } from 'react';
import { errMsg } from '../api.ts';
import { go, useAppState, type Route } from '../state.tsx';
import { AgentBadge, FolderIcon, GearIcon, newThread, PlusIcon, StatusDot, timeAgo } from './ui.tsx';
import { NewProjectDialog } from './NewProjectDialog.tsx';
import type { Thread } from '../../../shared/types.ts';

export function Sidebar({ route }: { route: Route }) {
  const { state } = useAppState();
  const [creating, setCreating] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const projects = useMemo(
    () => Object.values(state.projects).sort((a, b) => b.updatedAt - a.updatedAt),
    [state.projects],
  );
  const threadsByProject = useMemo(() => {
    const map: Record<string, Thread[]> = {};
    const threads = Object.values(state.threads).sort((a, b) => b.updatedAt - a.updatedAt);
    for (const t of threads) (map[t.projectId] ??= []).push(t);
    return map;
  }, [state.threads]);

  const activeThread = route.name === 'thread' ? state.threads[route.id] : undefined;
  const activeProjectId = route.name === 'project' ? route.id : activeThread?.projectId;

  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        <a className="brand" href="#/">
          <img src="/icon.svg" alt="" width={22} height={22} />
          AllMyAgents
        </a>
        <span className={`conn ${state.connected ? 'on' : 'off'}`} title={state.connected ? 'Conectado' : 'Reconectando…'} />
      </div>

      <button className="btn sidebar-new" onClick={() => setCreating(true)}>
        <PlusIcon /> Novo projeto
      </button>

      <nav className="project-list">
        {projects.length === 0 && <p className="muted small pad">Nenhum projeto ainda.</p>}
        {projects.map((p) => {
          const threads = threadsByProject[p.id] ?? [];
          const isCollapsed = collapsed[p.id] ?? false;
          const running = threads.some((t) => t.status === 'running');
          return (
            <div key={p.id} className={`project ${activeProjectId === p.id ? 'active' : ''}`}>
              <div className="project-row">
                <button
                  className="chevron"
                  onClick={() => setCollapsed((c) => ({ ...c, [p.id]: !isCollapsed }))}
                  aria-label={isCollapsed ? 'Expandir' : 'Recolher'}
                >
                  {isCollapsed ? '▸' : '▾'}
                </button>
                <a className="project-name" href={`#/p/${p.id}`} title={p.path}>
                  <FolderIcon />
                  <span>{p.name}</span>
                  {running && <span className="status-dot running" />}
                </a>
                <button
                  className="icon-btn small"
                  title="Nova conversa"
                  onClick={() => newThread(p.id).catch((e) => alert(errMsg(e)))}
                >
                  <PlusIcon />
                </button>
              </div>
              {!isCollapsed && (
                <ul className="thread-list">
                  {threads.slice(0, 5).map((t) => (
                    <li key={t.id}>
                      <a
                        href={`#/t/${t.id}`}
                        className={route.name === 'thread' && route.id === t.id ? 'active' : ''}
                      >
                        <StatusDot status={t.status} />
                        <span className="thread-title">{t.title}</span>
                        <AgentBadge agent={t.settings.agent} short />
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
                  {threads.length === 0 && (
                    <li className="muted tiny pad-l">
                      <button className="link" onClick={() => newThread(p.id).catch((e) => alert(errMsg(e)))}>
                        Começar uma conversa
                      </button>
                    </li>
                  )}
                </ul>
              )}
            </div>
          );
        })}
      </nav>

      <div className="sidebar-foot">
        <a className={`foot-link ${route.name === 'settings' ? 'active' : ''}`} href="#/settings">
          <GearIcon /> Contas e configurações
        </a>
      </div>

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
