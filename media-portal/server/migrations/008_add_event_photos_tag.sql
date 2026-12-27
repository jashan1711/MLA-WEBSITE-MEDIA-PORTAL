UPDATE portal_settings
SET value_json = json_insert(value_json, '$[#]', 'event-photos')
WHERE setting_key = 'media_tags.event_photos'
  AND json_type(value_json) = 'array'
  AND (SELECT count(*) FROM json_each(portal_settings.value_json)) < 20
  AND NOT EXISTS (
    SELECT 1 FROM json_each(portal_settings.value_json) WHERE value = 'event-photos'
  );
