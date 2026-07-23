CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS question_groups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  canonical_question TEXT NOT NULL,
  people_count INTEGER NOT NULL DEFAULT 1 CHECK (people_count > 0),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'answered')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  answered_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS question_variants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID NOT NULL REFERENCES question_groups(id) ON DELETE CASCADE,
  raw_question TEXT NOT NULL,
  attendee_key TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS question_groups_relevance_idx
  ON question_groups (event_id, people_count DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS question_groups_status_idx
  ON question_groups (event_id, status);

CREATE INDEX IF NOT EXISTS question_variants_group_idx
  ON question_variants (group_id, created_at DESC);

CREATE TABLE IF NOT EXISTS question_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  raw_question TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'processing', 'completed', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  group_id UUID REFERENCES question_groups(id) ON DELETE SET NULL,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS question_jobs_idempotency_idx
  ON question_jobs (event_id, idempotency_key);

CREATE INDEX IF NOT EXISTS question_jobs_queue_idx
  ON question_jobs (status, created_at);

INSERT INTO events (name, slug)
VALUES ('Demo Conference', 'demo-conference')
ON CONFLICT (slug) DO NOTHING;
