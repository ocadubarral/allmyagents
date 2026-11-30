import { memo, useState } from 'react';
import { Markdown } from './Markdown.tsx';
import type { ChatItem, ToolInfo } from '../../../shared/types.ts';

/** Resumo de uma linha do que a ferramenta recebeu. */
function toolSummary(tool: ToolInfo): string {
  const i = (tool.input ?? {}) as Record<string, any>;
  if (typeof i.command === 'string') return i.command;
  if (Array.isArray(i.command)) return i.command.join(' ');
  if (typeof i.file_path === 'string') return i.file_path;
  if (typeof i.path === 'string') return i.path;
  if (typeof i.pattern === 'string') return i.pattern;
  if (typeof i.query === 'string') return i.query;
  if (typeof i.url === 'string') return i.url;
  if (typeof i.description === 'string') return i.description;
  if (Array.isArray(i.changes)) return i.changes.map((c: any) => `${c.kind ?? ''} ${c.path}`.trim()).join(', ');
  if (Array.isArray(i.todos)) return `${i.todos.length} tarefas`;
  if (Array.isArray(i.items)) return `${i.items.length} itens`;
  return '';
}

function TodoList({ items }: { items: any[] }) {
  return (
    <ul className="todo">
      {items.map((t, n) => {
        const done = t.completed === true || t.status === 'completed';
        const active = t.status === 'in_progress';
        return (
          <li key={n} className={done ? 'done' : active ? 'active' : ''}>
            {done ? '☑' : active ? '◐' : '☐'} {t.text ?? t.content ?? t.activeForm ?? JSON.stringify(t)}
          </li>
        );
      })}
    </ul>
  );
}

function ToolCard({ item }: { item: ChatItem }) {
  const tool = item.tool!;
  const [open, setOpen] = useState(false);
  const input = (tool.input ?? {}) as Record<string, any>;
  const todos = Array.isArray(input.todos) ? input.todos : Array.isArray(input.items) ? input.items : null;
  const summary = toolSummary(tool);

  return (
    <div className={`tool ${tool.status} ${item.meta?.sub ? 'sub' : ''}`}>
      <button className="tool-head" onClick={() => setOpen((o) => !o)}>
        <span className={`tool-icon ${tool.status}`}>{tool.status === 'running' ? <span className="spinner" /> : tool.status === 'error' ? '✕' : '✓'}</span>
        <span className="tool-name">{tool.name}</span>
        <span className="tool-summary mono">{summary}</span>
        <span className="tool-toggle">{open ? '▾' : '▸'}</span>
      </button>
      {todos && !open && <TodoList items={todos} />}
      {open && (
        <div className="tool-body">
          {typeof input.old_string === 'string' && typeof input.new_string === 'string' ? (
            <div className="diff mono">
              {input.old_string.split('\n').map((l: string, n: number) => (
                <div key={`o${n}`} className="del">
                  - {l}
                </div>
              ))}
              {input.new_string.split('\n').map((l: string, n: number) => (
                <div key={`n${n}`} className="add">
                  + {l}
                </div>
              ))}
            </div>
          ) : (
            <pre className="mono">{JSON.stringify(tool.input, null, 2)}</pre>
          )}
          {tool.output && (
            <>
              <div className="tool-label">Saída</div>
              <pre className="mono output">{tool.output}</pre>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function fmtDuration(ms: number) {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}min ${s % 60}s`;
}

function ResultLine({ item }: { item: ChatItem }) {
  const m = item.meta ?? {};
  const usage = m.usage as Record<string, number> | undefined;
  const parts: string[] = ['Concluído'];
  if (typeof m.durationMs === 'number') parts.push(fmtDuration(m.durationMs));
  if (typeof m.costUsd === 'number' && m.costUsd > 0) parts.push(`US$ ${m.costUsd.toFixed(3)}`);
  if (usage) {
    const inp = (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cached_input_tokens ?? 0);
    const out = usage.output_tokens ?? 0;
    if (inp || out) parts.push(`${fmtTokens(inp)} entrada · ${fmtTokens(out)} saída`);
  }
  if (typeof m.model === 'string') parts.push(m.model);
  return <div className="result-line">{parts.join(' · ')}</div>;
}

const fmtTokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

export const ItemView = memo(function ItemView({ item }: { item: ChatItem }) {
  switch (item.kind) {
    case 'user':
      return (
        <div className="msg user">
          <div className="bubble">{item.text}</div>
        </div>
      );
    case 'assistant':
      return (
        <div className={`msg assistant ${item.meta?.sub ? 'sub' : ''}`}>
          <Markdown text={item.text ?? ''} />
        </div>
      );
    case 'thinking':
      return (
        <details className="thinking">
          <summary>Raciocínio</summary>
          <Markdown text={item.text ?? ''} />
        </details>
      );
    case 'tool':
      return <ToolCard item={item} />;
    case 'system':
      return <div className={`system-line ${item.meta?.warning ? 'warning' : ''}`}>{item.text}</div>;
    case 'error':
      return <div className="error-box">{item.text}</div>;
    case 'result':
      return <ResultLine item={item} />;
  }
});
