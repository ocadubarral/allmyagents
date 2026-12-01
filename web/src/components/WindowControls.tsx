import { useEffect } from 'react';

interface DesktopBridge {
  platform: string;
  minimize: () => void;
  toggleMaximize: () => void;
  close: () => void;
  onControls: (cb: (visible: boolean) => void) => () => void;
}

declare global {
  interface Window {
    amaDesktop?: DesktopBridge;
  }
}

/**
 * App desktop sem barra de título: os botões de fechar/minimizar/ampliar ficam no canto
 * superior esquerdo e aparecem quando o mouse passa ali.
 * - Mac: botões nativos (o app mostra/esconde e avisa aqui, para o logo sair da frente).
 * - Windows/Linux: desenhados aqui.
 */
export function WindowControls() {
  const bridge = window.amaDesktop;

  useEffect(() => {
    if (!bridge || bridge.platform !== 'darwin') return;
    return bridge.onControls((visible) => document.documentElement.classList.toggle('controls-visible', visible));
  }, [bridge]);

  if (!bridge || bridge.platform === 'darwin') return null;
  return (
    <div className="win-controls" onDoubleClick={(e) => e.stopPropagation()}>
      <button className="wc close" title="Fechar" aria-label="Fechar" onClick={bridge.close}>
        <svg viewBox="0 0 10 10"><path d="M2.5 2.5l5 5M7.5 2.5l-5 5" /></svg>
      </button>
      <button className="wc min" title="Minimizar" aria-label="Minimizar" onClick={bridge.minimize}>
        <svg viewBox="0 0 10 10"><path d="M2 5h6" /></svg>
      </button>
      <button className="wc max" title="Ampliar" aria-label="Ampliar" onClick={bridge.toggleMaximize}>
        <svg viewBox="0 0 10 10"><path d="M3 3.2h3.8V7M7 7H3.2V3" /></svg>
      </button>
    </div>
  );
}
