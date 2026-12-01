import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { api, unauthorizedEvent } from './api.ts';
import { parseRoute, StateProvider, useAppState, type Route } from './state.tsx';
import { AuthScreen } from './components/AuthScreen.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { ThreadView } from './components/ThreadView.tsx';
import { ProjectView } from './components/ProjectView.tsx';
import { SettingsView } from './components/SettingsView.tsx';
import { HomeView } from './components/HomeView.tsx';

type AuthState = { loading: true } | { loading: false; needsSetup: boolean; authenticated: boolean; cloud: boolean };

export function App() {
  const [auth, setAuth] = useState<AuthState>({ loading: true });

  const check = useCallback(async () => {
    try {
      const s = await api<{ needsSetup: boolean; authenticated: boolean; cloud?: boolean }>('/api/auth/state');
      setAuth({ loading: false, ...s, cloud: !!s.cloud });
    } catch {
      setAuth({ loading: false, needsSetup: false, authenticated: false, cloud: false });
    }
  }, []);

  useEffect(() => {
    void check();
    const on = () => void check();
    unauthorizedEvent.addEventListener('401', on);
    return () => unauthorizedEvent.removeEventListener('401', on);
  }, [check]);

  if (auth.loading) return <div className="splash">Carregando…</div>;
  if (!auth.authenticated) return <AuthScreen needsSetup={auth.needsSetup} cloud={auth.cloud} onDone={check} />;
  return (
    <StateProvider cloud={auth.cloud} onRevoked={check}>
      <Shell />
    </StateProvider>
  );
}

function useRoute() {
  const [route, setRoute] = useState<Route>(() => parseRoute(location.hash));
  useEffect(() => {
    const on = () => setRoute(parseRoute(location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

const SIDEBAR_KEY = 'ama.sidebarWidth';
const SIDEBAR_DEFAULT = 290;
const clampWidth = (w: number) => Math.round(Math.min(Math.max(w, 220), Math.min(640, window.innerWidth - 360)));

/** Largura da barra lateral, ajustável arrastando a borda (salva neste dispositivo). */
function useSidebarWidth() {
  const [width, setWidth] = useState(() => {
    try {
      const v = Number(localStorage.getItem(SIDEBAR_KEY));
      return v ? clampWidth(v) : SIDEBAR_DEFAULT;
    } catch {
      return SIDEBAR_DEFAULT;
    }
  });
  const save = (w: number) => {
    try {
      localStorage.setItem(SIDEBAR_KEY, String(w));
    } catch {
      /* armazenamento indisponível */
    }
  };
  return { width, setWidth, save };
}

function SidebarResizer({ width, onChange, onDone }: { width: number; onChange: (w: number) => void; onDone: (w: number) => void }) {
  const start = useRef<{ x: number; w: number } | null>(null);
  const last = useRef(width);
  const down = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = { x: e.clientX, w: width };
    document.documentElement.classList.add('resizing');
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    last.current = clampWidth(start.current.w + e.clientX - start.current.x);
    onChange(last.current);
  };
  const up = () => {
    if (!start.current) return;
    start.current = null;
    document.documentElement.classList.remove('resizing');
    onDone(last.current);
  };
  return (
    <div
      className="sidebar-resizer"
      role="separator"
      aria-orientation="vertical"
      title="Arraste para ajustar · dois cliques para voltar ao padrão"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onDoubleClick={() => {
        onChange(SIDEBAR_DEFAULT);
        onDone(SIDEBAR_DEFAULT);
      }}
    />
  );
}

function Shell() {
  const { state } = useAppState();
  const route = useRoute();
  const [drawer, setDrawer] = useState(false);
  const sidebar = useSidebarWidth();

  // fecha o menu lateral (celular) ao navegar
  useEffect(() => setDrawer(false), [route]);

  const openMenu = () => setDrawer(true);

  if (!state.ready) return <div className="splash">Conectando…</div>;

  let main;
  if (route.name === 'thread') main = <ThreadView key={route.id} threadId={route.id} onMenu={openMenu} />;
  else if (route.name === 'project') main = <ProjectView key={route.id} projectId={route.id} onMenu={openMenu} />;
  else if (route.name === 'settings') main = <SettingsView onMenu={openMenu} />;
  else main = <HomeView onMenu={openMenu} />;

  return (
    <div className={`app ${drawer ? 'drawer-open' : ''}`} style={{ '--sidebar-w': `${sidebar.width}px` } as CSSProperties}>
      <Sidebar route={route} />
      <SidebarResizer width={sidebar.width} onChange={sidebar.setWidth} onDone={sidebar.save} />
      <div className="scrim" onClick={() => setDrawer(false)} />
      <main className="main">{main}</main>
    </div>
  );
}
