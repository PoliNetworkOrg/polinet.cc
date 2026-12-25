-- Second-level prefixes (`/<name>/<code>`) a service can own without
-- colliding with hand-made links. Names are lower-case; a URL or alias whose
-- namespace is NULL lives at the root.
CREATE TABLE IF NOT EXISTS namespaces (
  name VARCHAR(8) PRIMARY KEY,
  description TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- short_code is unique per namespace: see the indexes after url_aliases.
CREATE TABLE IF NOT EXISTS urls (
  id SERIAL PRIMARY KEY,
  is_custom BOOLEAN NOT NULL DEFAULT FALSE,
  original_url TEXT NOT NULL,
  short_code VARCHAR(25) NOT NULL,
  namespace VARCHAR(8) REFERENCES namespaces(name),
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  click_count INTEGER DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_short_code ON urls(short_code);

CREATE INDEX IF NOT EXISTS idx_created_at ON urls(created_at);

CREATE INDEX IF NOT EXISTS idx_updated_at ON urls(updated_at);

CREATE INDEX IF NOT EXISTS idx_click_count ON urls(click_count);

CREATE TABLE IF NOT EXISTS url_tags (
  url_id INTEGER NOT NULL REFERENCES urls(id) ON DELETE CASCADE,
  tag_name VARCHAR(50) NOT NULL,
  PRIMARY KEY (url_id, tag_name)
);

CREATE INDEX IF NOT EXISTS idx_url_tags_tag_name ON url_tags(tag_name);

-- last_clicked_at is the day of the last click on any route,
-- primary_last_clicked_at of the last one on the primary code: midnight UTC of
-- that day, never the time of a click. Clicks on aliases that were removed stay in
-- click_count and are tallied in removed_alias_click_count, so they aren't
-- mistaken for clicks on the primary code.
--
-- ALTER TABLE takes an ACCESS EXCLUSIVE lock on urls even when IF NOT EXISTS
-- turns it into a no-op, and this script runs as one transaction on every
-- start: behind any long reader (a backup) it would stall every redirect.
-- Each column is added only when it is missing.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'urls' AND column_name = 'last_clicked_at') THEN
    ALTER TABLE urls ADD COLUMN last_clicked_at TIMESTAMP WITH TIME ZONE DEFAULT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'urls' AND column_name = 'primary_last_clicked_at') THEN
    ALTER TABLE urls ADD COLUMN primary_last_clicked_at TIMESTAMP WITH TIME ZONE DEFAULT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'urls' AND column_name = 'removed_alias_click_count') THEN
    ALTER TABLE urls ADD COLUMN removed_alias_click_count INTEGER NOT NULL DEFAULT 0;
  END IF;
END $$;

-- Alternate short codes that redirect to the same URL. urls.click_count stays
-- the total across the primary code and every alias; each alias also keeps
-- its own counter. An alias lives in its URL's namespace.
CREATE TABLE IF NOT EXISTS url_aliases (
  id SERIAL PRIMARY KEY,
  url_id INTEGER NOT NULL REFERENCES urls(id) ON DELETE CASCADE,
  alias_code VARCHAR(25) NOT NULL,
  namespace VARCHAR(8) REFERENCES namespaces(name),
  click_count INTEGER NOT NULL DEFAULT 0,
  last_clicked_at TIMESTAMP WITH TIME ZONE DEFAULT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_alias_url_id ON url_aliases(url_id);

-- Databases created before namespaces have codes that are unique globally.
-- Run once, when the namespace column is missing: the column is added and the
-- global UNIQUE constraint replaced by the per-namespace indexes below, in the
-- same transaction. IF NOT EXISTS covers a second instance starting at once.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'urls' AND column_name = 'namespace') THEN
    ALTER TABLE urls ADD COLUMN IF NOT EXISTS namespace VARCHAR(8) REFERENCES namespaces(name);
    ALTER TABLE urls DROP CONSTRAINT IF EXISTS urls_short_code_key;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'url_aliases' AND column_name = 'namespace') THEN
    ALTER TABLE url_aliases ADD COLUMN IF NOT EXISTS namespace VARCHAR(8) REFERENCES namespaces(name);
    ALTER TABLE url_aliases DROP CONSTRAINT IF EXISTS url_aliases_alias_code_key;
  END IF;
END $$;

-- The constraints dropped above were created unnamed, so their names are
-- Postgres' defaults. Should a database carry them under another name, a
-- global UNIQUE would silently survive and reject namespaced codes: stop the
-- start instead, so it gets dropped by hand.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.table_constraints tc JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_schema = tc.constraint_schema AND ccu.constraint_name = tc.constraint_name WHERE tc.table_schema = current_schema() AND tc.constraint_type = 'UNIQUE' AND ((tc.table_name = 'urls' AND ccu.column_name = 'short_code') OR (tc.table_name = 'url_aliases' AND ccu.column_name = 'alias_code')) AND (SELECT COUNT(*) FROM information_schema.constraint_column_usage other WHERE other.constraint_schema = tc.constraint_schema AND other.constraint_name = tc.constraint_name) = 1) THEN
    RAISE EXCEPTION 'A UNIQUE constraint on urls.short_code or url_aliases.alias_code alone is left: drop it, codes are unique per namespace';
  END IF;
END $$;

-- NULL never equals NULL in a UNIQUE index, so the root gets its own.
CREATE UNIQUE INDEX IF NOT EXISTS idx_urls_root_short_code ON urls(short_code) WHERE namespace IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_urls_namespace_short_code ON urls(namespace, short_code) WHERE namespace IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_aliases_root_alias_code ON url_aliases(alias_code) WHERE namespace IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_aliases_namespace_alias_code ON url_aliases(namespace, alias_code) WHERE namespace IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_alias_code ON url_aliases(alias_code);

-- The first time only, before url_daily_clicks exists: earlier releases stored
-- the time of the last click, of which only the day is kept.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = 'url_daily_clicks') THEN
    UPDATE urls SET last_clicked_at = date_trunc('day', last_clicked_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC', primary_last_clicked_at = date_trunc('day', primary_last_clicked_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' WHERE last_clicked_at IS NOT NULL;
    UPDATE url_aliases SET last_clicked_at = date_trunc('day', last_clicked_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' WHERE last_clicked_at IS NOT NULL;
  END IF;
END $$;

-- Anonymous clicks per day, over the primary code and every alias. Only the
-- total: nothing about the visitor, nor the time, may be added here. The day
-- is the server's TIME_ZONE's.
CREATE TABLE IF NOT EXISTS url_daily_clicks (
  url_id INTEGER NOT NULL REFERENCES urls(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  clicks INTEGER NOT NULL,
  PRIMARY KEY (url_id, day)
);

-- API tokens used to authenticate REST API requests, by kind:
-- - personal: created by a signed-in person, with their role; downgraded or
--   revoked when that person's role changes;
-- - session: one per user, hidden, lets the /admin dashboard call the REST
--   API on the logged-in user's behalf (reissued on every visit);
-- - service: created by an admin for a machine, limited to the endpoints of
--   one namespace and untouched by its creator's role changes. owner_* is the
--   creator, kept for audit.
CREATE TABLE IF NOT EXISTS api_tokens (
  id SERIAL PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  token_hash CHAR(64) UNIQUE NOT NULL,
  token_prefix VARCHAR(16) NOT NULL,
  -- NULL for service tokens: whatever reads role without checking kind
  -- (such as an older release after a rollback) finds no permission at all
  role VARCHAR(10) CHECK (role IN ('admin', 'viewer')),
  kind VARCHAR(10) NOT NULL DEFAULT 'personal' CHECK (kind IN ('personal', 'session', 'service')),
  namespace VARCHAR(8) REFERENCES namespaces(name),
  owner_sub VARCHAR(255) NOT NULL,
  owner_name VARCHAR(255) NOT NULL,
  owner_email VARCHAR(255) NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  last_used_at TIMESTAMP WITH TIME ZONE,
  CONSTRAINT api_tokens_service_namespace CHECK ((kind = 'service') = (namespace IS NOT NULL)),
  CONSTRAINT api_tokens_service_role CHECK ((kind = 'service') = (role IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_api_tokens_owner_sub ON api_tokens(owner_sub);

-- Databases created before service tokens flag session tokens with
-- is_session: replaced by kind, once. Pods of the previous release write
-- is_session, so they fail to mint tokens until the rollout completes.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'api_tokens' AND column_name = 'kind') THEN
    ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS kind VARCHAR(10) NOT NULL DEFAULT 'personal' CHECK (kind IN ('personal', 'session', 'service'));
    ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS namespace VARCHAR(8) REFERENCES namespaces(name);
    ALTER TABLE api_tokens ALTER COLUMN role DROP NOT NULL;
    ALTER TABLE api_tokens ADD CONSTRAINT api_tokens_service_namespace CHECK ((kind = 'service') = (namespace IS NOT NULL));
    ALTER TABLE api_tokens ADD CONSTRAINT api_tokens_service_role CHECK ((kind = 'service') = (role IS NULL));
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'api_tokens' AND column_name = 'is_session') THEN
    UPDATE api_tokens SET kind = 'session' WHERE is_session = TRUE;
    ALTER TABLE api_tokens DROP COLUMN IF EXISTS is_session;
  END IF;
END $$;
