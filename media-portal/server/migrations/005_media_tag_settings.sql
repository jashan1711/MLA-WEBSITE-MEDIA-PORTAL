ALTER TABLE photo_uploads
  ADD COLUMN tags_json TEXT NOT NULL DEFAULT '["gallery-photos"]' CHECK (json_valid(tags_json));

ALTER TABLE event_photo_assets
  ADD COLUMN tags_json TEXT NOT NULL DEFAULT '["gallery-event"]' CHECK (json_valid(tags_json));

UPDATE event_photo_assets
SET tags_json = json_array(
  'gallery-event',
  (SELECT json_extract(content_items.data_json, '$.event_tag')
   FROM content_items WHERE content_items.id = event_photo_assets.event_id)
);

CREATE TABLE IF NOT EXISTS portal_settings (
  setting_key TEXT PRIMARY KEY CHECK (setting_key IN (
    'media_tags.photos', 'media_tags.event_photos', 'media_tags.videos'
  )),
  value_json TEXT NOT NULL CHECK (json_valid(value_json)),
  updated_at TEXT NOT NULL,
  updated_by TEXT REFERENCES users(id)
);

INSERT OR IGNORE INTO portal_settings(setting_key,value_json,updated_at) VALUES
  ('media_tags.photos','["gallery-photos"]','1970-01-01T00:00:00.000Z'),
  ('media_tags.event_photos','["gallery-event"]','1970-01-01T00:00:00.000Z'),
  ('media_tags.videos','["gallery-videos"]','1970-01-01T00:00:00.000Z');
