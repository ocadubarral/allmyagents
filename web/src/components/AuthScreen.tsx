import { useState, type FormEvent } from 'react';
import { api, errMsg } from '../api.ts';

export function AuthScreen({ needsSetup, cloud, onDone }: { needsSetup: boolean; cloud?: boolean; onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (needsSetup && password !== confirm) return setError('As senhas não conferem.');
    setBusy(true);
    try {
      await api(needsSetup ? '/api/auth/setup' : '/api/auth/login', { body: { password } });
      onDone();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth">
      <form className="auth-card" onSubmit={submit}>
        <img src="/icon.svg" alt="" width={56} height={56} />
        <h1>AllMyAgents</h1>
        <p className="muted">
          {needsSetup
            ? cloud
              ? 'Primeiro acesso à sua nuvem: crie a senha. Você vai usá-la aqui, no celular e para conectar os apps do Mac e do Windows.'
              : 'Primeiro acesso: crie a senha que protege a plataforma. Você vai usá-la em todos os seus dispositivos.'
            : 'Entre com sua senha.'}
        </p>
        <input
          type="password"
          autoFocus
          autoComplete={needsSetup ? 'new-password' : 'current-password'}
          placeholder="Senha"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {needsSetup && (
          <input
            type="password"
            autoComplete="new-password"
            placeholder="Confirme a senha"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
        )}
        {error && <div className="form-error">{error}</div>}
        <button className="btn primary" disabled={busy || !password}>
          {busy ? 'Aguarde…' : needsSetup ? 'Criar senha e entrar' : 'Entrar'}
        </button>
      </form>
    </div>
  );
}
