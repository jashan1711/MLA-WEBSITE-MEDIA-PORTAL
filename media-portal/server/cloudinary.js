import { v2 as cloudinary } from "cloudinary";
import { getSectionTags } from "./settings.js";

const draftTag = "media-portal-draft";

export function isCloudinaryConfigured() {
  return Boolean(process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET);
}

function configure() {
  if (!isCloudinaryConfigured()) throw new Error("Cloudinary image storage is not configured.");
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
    secure: true,
  });
}

export function uploadPhoto(buffer) {
  configure();
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream({
      resource_type: "image",
      folder: "mla-media/photos",
      allowed_formats: ["jpg", "png", "webp", "avif"],
      tags: [draftTag],
    }, (error, result) => {
      if (error || !result) {
        reject(new Error("Cloudinary could not store this image."));
        return;
      }
      resolve({
        image_url: result.secure_url,
        public_id: result.public_id,
        width: result.width,
        height: result.height,
      });
    });
    stream.end(buffer);
  });
}

export function uploadEventPhoto(buffer, tags, title) {
  configure();
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream({
      resource_type: "image",
      folder: "mla-media/event-photos",
      allowed_formats: ["jpg", "png", "webp", "avif"],
      tags,
      context: { event_title: title },
    }, (error, result) => {
      if (error || !result) {
        reject(new Error("Cloudinary could not store this event photo."));
        return;
      }
      resolve({
        image_url: result.secure_url,
        public_id: result.public_id,
        width: result.width,
        height: result.height,
      });
    });
    stream.end(buffer);
  });
}

function normalizedTags(tags, section) {
  const resolved = Array.isArray(tags) && tags.length ? tags : getSectionTags(section);
  return [...new Set(resolved)];
}

async function setPublished(publicId, published, tags) {
  configure();
  const tagList = tags.join(",");
  if (published) {
    await cloudinary.uploader.add_tag(tagList, [publicId]);
    try {
      await cloudinary.uploader.remove_tag(draftTag, [publicId]);
    } catch (error) {
      await cloudinary.uploader.remove_tag(tagList, [publicId]);
      throw error;
    }
  } else {
    await cloudinary.uploader.remove_tag(tagList, [publicId]);
    try {
      await cloudinary.uploader.add_tag(draftTag, [publicId]);
    } catch (error) {
      await cloudinary.uploader.add_tag(tagList, [publicId]);
      throw error;
    }
  }
}

export async function syncPhotoPublication(oldItem, nextData, nextStatus) {
  const oldPublicId = oldItem?.type === "photo" ? oldItem.data.public_id : null;
  const newPublicId = nextData.public_id;
  const oldTags = normalizedTags(oldItem?.data.tags, "photos");
  const newTags = normalizedTags(nextData.tags, "photos");
  const oldPublished = oldItem?.status === "published";
  const newPublished = nextStatus === "published";
  const changes = [];

  if (oldPublicId === newPublicId) {
    if (newPublicId && oldPublished !== newPublished) {
      changes.push([newPublicId, newPublished, newPublished ? newTags : oldTags]);
    }
  } else {
    if (oldPublicId && oldPublished) changes.push([oldPublicId, false, oldTags]);
    if (newPublicId && newPublished) changes.push([newPublicId, true, newTags]);
  }

  const applied = [];
  try {
    for (const [publicId, published, tags] of changes) {
      await setPublished(publicId, published, tags);
      applied.push([publicId, published, tags]);
    }
  } catch {
    for (const [publicId, published, tags] of applied.reverse()) {
      try {
        await setPublished(publicId, !published, tags);
      } catch {
        console.error("Could not roll back a Cloudinary tag update", { publicId });
      }
    }
    throw new Error("Cloudinary could not update photo publication tags.");
  }

  return async function rollback() {
    for (const [publicId, published, tags] of applied.reverse()) {
      await setPublished(publicId, !published, tags);
    }
  };
}

export function cloudinaryVideoPublicId(sourceUrl) {
  try {
    const url = new URL(sourceUrl);
    const prefix = `/${process.env.CLOUDINARY_CLOUD_NAME}/video/upload/`;
    if (url.protocol !== "https:" || url.hostname !== "res.cloudinary.com"
      || !process.env.CLOUDINARY_CLOUD_NAME || !url.pathname.startsWith(prefix)) return null;
    const segments = decodeURIComponent(url.pathname.slice(prefix.length)).split("/").filter(Boolean);
    const versionIndex = segments.findIndex((segment) => /^v\d+$/.test(segment));
    if (versionIndex < 0 || versionIndex === segments.length - 1) return null;
    const publicId = segments.slice(versionIndex + 1).join("/").replace(/\.[^.]+$/, "");
    return /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(publicId) ? publicId : null;
  } catch {
    return null;
  }
}

async function setVideoPublished(publicId, published, tags) {
  configure();
  const options = { resource_type: "video" };
  const tagList = tags.join(",");
  if (published) {
    await cloudinary.uploader.add_tag(tagList, [publicId], options);
    try {
      await cloudinary.uploader.remove_tag(draftTag, [publicId], options);
    } catch (error) {
      await cloudinary.uploader.remove_tag(tagList, [publicId], options);
      throw error;
    }
  } else {
    await cloudinary.uploader.remove_tag(tagList, [publicId], options);
    try {
      await cloudinary.uploader.add_tag(draftTag, [publicId], options);
    } catch (error) {
      await cloudinary.uploader.add_tag(tagList, [publicId], options);
      throw error;
    }
  }
}

export async function syncVideoPublication(oldItem, nextData, nextStatus) {
  const oldPublicId = oldItem?.type === "video" ? cloudinaryVideoPublicId(oldItem.data.source_url) : null;
  const newPublicId = cloudinaryVideoPublicId(nextData.source_url);
  const oldTags = normalizedTags(oldItem?.data.tags, "videos");
  const newTags = normalizedTags(nextData.tags, "videos");
  const oldPublished = oldItem?.status === "published";
  const newPublished = nextStatus === "published";
  const changes = [];

  if (oldPublicId === newPublicId) {
    if (newPublicId && oldPublished !== newPublished) {
      changes.push([newPublicId, newPublished, newPublished ? newTags : oldTags]);
    }
  } else {
    if (oldPublicId && oldPublished) changes.push([oldPublicId, false, oldTags]);
    if (newPublicId && newPublished) changes.push([newPublicId, true, newTags]);
  }

  const applied = [];
  try {
    for (const [publicId, published, tags] of changes) {
      await setVideoPublished(publicId, published, tags);
      applied.push([publicId, published, tags]);
    }
  } catch {
    for (const [publicId, published, tags] of applied.reverse()) {
      try {
        await setVideoPublished(publicId, !published, tags);
      } catch {
        console.error("Could not roll back a Cloudinary video tag update", { publicId });
      }
    }
    throw new Error("Cloudinary could not update video publication tags.");
  }

  return async function rollback() {
    for (const [publicId, published, tags] of applied.reverse()) {
      await setVideoPublished(publicId, !published, tags);
    }
  };
}
