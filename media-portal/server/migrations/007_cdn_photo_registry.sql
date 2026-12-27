CREATE TABLE photo_uploads_new (
  public_id TEXT PRIMARY KEY,
  image_url TEXT NOT NULL UNIQUE,
  width INTEGER NOT NULL CHECK (width > 0),
  height INTEGER NOT NULL CHECK (height > 0),
  uploaded_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  published_at TEXT,
  tags_json TEXT NOT NULL DEFAULT '["gallery-photos"]' CHECK (json_valid(tags_json))
);

INSERT INTO photo_uploads_new(public_id,image_url,width,height,uploaded_by,created_at,published_at,tags_json)
SELECT public_id,image_url,width,height,uploaded_by,created_at,published_at,tags_json
FROM photo_uploads;

DROP TABLE photo_uploads;
ALTER TABLE photo_uploads_new RENAME TO photo_uploads;

CREATE INDEX photo_uploads_published_idx ON photo_uploads(published_at DESC);
