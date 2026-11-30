import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const config = {
  port: Number(process.env.PORT ?? 4317),
  /** 0.0.0.0 para acessar de outros dispositivos na rede (protegido por senha). */
  host: process.env.HOST ?? '0.0.0.0',
  dataDir: path.resolve(process.env.ALLMYAGENTS_DATA ?? path.join(os.homedir(), '.allmyagents')),
  claudeBin: process.env.CLAUDE_BIN ?? 'claude',
  codexBin: process.env.CODEX_BIN ?? 'codex',
  webDist: fileURLToPath(new URL('../../web/dist', import.meta.url)),
  /** Duração da sessão de um dispositivo conectado. */
  sessionTtlMs: 1000 * 60 * 60 * 24 * 30,
};
