import { useAppState, useCatalogs } from '../state.tsx';
import { ACCESS_LABELS, type AccessLevel, type AgentKind, type ThreadSettings } from '../../../shared/types.ts';

export const EFFORT_LABEL: Record<string, string> = {
  minimal: 'Mínimo',
  low: 'Baixo',
  medium: 'Médio',
  high: 'Alto',
  xhigh: 'Muito alto',
  max: 'Máximo',
  ultra: 'Ultra',
};

const CUSTOM = '__custom__';

/**
 * Seletores de agente, conta, modelo, esforço e acesso.
 * Mudanças valem a partir da próxima mensagem.
 */
export function SettingsBar({
  hostId,
  settings,
  onChange,
  compact,
}: {
  hostId?: string;
  settings: ThreadSettings;
  onChange: (patch: Partial<ThreadSettings>) => void;
  compact?: boolean;
}) {
  const { state } = useAppState();
  const catalogs = useCatalogs(hostId);
  const catalog = catalogs.find((c) => c.agent === settings.agent);
  const accounts = Object.values(state.accounts).filter((a) => a.agent === settings.agent && a.hostId === hostId);
  const models = catalog?.models ?? [];
  const model = models.find((m) => m.id === settings.model);
  const efforts = model?.efforts.length ? model.efforts : (catalog?.efforts ?? []);
  const hasMachineAccount = accounts.some((a) => a.method === 'system');

  const pickModel = (v: string) => {
    if (v === CUSTOM) {
      const id = prompt('ID do modelo (ex.: claude-opus-5-5 ou gpt-6.2-sol):', settings.model);
      if (id === null) return;
      onChange({ model: id.trim() });
      return;
    }
    const next = models.find((m) => m.id === v);
    // mantém o esforço se o novo modelo suportar; senão volta ao padrão
    const effort = next && settings.effort && !next.efforts.includes(settings.effort) ? '' : settings.effort;
    onChange({ model: v, effort });
  };

  return (
    <div className={`settings-bar ${compact ? 'compact' : ''}`}>
      <Chip label="Agente">
        <select
          value={settings.agent}
          onChange={(e) => {
            const agent = e.target.value as AgentKind;
            const first = Object.values(state.accounts).find((a) => a.agent === agent && a.hostId === hostId);
            onChange({ agent, accountId: first?.id ?? null, model: '', effort: '' });
          }}
        >
          {catalogs.map((c) => (
            <option key={c.agent} value={c.agent}>
              {c.label}
              {c.available ? '' : ' (não instalado)'}
            </option>
          ))}
        </select>
      </Chip>

      <Chip label="Conta">
        <select value={settings.accountId ?? ''} onChange={(e) => onChange({ accountId: e.target.value || null })}>
          {(!hasMachineAccount || !settings.accountId) && <option value="">Login da máquina</option>}
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.status?.loggedIn === false ? '⚠ ' : ''}
              {a.name}
            </option>
          ))}
        </select>
      </Chip>

      <Chip label="Modelo">
        <select value={settings.model} onChange={(e) => pickModel(e.target.value)}>
          <option value="">Padrão</option>
          {models.map((m) => (
            <option key={m.id} value={m.id} title={m.description}>
              {m.label}
            </option>
          ))}
          {settings.model && !model && <option value={settings.model}>{settings.model}</option>}
          <option value={CUSTOM}>Outro…</option>
        </select>
      </Chip>

      <Chip label="Esforço">
        <select value={settings.effort} onChange={(e) => onChange({ effort: e.target.value })}>
          <option value="">Padrão{model?.defaultEffort ? ` (${EFFORT_LABEL[model.defaultEffort] ?? model.defaultEffort})` : ''}</option>
          {efforts.map((e) => (
            <option key={e} value={e}>
              {EFFORT_LABEL[e] ?? e}
            </option>
          ))}
          {settings.effort && !efforts.includes(settings.effort) && <option value={settings.effort}>{settings.effort}</option>}
        </select>
      </Chip>

      <Chip label="Acesso">
        <select value={settings.access} onChange={(e) => onChange({ access: e.target.value as AccessLevel })}>
          {(Object.keys(ACCESS_LABELS) as AccessLevel[]).map((k) => (
            <option key={k} value={k}>
              {ACCESS_LABELS[k]}
            </option>
          ))}
        </select>
      </Chip>
    </div>
  );
}

function Chip({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="chip">
      <span className="chip-label">{label}</span>
      {children}
    </label>
  );
}
