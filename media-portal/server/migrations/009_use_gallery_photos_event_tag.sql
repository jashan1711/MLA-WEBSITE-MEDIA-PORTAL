UPDATE portal_settings
SET value_json = (
  SELECT json_group_array(value)
  FROM (
    SELECT value, CAST(key AS INTEGER) AS position
    FROM json_each(portal_settings.value_json)
    WHERE value NOT IN ('event-photos', 'gallery-photos')
    UNION ALL
    SELECT 'gallery-photos', 2147483647
    WHERE NOT EXISTS (
      SELECT 1 FROM json_each(portal_settings.value_json) WHERE value = 'gallery-photos'
    )
    ORDER BY position
  )
)
WHERE setting_key = 'media_tags.event_photos'
  AND json_type(value_json) = 'array'
  AND (SELECT count(*) FROM json_each(portal_settings.value_json)
    WHERE value NOT IN ('event-photos', 'gallery-photos')) < 20;
