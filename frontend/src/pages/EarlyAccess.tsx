import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../api';

const X_URL = 'https://x.com/vhandxyz';

function normalizeHandle(value: string): string {
  return value.trim().replace(/^@+/, '');
}

function XIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="h-4 w-4 fill-current">
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-4.714-6.231-5.401 6.231H2.744l7.727-8.835L1.254 2.25H8.08l4.253 5.622L18.244 2.25zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  );
}

export function EarlyAccessPage() {
  const [handle, setHandle] = useState('');
  const [followedX, setFollowedX] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ xHandle: string; alreadyRegistered: boolean } | null>(null);

  useEffect(() => {
    const previous = document.body.style.background;
    document.body.style.background = '#FFFFFF';
    return () => {
      document.body.style.background = previous;
    };
  }, []);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const xHandle = normalizeHandle(handle).toLowerCase();
    if (!/^[a-z0-9_]{1,15}$/.test(xHandle)) {
      setError('Enter a valid X handle using 1 to 15 letters, numbers, or underscores.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const data = await api<{ ok: true; alreadyRegistered: boolean; xHandle: string }>('/api/early-access', {
        method: 'POST',
        body: JSON.stringify({ xHandle, followedX }),
      });
      setResult({ xHandle: data.xHandle, alreadyRegistered: data.alreadyRegistered });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to join the waitlist');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-white px-6">
      <div className="w-full max-w-xl text-center">
        <div className="flex items-center justify-center gap-3">
          <img src="/logo.jpg" alt="" className="h-11 w-11 object-contain" />
          <span className="text-[28px] font-bold tracking-tight text-[#11A046]">vhand</span>
        </div>

        <p className="mt-8 text-sm font-semibold tracking-wide text-[#111315]">Early Access</p>
        <p className="mt-2 text-sm leading-6 text-[#6B7280] md:whitespace-nowrap">
          Autonomous AI portfolio agents on Robinhood Chain. Drop your X handle to join the waitlist.
        </p>

        {result ? (
          <div className="mt-8">
            <p className="text-base font-medium text-[#111315]">
              {result.alreadyRegistered
                ? `You're already on the list, @${result.xHandle}.`
                : `You're on the early access list, @${result.xHandle}.`}
            </p>
            <a
              className="mt-4 inline-flex items-center gap-2 text-sm font-medium text-[#11A046] hover:text-[#0E8A3C]"
              href={X_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              <XIcon />
              @vhandxyz
            </a>
          </div>
        ) : (
          <div className="mt-8">
            <a
              className="inline-flex items-center justify-center gap-2 rounded-full border border-[#E5E7EB] px-4 py-2.5 text-sm font-medium text-[#111315] transition hover:border-[#11A046]"
              href={X_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => setFollowedX(true)}
            >
              <XIcon />
              {followedX ? 'Following @vhandxyz ✓' : 'Follow @vhandxyz on X'}
            </a>

            <form className="mx-auto mt-4 flex w-full max-w-md flex-col gap-3 sm:flex-row" onSubmit={(event) => void onSubmit(event)}>
              <label className="sr-only" htmlFor="x-handle">
                X handle
              </label>
              <input
                id="x-handle"
                className="w-full rounded-full border border-[#E5E7EB] bg-white px-4 py-2.5 text-sm text-[#111315] outline-none transition placeholder:text-[#9CA3AF] focus:border-[#11A046]"
                placeholder="@yourhandle"
                value={handle}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setHandle(normalizeHandle(event.target.value))}
              />
              <button
                className="shrink-0 rounded-full bg-[#11A046] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#0E8A3C] disabled:opacity-50"
                disabled={busy}
                type="submit"
              >
                {busy ? 'Requesting…' : 'Request Early Access'}
              </button>
            </form>
            {error ? <p className="mt-3 text-sm text-[#DC2626]">{error}</p> : null}
          </div>
        )}

        <a
          className="mt-10 inline-block text-xs text-[#9CA3AF] hover:text-[#6B7280]"
          href={X_URL}
          target="_blank"
          rel="noopener noreferrer"
        >
          @vhandxyz
        </a>
      </div>
    </div>
  );
}
