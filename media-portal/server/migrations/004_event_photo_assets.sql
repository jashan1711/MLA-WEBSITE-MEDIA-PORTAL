CREATE TABLE IF NOT EXISTS event_photo_assets (
  public_id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES content_items(id),
  image_url TEXT NOT NULL,
  width INTEGER NOT NULL CHECK (width > 0),
  height INTEGER NOT NULL CHECK (height > 0),
  uploaded_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS event_photo_event_created_idx
  ON event_photo_assets(event_id, created_at DESC);
