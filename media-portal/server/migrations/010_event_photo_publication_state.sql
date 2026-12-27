ALTER TABLE event_photo_assets ADD COLUMN published_at TEXT;

UPDATE event_photo_assets
SET published_at = created_at;
