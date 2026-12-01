import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { errMsg, hostApi } from '../api.ts';
import { go, useAppState, useCatalogs, useHost } from '../state.tsx';
import { ItemView } from './ItemView.tsx';
import { Markdown } from './Markdown.tsx';
import { EFFORT_LABEL, SettingsBar } from './SettingsBar.tsx';
import { AgentBadge, SendIcon, StopIcon, TopBar } from './ui.tsx';
import type { ThreadSettings } from '../../../shared/types.ts';

const draftKey = (id: string) => `ama.composer.${id}`;
const isTouch = () => window.matchMedia('(pointer: coarse)').matches;

export function ThreadView({ threadId, onMenu }: { threadId: string; onMenu: () => void }) {
  const { state, loadItems } = useAppState();
  const thread = state.threads[threadId];
  const project = thread ? state.projects[thread.projectId] : undefined;
  const items = state.items[threadId];
  const draft = state.drafts[threadId];
  const [git, setGit] = useState<{ isRepo: boolean; branch?: string; changes?: number } | null>(null);
  const [loadError, setLoadError] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const catalogs = useCatalogs(thread?.hostId);
  const host = useHost(thread?.hostId);
  const offline = !!host && !host.online;

  useEffect(() => {
    loadItems(threadId).catch((e) => setLoadError(errMsg(e)));
  }, [threadId, loadItems]);

  useEffect(() => {
    if (!project) return;
    hostApi<typeof git>(project.hostId, `/api/projects/${project.id}/git`)
      .then(setGit)
      .catch(() => setGit(null));
    // atualiza o status do git quando o agente termina
  }, [project?.id, thread?.status, offline]); // eslint-disable-line react-hooks/exhaustive-deps

  // rolagem automática quando o usuário está perto do fim
  const listRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const onScroll = () => {
    const el = listRef.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  };
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items, draft, thread?.status]);

  if (!thread || !project) {
    return (
      <div className="view">
        <TopBar onMenu={onMenu}>Conversa não encontrada</TopBar>
        <div className="empty">
          <p>Essa conversa não existe mais.</p>
          <button className="btn" onClick={() => go('/')}>
            Voltar ao início
          </button>
        </div>
      </div>
    );
  }

  const running = thread.status === 'running';

  const updateSettings = (patch: Partial<ThreadSettings>) =>
    hostApi(thread.hostId, `/api/threads/${thread.id}`, { method: 'PATCH', body: { settings: { ...thread.settings, ...patch } } }).catch((e) =>
      alert(errMsg(e)),
    );

  const rename = () => {
    const title = prompt('Título da conversa:', thread.title);
    if (title?.trim()) void hostApi(thread.hostId, `/api/threads/${thread.id}`, { method: 'PATCH', body: { title } });
  };

  const remove = async () => {
    if (!confirm(`Apagar a conversa "${thread.title}"? (os arquivos do projeto não são afetados)`)) return;
    await hostApi(thread.hostId, `/api/threads/${thread.id}`, { method: 'DELETE' }).catch((e) => alert(errMsg(e)));
    go(`/p/${project.id}`);
  };

  const catalog = catalogs.find((c) => c.agent === thread.settings.agent);
  const account = thread.settings.accountId ? state.accounts[thread.settings.accountId] : undefined;

  return (
    <div className="view thread-view">
      <TopBar
        onMenu={onMenu}
        actions={
          <button className="icon-btn" title="Apagar conversa" onClick={remove}>
            🗑
          </button>
        }
      >
        <button className="title-btn" onClick={rename} title="Renomear">
          {thread.title}
        </button>
        <div className="subtitle">
          <a href={`#/p/${project.id}`}>{project.name}</a>
          {git?.isRepo && (
            <span className="mono">
              {' '}
              · ⎇ {git.branch}
              {git.changes ? ` · ${git.changes} alteraç${git.changes === 1 ? 'ão' : 'ões'}` : ''}
            </span>
          )}
        </div>
      </TopBar>

      <div className={`thread-settings ${settingsOpen ? 'open' : ''}`}>
        <button className="settings-toggle" onClick={() => setSettingsOpen((o) => !o)} aria-expanded={settingsOpen}>
          <span>
            {[
              catalog?.label ?? thread.settings.agent,
              account?.name ?? 'Login da máquina',
              catalog?.models.find((m) => m.id === thread.settings.model)?.label ?? (thread.settings.model || 'Modelo padrão'),
              thread.settings.effort ? (EFFORT_LABEL[thread.settings.effort] ?? thread.settings.effort) : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
          <span>{settingsOpen ? '▴' : '▾'}</span>
        </button>
        <SettingsBar hostId={thread.hostId} settings={thread.settings} onChange={updateSettings} compact />
      </div>

      <div className="messages" ref={listRef} onScroll={onScroll}>
        <div className="messages-inner">
          {loadError && <div className="error-box">{loadError}</div>}
          {!items && !loadError && <div className="muted center pad">Carregando…</div>}
          {items?.length === 0 && (
            <div className="empty-thread">
              <AgentBadge agent={thread.settings.agent} />
              <p>
                Converse com o agente sobre <strong>{project.name}</strong>.
              </p>
              <p className="muted small mono">{project.path}</p>
            </div>
          )}
          {items?.map((item) => <ItemView key={item.id} item={item} />)}
          {running && draft && (
            <div className="msg assistant streaming">
              <Markdown text={draft} />
            </div>
          )}
          {running && !draft && (
            <div className="working">
              <span className="spinner" /> Trabalhando…
            </div>
          )}
        </div>
      </div>

      {project.exists === false && !offline && (
        <div className="banner warning">
          A pasta deste projeto não existe mais neste computador. Para continuar, abra o projeto e use “Mudar pasta”.
        </div>
      )}
      {offline && (
        <div className="banner warning">
          O computador “{host?.name}” está desligado ou sem internet. Você pode ler a conversa; para continuar, ligue-o.
        </div>
      )}
      {!offline && catalog && !catalog.available && (
        <div className="banner warning">
          O {catalog.label} não foi encontrado no servidor ({catalog.bin}). Instale-o ou ajuste em Configurações.
        </div>
      )}
      {account?.status && !account.status.loggedIn && (
        <div className="banner warning">
          A conta “{account.name}” não está conectada. <a href="#/settings">Conectar</a>
        </div>
      )}

      <Composer threadId={thread.id} hostId={thread.hostId} running={running} disabled={offline} />
    </div>
  );
}

function Composer({ threadId, hostId, running, disabled }: { threadId: string; hostId?: string; running: boolean; disabled?: boolean }) {
  const [text, setText] = useState(() => {
    try {
      return localStorage.getItem(draftKey(threadId)) ?? '';
    } catch {
      return '';
    }
  });
  const [sending, setSending] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    try {
      if (text) localStorage.setItem(draftKey(threadId), text);
      else localStorage.removeItem(draftKey(threadId));
    } catch {
      /* armazenamento indisponível */
    }
  }, [text, threadId]);

  // altura automática
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 240) + 'px';
  }, [text]);

  const send = async () => {
    const value = text.trim();
    if (!value || running || sending || disabled) return;
    setSending(true);
    setText('');
    try {
      await hostApi(hostId, `/api/threads/${threadId}/messages`, { body: { text: value } });
    } catch (e) {
      setText(value);
      alert(errMsg(e));
    } finally {
      setSending(false);
    }
  };

  const stop = () => hostApi(hostId, `/api/threads/${threadId}/stop`, { body: {} }).catch((e) => alert(errMsg(e)));

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !isTouch()) {
      e.preventDefault();
      void send();
    }
  };

  return (
    <div className="composer">
      <div className="composer-box">
        <textarea
          ref={ref}
          rows={1}
          value={text}
          placeholder={running ? 'O agente está trabalhando… (você pode escrever a próxima mensagem)' : 'Mensagem para o agente'}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
        />
        {running ? (
          <button className="send-btn stop" onClick={stop} title="Parar">
            <StopIcon />
          </button>
        ) : (
          <button className="send-btn" onClick={send} disabled={!text.trim() || sending || disabled} title="Enviar">
            <SendIcon />
          </button>
        )}
      </div>
    </div>
  );
}
