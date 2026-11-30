import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, type ReactNode } from 'react';
import { api } from './api.ts';
import type { Account, AgentCatalog, Bootstrap, ChatItem, Project, ServerEvent, Thread } from '../../shared/types.ts';

export interface State {
  ready: boolean;
  connected: boolean;
  projects: Record<string, Project>;
  threads: Record<string, Thread>;
  accounts: Record<string, Account>;
  catalogs: AgentCatalog[];
  /** itens carregados por conversa (só das que foram abertas) */
  items: Record<string, ChatItem[]>;
  drafts: Record<string, string>;
  loginOutput: Record<string, { lines: string[]; running: boolean; ok?: boolean }>;
}

type Action =
  | { type: 'bootstrap'; data: Bootstrap }
  | { type: 'connected'; value: boolean }
  | { type: 'items'; threadId: string; items: ChatItem[] }
  | { type: 'login.start'; accountId: string }
  | { type: 'event'; event: ServerEvent };

const byId = <T extends { id: string }>(list: T[]) => Object.fromEntries(list.map((x) => [x.id, x]));
const without = <T,>(rec: Record<string, T>, id: string) => {
  const next = { ...rec };
  delete next[id];
  return next;
};

function reducer(s: State, a: Action): State {
  switch (a.type) {
    case 'bootstrap':
      return {
        ...s,
        ready: true,
        projects: byId(a.data.projects),
        threads: byId(a.data.threads),
        accounts: byId(a.data.accounts),
        catalogs: a.data.catalogs,
      };
    case 'connected':
      return { ...s, connected: a.value };
    case 'items':
      return { ...s, items: { ...s.items, [a.threadId]: a.items } };
    case 'login.start':
      return { ...s, loginOutput: { ...s.loginOutput, [a.accountId]: { lines: [], running: true } } };
    case 'event': {
      const e = a.event;
      switch (e.type) {
        case 'project.upsert':
          return { ...s, projects: { ...s.projects, [e.project.id]: e.project } };
        case 'project.delete':
          return { ...s, projects: without(s.projects, e.id) };
        case 'thread.upsert':
          return { ...s, threads: { ...s.threads, [e.thread.id]: e.thread } };
        case 'thread.delete':
          return { ...s, threads: without(s.threads, e.id), items: without(s.items, e.id) };
        case 'account.upsert':
          return { ...s, accounts: { ...s.accounts, [e.account.id]: e.account } };
        case 'account.delete':
          return { ...s, accounts: without(s.accounts, e.id) };
        case 'catalog':
          return { ...s, catalogs: e.catalogs };
        case 'draft':
          return { ...s, drafts: { ...s.drafts, [e.threadId]: e.text } };
        case 'items.replace':
          return s.items[e.threadId] ? { ...s, items: { ...s.items, [e.threadId]: e.items } } : s;
        case 'item.upsert': {
          const list = s.items[e.item.threadId];
          if (!list) return s; // conversa não aberta: carrega quando abrir
          const i = list.findIndex((x) => x.id === e.item.id);
          const next = i >= 0 ? list.map((x, j) => (j === i ? e.item : x)) : [...list, e.item];
          return { ...s, items: { ...s.items, [e.item.threadId]: next } };
        }
        case 'login.output': {
          const cur = s.loginOutput[e.accountId] ?? { lines: [], running: true };
          return {
            ...s,
            loginOutput: { ...s.loginOutput, [e.accountId]: { ...cur, lines: [...cur.lines, e.line].slice(-50) } },
          };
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
  projects: {},
  threads: {},
  accounts: {},
  catalogs: [],
  items: {},
  drafts: {},
  loginOutput: {},
};

interface Ctx {
  state: State;
  dispatch: React.Dispatch<Action>;
  loadItems: (threadId: string) => Promise<void>;
  refresh: () => Promise<void>;
}

const StateContext = createContext<Ctx | null>(null);

export function StateProvider({ children, onRevoked }: { children: ReactNode; onRevoked: () => void }) {
  const [state, dispatch] = useReducer(reducer, initial);
  const openThreads = useRef(new Set<string>());

  const loadItems = useCallback(async (threadId: string) => {
    openThreads.current.add(threadId);
    const items = await api<ChatItem[]>(`/api/threads/${threadId}/items`);
    dispatch({ type: 'items', threadId, items });
  }, []);

  const refresh = useCallback(async () => {
    const data = await api<Bootstrap>('/api/bootstrap');
    dispatch({ type: 'bootstrap', data });
  }, []);

  // WebSocket com reconexão automática; ao reconectar, ressincroniza tudo.
  useEffect(() => {
    let ws: WebSocket | undefined;
    let closed = false;
    let retry = 0;
    let timer: number | undefined;

    const connect = () => {
      clearTimeout(timer);
      if (closed || (ws && ws.readyState <= WebSocket.OPEN)) return;
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
      ws.onopen = () => {
        retry = 0;
        dispatch({ type: 'connected', value: true });
        void refresh().catch(() => {});
        for (const id of openThreads.current) void loadItems(id).catch(() => {});
      };
      ws.onmessage = (m) => {
        try {
          dispatch({ type: 'event', event: JSON.parse(m.data) });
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
  }, [refresh, loadItems, onRevoked]);

  const value = useMemo(() => ({ state, dispatch, loadItems, refresh }), [state, loadItems, refresh]);
  return <StateContext.Provider value={value}>{children}</StateContext.Provider>;
}

export function useAppState() {
  const ctx = useContext(StateContext);
  if (!ctx) throw new Error('useAppState fora do provider');
  return ctx;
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
