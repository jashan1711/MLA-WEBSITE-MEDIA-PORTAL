import { randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import cookieParser from "cookie-parser";
import express from "express";
import { rateLimit } from "express-rate-limit";
import { fileTypeFromBuffer } from "file-type";
import helmet from "helmet";
import multer from "multer";
import { z } from "zod";
import { attachSession, clearSession, createSession, requireAuth, requireRole } from "./auth.js";
import {
  fetchPublishedEventPhotos, fetchPublishedPhotos, isCloudinaryConfigured, syncPhotoPublication,
  uploadEventPhoto, uploadPhoto,
} from "./cloudinary.js";
import { db, nowIso } from "./db.js";
import {
  contentTypes, eventTitleTag, roles, serializePublishedRows, statuses, validateUpload,
} from "./domain.js";
import {
  createItem, deleteEventAlbum, deleteEventPhotoAsset, deleteItem, deletePhotoAsset,
  getDashboard, getItem, getTeamUsers, setEventPhotoPublication, updateItem, visibleItems, writeAudit,
} from "./content.js";
import { getMediaTagSettings, getSectionTags, saveMediaTagSettings } from "./settings.js";

const app = express();
const portalOrigin = process.env.PORTAL_ORIGIN || process.env.RENDER_EXTERNAL_URL || "http://localhost:3000";
app.set("trust proxy", process.env.TRUST_PROXY === "1");
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      baseUri: ["'self'"],
      connectSrc: ["'self'"],
      fontSrc: ["'self'", "data:"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      frameSrc: ["'self'", "https://www.youtube-nocookie.com", "https://player.vimeo.com"],
      imgSrc: ["'self'", "data:", "https://res.cloudinary.com"],
      objectSrc: ["'none'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
    },
  },
  crossOriginEmbedderPolicy: false,
}));
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 8, standardHeaders: "draft-8", legacyHeaders: false,
  message: { error: "Too many sign-in attempts. Try again in 15 minutes." },
});
const uploadLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, limit: 100, standardHeaders: "draft-8", legacyHeaders: false,
  message: { error: "Upload limit reached. Try again later." },
});
const publicLimiter = rateLimit({
  windowMs: 60 * 1000, limit: 120, standardHeaders: "draft-8", legacyHeaders: false,
  message: { error: "Request limit reached. Try again shortly." },
});
const queryDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
});
async function syncCdnGalleryPhotos() {
  const savedTags = db.prepare("SELECT tags_json FROM photo_uploads WHERE published_at IS NOT NULL").all()
    .flatMap(({ tags_json }) => JSON.parse(tags_json));
  const tags = [...new Set([...getSectionTags("photos"), ...savedTags])]
    .filter((tag) => /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(tag));
  const photos = await fetchPublishedPhotos(tags);
  const upsert = db.prepare(`
    INSERT INTO photo_uploads(public_id,image_url,width,height,uploaded_by,created_at,published_at,tags_json)
    VALUES (?,?,?,?,NULL,?,?,?)
    ON CONFLICT(public_id) DO UPDATE SET
      image_url=excluded.image_url,
      width=excluded.width,
      height=excluded.height,
      published_at=COALESCE(photo_uploads.published_at,excluded.published_at),
      tags_json=CASE
        WHEN photo_uploads.published_at IS NULL THEN excluded.tags_json
        ELSE photo_uploads.tags_json
      END
  `);
  const update = db.transaction(() => {
    for (const photo of photos) {
      upsert.run(
        photo.public_id, photo.image_url, photo.width, photo.height,
        photo.created_at, photo.created_at, JSON.stringify(photo.tags),
      );
    }
  });
  update();
  return photos;
}
async function syncCdnEventPhotos() {
  const savedTagRows = db.prepare(`
    SELECT event_photo_assets.tags_json,
      json_extract(content_items.data_json, '$.event_tag') AS event_tag
    FROM event_photo_assets
    JOIN content_items ON content_items.id=event_photo_assets.event_id
    WHERE content_items.type='event' AND content_items.status='published'
  `).all();
  const savedTags = savedTagRows.flatMap(({ tags_json, event_tag }) =>
    JSON.parse(tags_json).filter((tag) => tag !== event_tag));
  const galleryTags = getSectionTags("event_photos");
  const searchTags = [...new Set([...galleryTags, ...savedTags])]
    .filter((tag) => /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(tag));
  const photos = await fetchPublishedEventPhotos(searchTags);
  const groups = new Map();
  for (const photo of photos) {
    if (!photo.tags.some((tag) => /^ename-[A-Za-z0-9_-]+$/.test(tag))) continue;
    const parsedTitle = z.string().trim().min(1).max(180).safeParse(
      photo.context?.custom?.event_title ?? photo.context?.event_title,
    );
    if (!parsedTitle.success) throw new Error("Cloudinary returned an event photo without a valid event title.");
    const title = parsedTitle.data;
    const eventTag = eventTitleTag(title);
    if (!photo.tags.includes(eventTag)) throw new Error("Cloudinary returned an event photo with an inconsistent title tag.");
    const tags = [...new Set([
      ...photo.tags.filter((tag) => tag !== eventTag && searchTags.includes(tag)),
      eventTag,
    ])];
    if (tags.length < 2) throw new Error("Cloudinary returned an event photo without a gallery tag.");
    const group = groups.get(eventTag) ?? { title, eventTag, photos: [] };
    if (group.title !== title) throw new Error("Cloudinary has conflicting titles for an event photo set.");
    group.photos.push({ ...photo, tags });
    groups.set(eventTag, group);
  }

  if (!groups.size) return [];
  const admin = db.prepare(`
    SELECT id FROM users WHERE role='admin' AND disabled_at IS NULL
    ORDER BY created_at ASC, id ASC LIMIT 1
  `).get();
  if (!admin) throw new Error("An active administrator is required to register Cloudinary event photos.");

  const createdAt = (group) => group.photos.reduce(
    (earliest, photo) => photo.created_at < earliest ? photo.created_at : earliest,
    group.photos[0].created_at,
  );
  const updatedAt = (group) => group.photos.reduce(
    (latest, photo) => photo.created_at > latest ? photo.created_at : latest,
    group.photos[0].created_at,
  );
  const commit = db.transaction(() => {
    for (const group of groups.values()) {
      let album = db.prepare(`
        SELECT id,title,status FROM content_items
        WHERE type='event' AND json_extract(data_json, '$.event_tag')=?
      `).get(group.eventTag);
      if (album && (album.title !== group.title || album.status !== "published")) {
        throw new Error("A Cloudinary event photo set conflicts with an existing portal event.");
      }
      if (!album) {
        const id = randomUUID();
        const baseSlug = `event-${group.eventTag}`.slice(0, 170);
        const slug = db.prepare("SELECT 1 FROM content_items WHERE type='event' AND slug=?").get(baseSlug)
          ? `${baseSlug.slice(0, 160)}-${randomUUID().slice(0, 8)}`
          : baseSlug;
        const firstPhotoAt = createdAt(group);
        db.prepare(`
          INSERT INTO content_items(
            id,type,status,title,slug,data_json,created_by,updated_by,created_at,updated_at,published_at
          ) VALUES (?,'event','published',?,?,?,?,?,?,?,?)
        `).run(
          id, group.title, slug, JSON.stringify({ event_tag: group.eventTag, cdn_imported: true }),
          admin.id, admin.id, firstPhotoAt, updatedAt(group), firstPhotoAt,
        );
        album = { id, title: group.title, status: "published" };
      }

      for (const photo of group.photos) {
        const existing = db.prepare("SELECT event_id FROM event_photo_assets WHERE public_id=?").get(photo.public_id);
        if (existing && existing.event_id !== album.id) {
          throw new Error("A Cloudinary event photo is already registered to another event.");
        }
        if (!existing) {
          db.prepare(`
            INSERT INTO event_photo_assets(
              public_id,event_id,image_url,width,height,uploaded_by,created_at,tags_json,published_at
            ) VALUES (?,?,?,?,?,?,?,?,?)
          `).run(
            photo.public_id, album.id, photo.image_url, photo.width, photo.height,
            admin.id, photo.created_at, JSON.stringify(photo.tags), photo.created_at,
          );
        }
      }
    }
  });
  commit();
  return [...groups.values()];
}
const contentListQuery = z.object({
  type: z.enum(contentTypes),
  status: z.enum(statuses).optional(),
  category: z.string().max(100).optional(),
  search: z.string().max(160).optional(),
  from: queryDate.optional(),
  to: queryDate.optional(),
  sort: z.enum(["title", "created_at", "updated_at"]).optional(),
  order: z.enum(["asc", "desc"]).optional(),
  page: z.coerce.number().int().min(1).max(100000).optional(),
  per_page: z.coerce.number().int().min(1).max(50).optional(),
});
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, callback) => {
    const error = validateUpload({ type: file.mimetype, size: 1 });
    callback(error ? Object.assign(new Error(error), { status: 400 }) : null, !error);
  },
});
app.disable("x-powered-by");
app.use(cookieParser());
app.use(express.json({ limit: "1mb" }));
app.use(attachSession);

app.get("/healthz", (_req, res) => {
  db.prepare("SELECT 1").get();
  return res.json({ status: "ok" });
});

app.use("/api", (req, res, next) => {
  if (["POST", "PATCH", "PUT", "DELETE"].includes(req.method)) {
    const origin = req.get("origin");
    if (origin && origin !== new URL(portalOrigin).origin) return res.status(403).json({ error: "Cross-origin changes are not allowed." });
  }
  next();
});

app.get("/api/me", requireAuth, (req, res) => res.json({ user: req.user }));

app.get("/api/admin/settings", requireAuth, requireRole("admin"), (_req, res) => {
  return res.json({ settings: getMediaTagSettings() });
});

app.put("/api/admin/settings/media-tags", requireAuth, requireRole("admin"), (req, res) => {
  const result = saveMediaTagSettings(req.user.id, req.body?.tags);
  if (result.error) return res.status(400).json({ error: result.error });
  return res.json({ settings: result.settings });
});

app.post("/api/auth/login", loginLimiter, async (req, res) => {
  const parsed = z.object({
    email: z.string().email().max(254),
    password: z.string().min(1).max(128),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Enter a valid email address and password." });
  const user = db.prepare(`
    SELECT id,email,display_name,password_hash,role,disabled_at,deleted_at FROM users WHERE email = ? COLLATE NOCASE
  `).get(parsed.data.email.trim());
  if (!user || user.disabled_at || user.deleted_at || !(await bcrypt.compare(parsed.data.password, user.password_hash))) {
    return res.status(401).json({ error: "Sign-in failed. Check your credentials or contact an administrator." });
  }
  clearSession(req, res);
  createSession(user, res);
  const { password_hash: _passwordHash, disabled_at: _disabled, deleted_at: _deleted, ...publicUser } = user;
  return res.json({ user: publicUser });
});

app.post("/api/auth/logout", requireAuth, (req, res) => {
  clearSession(req, res);
  return res.json({ ok: true });
});

app.get("/api/dashboard", requireAuth, (req, res) => res.json(getDashboard(req.user)));

app.get("/api/content", requireAuth, (req, res) => {
  const parsed = contentListQuery.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "Check the content type, filters, sorting, and page values." });
  const { type, from, to } = parsed.data;
  if ((from || to) && type !== "event") return res.status(400).json({ error: "Date filters are only available for events." });
  if (from && to && from > to) return res.status(400).json({ error: "The start-date filter must be on or before the end date." });
  return res.json(visibleItems(req.user, parsed.data));
});

app.post("/api/content", requireAuth, async (req, res) => {
  const result = await createItem(req.user, req.body);
  if (result.error) return res.status(result.status).json({ error: result.error });
  return res.status(201).json({ item: result.item });
});

app.get("/api/content/:id", requireAuth, (req, res) => {
  const item = getItem(req.params.id);
  if (!item || item.type === "news") return res.status(404).json({ error: "Content not found." });
  if (item.status !== "published" && item.created_by !== req.user.id && !["admin", "editor"].includes(req.user.role)) {
    return res.status(404).json({ error: "Content not found." });
  }
  return res.json({ item });
});

app.patch("/api/content/:id", requireAuth, async (req, res) => {
  const result = await updateItem(req.user, req.params.id, req.body);
  if (result.error) return res.status(result.status).json({ error: result.error });
  return res.json({ item: result.item });
});

app.delete("/api/content/:id", requireAuth, async (req, res) => {
  const result = await deleteItem(req.user, req.params.id);
  if (result.error) return res.status(result.status).json({ error: result.error });
  return res.json({ deleted: true });
});

app.post(
  "/api/uploads/images",
  requireAuth,
  uploadLimiter,
  (req, res, next) => {
    if (!isCloudinaryConfigured()) return res.status(503).json({ error: "Cloudinary image storage is not configured." });
    next();
  },
  upload.single("image"),
  async (req, res) => {
    if (!req.file) return res.status(400).json({ error: "Choose an image to upload." });
    const detected = await fileTypeFromBuffer(req.file.buffer);
    if (!detected) return res.status(400).json({ error: "The selected file is not a supported image." });
    const validationError = validateUpload({ type: detected.mime, size: req.file.size });
    if (validationError) return res.status(400).json({ error: validationError });
    let image;
    try {
      image = await uploadPhoto(req.file.buffer);
    } catch {
      console.error("Cloudinary image upload failed");
      return res.status(502).json({ error: "Cloudinary could not store this image. Try again." });
    }
    let rollbackCloudinary;
    try {
      const tags = getSectionTags("photos");
      rollbackCloudinary = await syncPhotoPublication(null, { ...image, tags }, "published");
      const uploadedAt = nowIso();
      const commit = db.transaction(() => {
        db.prepare(`
          INSERT INTO photo_uploads(public_id,image_url,width,height,uploaded_by,created_at,published_at,tags_json)
          VALUES (?,?,?,?,?,?,?,?)
        `).run(image.public_id, image.image_url, image.width, image.height, req.user.id, uploadedAt, uploadedAt, JSON.stringify(tags));
        writeAudit(req.user.id, "published", null, null, { type: "photo", public_id: image.public_id });
      });
      commit();
      return res.status(201).json({ image, published_at: uploadedAt });
    } catch {
      if (rollbackCloudinary) {
        try {
          await rollbackCloudinary();
        } catch {
          console.error("Could not remove the gallery tag after a failed photo save", { publicId: image.public_id });
          return res.status(502).json({ error: "The photo save failed and its gallery tag may need administrator review." });
        }
      }
      console.error("Could not publish or register the uploaded image");
      return res.status(502).json({ error: "The image upload could not be completed. Try again." });
    }
  },
);

app.post(
  "/api/uploads/event-photos",
  requireAuth,
  uploadLimiter,
  (req, res, next) => {
    if (!isCloudinaryConfigured()) return res.status(503).json({ error: "Cloudinary image storage is not configured." });
    next();
  },
  upload.single("image"),
  async (req, res) => {
    const parsedTitle = z.string().trim().min(1).max(180).safeParse(req.body?.title);
    if (!parsedTitle.success) return res.status(400).json({ error: "Enter an event title up to 180 characters." });
    if (!req.file) return res.status(400).json({ error: "Choose an event photo to upload." });
    const detected = await fileTypeFromBuffer(req.file.buffer);
    if (!detected) return res.status(400).json({ error: "The selected file is not a supported image." });
    const validationError = validateUpload({ type: detected.mime, size: req.file.size });
    if (validationError) return res.status(400).json({ error: validationError });

    const title = parsedTitle.data;
    const titleTag = eventTitleTag(title);
    const tags = [...new Set([...getSectionTags("event_photos"), titleTag])];
    const existing = db.prepare(`
      SELECT id,title,status FROM content_items
      WHERE type='event' AND (
        json_extract(data_json, '$.event_tag') = ? OR title COLLATE NOCASE = ?
      )
    `).get(titleTag, title);
    if (existing && existing.title !== title) {
      return res.status(409).json({ error: "That title uses the same Cloudinary tag as another event. Choose a more distinct title." });
    }
    if (existing && existing.status !== "published") {
      return res.status(409).json({ error: "This event photo set is not published and cannot receive new photos." });
    }

    let image;
    try {
      image = await uploadEventPhoto(req.file.buffer, tags, title);
    } catch {
      console.error("Cloudinary event photo upload failed");
      return res.status(502).json({ error: "Cloudinary could not store this event photo. Try again." });
    }

    const uploadedAt = nowIso();
    try {
      const commit = db.transaction(() => {
        let album = db.prepare(`
          SELECT id,title,status FROM content_items
          WHERE type='event' AND json_extract(data_json, '$.event_tag') = ?
        `).get(titleTag);
        const isNewAlbum = !album;
        if (album && (album.title !== title || album.status !== "published")) {
          throw new Error("The event photo set changed while the image was uploading.");
        }
        if (!album) {
          const id = randomUUID();
          const baseSlug = `event-${titleTag}`.slice(0, 170);
          const slug = db.prepare("SELECT 1 FROM content_items WHERE type='event' AND slug=?").get(baseSlug)
            ? `${baseSlug.slice(0, 160)}-${randomUUID().slice(0, 8)}`
            : baseSlug;
          db.prepare(`
            INSERT INTO content_items(
              id,type,status,title,slug,data_json,created_by,updated_by,created_at,updated_at,published_at
            ) VALUES (?,'event','published',?,?,?,?,?,?,?,?)
          `).run(id, title, slug, JSON.stringify({ event_tag: titleTag }), req.user.id, req.user.id, uploadedAt, uploadedAt, uploadedAt);
          album = { id, title, status: "published" };
          writeAudit(req.user.id, "created", id);
          writeAudit(req.user.id, "published", id);
        }
        db.prepare(`
          INSERT INTO event_photo_assets(
            public_id,event_id,image_url,width,height,uploaded_by,created_at,tags_json,published_at
          ) VALUES (?,?,?,?,?,?,?,?,?)
        `).run(
          image.public_id, album.id, image.image_url, image.width, image.height,
          req.user.id, uploadedAt, JSON.stringify(tags), uploadedAt,
        );
        if (!isNewAlbum) writeAudit(req.user.id, "edited", album.id, null, { type: "event_photo", public_id: image.public_id });
        return album;
      });
      const album = commit();
      return res.status(201).json({ event: album, image });
    } catch {
      console.error("Could not register the uploaded event photo", { publicId: image.public_id });
      return res.status(502).json({
        error: "The photo is in Cloudinary but could not be linked to its event in the portal. Contact an administrator.",
      });
    }
  },
);

app.get("/api/event-photos", requireAuth, async (_req, res) => {
  if (isCloudinaryConfigured()) {
    try {
      await syncCdnEventPhotos();
    } catch (error) {
      console.error("Could not fetch event photos from Cloudinary", { message: error.message });
      return res.status(502).json({ error: "Cloudinary could not provide the event photo albums." });
    }
  }
  const albums = db.prepare(`
    SELECT content_items.id,content_items.title,content_items.slug,content_items.published_at,
      json_extract(content_items.data_json, '$.event_tag') AS event_tag,
      count(event_photo_assets.public_id) AS photo_count,
      max(event_photo_assets.created_at) AS updated_at
    FROM content_items
    JOIN event_photo_assets ON event_photo_assets.event_id = content_items.id
    WHERE content_items.type='event' AND content_items.status='published'
    GROUP BY content_items.id
    ORDER BY updated_at DESC, content_items.id ASC
  `).all();
  const getPhotos = db.prepare(`
    SELECT public_id,image_url,width,height,created_at,published_at,tags_json
    FROM event_photo_assets WHERE event_id=? ORDER BY created_at DESC, public_id ASC
  `);
  const mapEventPhoto = (photo) => {
    const { tags_json, ...details } = photo;
    return { ...details, tags: JSON.parse(tags_json) };
  };
  return res.json({
    events: albums.map((album) => ({
      ...album,
      photos: getPhotos.all(album.id).map(mapEventPhoto),
    })),
  });
});

app.delete("/api/event-photos/photos", requireAuth, async (req, res) => {
  const parsed = z.object({
    event_id: z.string().uuid(),
    public_id: z.string().min(1).max(300),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Choose an event photo to delete." });
  const result = await deleteEventPhotoAsset(req.user, parsed.data.event_id, parsed.data.public_id);
  if (result.error) return res.status(result.status).json({ error: result.error });
  return res.json({ deleted: true });
});

app.post("/api/event-photos/photos/publication", requireAuth, requireRole("admin", "editor"), async (req, res) => {
  const parsed = z.object({
    event_id: z.string().uuid(),
    public_id: z.string().min(1).max(300),
    published: z.boolean(),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Choose an event photo and a valid publication action." });
  const result = await setEventPhotoPublication(
    req.user, parsed.data.event_id, parsed.data.public_id, parsed.data.published,
  );
  if (result.error) return res.status(result.status).json({ error: result.error });
  return res.json(result);
});

app.delete("/api/event-photos/:id", requireAuth, async (req, res) => {
  const parsed = z.string().uuid().safeParse(req.params.id);
  if (!parsed.success) return res.status(400).json({ error: "Choose a valid event photo set." });
  const result = await deleteEventAlbum(req.user, parsed.data);
  if (result.error) return res.status(result.status).json({ error: result.error });
  return res.json({ deleted: true });
});

app.get("/api/photos", requireAuth, async (_req, res) => {
  if (isCloudinaryConfigured()) {
    try {
      await syncCdnGalleryPhotos();
    } catch (error) {
      console.error("Could not fetch gallery photos from Cloudinary", { message: error.message });
      return res.status(502).json({ error: "Cloudinary could not provide the gallery photos." });
    }
  }
  const photos = db.prepare(`
    SELECT public_id,image_url,width,height,created_at,published_at,tags_json
    FROM photo_uploads ORDER BY created_at DESC LIMIT 100
  `).all().map(({ tags_json, ...photo }) => ({ ...photo, tags: JSON.parse(tags_json) }));
  return res.json({ photos });
});

app.delete("/api/photos", requireAuth, requireRole("admin", "editor"), async (req, res) => {
  const parsed = z.object({ public_id: z.string().min(1).max(300) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Choose a photo to delete." });
  const result = await deletePhotoAsset(req.user, parsed.data.public_id);
  if (result.error) return res.status(result.status).json({ error: result.error });
  return res.json({ deleted: true });
});

app.post("/api/photos/publication", requireAuth, requireRole("admin", "editor"), async (req, res) => {
  const parsed = z.object({
    public_id: z.string().min(1).max(300),
    published: z.boolean(),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Choose a photo and a valid publication action." });
  const photo = db.prepare("SELECT public_id,published_at,tags_json FROM photo_uploads WHERE public_id = ?").get(parsed.data.public_id);
  if (!photo) return res.status(404).json({ error: "Photo not found." });
  const wasPublished = Boolean(photo.published_at);
  if (wasPublished === parsed.data.published) return res.json({ updated: true, published: wasPublished });
  if (!isCloudinaryConfigured()) return res.status(503).json({ error: "Cloudinary image storage is not configured." });

  let rollbackCloudinary;
  const nextStatus = parsed.data.published ? "published" : "draft";
  try {
    rollbackCloudinary = await syncPhotoPublication(
      {
        type: "photo", status: wasPublished ? "published" : "draft",
        data: { public_id: photo.public_id, tags: JSON.parse(photo.tags_json) },
      },
      { public_id: photo.public_id, tags: JSON.parse(photo.tags_json) },
      nextStatus,
    );
    const publishedAt = parsed.data.published ? nowIso() : null;
    const commit = db.transaction(() => {
      const update = db.prepare("UPDATE photo_uploads SET published_at = ? WHERE public_id = ? AND published_at IS ?")
        .run(publishedAt, photo.public_id, photo.published_at);
      if (update.changes !== 1) throw new Error("Photo publication changed while the request was processing.");
      writeAudit(req.user.id, parsed.data.published ? "published" : "unpublished", null, null, {
        type: "photo", public_id: photo.public_id,
      });
    });
    commit();
    return res.json({ updated: true, published: parsed.data.published });
  } catch {
    if (rollbackCloudinary) {
      try {
        await rollbackCloudinary();
      } catch {
        console.error("Could not roll back a photo publication change", { publicId: photo.public_id });
        return res.status(502).json({ error: "The photo update failed and Cloudinary tags may need administrator review." });
      }
    }
    console.error("Could not update photo publication");
    return res.status(502).json({ error: "The photo could not be updated. Try again." });
  }
});

app.get("/api/admin/users", requireAuth, requireRole("admin"), (_req, res) => res.json({ users: getTeamUsers() }));

app.post("/api/admin/users", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = z.object({
    email: z.string().trim().email().max(254),
    password: z.string().min(8).max(128),
    display_name: z.string().trim().max(120).optional().default(""),
    role: z.enum(roles),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Enter a valid email address, a password of at least 8 characters, and a role." });
  const email = parsed.data.email.toLowerCase();
  if (db.prepare("SELECT 1 FROM users WHERE email = ? COLLATE NOCASE").get(email)) {
    return res.status(409).json({ error: "A user with that email already exists." });
  }
  const id = randomBytes(16).toString("hex");
  const now = nowIso();
  const passwordHash = await bcrypt.hash(parsed.data.password, 12);
  const commit = db.transaction(() => {
    db.prepare(`
      INSERT INTO users(id,email,display_name,password_hash,role,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?)
    `).run(id, email, parsed.data.display_name, passwordHash, parsed.data.role, now, now);
    writeAudit(req.user.id, "created_user", null, id, { role: parsed.data.role });
  });
  try {
    commit();
  } catch (error) {
    if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
      return res.status(409).json({ error: "A user with that email already exists." });
    }
    throw error;
  }
  return res.status(201).json({
    user: { id, email, display_name: parsed.data.display_name, role: parsed.data.role, created_at: now },
  });
});

app.patch("/api/admin/users/:id/password", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = z.object({ password: z.string().min(8).max(128) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Use a password between 8 and 128 characters." });
  const target = db.prepare("SELECT id FROM users WHERE id = ? AND deleted_at IS NULL").get(req.params.id);
  if (!target) return res.status(404).json({ error: "Team member not found." });
  const passwordHash = await bcrypt.hash(parsed.data.password, 12);
  const now = nowIso();
  const commit = db.transaction(() => {
    const updated = db.prepare(`
      UPDATE users SET password_hash=?,updated_at=?
      WHERE id=? AND deleted_at IS NULL
    `).run(passwordHash, now, target.id);
    if (updated.changes !== 1) return false;
    db.prepare("DELETE FROM sessions WHERE user_id=?").run(target.id);
    writeAudit(req.user.id, "reset_password", null, target.id);
    return true;
  });
  if (!commit()) return res.status(404).json({ error: "Team member not found." });
  return res.json({ updated: true, signed_out: target.id === req.user.id });
});

app.patch("/api/admin/users/:id/role", requireAuth, requireRole("admin"), (req, res) => {
  const parsed = z.object({ role: z.enum(roles) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Choose a valid role." });
  if (req.params.id === req.user.id && parsed.data.role !== "admin") {
    return res.status(400).json({ error: "You cannot remove your own administrator role." });
  }
  const current = db.prepare("SELECT id,role FROM users WHERE id = ? AND disabled_at IS NULL AND deleted_at IS NULL").get(req.params.id);
  if (!current) return res.status(404).json({ error: "Team member not found." });
  if (current.role === "admin" && parsed.data.role !== "admin") {
    const remaining = db.prepare("SELECT count(*) AS count FROM users WHERE role='admin' AND disabled_at IS NULL AND deleted_at IS NULL AND id<>?")
      .get(current.id).count;
    if (!remaining) return res.status(400).json({ error: "The portal must keep at least one active administrator." });
  }
  const commit = db.transaction(() => {
    db.prepare("UPDATE users SET role = ?, updated_at = ? WHERE id = ?").run(parsed.data.role, nowIso(), current.id);
    if (current.role !== parsed.data.role) writeAudit(req.user.id, "changed_role", null, current.id, { role: parsed.data.role });
  });
  commit();
  return res.json({ updated: true });
});

app.patch("/api/admin/users/:id/disabled", requireAuth, requireRole("admin"), (req, res) => {
  const parsed = z.object({ disabled: z.boolean() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Choose whether to enable or disable this member." });
  if (req.params.id === req.user.id && parsed.data.disabled) {
    return res.status(400).json({ error: "You cannot disable your own account." });
  }
  const target = db.prepare("SELECT id,role,disabled_at FROM users WHERE id = ? AND deleted_at IS NULL").get(req.params.id);
  if (!target) return res.status(404).json({ error: "Team member not found." });
  if (target.role === "admin" && parsed.data.disabled) {
    const remaining = db.prepare("SELECT count(*) AS count FROM users WHERE role='admin' AND disabled_at IS NULL AND deleted_at IS NULL AND id<>?")
      .get(target.id).count;
    if (!remaining) return res.status(400).json({ error: "The portal must keep at least one active administrator." });
  }
  const disabledAt = parsed.data.disabled ? nowIso() : null;
  const commit = db.transaction(() => {
    db.prepare("UPDATE users SET disabled_at=?,updated_at=? WHERE id=?").run(disabledAt, nowIso(), target.id);
    if (Boolean(target.disabled_at) !== parsed.data.disabled) {
      if (parsed.data.disabled) db.prepare("DELETE FROM sessions WHERE user_id = ?").run(target.id);
      writeAudit(req.user.id, "changed_role", null, target.id, { disabled: parsed.data.disabled, role: target.role });
    }
  });
  commit();
  return res.json({ updated: true });
});

app.delete("/api/admin/users/:id", requireAuth, requireRole("admin"), async (req, res) => {
  if (req.params.id === req.user.id) {
    return res.status(400).json({ error: "You cannot delete your own account." });
  }
  const target = db.prepare("SELECT id,role,disabled_at FROM users WHERE id=? AND deleted_at IS NULL").get(req.params.id);
  if (!target) return res.status(404).json({ error: "Team member not found." });
  if (target.role === "admin" && !target.disabled_at) {
    const remaining = db.prepare("SELECT count(*) AS count FROM users WHERE role='admin' AND disabled_at IS NULL AND deleted_at IS NULL AND id<>?")
      .get(target.id).count;
    if (!remaining) return res.status(400).json({ error: "The portal must keep at least one active administrator." });
  }

  const now = nowIso();
  const passwordHash = await bcrypt.hash(randomBytes(32).toString("base64url"), 12);
  const commit = db.transaction(() => {
    const updated = db.prepare(`
      UPDATE users SET email=?,display_name='Deleted account',password_hash=?,
        disabled_at=?,deleted_at=?,updated_at=?
      WHERE id=? AND deleted_at IS NULL
    `).run(`deleted-${target.id}@deleted.invalid`, passwordHash, now, now, now, target.id);
    if (updated.changes !== 1) return false;
    db.prepare("DELETE FROM sessions WHERE user_id=?").run(target.id);
    writeAudit(req.user.id, "deleted_user", null, target.id, { role: target.role });
    return true;
  });
  if (!commit()) return res.status(404).json({ error: "Team member not found." });
  return res.json({ deleted: true });
});

app.get("/api/v1/:type", publicLimiter, async (req, res) => {
  const types = { photos: "photo", videos: "video", events: "event" };
  const type = types[req.params.type];
  if (!type) return res.status(404).json({ error: "Unknown content type." });
  let cdnPhotos;
  if (type === "photo" && isCloudinaryConfigured()) {
    try {
      cdnPhotos = await syncCdnGalleryPhotos();
    } catch (error) {
      console.error("Could not fetch published photos from Cloudinary", { message: error.message });
      return res.status(502).json({ error: "Cloudinary could not provide the published photo gallery." });
    }
  }
  if (type === "event" && isCloudinaryConfigured()) {
    try {
      await syncCdnEventPhotos();
    } catch (error) {
      console.error("Could not fetch published event photos from Cloudinary", { message: error.message });
      return res.status(502).json({ error: "Cloudinary could not provide the published event photo albums." });
    }
  }
  const origin = req.get("origin");
  const publicOrigin = process.env.PUBLIC_SITE_ORIGIN;
  if (origin && publicOrigin && origin === new URL(publicOrigin).origin) {
    res.set("Access-Control-Allow-Origin", new URL(publicOrigin).origin);
    res.vary("Origin");
  }
  const page = Math.min(100000, Math.max(1, Number.parseInt(req.query.page, 10) || 1));
  const perPage = Math.min(100, Math.max(1, Number.parseInt(req.query.per_page, 10) || 20));
  let count;
  let items;
  if (type === "photo") {
    if (cdnPhotos) {
      count = cdnPhotos.length;
      items = cdnPhotos.slice((page - 1) * perPage, page * perPage).map((photo) => ({
        id: photo.public_id, type: "photo", image_url: photo.image_url, public_id: photo.public_id,
        width: photo.width, height: photo.height, published_at: photo.created_at, tags: photo.tags,
      }));
    } else {
      count = db.prepare("SELECT count(*) AS total FROM photo_uploads WHERE published_at IS NOT NULL").get().total;
      items = db.prepare(`
        SELECT public_id,image_url,width,height,published_at,tags_json
        FROM photo_uploads WHERE published_at IS NOT NULL
        ORDER BY published_at DESC, public_id ASC LIMIT ? OFFSET ?
      `).all(perPage, (page - 1) * perPage).map((photo) => ({
        id: photo.public_id, type: "photo", image_url: photo.image_url, public_id: photo.public_id,
        width: photo.width, height: photo.height, published_at: photo.published_at,
        tags: JSON.parse(photo.tags_json),
      }));
    }
  } else if (type === "event") {
    const filter = `
      content_items.type='event' AND content_items.status='published'
      AND EXISTS (
        SELECT 1 FROM event_photo_assets
        WHERE event_photo_assets.event_id=content_items.id AND event_photo_assets.published_at IS NOT NULL
      )
    `;
    count = db.prepare(`SELECT count(*) AS total FROM content_items WHERE ${filter}`).get().total;
    const albums = db.prepare(`
      SELECT content_items.id,content_items.title,content_items.slug,content_items.published_at,
        json_extract(content_items.data_json, '$.event_tag') AS event_tag
      FROM content_items WHERE ${filter}
      ORDER BY content_items.published_at DESC, content_items.id ASC LIMIT ? OFFSET ?
    `).all(perPage, (page - 1) * perPage);
    const getPhotos = db.prepare(`
      SELECT public_id,image_url,width,height,created_at,published_at,tags_json
      FROM event_photo_assets WHERE event_id=? AND published_at IS NOT NULL
      ORDER BY created_at ASC, public_id ASC
    `);
    items = albums.map((album) => ({
      id: album.id, type: "event", title: album.title, slug: album.slug,
      published_at: album.published_at, event_tag: album.event_tag,
      photos: getPhotos.all(album.id).map((photo) => ({
        id: photo.public_id, image_url: photo.image_url, width: photo.width, height: photo.height,
        tags: JSON.parse(photo.tags_json),
      })),
    }));
  } else {
    count = db.prepare("SELECT count(*) AS total FROM content_items WHERE type = ? AND status = 'published'").get(type).total;
    const orderBy = type === "event" ? "json_extract(data_json, '$.starts_at') ASC" : "published_at DESC";
    const rows = db.prepare(`
      SELECT id,type,title,slug,status,data_json,published_at FROM content_items
      WHERE type = ? AND status = 'published'
      ORDER BY ${orderBy}, id ASC LIMIT ? OFFSET ?
    `).all(type, perPage, (page - 1) * perPage);
    items = serializePublishedRows(rows.map((row) => ({ ...row, data: JSON.parse(row.data_json) })));
  }
  res.set("Cache-Control", "public, max-age=60, stale-while-revalidate=300");
  res.set("X-Content-Type-Options", "nosniff");
  return res.json({ data: items, pagination: { page, per_page: perPage, total: count, total_pages: Math.ceil(count / perPage) } });
});

app.options("/api/v1/:type", (req, res) => {
  if (!["photos", "videos", "events"].includes(req.params.type)) return res.status(404).end();
  const origin = req.get("origin");
  const publicOrigin = process.env.PUBLIC_SITE_ORIGIN;
  if (origin && publicOrigin && origin === new URL(publicOrigin).origin) {
    res.set("Access-Control-Allow-Origin", new URL(publicOrigin).origin);
    res.vary("Origin");
  }
  res.set("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type");
  res.set("Access-Control-Max-Age", "86400");
  return res.status(204).end();
});

app.use((error, _req, res, _next) => {
  if (error.type === "entity.parse.failed") return res.status(400).json({ error: "Request body must be valid JSON." });
  if (error.type === "entity.too.large") return res.status(413).json({ error: "Request body is too large." });
  if (error instanceof multer.MulterError) {
    const status = error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
    return res.status(status).json({ error: status === 413 ? "Images must be no larger than 10 MB." : "Upload one image at a time." });
  }
  if (error.status && error.status < 500) return res.status(error.status).json({ error: error.message });
  console.error("Portal request failed", { code: error.code ?? "UNEXPECTED" });
  return res.status(500).json({ error: "The request could not be completed. Try again." });
});

app.use("/api", (_req, res) => res.status(404).json({ error: "API route not found." }));

export { app };
