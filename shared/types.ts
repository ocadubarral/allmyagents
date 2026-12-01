// Tipos compartilhados entre o servidor e a interface web.

export type AgentKind = 'claude' | 'codex';

/** Nível de acesso unificado, traduzido para cada agente. */
export type AccessLevel = 'readonly' | 'edit' | 'full';

/**
 * Como uma conta se autentica:
 * - system:  usa o login já existente na máquina (~/.claude ou ~/.codex)
 * - login:   diretório isolado; o login é feito rodando um comando no terminal do servidor
 * - token:   token de longa duração do `claude setup-token` (assinatura Claude)
 * - api_key: chave de API (Anthropic ou OpenAI)
 * - device:  login por código de dispositivo (Codex / ChatGPT), feito pela própria interface
 */
export type AccountMethod = 'system' | 'login' | 'token' | 'api_key' | 'device';

export interface AccountStatus {
  loggedIn: boolean;
  detail?: string;
  checkedAt: number;
}

export interface Account {
  /** computador ao qual pertence (preenchido pela interface) */
  hostId?: string;
  id: string;
  name: string;
  agent: AgentKind;
  method: AccountMethod;
  createdAt: number;
  status?: AccountStatus;
  /** Comando para fazer login pelo terminal (método "login"). */
  loginCommand?: string;
}

export interface ThreadSettings {
  agent: AgentKind;
  /** null = login padrão da máquina */
  accountId: string | null;
  /** '' = modelo padrão do CLI */
  model: string;
  /** '' = esforço padrão do CLI */
  effort: string;
  access: AccessLevel;
}

export interface Project {
  /** computador ao qual pertence (preenchido pela interface) */
  hostId?: string;
  id: string;
  name: string;
  path: string;
  defaults: ThreadSettings;
  createdAt: number;
  updatedAt: number;
  /** a pasta existe neste computador? (preenchido pelo servidor) */
  exists?: boolean;
}

export type ThreadStatus = 'idle' | 'running' | 'error';

export interface Thread {
  /** computador ao qual pertence (preenchido pela interface) */
  hostId?: string;
  id: string;
  projectId: string;
  title: string;
  settings: ThreadSettings;
  /** id da sessão nativa do agente (para continuar a conversa) */
  sessionId: string | null;
  sessionAgent: AgentKind | null;
  sessionAccountId: string | null;
  status: ThreadStatus;
  lastError?: string;
  /** todos os ids de sessão nativa que esta conversa já usou */
  knownSessionIds?: string[];
  /** importada de uma sessão criada fora da plataforma (terminal, IDE…) */
  importedFrom?: AgentKind;
  /** enquanto true, o histórico acompanha o arquivo de sessão do agente */
  syncFromFile?: boolean;
  createdAt: number;
  updatedAt: number;
}

export type ItemKind = 'user' | 'assistant' | 'thinking' | 'tool' | 'system' | 'error' | 'result';

export interface ToolInfo {
  name: string;
  input?: unknown;
  output?: string;
  status: 'running' | 'done' | 'error';
}

export interface ChatItem {
  id: string;
  threadId: string;
  ts: number;
  kind: ItemKind;
  text?: string;
  tool?: ToolInfo;
  meta?: Record<string, unknown>;
}

export interface ModelOption {
  id: string;
  label: string;
  description?: string;
  efforts: string[];
  defaultEffort?: string;
}

export interface AgentCatalog {
  agent: AgentKind;
  label: string;
  bin: string;
  available: boolean;
  version?: string;
  error?: string;
  models: ModelOption[];
  /** esforços quando o modelo é o padrão ou personalizado */
  efforts: string[];
}

export interface DeviceSession {
  id: string;
  name: string;
  createdAt: number;
  lastSeenAt: number;
  current?: boolean;
}

export interface Bootstrap {
  /** versão do app (pacote em uso) */
  version?: string;
  app?: AppStatus;
  projects: Project[];
  threads: Thread[];
  accounts: Account[];
  catalogs: AgentCatalog[];
}

export type ServerEvent =
  | { type: 'project.upsert'; project: Project }
  | { type: 'project.delete'; id: string }
  | { type: 'thread.upsert'; thread: Thread }
  | { type: 'thread.delete'; id: string }
  | { type: 'item.upsert'; item: ChatItem }
  | { type: 'items.replace'; threadId: string; items: ChatItem[] }
  | { type: 'items.stale'; threadId: string }
  | { type: 'draft'; threadId: string; text: string }
  | { type: 'account.upsert'; account: Account }
  | { type: 'account.delete'; id: string }
  | { type: 'login.output'; accountId: string; line: string }
  | { type: 'login.done'; accountId: string; ok: boolean }
  | { type: 'catalog'; catalogs: AgentCatalog[] }
  | { type: 'app.status'; status: AppStatus };

/** Atualização do app (quando roda dentro do app desktop). */
export interface AppStatus {
  version: string;
  latest?: string;
  state: 'idle' | 'checking' | 'downloading' | 'waiting' | 'restarting' | 'needs-app' | 'error';
  error?: string;
  checkedAt?: number;
  /** este computador consegue se atualizar sozinho (app desktop) */
  canUpdate: boolean;
}

/** Um computador que roda os agentes (o próprio servidor local ou um conectado à nuvem). */
export interface Host {
  id: string;
  name: string;
  platform?: string;
  version?: string;
  online: boolean;
  /** a interface está sendo servida por este próprio computador */
  local?: boolean;
  lastSeenAt?: number;
}

/** O que a interface recebe pelo WebSocket (do servidor local ou da nuvem). */
export type ClientMessage = { type: 'host.event'; hostId: string; event: ServerEvent } | { type: 'hosts'; hosts: Host[] };

/** Conexão deste computador com o servidor na nuvem. */
export interface RelayStatus {
  configured: boolean;
  connected: boolean;
  url?: string;
  hostId?: string;
  name?: string;
  error?: string;
}

export interface ImportStatus {
  enabled: boolean;
  lastScanAt?: number;
  scanning: boolean;
  sessionsFound: number;
  threadsImported: number;
  ignoredProjects: number;
  ignoredSessions: number;
  /** o que foi encontrado na última verificação e por que ficou de fora */
  breakdown?: { imported: number; automated: number; repeated: number; temp: number; hidden: number };
  sources: { agent: AgentKind; path: string; exists: boolean }[];
}

export const ACCESS_LABELS: Record<AccessLevel, string> = {
  readonly: 'Somente leitura',
  edit: 'Editar arquivos',
  full: 'Acesso total',
};
