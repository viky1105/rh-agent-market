-- Early access waitlist for vhand.xyz.
-- Handles are stored lowercase. The API writes with a privileged role.
-- RLS is forced so anon and authenticated Data API clients cannot read or write rows.

CREATE TABLE IF NOT EXISTS public.early_access_waitlist (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  x_handle text NOT NULL UNIQUE,
  followed_x boolean NOT NULL DEFAULT false,
  source text NOT NULL DEFAULT 'vhand.xyz',
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.early_access_waitlist ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.early_access_waitlist FORCE ROW LEVEL SECURITY;
