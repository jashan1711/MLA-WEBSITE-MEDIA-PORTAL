ALTER TABLE photo_uploads ADD COLUMN published_at TEXT;

CREATE INDEX photo_uploads_published_idx ON photo_uploads(published_at DESC);

UPDATE photo_uploads
SET published_at = (
  SELECT content_items.published_at
  FROM content_items
  WHERE content_items.type = 'photo'
    AND content_items.status = 'published'
    AND json_extract(content_items.data_json, '$.public_id') = photo_uploads.public_id
  ORDER BY content_items.updated_at DESC
  LIMIT 1
)
WHERE EXISTS (
  SELECT 1
  FROM content_items
  WHERE content_items.type = 'photo'
    AND content_items.status = 'published'
    AND json_extract(content_items.data_json, '$.public_id') = photo_uploads.public_id
);
