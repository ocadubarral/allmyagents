import { useEffect, useMemo, useState } from 'react';
import { hostApi } from '../api.ts';
import type { RelayStatus } from '../../../shared/types.ts';
import { go, useAppState } from '../state.tsx';
import { NewProjectDialog } from './NewProjectDialog.tsx';
import { StatusDot, timeAgo, TopBar } from './ui.tsx';

export function HomeView({ onMenu }: { onMenu: () => void }) {
  const { state, cloud } = useAppState();
  const [creating, setCreating] = useState(false);
  const [relay, setRelay] = useState<RelayStatus | null>(null);
  useEffect(() => {
    if (!cloud) hostApi<RelayStatus>('local', '/api/relay').then(setRelay).catch(() => {});
  }, [cloud]);
  const projects = Object.values(state.projects);
  const accounts = Object.values(state.accounts);
  const installed = Object.values(state.catalogs)
    .flat()
    .filter((c, i, all) => c.available && all.findIndex((x) => x.agent === c.agent && x.available) === i);
  const recent = useMemo(
    () => Object.values(state.threads).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 10),
    [state.threads],
  );

  const steps = [
    {
      done: installed.length > 0,
      title: 'Agentes instalados',
      detail: installed.length
        ? installed.map((c) => `${c.label} ${c.version ?? ''}`).join(' · ')
        : 'Instale o Claude Code (npm i -g @anthropic-ai/claude-code) e/ou o Codex (npm i -g @openai/codex).',
    },
    {
      done: accounts.some((a) => a.status?.loggedIn),
      title: 'Conectar uma conta',
      detail: accounts.length
        ? `${accounts.length} conta(s): ${accounts.map((a) => a.name).join(', ')}`
        : 'Conecte uma ou mais contas Claude / Codex.',
      action: (
        <a className="btn small" href="#/settings">
          Contas
        </a>
      ),
    },
    {
      done: projects.length > 0,
      title: 'Adicionar um projeto',
      detail: projects.length
        ? `${projects.length} projeto(s)`
        : 'Os projetos que você já usa no Claude Code e no Codex aparecem aqui sozinhos. Para outros, aponte uma pasta ou clone um repositório.',
      action: (
        <button className="btn small" onClick={() => setCreating(true)}>
          Novo projeto
        </button>
      ),
    },
  ];
  if (!cloud && relay) {
    steps.push({
      done: relay.configured,
      title: 'Conectar à nuvem',
      detail: relay.configured
        ? `Conectado a ${relay.url}`
        : 'Para usar de qualquer lugar (celular, outro computador) e ver os projetos de todos os seus computadores juntos.',
      action: (
        <a className="btn small" href="#/settings">
          Conectar
        </a>
      ),
    });
  }

  return (
    <div className="view">
      <TopBar onMenu={onMenu}>
        <span className="title-btn">Início</span>
      </TopBar>
      <div className="page">
        {cloud && state.hosts.length === 0 && (
          <section className="card">
            <h3>Conecte seu primeiro computador</h3>
            <p className="muted small">
              Os agentes rodam nos seus computadores, onde está o código. Instale o app AllMyAgents no Mac ou no Windows e, nele, vá em{' '}
              <strong>Contas e configurações → Nuvem</strong> e conecte com este endereço e a sua senha:
            </p>
            <p className="mono small">{location.origin}</p>
          </section>
        )}
        {cloud && state.hosts.length > 0 && !state.hosts.some((h) => h.online) && (
          <section className="card">
            <h3>Nenhum computador online</h3>
            <p className="muted small">Ligue um dos seus computadores com o app AllMyAgents aberto para continuar as conversas.</p>
          </section>
        )}
        {!(cloud && state.hosts.length === 0) && steps.some((s) => !s.done) && (
          <section className="card">
            <h3>Primeiros passos</h3>
            <ol className="steps">
              {steps.map((s) => (
                <li key={s.title} className={s.done ? 'done' : ''}>
                  <span className="step-check">{s.done ? '✓' : ''}</span>
                  <div>
                    <strong>{s.title}</strong>
                    <div className="muted small">{s.detail}</div>
                  </div>
                  {!s.done && s.action}
                </li>
              ))}
            </ol>
          </section>
        )}

        <section className="card">
          <div className="card-head">
            <h3>Conversas recentes</h3>
            <button
              className="link small"
              onClick={() => {
                sessionStorage.setItem('ama.focusFind', '1');
                go('/settings');
              }}
            >
              Não achou uma conversa?
            </button>
          </div>
          {recent.length === 0 && <p className="muted">Nenhuma conversa ainda. Abra um projeto e comece uma.</p>}
          <ul className="thread-cards">
            {recent.map((t) => (
              <li key={t.id}>
                <a href={`#/t/${t.id}`}>
                  <StatusDot status={t.status} />
                  <span className="thread-title">{t.title}</span>
                  <span className="muted small">{state.projects[t.projectId]?.name}</span>
                  <span className="muted small">{timeAgo(t.updatedAt)}</span>
                </a>
              </li>
            ))}
          </ul>
        </section>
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
    </div>
  );
}
