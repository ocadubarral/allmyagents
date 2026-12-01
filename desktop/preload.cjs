// Ponte mínima entre a interface e a janela do app (botões de fechar/minimizar/ampliar).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('amaDesktop', {
  platform: process.platform,
  minimize: () => ipcRenderer.send('ama:window', 'minimize'),
  toggleMaximize: () => ipcRenderer.send('ama:window', 'maximize'),
  close: () => ipcRenderer.send('ama:window', 'close'),
  /** Mac: avisa quando os botões nativos aparecem/somem (para esconder o logo embaixo deles) */
  onControls: (cb) => {
    const f = (_e, visible) => cb(visible);
    ipcRenderer.on('ama:controls', f);
    return () => ipcRenderer.removeListener('ama:controls', f);
  },
});
