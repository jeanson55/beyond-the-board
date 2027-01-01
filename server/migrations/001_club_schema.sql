CREATE TABLE IF NOT EXISTS club_invites (
  code_hash TEXT PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  claimed_at TIMESTAMPTZ,
  max_uses INTEGER NOT NULL DEFAULT 1,
  use_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS club_members (
  id UUID PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL,
  password_salt TEXT,
  password_hash TEXT,
  consent_at TIMESTAMPTZ NOT NULL,
  consent_version TEXT NOT NULL DEFAULT 'club-monitoring-v2',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  email TEXT,
  google_sub TEXT,
  username_needs_choice BOOLEAN NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS club_sessions (
  token_hash TEXT PRIMARY KEY,
  member_id UUID REFERENCES club_members(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('member','coach')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS club_password_resets (
  code_hash TEXT PRIMARY KEY,
  member_id UUID NOT NULL REFERENCES club_members(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS club_games (
  id BIGSERIAL PRIMARY KEY,
  member_id UUID NOT NULL REFERENCES club_members(id) ON DELETE CASCADE,
  game_hash TEXT NOT NULL,
  pgn TEXT NOT NULL,
  outcome TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'unknown',
  reviewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  review JSONB NOT NULL DEFAULT '[]'::jsonb,
  coach_feedback TEXT NOT NULL DEFAULT '',
  coach_focus TEXT NOT NULL DEFAULT '',
  coach_feedback_at TIMESTAMPTZ,
  member_acknowledged_at TIMESTAMPTZ,
  UNIQUE(member_id,game_hash)
);

CREATE TABLE IF NOT EXISTS club_progress (
  member_id UUID PRIMARY KEY REFERENCES club_members(id) ON DELETE CASCADE,
  progress JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS club_resources (
  id UUID PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('book','video')),
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS online_games (
  code TEXT PRIMARY KEY,
  record JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS club_tournaments (
  id UUID PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  starts_at TIMESTAMPTZ NOT NULL,
  capacity INTEGER,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS club_tournament_entries (
  tournament_id UUID NOT NULL REFERENCES club_tournaments(id) ON DELETE CASCADE,
  member_id UUID NOT NULL REFERENCES club_members(id) ON DELETE CASCADE,
  registered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(tournament_id,member_id)
);

CREATE INDEX IF NOT EXISTS club_games_member_recent ON club_games(member_id, reviewed_at DESC);
CREATE INDEX IF NOT EXISTS club_tournaments_date ON club_tournaments(starts_at);
CREATE UNIQUE INDEX IF NOT EXISTS club_members_google_sub_unique ON club_members(google_sub) WHERE google_sub IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS club_members_email_unique ON club_members(email) WHERE email IS NOT NULL;

ALTER TABLE club_members ALTER COLUMN password_salt DROP NOT NULL, ALTER COLUMN password_hash DROP NOT NULL;
ALTER TABLE club_members ALTER COLUMN consent_version SET DEFAULT 'club-monitoring-v2';
ALTER TABLE club_members ADD COLUMN IF NOT EXISTS email TEXT, ADD COLUMN IF NOT EXISTS google_sub TEXT, ADD COLUMN IF NOT EXISTS username_needs_choice BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE club_invites ADD COLUMN IF NOT EXISTS max_uses INTEGER NOT NULL DEFAULT 1;
ALTER TABLE club_invites ADD COLUMN IF NOT EXISTS use_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE club_games ADD COLUMN IF NOT EXISTS coach_feedback TEXT NOT NULL DEFAULT '';
ALTER TABLE club_games ADD COLUMN IF NOT EXISTS coach_focus TEXT NOT NULL DEFAULT '';
ALTER TABLE club_games ADD COLUMN IF NOT EXISTS coach_feedback_at TIMESTAMPTZ;
ALTER TABLE club_games ADD COLUMN IF NOT EXISTS member_acknowledged_at TIMESTAMPTZ;

UPDATE club_invites
SET expires_at=created_at+interval '100 days'
WHERE max_uses>1 AND claimed_at IS NULL AND expires_at>now()
  AND expires_at<created_at+interval '100 days';
