ALTER TABLE users ADD COLUMN deleted_at TEXT;

DROP TABLE invitations;

DROP INDEX audit_recent_idx;
ALTER TABLE audit_log RENAME TO audit_log_old;

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL CHECK (action IN (
    'created', 'edited', 'submitted_for_review', 'published',
    'unpublished', 'archived', 'deleted', 'invited_user', 'changed_role',
    'created_user', 'reset_password', 'deleted_user'
  )),
  content_id TEXT REFERENCES content_items(id) ON DELETE SET NULL,
  target_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  details_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(details_json)),
  created_at TEXT NOT NULL
);

INSERT INTO audit_log(id,actor_id,action,content_id,target_user_id,details_json,created_at)
SELECT id,actor_id,action,content_id,target_user_id,details_json,created_at
FROM audit_log_old;

DROP TABLE audit_log_old;
CREATE INDEX audit_recent_idx ON audit_log(created_at DESC);
