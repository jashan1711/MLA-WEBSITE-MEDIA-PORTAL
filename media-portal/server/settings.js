import { z } from "zod";
import { db, nowIso } from "./db.js";

export const mediaTagSections = ["photos", "event_photos", "videos"];

const defaultMediaTags = {
  photos: ["gallery-photos"],
  event_photos: ["gallery-event", "gallery-photos"],
  videos: ["gallery-videos"],
};

const tagListSchema = z.array(
  z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, "Tags may contain letters, numbers, hyphens, and underscores."),
).min(1, "Keep at least one tag in each section.").max(20, "Each section can have up to 20 tags.")
  .refine((tags) => new Set(tags.map((tag) => tag.toLowerCase())).size === tags.length, "Tags must be unique.");

export const mediaTagSettingsSchema = z.object({
  photos: tagListSchema,
  event_photos: tagListSchema,
  videos: tagListSchema,
}).strict();

export function getSectionTags(section) {
  if (!mediaTagSections.includes(section)) throw new Error("Unknown media tag section.");
  const row = db.prepare("SELECT value_json FROM portal_settings WHERE setting_key=?").get(`media_tags.${section}`);
  return row ? JSON.parse(row.value_json) : [...defaultMediaTags[section]];
}

export function getMediaTagSettings() {
  return Object.fromEntries(mediaTagSections.map((section) => [section, getSectionTags(section)]));
}

export function saveMediaTagSettings(actorId, tags) {
  const parsed = mediaTagSettingsSchema.safeParse(tags);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid media tags." };
  const updatedAt = nowIso();
  const commit = db.transaction(() => {
    const update = db.prepare(`
      INSERT INTO portal_settings(setting_key,value_json,updated_at,updated_by)
      VALUES (?,?,?,?)
      ON CONFLICT(setting_key) DO UPDATE SET
        value_json=excluded.value_json,updated_at=excluded.updated_at,updated_by=excluded.updated_by
    `);
    for (const section of mediaTagSections) {
      update.run(`media_tags.${section}`, JSON.stringify(parsed.data[section]), updatedAt, actorId);
    }
  });
  commit();
  return { settings: parsed.data };
}
