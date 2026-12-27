import { createHash } from "node:crypto";
import { z } from "zod";

export const roles = ["admin", "editor", "contributor"];
export const contentTypes = ["photo", "video", "event"];
export const statuses = ["draft", "in_review", "published", "archived"];
export const mediaTag = "gallery-photos";
export const videoGalleryTag = "gallery-videos";
export const eventGalleryTag = "gallery-event";

export function eventTitleTag(title) {
  const slug = title.normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 180);
  const name = slug || `event-${createHash("sha256").update(title).digest("hex").slice(0, 12)}`;
  return `ename-${name}`;
}

const text = (max) => z.string().trim().max(max);
const requiredText = (max, label) => z.string({ error: `${label} is required.` })
  .trim().min(1, `${label} is required.`).max(max);
const optionalText = (max) => text(max).optional().or(z.literal(""));
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }, "Enter a valid calendar date.")
  .optional().or(z.literal(""));
const isoDate = (label) => z.string({ error: `${label} is required.` }).datetime({ offset: true });

function isHttpUrl(value) {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

function optionalHttpUrl() {
  return z.string().url().refine(isHttpUrl, "URL must use HTTP or HTTPS.").optional().or(z.literal(""));
}

export const schemas = {
  photo: z.object({
    caption: optionalText(2000),
    alt_text: requiredText(300, "Alt text"),
    category: optionalText(100),
    tags: z.array(text(40)).max(20).default([]),
    credit: optionalText(200),
    taken_at: dateOnly,
    image_url: z.string().url().refine((value) => {
      try {
        const url = new URL(value);
        const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
        return url.protocol === "https:" && url.hostname === "res.cloudinary.com"
          && Boolean(cloudName) && url.pathname.startsWith(`/${cloudName}/image/upload/`);
      } catch {
        return false;
      }
    }, "Upload the image to the configured Cloudinary account."),
    public_id: z.string().regex(/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/, "Upload the image to the configured Cloudinary account."),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    featured: z.boolean().default(false),
  }).refine((value) => {
    try {
      const path = decodeURIComponent(new URL(value.image_url).pathname);
      return path.endsWith(`/${value.public_id}`)
        || /\.(?:jpe?g|png|webp|avif)$/i.test(path.slice(path.lastIndexOf("/")))
          && path.slice(0, path.lastIndexOf(".")).endsWith(`/${value.public_id}`);
    } catch {
      return false;
    }
  }, { path: ["image_url"], message: "Image URL and Cloudinary asset ID must match." }),
  video: z.object({
    source_url: z.string({ error: "Video URL is required." }).url().refine((value) => {
      try {
        const url = new URL(value);
        const externalVideoHost = ["youtube.com", "www.youtube.com", "youtu.be", "vimeo.com", "www.vimeo.com"].includes(url.hostname);
        const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
        const prefix = `/${cloudName}/video/upload/`;
        const segments = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length).split("/") : [];
        const versionIndex = segments.findIndex((segment) => /^v\d+$/.test(segment));
        const cloudinaryVideo = url.hostname === "res.cloudinary.com" && Boolean(cloudName)
          && versionIndex >= 0 && versionIndex < segments.length - 1;
        return url.protocol === "https:" && (externalVideoHost || cloudinaryVideo);
      } catch {
        return false;
      }
    }, "Use a YouTube, Vimeo, or configured Cloudinary video link."),
  }),
  event: z.object({
    description: requiredText(10000, "Description"),
    starts_at: isoDate("Event start time"),
    ends_at: isoDate("Event end time"),
    timezone: requiredText(80, "Timezone").refine((value) => {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: value });
        return true;
      } catch {
        return false;
      }
    }, "Choose a valid timezone."),
    location: requiredText(300, "Location"),
    map_url: optionalHttpUrl(),
    cover_image_url: optionalHttpUrl(),
    category: optionalText(100),
  }).refine((value) => new Date(value.ends_at) > new Date(value.starts_at), {
    path: ["ends_at"],
    message: "End date and time must be after the start.",
  }),
};

export const contentInputSchema = z.object({
  type: z.enum(contentTypes),
  title: z.string({ error: "Title is required." }).trim().min(1, "Title is required.").max(180),
  slug: z.string().trim().min(1).max(180).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  data: z.record(z.string(), z.unknown()),
});

export function canManageUsers(role) {
  return role === "admin";
}

export function canPublish(role) {
  return role === "admin" || role === "editor";
}

export function canEdit(role, ownerId, userId, status) {
  return role !== "contributor" || (ownerId === userId && status === "draft");
}

export function canDelete(role, ownerId, userId, status) {
  return role === "admin" || role === "editor"
    || (role === "contributor" && ownerId === userId && status === "draft");
}

export function canTransition(role, from, to) {
  if (from === to || from === "archived") return false;
  if (to === "published" || from === "published" || to === "archived") return canPublish(role);
  if (to === "in_review") return from === "draft";
  if (to === "draft") return from === "in_review" && canPublish(role);
  return false;
}

export function validateContentDetails(type, data) {
  const schema = schemas[type];
  if (!schema) return { error: "Unknown content type." };
  const parsed = schema.safeParse(data);
  return parsed.success ? { data: parsed.data } : { error: parsed.error.issues[0]?.message ?? "Invalid content details." };
}

export function validateUpload(file) {
  const allowed = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);
  if (!allowed.has(file.type)) return "Choose a JPG, PNG, WebP, or AVIF image.";
  if (!Number.isFinite(file.size) || file.size <= 0 || file.size > 10 * 1024 * 1024) {
    return "Images must be no larger than 10 MB.";
  }
  return null;
}

export function serializePublishedRows(rows) {
  return rows.filter((item) => item.status === "published").map((item) => {
    const data = typeof item.data_json === "string" ? JSON.parse(item.data_json) : item.data_json;
    const fields = {
      photo: ["caption", "alt_text", "category", "tags", "credit", "taken_at", "image_url", "public_id", "width", "height", "featured"],
      video: ["source_url", "tags"],
      event: ["description", "starts_at", "ends_at", "timezone", "location", "map_url", "cover_image_url", "category"],
    }[item.type];
    if (!fields) return null;
    const publicData = Object.fromEntries(fields.filter((key) => key in data).map((key) => [key, data[key]]));
    if (item.type === "video") {
      publicData.tags = Array.isArray(data.tags) ? data.tags : [videoGalleryTag];
    }
    return {
      id: item.id, type: item.type, title: item.title, slug: item.slug,
      published_at: item.published_at, ...publicData,
    };
  }).filter(Boolean);
}

export function dateTimeLocalToIso(input, timeZone) {
  const match = input.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!match) return null;
  const expected = match.slice(1).map(Number);
  const wallTime = Date.UTC(expected[0], expected[1] - 1, expected[2], expected[3], expected[4]);
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    });
  } catch {
    return null;
  }

  const wallParts = (timestamp) => Object.fromEntries(formatter.formatToParts(new Date(timestamp))
    .filter((part) => part.type !== "literal").map((part) => [part.type, Number(part.value)]));
  const offset = (timestamp) => {
    const parts = wallParts(timestamp);
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute)
      - Math.floor(timestamp / 60000) * 60000;
  };
  let timestamp = wallTime - offset(wallTime);
  timestamp = wallTime - offset(timestamp);
  const actual = wallParts(timestamp);
  if ([actual.year, actual.month, actual.day, actual.hour, actual.minute].some((part, index) => part !== expected[index])) return null;
  return new Date(timestamp).toISOString();
}
