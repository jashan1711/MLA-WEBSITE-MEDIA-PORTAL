import test from "node:test";
import assert from "node:assert/strict";
import {
  canDelete, canEdit, canManageUsers, canPublish, canTransition, dateTimeLocalToIso,
  eventGalleryTag, eventTitleTag, serializePublishedRows, validateContentDetails, validateUpload,
} from "../server/domain.js";
import { cloudinaryVideoPublicId } from "../server/cloudinary.js";

test("contributors cannot publish or administer users", () => {
  assert.equal(canPublish("contributor"), false);
  assert.equal(canManageUsers("contributor"), false);
  assert.equal(canTransition("contributor", "draft", "published"), false);
  assert.equal(canPublish("editor"), true);
  assert.equal(canManageUsers("admin"), true);
});

test("contributors can only edit their own drafts", () => {
  assert.equal(canEdit("contributor", "user-1", "user-1", "draft"), true);
  assert.equal(canEdit("contributor", "user-2", "user-1", "draft"), false);
  assert.equal(canEdit("contributor", "user-1", "user-1", "in_review"), false);
  assert.equal(canEdit("editor", "user-2", "user-1", "published"), true);
});

test("contributors can delete only their own drafts", () => {
  assert.equal(canDelete("contributor", "user-1", "user-1", "draft"), true);
  assert.equal(canDelete("contributor", "user-2", "user-1", "draft"), false);
  assert.equal(canDelete("contributor", "user-1", "user-1", "published"), false);
  assert.equal(canDelete("editor", "user-2", "user-1", "published"), true);
  assert.equal(canDelete("admin", "user-2", "user-1", "archived"), true);
});

test("draft, review, publish, unpublish and archive transitions are role-checked", () => {
  assert.equal(canTransition("contributor", "draft", "in_review"), true);
  assert.equal(canTransition("editor", "in_review", "published"), true);
  assert.equal(canTransition("contributor", "in_review", "published"), false);
  assert.equal(canTransition("editor", "published", "draft"), true);
  assert.equal(canTransition("editor", "draft", "archived"), true);
  assert.equal(canTransition("editor", "archived", "draft"), false);
});

test("video and event required fields and date rules are validated", () => {
  assert.match(validateContentDetails("news", {}).error, /Unknown content type/i);
  assert.match(validateContentDetails("video", { source_url: "https://evil.example/watch?v=a" }).error, /YouTube, Vimeo/);
  const parsedVideo = validateContentDetails("video", {
    source_url: "https://youtu.be/abcdefghijk", description: "ignored", tags: ["untrusted"],
  });
  assert.deepEqual(parsedVideo.data, { source_url: "https://youtu.be/abcdefghijk" });
  const event = {
    description: "Public event", starts_at: "2026-10-10T12:00:00Z", ends_at: "2026-10-10T13:00:00Z",
    timezone: "UTC", location: "Hall", map_url: "", cover_image_url: "", category: "",
  };
  assert.equal(validateContentDetails("event", event).error, undefined);
  assert.match(validateContentDetails("event", { ...event, ends_at: "2026-10-10T11:00:00Z" }).error, /after the start/i);
  assert.match(validateContentDetails("event", { ...event, ends_at: event.starts_at }).error, /after the start/i);
  assert.match(validateContentDetails("event", { ...event, timezone: "not/a-timezone" }).error, /valid timezone/i);
});

test("event form datetimes use the requested timezone and reject DST gaps", () => {
  assert.equal(dateTimeLocalToIso("2026-06-01T12:00", "America/Toronto"), "2026-06-01T16:00:00.000Z");
  assert.equal(dateTimeLocalToIso("2026-03-08T02:30", "America/Toronto"), null);
  assert.equal(dateTimeLocalToIso("2026-06-01T12:00", "Bad/Zone"), null);
});

test("photo upload file types and limits are validated", () => {
  assert.equal(validateUpload({ type: "image/png", size: 1024 }), null);
  assert.match(validateUpload({ type: "image/svg+xml", size: 1024 }), /JPG, PNG/);
  assert.match(validateUpload({ type: "image/jpeg", size: 10 * 1024 * 1024 + 1 }), /10 MB/);
});

test("event photo titles map to stable Cloudinary title tags", () => {
  assert.equal(eventGalleryTag, "gallery-event");
  assert.equal(eventTitleTag("Community Health Camp 2026"), "ename-community-health-camp-2026");
  assert.equal(eventTitleTag("Café—Day"), "ename-cafe-day");
  assert.match(eventTitleTag("🎉"), /^ename-event-[a-f0-9]{12}$/);
});

test("photo metadata must match an asset from the configured Cloudinary folder", () => {
  const originalCloudName = process.env.CLOUDINARY_CLOUD_NAME;
  process.env.CLOUDINARY_CLOUD_NAME = "example-cloud";
  const photo = {
    caption: "Caption", alt_text: "A clear description", tags: [], image_url: "https://res.cloudinary.com/example-cloud/image/upload/v123/mla-media/photos/photo.jpg",
    public_id: "mla-media/photos/photo", width: 1200, height: 800, featured: false,
  };
  assert.equal(validateContentDetails("photo", photo).error, undefined);
  assert.match(validateContentDetails("photo", {
    ...photo, public_id: "mla-media/photos/another-photo",
  }).error, /match/i);
  if (originalCloudName === undefined) delete process.env.CLOUDINARY_CLOUD_NAME;
  else process.env.CLOUDINARY_CLOUD_NAME = originalCloudName;
});

test("Cloudinary video links identify an asset only from the configured account", () => {
  const originalCloudName = process.env.CLOUDINARY_CLOUD_NAME;
  process.env.CLOUDINARY_CLOUD_NAME = "example-cloud";
  assert.equal(
    cloudinaryVideoPublicId("https://res.cloudinary.com/example-cloud/video/upload/v123/mla-media/videos/visit.mp4"),
    "mla-media/videos/visit",
  );
  assert.equal(
    cloudinaryVideoPublicId("https://res.cloudinary.com/other-cloud/video/upload/v123/visit.mp4"),
    null,
  );
  if (originalCloudName === undefined) delete process.env.CLOUDINARY_CLOUD_NAME;
  else process.env.CLOUDINARY_CLOUD_NAME = originalCloudName;
});

test("public serialization omits drafts, legacy news, and internal fields", () => {
  const items = serializePublishedRows([
    {
      id: "published", type: "video", title: "Public video", slug: "public-video", status: "published",
      published_at: "2026-01-01T00:00:00.000Z",
      data_json: JSON.stringify({ source_url: "https://youtu.be/abcdefghijk", tags: ["gallery-videos"], password_hash: "private" }),
      created_by: "internal-user",
    },
    {
      id: "draft", type: "video", title: "Private draft", slug: "private-draft", status: "draft",
      published_at: null, data_json: JSON.stringify({ source_url: "https://youtu.be/zyxwvutsrqp" }),
    },
    {
      id: "legacy-news", type: "news", title: "Retired story", slug: "retired-story", status: "published",
      published_at: "2026-01-01T00:00:00.000Z", data_json: JSON.stringify({ body_html: "Legacy" }),
    },
  ]);
  assert.equal(items.length, 1);
  assert.equal(items[0].source_url, "https://youtu.be/abcdefghijk");
  assert.equal(items[0].title, "Public video");
  assert.equal("password_hash" in items[0], false);
  assert.equal("created_by" in items[0], false);
  assert.equal("status" in items[0], false);
});

test("published videos expose only their source and configured tags", () => {
  const [video] = serializePublishedRows([{
    id: "video-1", type: "video", status: "published", title: "Visit video", slug: "visit-video",
    published_at: "2026-01-01T00:00:00.000Z",
    data_json: JSON.stringify({
      source_url: "https://youtu.be/abcdefghijk", tags: ["custom-video"], description: "Not part of this form",
    }),
  }]);
  assert.deepEqual(video.tags, ["custom-video"]);
  assert.equal(video.source_url, "https://youtu.be/abcdefghijk");
  assert.equal("description" in video, false);
});
