import { useMemo } from 'react';
import { errMsg, hostApi } from '../api.ts';
import { go, useAppState } from '../state.tsx';
import { SettingsBar } from './SettingsBar.tsx';
import { AgentBadge, newThread, PlusIcon, StatusDot, timeAgo, TopBar } from './ui.tsx';
import type { ThreadSettings } from '../../../shared/types.ts';

export function ProjectView({ projectId, onMenu }: { projectId: string; onMenu: () => void }) {
  const { state } = useAppState();
  const project = state.projects[projectId];
  const threads = useMemo(
    () => Object.values(state.threads).filter((t) => t.projectId === projectId).sort((a, b) => b.updatedAt - a.updatedAt),
    [state.threads, projectId],
  );

  if (!project) {
    return (
      <div className="view">
        <TopBar onMenu={onMenu}>Projeto não encontrado</TopBar>
        <div className="empty">
          <button className="btn" onClick={() => go('/')}>
            Voltar ao início
          </button>
        </div>
      </div>
    );
  }

  const patch = (body: Record<string, unknown>) =>
    hostApi(project.hostId, `/api/projects/${project.id}`, { method: 'PATCH', body }).catch((e) => alert(errMsg(e)));

  const updateDefaults = (p: Partial<ThreadSettings>) => patch({ defaults: { ...project.defaults, ...p } });

  const rename = () => {
    const name = prompt('Nome do projeto:', project.name);
    if (name?.trim()) void patch({ name });
  };
  const changePath = () => {
    const path = prompt('Pasta do projeto no servidor:', project.path);
    if (path?.trim()) void patch({ path });
  };
  const remove = async () => {
    if (!confirm(`Ocultar o projeto "${project.name}"?\n\nEle some da lista e não volta sozinho. Nada em ${project.path} é apagado.`)) return;
    await hostApi(project.hostId, `/api/projects/${project.id}`, { method: 'DELETE' }).catch((e) => alert(errMsg(e)));
    go('/');
  };

  return (
    <div className="view">
      <TopBar
        onMenu={onMenu}
        actions={
          <button className="btn primary small" onClick={() => newThread(project).catch((e) => alert(errMsg(e)))}>
            <PlusIcon /> Nova conversa
          </button>
        }
      >
        <button className="title-btn" onClick={rename} title="Renomear">
          {project.name}
        </button>
        <div className="subtitle mono">{project.path}</div>
      </TopBar>

      <div className="page">
        {project.exists === false && (
          <section className="card warning-card">
            <strong>A pasta deste projeto não existe mais neste computador.</strong>
            <p className="muted small">
              Você pode ler as conversas. Para continuar trabalhando, use “Mudar pasta” e escolha onde o projeto está agora.
            </p>
          </section>
        )}
        <section className="card">
          <h3>Padrões para novas conversas</h3>
          <p className="muted small">Cada conversa pode mudar isso depois. A última escolha feita numa conversa vira o padrão do projeto.</p>
          <SettingsBar hostId={project.hostId} settings={project.defaults} onChange={updateDefaults} />
        </section>

        <section className="card">
          <h3>Conversas</h3>
          {threads.length === 0 && <p className="muted">Nenhuma conversa ainda.</p>}
          <ul className="thread-cards">
            {threads.map((t) => (
              <li key={t.id}>
                <a href={`#/t/${t.id}`}>
                  <StatusDot status={t.status} />
                  <span className="thread-title">{t.title}</span>
                  <AgentBadge agent={t.settings.agent} />
                  <span className="muted small">{timeAgo(t.updatedAt)}</span>
                </a>
              </li>
            ))}
          </ul>
        </section>

        <section className="card">
          <h3>Projeto</h3>
          <div className="row wrap">
            <button className="btn" onClick={rename}>
              Renomear
            </button>
            <button className="btn" onClick={changePath}>
              Mudar pasta
            </button>
            <button className="btn danger" onClick={remove}>
              Ocultar projeto
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
