import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import './styles.css';

// Dentro do app desktop (Electron) a janela não tem a barra de título do sistema:
// marcamos o <html> para o CSS reservar o espaço dos botões da janela e permitir arrastar.
if (/Electron\//.test(navigator.userAgent)) {
  const ua = navigator.userAgent;
  document.documentElement.classList.add('desktop', /Mac OS X/.test(ua) ? 'mac' : /Windows/.test(ua) ? 'win' : 'linux');
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
