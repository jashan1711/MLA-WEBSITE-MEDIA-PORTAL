import { randomUUID } from "node:crypto";
import { db, nowIso, parseContentRow } from "./db.js";
import {
  canDelete, canEdit, canPublish, canTransition, contentInputSchema, validateContentDetails,
} from "./domain.js";
import {
  cloudinaryVideoPublicId, isCloudinaryConfigured, syncPhotoPublication, syncVideoPublication,
} from "./cloudinary.js";
import { getSectionTags } from "./settings.js";

export function sanitizeData(type, data, existingVideoTags) {
  if (type === "video") return { ...data, tags: existingVideoTags ?? getSectionTags("videos") };
  return data;
}

function firstIssue(parsed) {
  return parsed.error.issues[0]?.message ?? "Invalid content.";
}

function makeVideoSlug(title) {
  const base = (typeof title === "string" ? title : "").normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 160) || "video";
  if (!db.prepare("SELECT 1 FROM content_items WHERE type='video' AND slug=?").get(base)) return base;
  return `${base}-${randomUUID().slice(0, 8)}`;
}

export function getItem(id) {
  return parseContentRow(db.prepare(`
    SELECT content_items.*,
      CASE WHEN json_extract(content_items.data_json, '$.cdn_imported')=1
        THEN 'Cloudinary import' ELSE coalesce(nullif(creator.display_name,''), creator.email) END AS created_by_name,
      CASE WHEN json_extract(content_items.data_json, '$.cdn_imported')=1
        THEN 'Cloudinary import' ELSE coalesce(nullif(editor.display_name,''), editor.email) END AS updated_by_name
    FROM content_items
    LEFT JOIN users AS creator ON creator.id = content_items.created_by
    LEFT JOIN users AS editor ON editor.id = content_items.updated_by
    WHERE content_items.id = ?
  `).get(id));
}

export async function createItem(user, input) {
  if (input?.type === "video" && !canPublish(user.role)) {
    return { error: "Only editors and admins can publish videos.", status: 403 };
  }
  const normalized = input?.type === "video" ? { ...input, slug: makeVideoSlug(input.title) } : input;
  const parsed = contentInputSchema.safeParse(normalized);
  if (!parsed.success) return { error: firstIssue(parsed), status: 400 };
  if (parsed.data.type === "photo") {
    return { error: "Use the photo gallery uploader to publish images.", status: 400 };
  }
  if (parsed.data.type === "event") {
    return { error: "Use the Event Photos uploader to create event photo sets.", status: 400 };
  }
  const details = validateContentDetails(parsed.data.type, parsed.data.data);
  if (details.error) return { error: details.error, status: 400 };
  const data = sanitizeData(parsed.data.type, details.data);

  const id = randomUUID();
  const now = nowIso();
  const status = parsed.data.type === "video" ? "published" : "draft";
  const item = {
    id, type: parsed.data.type, status, title: parsed.data.title, slug: parsed.data.slug,
    data, created_by: user.id, updated_by: user.id, created_at: now, updated_at: now,
    published_at: status === "published" ? now : null, archived_at: null,
  };
  let rollbackCloudinary = null;
  try {
    if (item.type === "video") rollbackCloudinary = await syncVideoPublication(null, data, status);
    const commit = db.transaction(() => {
      db.prepare(`
        INSERT INTO content_items(
          id,type,status,title,slug,data_json,created_by,updated_by,created_at,updated_at,published_at,archived_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
      `).run(
        id, item.type, item.status, item.title, item.slug, JSON.stringify(data), user.id, user.id,
        now, now, item.published_at, null,
      );
      writeAudit(user.id, "created", id);
      if (item.status === "published") writeAudit(user.id, "published", id);
    });
    commit();
  } catch (error) {
    if (rollbackCloudinary) {
      try {
        await rollbackCloudinary();
      } catch {
        console.error("Could not roll back Cloudinary video tags", { contentId: id });
        return { error: "The video save failed and Cloudinary tags may need administrator review.", status: 502 };
      }
    }
    if (error.code === "SQLITE_CONSTRAINT_UNIQUE") return { error: "That slug is already in use for this content type.", status: 409 };
    if (error.message === "Cloudinary could not update video publication tags.") {
      return { error: error.message, status: 502 };
    }
    throw error;
  }
  return { item };
}

export async function updateItem(user, id, input) {
  const oldItem = getItem(id);
  if (!oldItem) return { error: "Content not found.", status: 404 };
  if (oldItem.type === "photo") return { error: "Manage photo publication from the Photos section.", status: 400 };
  if (oldItem.type === "event" && oldItem.data.event_tag) {
    return { error: "Manage event photo sets from the Event Photos section.", status: 400 };
  }
  if (oldItem.type === "video" && !canPublish(user.role)) {
    return { error: "Only editors and admins can publish videos.", status: 403 };
  }
  if (!canEdit(user.role, oldItem.created_by, user.id, oldItem.status)) {
    return { error: "You can only edit your own drafts.", status: 403 };
  }
  const parsed = contentInputSchema.safeParse({
    type: input?.type ?? oldItem.type,
    title: input?.title ?? oldItem.title,
    slug: input?.slug ?? oldItem.slug,
    data: input?.data ?? oldItem.data,
  });
  if (!parsed.success) return { error: firstIssue(parsed), status: 400 };
  if (parsed.data.type !== oldItem.type) return { error: "Content type cannot be changed.", status: 400 };
  if (input?.expected_updated_at && input.expected_updated_at !== oldItem.updated_at) {
    return { error: "Content changed while you were editing. Reload and apply your changes again.", status: 409 };
  }

  const requestedStatus = input?.status ?? oldItem.status;
  const nextStatus = oldItem.type === "video"
    && ["draft", "in_review"].includes(oldItem.status)
    && requestedStatus === oldItem.status
    ? "published" : requestedStatus;
  if (!["draft", "in_review", "published", "archived"].includes(nextStatus)) {
    return { error: "Choose a valid content status.", status: 400 };
  }
  if (nextStatus !== oldItem.status && !canTransition(user.role, oldItem.status, nextStatus)) {
    return { error: "You are not allowed to make that status change.", status: 403 };
  }
  const details = validateContentDetails(parsed.data.type, parsed.data.data);
  if (details.error) return { error: details.error, status: 400 };
  const data = sanitizeData(parsed.data.type, details.data, oldItem.type === "video" ? oldItem.data.tags : undefined);

  const now = nowIso();
  const item = {
    ...oldItem,
    title: parsed.data.title, slug: parsed.data.slug, data, status: nextStatus,
    updated_by: user.id, updated_at: now,
    published_at: nextStatus === "published" ? (oldItem.published_at ?? now)
      : oldItem.status === "published" ? null : oldItem.published_at,
    archived_at: nextStatus === "archived" ? now : oldItem.archived_at,
  };

  let rollbackCloudinary = null;
  try {
    if (oldItem.type === "video") rollbackCloudinary = await syncVideoPublication(oldItem, data, nextStatus);
    const commit = db.transaction(() => {
      const result = db.prepare(`
        UPDATE content_items SET
          title=?,slug=?,data_json=?,status=?,updated_by=?,updated_at=?,published_at=?,archived_at=?
        WHERE id=? AND updated_at=?
      `).run(
        item.title, item.slug, JSON.stringify(item.data), item.status, item.updated_by, item.updated_at,
        item.published_at, item.archived_at, id, oldItem.updated_at,
      );
      if (result.changes !== 1) throw Object.assign(new Error("Content changed while you were editing."), { code: "CONFLICT" });
      writeAudit(user.id, actionFor(oldItem.status, item.status), id);
    });
    commit();
  } catch (error) {
    if (rollbackCloudinary) {
      try {
        await rollbackCloudinary();
      } catch {
        console.error("Could not roll back Cloudinary video tags", { contentId: id });
        return { error: "The save failed and Cloudinary video tags may need administrator review.", status: 502 };
      }
    }
    if (error.code === "CONFLICT") return { error: error.message, status: 409 };
    if (error.code === "SQLITE_CONSTRAINT_UNIQUE") return { error: "That slug is already in use for this content type.", status: 409 };
    if (error.message === "Cloudinary could not update video publication tags.") return { error: error.message, status: 502 };
    throw error;
  }
  return { item };
}

async function rollbackCloudinaryChanges(changes) {
  for (const change of changes.reverse()) {
    try {
      await change.rollback();
    } catch {
      console.error("Could not roll back Cloudinary tags after a media deletion failure", {
        publicId: change.publicId,
      });
    }
  }
}

function photoPublicationItem(asset, published) {
  return {
    type: "photo",
    status: published ? "published" : "draft",
    data: { public_id: asset.public_id, tags: asset.tags },
  };
}

async function unpublishEventPhotos(assets) {
  const changes = [];
  try {
    for (const asset of assets) {
      if (!asset.published_at) continue;
      const rollback = await syncPhotoPublication(
        photoPublicationItem(asset, true),
        { public_id: asset.public_id, tags: asset.tags },
        "draft",
      );
      changes.push({ rollback, publicId: asset.public_id });
    }
    return { changes };
  } catch {
    await rollbackCloudinaryChanges(changes);
    return { error: "Cloudinary could not remove publication tags from the event photos. No portal records were deleted.", status: 502 };
  }
}

export async function deleteItem(user, id) {
  const item = getItem(id);
  if (!item || item.type === "news") return { error: "Content not found.", status: 404 };
  if (item.type === "photo") return { error: "Delete photos from the Photos section.", status: 400 };
  if (item.type === "event" && item.data.event_tag) {
    return { error: "Delete event photo sets from the Event Photos section.", status: 400 };
  }
  if (!canDelete(user.role, item.created_by, user.id, item.status)) {
    return { error: "You can delete only your own drafts.", status: 403 };
  }
  const cloudinaryVideo = item.type === "video" && cloudinaryVideoPublicId(item.data.source_url);
  if (item.status === "published" && cloudinaryVideo && !isCloudinaryConfigured()) {
    return { error: "Cloudinary video storage is not configured, so this video cannot be unpublished.", status: 503 };
  }

  let rollback = null;
  try {
    if (item.type === "video") rollback = await syncVideoPublication(item, item.data, "draft");
    const commit = db.transaction(() => {
      writeAudit(user.id, "deleted", id, null, { type: item.type, title: item.title, slug: item.slug });
      const deleted = db.prepare("DELETE FROM content_items WHERE id=? AND updated_at=?").run(id, item.updated_at);
      if (deleted.changes !== 1) throw Object.assign(new Error("Content changed while you were deleting it."), { code: "CONFLICT" });
    });
    commit();
    return { deleted: true };
  } catch (error) {
    if (rollback) await rollbackCloudinaryChanges([{ rollback, publicId: item.data.source_url }]);
    if (error.code === "CONFLICT") return { error: error.message, status: 409 };
    if (error.message === "Cloudinary could not update video publication tags.") {
      return { error: error.message, status: 502 };
    }
    throw error;
  }
}

export async function deletePhotoAsset(user, publicId) {
  const asset = db.prepare("SELECT public_id,published_at,tags_json FROM photo_uploads WHERE public_id=?").get(publicId);
  if (!asset) return { error: "Photo not found.", status: 404 };
  if (asset.published_at && !isCloudinaryConfigured()) {
    return { error: "Cloudinary image storage is not configured, so this photo cannot be unpublished.", status: 503 };
  }
  let rollback = null;
  try {
    const tags = JSON.parse(asset.tags_json);
    rollback = await syncPhotoPublication(
      photoPublicationItem({ public_id: asset.public_id, tags }, Boolean(asset.published_at)),
      { public_id: asset.public_id, tags },
      "draft",
    );
    const commit = db.transaction(() => {
      const deleted = db.prepare("DELETE FROM photo_uploads WHERE public_id=? AND published_at IS ?")
        .run(asset.public_id, asset.published_at);
      if (deleted.changes !== 1) throw Object.assign(new Error("Photo changed while you were deleting it."), { code: "CONFLICT" });
      writeAudit(user.id, "deleted", null, null, { type: "photo", public_id: asset.public_id });
    });
    commit();
    return { deleted: true };
  } catch (error) {
    if (rollback) await rollbackCloudinaryChanges([{ rollback, publicId: asset.public_id }]);
    if (error.code === "CONFLICT") return { error: error.message, status: 409 };
    if (error.message === "Cloudinary could not update photo publication tags.") {
      return { error: error.message, status: 502 };
    }
    throw error;
  }
}

export async function deleteEventPhotoAsset(user, eventId, publicId) {
  const event = db.prepare(`
    SELECT id,title,status,data_json,updated_at FROM content_items
    WHERE id=? AND type='event' AND json_extract(data_json, '$.event_tag') IS NOT NULL
  `).get(eventId);
  if (!event) return { error: "Event photo set not found.", status: 404 };
  if (!["admin", "editor"].includes(user.role)) return { error: "Only editors and admins can delete event photos.", status: 403 };
  const assetRow = db.prepare(`
    SELECT public_id,tags_json,published_at FROM event_photo_assets WHERE event_id=? AND public_id=?
  `).get(eventId, publicId);
  if (!assetRow) return { error: "Event photo not found.", status: 404 };
  if (assetRow.published_at && !isCloudinaryConfigured()) {
    return { error: "Cloudinary image storage is not configured, so this event photo cannot be unpublished.", status: 503 };
  }

  const asset = { public_id: assetRow.public_id, tags: JSON.parse(assetRow.tags_json), published_at: assetRow.published_at };
  let rollback = null;
  try {
    if (asset.published_at) {
      rollback = await syncPhotoPublication(
        photoPublicationItem(asset, true),
        { public_id: asset.public_id, tags: asset.tags },
        "draft",
      );
    }
    const commit = db.transaction(() => {
      const deleted = db.prepare(`
        DELETE FROM event_photo_assets
        WHERE event_id=? AND public_id=? AND published_at IS ?
      `).run(eventId, publicId, asset.published_at);
      if (deleted.changes !== 1) throw Object.assign(new Error("Event photo changed while you were deleting it."), { code: "CONFLICT" });
      writeAudit(user.id, "deleted", eventId, null, {
        type: "event_photo", event_title: event.title, public_id: asset.public_id,
      });
      const remaining = db.prepare("SELECT count(*) AS count FROM event_photo_assets WHERE event_id=?").get(eventId).count;
      if (!remaining) {
        writeAudit(user.id, "deleted", null, null, { type: "event", title: event.title, photo_count: 1 });
        db.prepare("DELETE FROM content_items WHERE id=?").run(eventId);
      }
    });
    commit();
    return { deleted: true };
  } catch (error) {
    if (rollback) await rollbackCloudinaryChanges([{ rollback, publicId: asset.public_id }]);
    if (error.code === "CONFLICT") return { error: error.message, status: 409 };
    if (error.message === "Cloudinary could not update photo publication tags.") {
      return { error: error.message, status: 502 };
    }
    throw error;
  }
}

export async function setEventPhotoPublication(user, eventId, publicId, published) {
  if (!["admin", "editor"].includes(user.role)) {
    return { error: "Only editors and admins can publish event photos.", status: 403 };
  }
  const event = db.prepare(`
    SELECT id,title FROM content_items
    WHERE id=? AND type='event' AND json_extract(data_json, '$.event_tag') IS NOT NULL
  `).get(eventId);
  if (!event) return { error: "Event photo set not found.", status: 404 };
  const asset = db.prepare(`
    SELECT public_id,tags_json,published_at FROM event_photo_assets WHERE event_id=? AND public_id=?
  `).get(eventId, publicId);
  if (!asset) return { error: "Event photo not found.", status: 404 };
  const wasPublished = Boolean(asset.published_at);
  if (wasPublished === published) return { updated: true, published: wasPublished };
  if (!isCloudinaryConfigured()) {
    return { error: "Cloudinary image storage is not configured, so this event photo cannot be updated.", status: 503 };
  }

  const tags = JSON.parse(asset.tags_json);
  let rollback = null;
  try {
    rollback = await syncPhotoPublication(
      photoPublicationItem({ public_id: asset.public_id, tags }, wasPublished),
      { public_id: asset.public_id, tags },
      published ? "published" : "draft",
    );
    const publishedAt = published ? nowIso() : null;
    const commit = db.transaction(() => {
      const update = db.prepare(`
        UPDATE event_photo_assets SET published_at=?
        WHERE event_id=? AND public_id=? AND published_at IS ?
      `).run(publishedAt, eventId, publicId, asset.published_at);
      if (update.changes !== 1) {
        throw Object.assign(new Error("Event photo changed while its publication was being updated."), { code: "CONFLICT" });
      }
      writeAudit(user.id, published ? "published" : "unpublished", eventId, null, {
        type: "event_photo", event_title: event.title, public_id: asset.public_id,
      });
    });
    commit();
    return { updated: true, published };
  } catch (error) {
    if (rollback) await rollbackCloudinaryChanges([{ rollback, publicId: asset.public_id }]);
    if (error.code === "CONFLICT") return { error: error.message, status: 409 };
    if (error.message === "Cloudinary could not update photo publication tags.") {
      return { error: error.message, status: 502 };
    }
    throw error;
  }
}

export async function deleteEventAlbum(user, eventId) {
  if (!["admin", "editor"].includes(user.role)) {
    return { error: "Only editors and admins can delete event photo sets.", status: 403 };
  }
  const event = db.prepare(`
    SELECT id,title,updated_at FROM content_items
    WHERE id=? AND type='event' AND json_extract(data_json, '$.event_tag') IS NOT NULL
  `).get(eventId);
  if (!event) return { error: "Event photo set not found.", status: 404 };
  const assets = db.prepare(`
    SELECT public_id,tags_json,published_at FROM event_photo_assets WHERE event_id=? ORDER BY public_id
  `).all(eventId).map((asset) => ({
    public_id: asset.public_id,
    tags: JSON.parse(asset.tags_json),
    published_at: asset.published_at,
  }));
  if (assets.some((asset) => asset.published_at) && !isCloudinaryConfigured()) {
    return { error: "Cloudinary image storage is not configured, so this event photo set cannot be unpublished.", status: 503 };
  }
  const unpublished = await unpublishEventPhotos(assets);
  if (unpublished.error) return unpublished;

  try {
    const commit = db.transaction(() => {
      const currentPublication = db.prepare(`
        SELECT public_id,published_at FROM event_photo_assets WHERE event_id=? ORDER BY public_id
      `).all(eventId);
      const originalPublication = assets.map(({ public_id, published_at }) => ({ public_id, published_at }));
      if (JSON.stringify(currentPublication) !== JSON.stringify(originalPublication)) {
        throw Object.assign(new Error("Event photos changed while you were deleting the set."), { code: "CONFLICT" });
      }
      db.prepare("DELETE FROM event_photo_assets WHERE event_id=?").run(eventId);
      writeAudit(user.id, "deleted", eventId, null, { type: "event", title: event.title, photo_count: assets.length });
      const deleted = db.prepare("DELETE FROM content_items WHERE id=? AND updated_at=?").run(eventId, event.updated_at);
      if (deleted.changes !== 1) throw Object.assign(new Error("Event photo set changed while you were deleting it."), { code: "CONFLICT" });
    });
    commit();
    return { deleted: true };
  } catch (error) {
    await rollbackCloudinaryChanges(unpublished.changes);
    if (error.code === "CONFLICT") return { error: error.message, status: 409 };
    throw error;
  }
}

function actionFor(oldStatus, nextStatus) {
  if (oldStatus === nextStatus) return "edited";
  if (nextStatus === "in_review") return "submitted_for_review";
  if (nextStatus === "published") return "published";
  if (nextStatus === "archived") return "archived";
  if (oldStatus === "published" && nextStatus === "draft") return "unpublished";
  return "edited";
}

export function writeAudit(actorId, action, contentId = null, targetUserId = null, details = {}) {
  db.prepare(`
    INSERT INTO audit_log(actor_id,action,content_id,target_user_id,details_json,created_at)
    VALUES (?,?,?,?,?,?)
  `).run(actorId, action, contentId, targetUserId, JSON.stringify(details), nowIso());
}

export function visibleItems(user, filters) {
  const conditions = ["(status = 'published' OR created_by = ? OR ? IN ('admin','editor'))"];
  const values = [user.id, user.role];
  if (filters.type) {
    conditions.push("type = ?");
    values.push(filters.type);
  }
  if (filters.status && ["draft", "in_review", "published", "archived"].includes(filters.status)) {
    conditions.push("status = ?");
    values.push(filters.status);
  }
  if (filters.category) {
    conditions.push("json_extract(data_json, '$.category') = ?");
    values.push(filters.category.slice(0, 100));
  }
  if (filters.from && filters.type === "event") {
    conditions.push("json_extract(data_json, '$.starts_at') >= ?");
    values.push(`${filters.from}T00:00:00.000Z`);
  }
  if (filters.to && filters.type === "event") {
    conditions.push("json_extract(data_json, '$.starts_at') <= ?");
    values.push(`${filters.to}T23:59:59.999Z`);
  }
  if (filters.search) {
    conditions.push("instr(lower(title || ' ' || data_json), lower(?)) > 0");
    values.push(filters.search.slice(0, 160));
  }
  const count = db.prepare(`SELECT count(*) AS total FROM content_items WHERE ${conditions.join(" AND ")}`).get(...values).total;
  const sortMap = { title: "title COLLATE NOCASE", created_at: "created_at", updated_at: "updated_at" };
  const sort = sortMap[filters.sort] ?? sortMap.updated_at;
  const order = filters.order === "asc" ? "ASC" : "DESC";
  const page = Math.min(100000, Math.max(1, Number.parseInt(filters.page, 10) || 1));
  const perPage = Math.min(50, Math.max(1, Number.parseInt(filters.per_page, 10) || 20));
  const rows = db.prepare(`
    SELECT content_items.*,
      CASE WHEN json_extract(content_items.data_json, '$.cdn_imported')=1
        THEN 'Cloudinary import' ELSE coalesce(nullif(creator.display_name,''), creator.email) END AS created_by_name,
      CASE WHEN json_extract(content_items.data_json, '$.cdn_imported')=1
        THEN 'Cloudinary import' ELSE coalesce(nullif(editor.display_name,''), editor.email) END AS updated_by_name
    FROM content_items
    LEFT JOIN users AS creator ON creator.id = content_items.created_by
    LEFT JOIN users AS editor ON editor.id = content_items.updated_by
    WHERE ${conditions.join(" AND ")}
    ORDER BY ${sort} ${order}, id ASC LIMIT ? OFFSET ?
  `).all(...values, perPage, (page - 1) * perPage);
  return { data: rows.map(parseContentRow), pagination: { page, per_page: perPage, total: count, total_pages: Math.ceil(count / perPage) } };
}

export function getDashboard(user) {
  const visibility = "(status = 'published' OR created_by = ? OR ? IN ('admin','editor'))";
  const baseValues = [user.id, user.role];
  const countStatus = (status) => db.prepare(`SELECT count(*) AS count FROM content_items WHERE ${visibility} AND type NOT IN ('photo','news') AND status = ?`)
    .get(...baseValues, status).count;
  const rows = db.prepare(`
    SELECT content_items.*,
      CASE WHEN json_extract(content_items.data_json, '$.cdn_imported')=1
        THEN 'Cloudinary import' ELSE coalesce(nullif(creator.display_name,''), creator.email) END AS created_by_name,
      CASE WHEN json_extract(content_items.data_json, '$.cdn_imported')=1
        THEN 'Cloudinary import' ELSE coalesce(nullif(editor.display_name,''), editor.email) END AS updated_by_name
    FROM content_items
    LEFT JOIN users AS creator ON creator.id = content_items.created_by
    LEFT JOIN users AS editor ON editor.id = content_items.updated_by
    WHERE ${visibility} AND type NOT IN ('photo','news') ORDER BY updated_at DESC LIMIT 8
  `).all(...baseValues);
  const eventAlbums = db.prepare(`
    SELECT count(DISTINCT content_items.id) AS count FROM content_items
    JOIN event_photo_assets ON event_photo_assets.event_id = content_items.id
    WHERE content_items.type='event' AND content_items.status='published'
      AND event_photo_assets.published_at IS NOT NULL
  `).get().count;
  const activity = db.prepare(`
    SELECT audit_log.id,audit_log.action,audit_log.created_at,users.display_name,users.email,
      coalesce(
        content_items.title,
        json_extract(audit_log.details_json, '$.title'),
        json_extract(audit_log.details_json, '$.event_title'),
        json_extract(audit_log.details_json, '$.public_id')
      ) AS content_title
    FROM audit_log LEFT JOIN users ON users.id = audit_log.actor_id
    LEFT JOIN content_items ON content_items.id = audit_log.content_id
    WHERE (audit_log.actor_id IS NULL OR audit_log.actor_id IN (
      SELECT id FROM users WHERE role IN ('admin','editor')
    ) OR audit_log.actor_id = ?) AND (content_items.type IS NULL OR content_items.type <> 'news')
    ORDER BY audit_log.created_at DESC LIMIT 8
  `).all(user.id);
  const photosPublished = db.prepare("SELECT count(*) AS count FROM photo_uploads WHERE published_at IS NOT NULL").get().count;
  return {
    counts: {
      drafts: countStatus("draft"),
      in_review: countStatus("in_review"),
      published: countStatus("published") + photosPublished,
      event_albums: eventAlbums,
    },
    recent: rows.map(parseContentRow),
    activity,
  };
}

export function getTeamUsers() {
  return db.prepare(`
    SELECT id,email,display_name,role,created_at,disabled_at
    FROM users WHERE deleted_at IS NULL ORDER BY created_at
  `).all();
}
