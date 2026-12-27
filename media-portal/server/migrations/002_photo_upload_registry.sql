CREATE TABLE IF NOT EXISTS photo_uploads (
  public_id TEXT PRIMARY KEY,
  image_url TEXT NOT NULL UNIQUE,
  width INTEGER NOT NULL CHECK (width > 0),
  height INTEGER NOT NULL CHECK (height > 0),
  uploaded_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);
