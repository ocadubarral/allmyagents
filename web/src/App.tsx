import { useCallback, useEffect, useState } from 'react';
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

function Shell() {
  const { state } = useAppState();
  const route = useRoute();
  const [drawer, setDrawer] = useState(false);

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
    <div className={`app ${drawer ? 'drawer-open' : ''}`}>
      <Sidebar route={route} />
      <div className="scrim" onClick={() => setDrawer(false)} />
      <main className="main">{main}</main>
    </div>
  );
}
