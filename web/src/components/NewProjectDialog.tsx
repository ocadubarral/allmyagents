import { useEffect, useState, type FormEvent } from 'react';
import { errMsg, hostApi } from '../api.ts';
import { useAppState, useCatalogs } from '../state.tsx';

import { Modal, platformLabel } from './ui.tsx';
import type { AgentKind, Project } from '../../../shared/types.ts';

interface Listing {
  path: string;
  parent: string | null;
  home: string;
  roots: string[];
  isGit: boolean;
  dirs: { name: string; path: string; isGit: boolean }[];
}

export function FolderPicker({ hostId, value, onPick }: { hostId?: string; value: string; onPick: (path: string) => void }) {
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState('');

  const load = async (path: string) => {
    setError('');
    try {
      setListing(await hostApi<Listing>(hostId, `/api/fs/list?path=${encodeURIComponent(path)}`));
    } catch (e) {
      setError(errMsg(e));
    }
  };

  useEffect(() => {
    void load(value);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const mkdir = async () => {
    if (!listing) return;
    const name = prompt('Nome da nova pasta:');
    if (!name) return;
    try {
      const r = await hostApi<{ path: string }>(hostId, '/api/fs/mkdir', { body: { path: `${listing.path}${/[\\/]$/.test(listing.path) ? '' : '/'}${name}` } });
      await load(r.path);
      onPick(r.path);
    } catch (e) {
      setError(errMsg(e));
    }
  };

  return (
    <div className="picker">
      <div className="picker-bar">
        <button type="button" className="btn small" disabled={!listing?.parent} onClick={() => listing?.parent && load(listing.parent)}>
          ↑ Voltar
        </button>
        <button type="button" className="btn small" onClick={() => listing && load(listing.home)}>
          Início
        </button>
        <button type="button" className="btn small" onClick={mkdir}>
          + Pasta
        </button>
        {listing && listing.roots.length > 1 && (
          <select
            className="small"
            value={listing.roots.find((r) => listing.path.toUpperCase().startsWith(r.toUpperCase())) ?? ''}
            onChange={(e) => load(e.target.value)}
            aria-label="Unidade"
          >
            {listing.roots.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="picker-path mono small">{listing?.path ?? '…'}</div>
      {error && <div className="form-error">{error}</div>}
      <ul className="picker-list">
        {listing?.dirs.map((d) => (
          <li key={d.path}>
            <button
              type="button"
              className={d.path === value ? 'selected' : ''}
              onClick={() => {
                onPick(d.path);
                void load(d.path);
              }}
            >
              <span>📁 {d.name}</span>
              {d.isGit && <span className="tag">git</span>}
            </button>
          </li>
        ))}
        {listing && listing.dirs.length === 0 && <li className="muted small pad">Sem subpastas.</li>}
      </ul>
      {listing && (
        <button type="button" className="btn small primary" onClick={() => onPick(listing.path)}>
          Usar esta pasta
        </button>
      )}
    </div>
  );
}

export function NewProjectDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const { state } = useAppState();
  const onlineHosts = state.hosts.filter((h) => h.online);
  const [hostId, setHostId] = useState(onlineHosts[0]?.id ?? 'local');
  const catalogs = useCatalogs(hostId);
  const [mode, setMode] = useState<'folder' | 'clone'>('folder');
  const [path, setPath] = useState('');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [parent, setParent] = useState('');
  const [browsing, setBrowsing] = useState(false);
  const firstAvailable = catalogs.find((c) => c.available)?.agent ?? 'claude';
  const [agent, setAgent] = useState<AgentKind>(firstAvailable);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const defaults = { agent };
      const p =
        mode === 'folder'
          ? await hostApi<Project>(hostId, '/api/projects', { body: { name, path, defaults } })
          : await hostApi<Project>(hostId, '/api/projects/clone', { body: { url, parent, name, defaults } });
      onCreated(p.id);
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Novo projeto" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        {onlineHosts.length > 1 && (
          <label>
            Computador
            <select
              value={hostId}
              onChange={(e) => {
                setHostId(e.target.value);
                setPath('');
                setParent('');
                setBrowsing(false);
              }}
            >
              {onlineHosts.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name} {platformLabel(h.platform) && `(${platformLabel(h.platform)})`}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="segmented">
          <button type="button" className={mode === 'folder' ? 'on' : ''} onClick={() => setMode('folder')}>
            Pasta existente
          </button>
          <button type="button" className={mode === 'clone' ? 'on' : ''} onClick={() => setMode('clone')}>
            Clonar repositório
          </button>
        </div>

        {mode === 'folder' ? (
          <label>
            Pasta no servidor
            <div className="row">
              <input
                className="mono"
                placeholder="C:\Users\voce\projetos\meu-app"
                value={path}
                onChange={(e) => setPath(e.target.value)}
              />
              <button type="button" className="btn" onClick={() => setBrowsing((b) => !b)}>
                {browsing ? 'Fechar' : 'Procurar'}
              </button>
            </div>
          </label>
        ) : (
          <>
            <label>
              URL do repositório
              <input
                className="mono"
                placeholder="https://github.com/voce/repo.git"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
            </label>
            <label>
              Clonar dentro de
              <div className="row">
                <input className="mono" placeholder="(pasta pessoal)" value={parent} onChange={(e) => setParent(e.target.value)} />
                <button type="button" className="btn" onClick={() => setBrowsing((b) => !b)}>
                  {browsing ? 'Fechar' : 'Procurar'}
                </button>
              </div>
            </label>
          </>
        )}

        {browsing && (
          <FolderPicker
            key={hostId}
            hostId={hostId}
            value={mode === 'folder' ? path : parent}
            onPick={(p) => (mode === 'folder' ? setPath(p) : setParent(p))}
          />
        )}

        <label>
          Nome (opcional)
          <input placeholder="Usa o nome da pasta" value={name} onChange={(e) => setName(e.target.value)} />
        </label>

        <label>
          Agente padrão
          <select value={agent} onChange={(e) => setAgent(e.target.value as AgentKind)}>
            {catalogs.map((c) => (
              <option key={c.agent} value={c.agent}>
                {c.label}
                {c.available ? '' : ' (não instalado)'}
              </option>
            ))}
          </select>
        </label>

        {error && <div className="form-error">{error}</div>}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button className="btn primary" disabled={busy || (mode === 'folder' ? !path : !url)}>
            {busy ? (mode === 'clone' ? 'Clonando…' : 'Criando…') : 'Criar projeto'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
