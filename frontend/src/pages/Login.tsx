import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth';

export function LoginPage() {
  const { login, register, demo } = useAuth();
  const navigate = useNavigate();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('demo@vireo.app');
  const [password, setPassword] = useState('DemoPaper123!');
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (mode === 'login') await login(email, password);
      else await register(email, password, displayName || 'New trader');
      navigate('/app');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-canvas px-4">
      <form onSubmit={onSubmit} className="card w-full max-w-md">
        <Link to="/" className="mb-6 flex items-center gap-3">
          <img src="/logo.jpg" alt="Vireo" className="h-10 w-10 object-contain" />
          <span className="font-semibold">Vireo</span>
        </Link>
        <h1 className="text-2xl font-semibold">{mode === 'login' ? 'Sign in' : 'Create account'}</h1>
        <p className="mt-1 text-sm text-mute">Paper workspace. No real funds move from this screen.</p>
        {mode === 'register' ? (
          <label className="mt-5 block">
            <span className="label">Display name</span>
            <input className="field" value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
          </label>
        ) : null}
        <label className="mt-4 block">
          <span className="label">Email</span>
          <input className="field" type="email" value={email} onChange={(event) => setEmail(event.target.value)} required />
        </label>
        <label className="mt-4 block">
          <span className="label">Password</span>
          <input className="field" type="password" value={password} onChange={(event) => setPassword(event.target.value)} required />
        </label>
        {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}
        <button className="btn-primary mt-5 w-full" disabled={busy}>
          {busy ? 'Working…' : mode === 'login' ? 'Sign in' : 'Create account'}
        </button>
        <button
          type="button"
          className="btn-secondary mt-3 w-full"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError('');
            try {
              await demo();
              navigate('/app');
            } catch (err) {
              setError(err instanceof Error ? err.message : 'Demo login unavailable');
            } finally {
              setBusy(false);
            }
          }}
        >
          Continue with demo workspace
        </button>
        <button type="button" className="mt-4 text-sm text-brand" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
          {mode === 'login' ? 'Need an account?' : 'Already registered?'}
        </button>
        <p className="mt-4 text-xs text-mute">Local demo: demo@vireo.app / DemoPaper123!</p>
      </form>
    </div>
  );
}
