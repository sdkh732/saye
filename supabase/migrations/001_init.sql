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
  status TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('pending', 'approved', 'rejected')),
  source_link TEXT,
  submitted_by_tg_id BIGINT,
  submitted_by_name TEXT,
  created_by_tg_id BIGINT REFERENCES public.admins(telegram_id) ON DELETE SET NULL,
  created_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_events_date ON public.events (event_date);
CREATE INDEX IF NOT EXISTS idx_events_date_category ON public.events (event_date, category);
CREATE INDEX IF NOT EXISTS idx_events_yearly ON public.events (is_yearly) WHERE is_yearly = true;
CREATE INDEX IF NOT EXISTS idx_events_status_date ON public.events (status, event_date);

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

-- Official shared day illustration (Admin-only write, Public read)
CREATE TABLE IF NOT EXISTS public.day_sketches (
  event_date DATE PRIMARY KEY,
  image_data TEXT NOT NULL,
  updated_by_tg_id BIGINT REFERENCES public.admins(telegram_id) ON DELETE SET NULL,
  updated_by_name TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Shared collective daily mood votes (1 vote per voter_id per day, changeable)
CREATE TABLE IF NOT EXISTS public.day_moods (
  event_date DATE NOT NULL,
  voter_id TEXT NOT NULL,
  mood TEXT NOT NULL CHECK (mood IN ('happy', 'calm', 'inspired', 'tired')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (event_date, voter_id)
);

CREATE INDEX IF NOT EXISTS idx_day_moods_date ON public.day_moods (event_date);

ALTER TABLE public.day_sketches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.day_moods ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public read day_sketches" ON public.day_sketches;
CREATE POLICY "Public read day_sketches"
  ON public.day_sketches FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "Public read day_moods" ON public.day_moods;
CREATE POLICY "Public read day_moods"
  ON public.day_moods FOR SELECT TO anon, authenticated USING (true);

-- One-time Telegram Bot Login sessions for standalone Web/PWA users
CREATE TABLE IF NOT EXISTS public.login_sessions (
  token TEXT PRIMARY KEY,
  session_token TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'expired')),
  telegram_id BIGINT,
  username TEXT,
  display_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  verified_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_login_sessions_session ON public.login_sessions (session_token) WHERE session_token IS NOT NULL;
ALTER TABLE public.login_sessions ENABLE ROW LEVEL SECURITY;

-- Track bot subscribers for broadcast messages
CREATE TABLE IF NOT EXISTS public.bot_users (
  telegram_id BIGINT PRIMARY KEY,
  username TEXT,
  first_name TEXT,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Broadcast announcements (bot, app notification, or both)
CREATE TABLE IF NOT EXISTS public.broadcasts (
  id BIGSERIAL PRIMARY KEY,
  body TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('bot', 'app', 'both')),
  sent_by_tg_id BIGINT REFERENCES public.admins(telegram_id) ON DELETE SET NULL,
  sent_by_name TEXT,
  delivered_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_broadcasts_app ON public.broadcasts (id DESC) WHERE channel IN ('app', 'both');

ALTER TABLE public.bot_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.broadcasts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public read app broadcasts" ON public.broadcasts;
CREATE POLICY "Public read app broadcasts"
  ON public.broadcasts FOR SELECT TO anon, authenticated
  USING (channel IN ('app', 'both'));

-- Pending community sketch submissions (approved sketches copy into day_sketches)
CREATE TABLE IF NOT EXISTS public.sketch_submissions (
  id BIGSERIAL PRIMARY KEY,
  event_date DATE NOT NULL,
  image_data TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  submitted_by_tg_id BIGINT,
  submitted_by_name TEXT,
  reviewed_by_tg_id BIGINT REFERENCES public.admins(telegram_id) ON DELETE SET NULL,
  reviewed_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_sketch_subs_status ON public.sketch_submissions (status, created_at);
ALTER TABLE public.sketch_submissions ENABLE ROW LEVEL SECURITY;
