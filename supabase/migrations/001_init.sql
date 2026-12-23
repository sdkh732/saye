-- Schema for Countycal (@Coutrycalbot) — Dual Jalali/Gregorian Community Calendar
-- Project: saye (cmlgyazujdubucbidpqb)

CREATE TABLE IF NOT EXISTS public.admins (
  telegram_id BIGINT PRIMARY KEY,
  username TEXT,
  display_name TEXT,
  role TEXT NOT NULL DEFAULT 'admin' CHECK (role IN ('owner', 'admin')),
  added_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.events (
  id BIGSERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT,
  event_date DATE NOT NULL,
  event_time TIME,
  category TEXT NOT NULL DEFAULT 'event' CHECK (category IN ('event', 'meeting', 'occasion', 'urgent', 'notice', 'birthday')),
  color TEXT NOT NULL DEFAULT '#3b82f6',
  is_yearly BOOLEAN NOT NULL DEFAULT false,
  created_by_tg_id BIGINT REFERENCES public.admins(telegram_id) ON DELETE SET NULL,
  created_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_events_date ON public.events (event_date);
CREATE INDEX IF NOT EXISTS idx_events_date_category ON public.events (event_date, category);
CREATE INDEX IF NOT EXISTS idx_events_yearly ON public.events (is_yearly) WHERE is_yearly = true;

CREATE TABLE IF NOT EXISTS public.bot_sessions (
  telegram_id BIGINT PRIMARY KEY,
  step TEXT NOT NULL,
  draft JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bot_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public read events" ON public.events;
CREATE POLICY "Public read events"
  ON public.events
  FOR SELECT
  TO anon, authenticated
  USING (true);
