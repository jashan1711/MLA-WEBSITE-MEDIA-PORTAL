CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'contributor')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  disabled_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS invitations (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE,
  role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'contributor')),
  expires_at TEXT NOT NULL,
  invited_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  accepted_at TEXT
);

CREATE INDEX IF NOT EXISTS invitations_email_idx ON invitations(email, accepted_at);

CREATE TABLE IF NOT EXISTS content_items (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('photo', 'video', 'news', 'event')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_review', 'published', 'archived')),
  title TEXT NOT NULL CHECK (length(trim(title)) > 0),
  slug TEXT NOT NULL CHECK (
    slug GLOB '[a-z0-9]*' AND slug NOT GLOB '*[^a-z0-9-]*'
    AND slug NOT LIKE '%-' AND instr(slug, '--') = 0
  ),
  data_json TEXT NOT NULL CHECK (json_valid(data_json)),
  created_by TEXT NOT NULL REFERENCES users(id),
  updated_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  published_at TEXT,
  archived_at TEXT,
  UNIQUE(type, slug),
  CHECK (status <> 'published' OR published_at IS NOT NULL),
  CHECK (status <> 'archived' OR archived_at IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS content_type_status_updated_idx ON content_items(type, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS content_owner_idx ON content_items(created_by, updated_at DESC);
CREATE INDEX IF NOT EXISTS content_published_idx ON content_items(type, published_at DESC) WHERE status = 'published';
CREATE INDEX IF NOT EXISTS content_category_idx ON content_items(type, json_extract(data_json, '$.category'));
CREATE INDEX IF NOT EXISTS content_event_start_idx ON content_items(json_extract(data_json, '$.starts_at')) WHERE type = 'event';

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL CHECK (action IN (
    'created', 'edited', 'submitted_for_review', 'published',
    'unpublished', 'archived', 'invited_user', 'changed_role'
  )),
  content_id TEXT REFERENCES content_items(id) ON DELETE SET NULL,
  target_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  details_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(details_json)),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS audit_recent_idx ON audit_log(created_at DESC);
