import { config } from '../config.ts';
import { run } from '../util.ts';
import type { AgentCatalog, ModelOption } from '../../../shared/types.ts';

const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

/** Aliases aceitos pelo `claude --model` + ids completos dos modelos atuais. */
const CLAUDE_MODELS: ModelOption[] = [
  { id: 'fable', label: 'Fable (mais recente)', efforts: CLAUDE_EFFORTS },
  { id: 'opus', label: 'Opus (mais recente)', efforts: CLAUDE_EFFORTS },
  { id: 'sonnet', label: 'Sonnet (mais recente)', efforts: CLAUDE_EFFORTS },
  { id: 'haiku', label: 'Haiku (mais recente)', efforts: CLAUDE_EFFORTS },
  { id: 'claude-fable-5-2', label: 'Claude Fable 5.2', efforts: CLAUDE_EFFORTS },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', efforts: CLAUDE_EFFORTS },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', efforts: CLAUDE_EFFORTS },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', efforts: CLAUDE_EFFORTS },
];

const CODEX_FALLBACK_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh'];

let cache: { at: number; catalogs: AgentCatalog[] } | undefined;

async function version(bin: string) {
  const r = await run(bin, ['--version'], { timeoutMs: 15_000 });
  if (r.code !== 0) return { available: false, error: (r.stderr || r.stdout).trim().slice(0, 300) || 'não encontrado' };
  return { available: true, version: r.stdout.trim().split('\n').pop() };
}

/** O Codex expõe o catálogo de modelos (com os esforços de cada um) via `codex debug models`. */
async function codexModels(): Promise<ModelOption[]> {
  const r = await run(config.codexBin, ['debug', 'models'], { timeoutMs: 30_000 });
  try {
    const j = JSON.parse(r.stdout) as { models: any[] };
    return j.models
      .filter((m) => m.visibility !== 'hide')
      .sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99))
      .map((m) => ({
        id: m.slug,
        label: m.display_name ?? m.slug,
        description: m.description,
        efforts: (m.supported_reasoning_levels ?? []).map((x: any) => x.effort),
        defaultEffort: m.default_reasoning_level,
      }));
  } catch {
    return [];
  }
}

export async function getCatalogs(refresh = false): Promise<AgentCatalog[]> {
  if (cache && !refresh && Date.now() - cache.at < 10 * 60_000) return cache.catalogs;
  const [cv, xv] = await Promise.all([version(config.claudeBin), version(config.codexBin)]);
  const xModels = xv.available ? await codexModels() : [];
  const catalogs: AgentCatalog[] = [
    {
      agent: 'claude',
      label: 'Claude Code',
      bin: config.claudeBin,
      ...cv,
      models: CLAUDE_MODELS,
      efforts: CLAUDE_EFFORTS,
    },
    {
      agent: 'codex',
      label: 'Codex',
      bin: config.codexBin,
      ...xv,
      models: xModels,
      efforts: xModels.length ? [...new Set(xModels.flatMap((m) => m.efforts))] : CODEX_FALLBACK_EFFORTS,
    },
  ];
  cache = { at: Date.now(), catalogs };
  return catalogs;
}
