import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

declare const __AMA_VERSION__: string | undefined;
/** versão do pacote do app (definida no empacotamento; "dev" ao rodar o código direto) */
export const APP_VERSION = typeof __AMA_VERSION__ === 'string' ? __AMA_VERSION__ : 'dev';

export const config = {
  port: Number(process.env.PORT ?? 4317),
  /** 0.0.0.0 para acessar de outros dispositivos na rede (protegido por senha). */
  host: process.env.HOST ?? '0.0.0.0',
  dataDir: path.resolve(process.env.ALLMYAGENTS_DATA ?? path.join(os.homedir(), '.allmyagents')),
  claudeBin: process.env.CLAUDE_BIN ?? 'claude',
  codexBin: process.env.CODEX_BIN ?? 'codex',
  webDist: process.env.ALLMYAGENTS_WEB_DIST ?? fileURLToPath(new URL('../../web/dist', import.meta.url)),
  /** token que o app desktop usa para entrar sem senha (só aceito em 127.0.0.1) */
  desktopToken: process.env.ALLMYAGENTS_DESKTOP_TOKEN,
  /** servidor aceita só conexões deste computador (é o caso do app desktop) */
  get loopbackOnly() {
    return ['127.0.0.1', 'localhost', '::1'].includes(this.host);
  },
  /** Duração da sessão de um dispositivo conectado. */
  sessionTtlMs: 1000 * 60 * 60 * 24 * 30,
};
