export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Disparado quando a sessão expira ou é revogada em outro dispositivo. */
export const unauthorizedEvent = new EventTarget();

export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'),
    headers: init.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    credentials: 'same-origin',
  });
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    /* sem corpo */
  }
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/auth/')) unauthorizedEvent.dispatchEvent(new Event('401'));
    throw new ApiError(res.status, data?.error ?? `Erro ${res.status}`);
  }
  return data as T;
}

export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Chama a API de um computador específico: /api/x → /api/h/<computador>/x */
export function hostApi<T = unknown>(hostId: string | undefined, path: string, init: { method?: string; body?: unknown } = {}) {
  return api<T>(`/api/h/${encodeURIComponent(hostId ?? 'local')}${path.replace(/^\/api/, '')}`, init);
}
