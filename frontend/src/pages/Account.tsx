import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import { ErrorState, LoadingState, PageHeader } from '../components/ui';
import { WalletSession } from '../components/WalletSession';

export function AccountPage() {
  const { user, refresh, walletAddress } = useAuth();
  const [profile, setProfile] = useState<any>(null);
  const [displayName, setDisplayName] = useState('');
  const [bio, setBio] = useState('');
  const [timezone, setTimezone] = useState('UTC');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  function load() {
    api<any>('/api/account')
      .then((data) => {
        setProfile(data);
        setDisplayName(data.user.displayName);
        setBio(data.profile?.bio || '');
        setTimezone(data.profile?.timezone || 'UTC');
      })
      .catch((err: Error) => setError(err.message));
  }

  useEffect(() => {
    load();
  }, []);

  async function save(event: FormEvent) {
    event.preventDefault();
    await api('/api/account', { method: 'PATCH', body: JSON.stringify({ displayName, bio, timezone }) });
    await refresh();
    setMessage('Profile saved');
  }

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!profile) return <LoadingState />;

  return (
    <div>
      <PageHeader title="Account settings" subtitle="Profile, wallet session, and the global emergency stop." />
      <form onSubmit={(event) => void save(event)} className="card grid gap-3 md:grid-cols-2">
        <label>
          <span className="label">Display name</span>
          <input className="field" value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
        </label>
        <label>
          <span className="label">Timezone</span>
          <input className="field" value={timezone} onChange={(event) => setTimezone(event.target.value)} />
        </label>
        <label className="md:col-span-2">
          <span className="label">Bio</span>
          <textarea className="field" value={bio} onChange={(event) => setBio(event.target.value)} />
        </label>
        <button className="btn-primary">Save profile</button>
      </form>
      <div className="card mt-4">
        <h2 className="font-semibold">Wallet session</h2>
        <p className="mt-2 text-sm text-mute">Signed in with {walletAddress || user?.walletAddress || 'a connected wallet'} · role {user?.role}</p>
        <div className="mt-3">
          <WalletSession />
        </div>
      </div>
      <div className="card mt-4">
        <h2 className="font-semibold">Session</h2>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            className="btn-danger"
            onClick={() =>
              void api('/api/account/emergency-stop', { method: 'POST' }).then(async () => {
                await refresh();
                setMessage('Emergency stop engaged');
              })
            }
          >
            Global emergency stop
          </button>
          <button
            className="btn-secondary"
            onClick={() =>
              void api('/api/account/emergency-resume', { method: 'POST' }).then(async () => {
                await refresh();
                setMessage('Emergency stop cleared. Agents stay paused until you resume them.');
              })
            }
          >
            Clear emergency stop
          </button>
        </div>
        {message ? <p className="mt-3 text-sm text-mute">{message}</p> : null}
      </div>
    </div>
  );
}
