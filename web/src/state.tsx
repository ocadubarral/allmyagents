import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, type ReactNode } from 'react';
import { api, hostApi } from './api.ts';
import type { Account, AgentCatalog, AppStatus, Bootstrap, ChatItem, ClientMessage, Host, Project, ServerEvent, Thread } from '../../shared/types.ts';

/**
 * Estado da interface. Ela pode estar falando com um computador só (servidor local / app desktop)
 * ou com a nuvem, que reúne vários computadores. Cada projeto, conversa e conta carrega o
 * `hostId` do computador a que pertence.
 */
export interface State {
  ready: boolean;
  connected: boolean;
  hosts: Host[];
  projects: Record<string, Project>;
  threads: Record<string, Thread>;
  accounts: Record<string, Account>;
  catalogs: Record<string, AgentCatalog[]>;
  /** versão do app em cada computador */
  versions: Record<string, string>;
  /** atualização do app em cada computador */
  appStatus: Record<string, AppStatus>;
  /** itens carregados por conversa (só das que foram abertas) */
  items: Record<string, ChatItem[]>;
  drafts: Record<string, string>;
  loginOutput: Record<string, { lines: string[]; running: boolean; ok?: boolean }>;
}

type Action =
  | { type: 'hosts'; hosts: Host[] }
  | { type: 'bootstrap'; hostId: string; data: Bootstrap }
  | { type: 'connected'; value: boolean }
  | { type: 'items'; threadId: string; items: ChatItem[] }
  | { type: 'login.start'; accountId: string }
  | { type: 'event'; hostId: string; event: ServerEvent };

const tag = <T extends object>(x: T, hostId: string) => ({ ...x, hostId });
const without = <T,>(rec: Record<string, T>, id: string) => {
  const next = { ...rec };
  delete next[id];
  return next;
};
/** troca todos os registros de um computador pelos novos */
function replaceHost<T extends { id: string; hostId?: string }>(rec: Record<string, T>, hostId: string, list: T[]) {
  const next = Object.fromEntries(Object.entries(rec).filter(([, v]) => v.hostId !== hostId));
  for (const x of list) next[x.id] = tag(x, hostId);
  return next;
}

function reducer(s: State, a: Action): State {
  switch (a.type) {
    case 'hosts':
      return { ...s, hosts: a.hosts, ready: s.ready || a.hosts.every((h) => !h.online) };
    case 'bootstrap':
      return {
        ...s,
        ready: true,
        projects: replaceHost(s.projects, a.hostId, a.data.projects),
        threads: replaceHost(s.threads, a.hostId, a.data.threads),
        accounts: replaceHost(s.accounts, a.hostId, a.data.accounts),
        catalogs: { ...s.catalogs, [a.hostId]: a.data.catalogs },
        versions: a.data.version ? { ...s.versions, [a.hostId]: a.data.version } : s.versions,
        appStatus: a.data.app ? { ...s.appStatus, [a.hostId]: a.data.app } : s.appStatus,
      };
    case 'connected':
      return { ...s, connected: a.value };
    case 'items':
      return { ...s, items: { ...s.items, [a.threadId]: a.items } };
    case 'login.start':
      return { ...s, loginOutput: { ...s.loginOutput, [a.accountId]: { lines: [], running: true } } };
    case 'event': {
      const e = a.event;
      const h = a.hostId;
      switch (e.type) {
        case 'project.upsert':
          return { ...s, projects: { ...s.projects, [e.project.id]: tag(e.project, h) } };
        case 'project.delete':
          return { ...s, projects: without(s.projects, e.id) };
        case 'thread.upsert':
          return { ...s, threads: { ...s.threads, [e.thread.id]: tag(e.thread, h) } };
        case 'thread.delete':
          return { ...s, threads: without(s.threads, e.id), items: without(s.items, e.id) };
        case 'account.upsert':
          return { ...s, accounts: { ...s.accounts, [e.account.id]: tag(e.account, h) } };
        case 'account.delete':
          return { ...s, accounts: without(s.accounts, e.id) };
        case 'catalog':
          return { ...s, catalogs: { ...s.catalogs, [h]: e.catalogs } };
        case 'app.status':
          return { ...s, appStatus: { ...s.appStatus, [h]: e.status } };
        case 'draft':
          return { ...s, drafts: { ...s.drafts, [e.threadId]: e.text } };
        case 'items.replace':
          return s.items[e.threadId] ? { ...s, items: { ...s.items, [e.threadId]: e.items } } : s;
        case 'items.stale':
          return s; // tratado no provider (rebusca por HTTP)
        case 'item.upsert': {
          const list = s.items[e.item.threadId];
          if (!list) return s; // conversa não aberta: carrega quando abrir
          const i = list.findIndex((x) => x.id === e.item.id);
          const next = i >= 0 ? list.map((x, j) => (j === i ? e.item : x)) : [...list, e.item];
          return { ...s, items: { ...s.items, [e.item.threadId]: next } };
        }
        case 'login.output': {
          const cur = s.loginOutput[e.accountId] ?? { lines: [], running: true };
          return { ...s, loginOutput: { ...s.loginOutput, [e.accountId]: { ...cur, lines: [...cur.lines, e.line].slice(-50) } } };
        }
        case 'login.done': {
          const cur = s.loginOutput[e.accountId] ?? { lines: [] };
          return { ...s, loginOutput: { ...s.loginOutput, [e.accountId]: { ...cur, running: false, ok: e.ok } } };
        }
      }
      return s;
    }
  }
}

const initial: State = {
  ready: false,
  connected: false,
  hosts: [],
  projects: {},
  threads: {},
  accounts: {},
  catalogs: {},
  versions: {},
  appStatus: {},
  items: {},
  drafts: {},
  loginOutput: {},
};

interface Ctx {
  state: State;
  /** a interface está sendo servida pela nuvem (vários computadores) */
  cloud: boolean;
  dispatch: React.Dispatch<Action>;
  loadItems: (threadId: string) => Promise<void>;
  refresh: () => Promise<void>;
}

const StateContext = createContext<Ctx | null>(null);

export function StateProvider({ children, cloud, onRevoked }: { children: ReactNode; cloud: boolean; onRevoked: () => void }) {
  const [state, dispatch] = useReducer(reducer, initial);
  const stateRef = useRef(state);
  stateRef.current = state;
  const openThreads = useRef(new Set<string>());
  /** computadores cujo estado já foi carregado nesta conexão */
  const loaded = useRef(new Set<string>());

  const seenVersion = useRef<Record<string, string>>({});
  const loadHost = useCallback(async (hostId: string) => {
    loaded.current.add(hostId);
    try {
      const data = await hostApi<Bootstrap>(hostId, '/api/bootstrap');
      const before = seenVersion.current[hostId];
      if (data.version) seenVersion.current[hostId] = data.version;
      // a interface veio deste mesmo computador e ele foi atualizado: carrega a interface nova
      if (before && data.version && before !== data.version && hostId === 'local') {
        location.reload();
        return;
      }
      dispatch({ type: 'bootstrap', hostId, data });
    } catch {
      loaded.current.delete(hostId);
    }
  }, []);

  const loadItems = useCallback(async (threadId: string) => {
    openThreads.current.add(threadId);
    const hostId = stateRef.current.threads[threadId]?.hostId;
    const items = await hostApi<ChatItem[]>(hostId, `/api/threads/${threadId}/items`);
    dispatch({ type: 'items', threadId, items });
  }, []);

  const refresh = useCallback(async () => {
    await Promise.all(stateRef.current.hosts.filter((h) => h.online).map((h) => loadHost(h.id)));
  }, [loadHost]);

  // WebSocket com reconexão automática; ao reconectar, ressincroniza tudo.
  useEffect(() => {
    let ws: WebSocket | undefined;
    let closed = false;
    let retry = 0;
    let timer: number | undefined;

    const onMessage = (msg: ClientMessage) => {
      if (msg.type === 'hosts') {
        dispatch({ type: 'hosts', hosts: msg.hosts });
        for (const h of msg.hosts) {
          if (h.online && !loaded.current.has(h.id)) void loadHost(h.id);
          if (!h.online) loaded.current.delete(h.id); // ao voltar, recarrega
        }
        return;
      }
      dispatch({ type: 'event', hostId: msg.hostId, event: msg.event });
      if (msg.event.type === 'items.stale' && openThreads.current.has(msg.event.threadId)) {
        void loadItems(msg.event.threadId).catch(() => {});
      }
    };

    const connect = () => {
      clearTimeout(timer);
      if (closed || (ws && ws.readyState <= WebSocket.OPEN)) return;
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
      ws.onopen = () => {
        retry = 0;
        loaded.current.clear(); // a lista de computadores chega logo em seguida e recarrega tudo
        dispatch({ type: 'connected', value: true });
        for (const id of openThreads.current) void loadItems(id).catch(() => {});
      };
      ws.onmessage = (m) => {
        try {
          onMessage(JSON.parse(m.data));
        } catch {
          /* ignora */
        }
      };
      ws.onclose = (ev) => {
        dispatch({ type: 'connected', value: false });
        if (ev.code === 4401) return onRevoked();
        if (closed) return;
        timer = window.setTimeout(connect, Math.min(10_000, 500 * 2 ** retry++));
      };
    };

    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        retry = 0;
        connect();
      }
    };
    connect();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    return () => {
      closed = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
      ws?.close();
    };
  }, [loadHost, loadItems, onRevoked]);

  const value = useMemo(() => ({ state, cloud, dispatch, loadItems, refresh }), [state, cloud, loadItems, refresh]);
  return <StateContext.Provider value={value}>{children}</StateContext.Provider>;
}

export function useAppState() {
  const ctx = useContext(StateContext);
  if (!ctx) throw new Error('useAppState fora do provider');
  return ctx;
}

/** Catálogo de agentes de um computador. */
export function useCatalogs(hostId: string | undefined): AgentCatalog[] {
  const { state } = useAppState();
  return state.catalogs[hostId ?? ''] ?? Object.values(state.catalogs)[0] ?? [];
}

export function useHost(hostId: string | undefined) {
  const { state } = useAppState();
  return state.hosts.find((h) => h.id === hostId);
}

// ---------- rotas por hash: #/p/<projeto>, #/t/<conversa>, #/settings ----------

export type Route = { name: 'home' } | { name: 'project'; id: string } | { name: 'thread'; id: string } | { name: 'settings' };

export function parseRoute(hash: string): Route {
  const [, kind, id] = hash.replace(/^#/, '').split('/');
  if (kind === 'p' && id) return { name: 'project', id };
  if (kind === 't' && id) return { name: 'thread', id };
  if (kind === 'settings') return { name: 'settings' };
  return { name: 'home' };
}

export const go = (path: string) => {
  location.hash = path;
};

export { api };
