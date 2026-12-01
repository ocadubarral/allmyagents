import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { WindowControls } from './components/WindowControls.tsx';
import './styles.css';

// Dentro do app desktop (Electron) a janela não tem a barra de título do sistema:
// marcamos o <html> para o CSS reservar o espaço dos botões da janela e permitir arrastar.
if (window.amaDesktop || /Electron\//.test(navigator.userAgent)) {
  const p = window.amaDesktop?.platform ?? (/Mac OS X/.test(navigator.userAgent) ? 'darwin' : /Windows/.test(navigator.userAgent) ? 'win32' : 'linux');
  document.documentElement.classList.add('desktop', p === 'darwin' ? 'mac' : p === 'win32' ? 'win' : 'linux');
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <WindowControls />
    <App />
  </StrictMode>,
);
