import type { ChatItem, ThreadSettings } from '../../../shared/types.ts';

export type ItemInput = Omit<ChatItem, 'threadId' | 'ts'> & { ts?: number };

/** Para onde o adaptador envia o que entendeu da saída do CLI. */
export interface RunSink {
  /** cria ou atualiza um item da conversa (pelo id) */
  item(item: ItemInput): void;
  /** id da sessão nativa do agente */
  session(id: string): void;
  /** texto parcial sendo gerado (streaming) */
  draft(text: string): void;
}

export interface RunInput {
  settings: ThreadSettings;
  sessionId: string | null;
  /** prefixo para ids gerados nesta execução */
  runId: string;
}

export interface OutputParser {
  handle(event: Record<string, unknown>): void;
  /** algum resultado final (sucesso ou erro) já foi reportado? */
  readonly reportedFinal: boolean;
  /** fecha ferramentas que ficaram "em execução" */
  finalize(interrupted: boolean): void;
}

export function stringifyContent(c: unknown): string {
  if (c == null) return '';
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    return c
      .map((x) => {
        if (x && typeof x === 'object') {
          const o = x as Record<string, unknown>;
          if (o.type === 'text' && typeof o.text === 'string') return o.text;
          if (o.type === 'image') return '[imagem]';
        }
        return typeof x === 'string' ? x : JSON.stringify(x);
      })
      .join('\n');
  }
  return JSON.stringify(c, null, 2);
}

/** Mantém o estado dos itens de ferramenta para atualizá-los quando o resultado chega. */
export class ToolTracker {
  private tools = new Map<string, ItemInput>();
  constructor(private sink: RunSink) {}

  upsert(item: ItemInput) {
    this.tools.set(item.id, item);
    this.sink.item(item);
  }
  get(id: string) {
    return this.tools.get(id);
  }
  finalize(interrupted: boolean) {
    for (const item of this.tools.values()) {
      if (item.tool?.status === 'running') {
        item.tool = { ...item.tool, status: interrupted ? 'error' : 'done' };
        this.sink.item(item);
      }
    }
  }
}
