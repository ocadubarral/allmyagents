import { spawn, type SpawnOptions } from 'node:child_process';
import type { ServerEvent } from '../../shared/types.ts';

export const isWindows = process.platform === 'win32';

export function stripAnsi(s: string) {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07]*\x07/g, '');
}

export function spawnCli(bin: string, args: string[], opts: SpawnOptions) {
  // No Windows os CLIs instalados via npm são shims .cmd, que exigem shell.
  return spawn(bin, args, { ...opts, shell: isWindows, windowsHide: true });
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Executa um comando e captura a saída (com tempo limite). */
export function run(
  bin: string,
  args: string[],
  opts: { env?: NodeJS.ProcessEnv; cwd?: string; input?: string; timeoutMs?: number } = {},
): Promise<RunResult> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let child;
    try {
      child = spawnCli(bin, args, { env: opts.env ?? process.env, cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ code: -1, stdout: '', stderr: String(e) });
      return;
    }
    const timer = setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs ?? 30_000);
    child.stdout!.on('data', (d) => (stdout += d));
    child.stderr!.on('data', (d) => (stderr += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: stderr + String(e) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    child.stdin!.on('error', () => {});
    child.stdin!.end(opts.input ?? '');
  });
}

type Listener = (e: ServerEvent) => void;

/** Barramento de eventos: tudo que muda é transmitido a todos os dispositivos conectados. */
export class Bus {
  private listeners = new Set<Listener>();
  on(fn: Listener) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  emit(e: ServerEvent) {
    for (const fn of this.listeners) fn(e);
  }
}

export function truncate(s: string, max = 20_000) {
  return s.length > max ? s.slice(0, max) + `\n… (${s.length - max} caracteres omitidos)` : s;
}
