import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomBytes, randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { v2 as cloudinary } from "cloudinary";

process.env.DATABASE_PATH = ":memory:";
delete process.env.PORTAL_ORIGIN;
process.env.RENDER_EXTERNAL_URL = "https://portal.example.test";
process.env.CLOUDINARY_CLOUD_NAME = "example-cloud";
delete process.env.CLOUDINARY_API_KEY;
delete process.env.CLOUDINARY_API_SECRET;
delete process.env.PUBLIC_SITE_ORIGIN;

const [{ app }, { db, nowIso }, { bootstrapEditorAccount, hashToken }] = await Promise.all([
  import("../server/api.js"),
  import("../server/db.js"),
  import("../server/auth.js"),
]);

const userId = randomUUID();
const email = "contributor@example.test";
const editorId = randomUUID();
const adminId = randomUUID();
const now = nowIso();
db.prepare(`
  INSERT INTO users(id,email,display_name,password_hash,role,created_at,updated_at)
  VALUES (?,?,?,'unused-hash','contributor',?,?)
`).run(userId, email, "Contributor", now, now);
db.prepare(`
  INSERT INTO users(id,email,display_name,password_hash,role,created_at,updated_at)
  VALUES (?,?,?,'unused-hash','editor',?,?)
`).run(editorId, "editor@example.test", "Editor", now, now);
db.prepare(`
  INSERT INTO users(id,email,display_name,password_hash,role,created_at,updated_at)
  VALUES (?,?,?,'unused-hash','admin',?,?)
`).run(adminId, "admin@example.test", "Admin", now, now);
const sessionToken = randomBytes(32).toString("base64url");
db.prepare("INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES (?,?,?,?)")
  .run(hashToken(sessionToken), userId, new Date(Date.now() + 60_000).toISOString(), now);
const editorToken = randomBytes(32).toString("base64url");
db.prepare("INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES (?,?,?,?)")
  .run(hashToken(editorToken), editorId, new Date(Date.now() + 60_000).toISOString(), now);
const adminToken = randomBytes(32).toString("base64url");
db.prepare("INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES (?,?,?,?)")
  .run(hashToken(adminToken), adminId, new Date(Date.now() + 60_000).toISOString(), now);

const server = app.listen(0);
await once(server, "listening");
const origin = `http://127.0.0.1:${server.address().port}`;
const cookie = `mla_media_session=${sessionToken}`;

test("health check is public and verifies database readiness", async () => {
  const response = await request("/healthz", { authenticated: false });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok" });
});

test("configured bootstrap editor is created once with a hashed password", async () => {
  const previousEmail = process.env.BOOTSTRAP_EDITOR_EMAIL;
  const previousPassword = process.env.BOOTSTRAP_EDITOR_PASSWORD;
  const email = "bootstrap-editor@example.test";
  const password = "editor-password-123";
  process.env.BOOTSTRAP_EDITOR_EMAIL = email;
  process.env.BOOTSTRAP_EDITOR_PASSWORD = password;

  try {
    await bootstrapEditorAccount();
    const user = db.prepare("SELECT id,role,password_hash FROM users WHERE email=?").get(email);
    assert.ok(user);
    assert.equal(user.role, "editor");
    assert.notEqual(user.password_hash, password);
    const initialHash = user.password_hash;

    await bootstrapEditorAccount();
    assert.equal(db.prepare("SELECT password_hash FROM users WHERE id=?").get(user.id).password_hash, initialHash);

    const login = await request("/api/auth/login", {
      method: "POST",
      authenticated: false,
      headers: { Origin: process.env.RENDER_EXTERNAL_URL },
      body: { email, password },
    });
    assert.equal(login.status, 200);
    assert.equal((await login.json()).user.role, "editor");
  } finally {
    if (previousEmail === undefined) delete process.env.BOOTSTRAP_EDITOR_EMAIL;
    else process.env.BOOTSTRAP_EDITOR_EMAIL = previousEmail;
    if (previousPassword === undefined) delete process.env.BOOTSTRAP_EDITOR_PASSWORD;
    else process.env.BOOTSTRAP_EDITOR_PASSWORD = previousPassword;
    db.prepare("DELETE FROM users WHERE email=?").run(email);
  }
});

test("admins can create, reset, manage, and delete team accounts", async () => {
  const memberEmail = "team-access@example.test";
  const initialPassword = "pass1234";
  const nonAdminCreate = await request("/api/admin/users", {
    method: "POST",
    body: { email: memberEmail, password: initialPassword, role: "contributor" },
  });
  assert.equal(nonAdminCreate.status, 403);
  const weakPasswordCreate = await request("/api/admin/users", {
    method: "POST",
    asAdmin: true,
    body: { email: memberEmail, password: "short7", role: "contributor" },
  });
  assert.equal(weakPasswordCreate.status, 400);
  const createResponse = await request("/api/admin/users", {
    method: "POST",
    asAdmin: true,
    body: { email: memberEmail, password: initialPassword, display_name: "New teammate", role: "contributor" },
  });
  assert.equal(createResponse.status, 201);
  const created = await createResponse.json();
  assert.equal(created.user.role, "contributor");
  assert.equal("password_hash" in created.user, false);
  const storedPassword = db.prepare("SELECT password_hash FROM users WHERE id=?").get(created.user.id).password_hash;
  assert.notEqual(storedPassword, initialPassword);

  const initialLogin = await request("/api/auth/login", {
    method: "POST",
    authenticated: false,
    headers: { Origin: process.env.RENDER_EXTERNAL_URL },
    body: { email: memberEmail, password: initialPassword },
  });
  assert.equal(initialLogin.status, 200);
  const initialSessionCookie = initialLogin.headers.get("set-cookie").split(";")[0];

  const usersResponse = await request("/api/admin/users", { asAdmin: true });
  const { users } = await usersResponse.json();
  const teammate = users.find((user) => user.email === memberEmail);
  assert.ok(teammate);
  const roleResponse = await request(`/api/admin/users/${teammate.id}/role`, {
    method: "PATCH",
    asAdmin: true,
    body: { role: "editor" },
  });
  assert.equal(roleResponse.status, 200);
  const resetPassword = "newpass8";
  const resetResponse = await request(`/api/admin/users/${teammate.id}/password`, {
    method: "PATCH",
    asAdmin: true,
    body: { password: resetPassword },
  });
  assert.equal(resetResponse.status, 200);
  const revokedInitialSession = await request("/api/me", {
    authenticated: false,
    headers: { Cookie: initialSessionCookie },
  });
  assert.equal(revokedInitialSession.status, 401);
  const oldPasswordLogin = await request("/api/auth/login", {
    method: "POST",
    authenticated: false,
    headers: { Origin: process.env.RENDER_EXTERNAL_URL },
    body: { email: memberEmail, password: initialPassword },
  });
  assert.equal(oldPasswordLogin.status, 401);
  const resetPasswordLogin = await request("/api/auth/login", {
    method: "POST",
    authenticated: false,
    headers: { Origin: process.env.RENDER_EXTERNAL_URL },
    body: { email: memberEmail, password: resetPassword },
  });
  assert.equal(resetPasswordLogin.status, 200);
  const resetSessionCookie = resetPasswordLogin.headers.get("set-cookie").split(";")[0];

  const disableResponse = await request(`/api/admin/users/${teammate.id}/disabled`, {
    method: "PATCH",
    asAdmin: true,
    body: { disabled: true },
  });
  assert.equal(disableResponse.status, 200);
  const disabledRoleResponse = await request(`/api/admin/users/${teammate.id}/role`, {
    method: "PATCH",
    asAdmin: true,
    body: { role: "contributor" },
  });
  assert.equal(disabledRoleResponse.status, 404);
  const enableResponse = await request(`/api/admin/users/${teammate.id}/disabled`, {
    method: "PATCH",
    asAdmin: true,
    body: { disabled: false },
  });
  assert.equal(enableResponse.status, 200);
  const selfDeleteResponse = await request(`/api/admin/users/${adminId}`, {
    method: "DELETE",
    asAdmin: true,
  });
  assert.equal(selfDeleteResponse.status, 400);
  const deleteResponse = await request(`/api/admin/users/${teammate.id}`, {
    method: "DELETE",
    asAdmin: true,
  });
  assert.equal(deleteResponse.status, 200);
  const usersAfterDelete = await request("/api/admin/users", { asAdmin: true });
  assert.equal((await usersAfterDelete.json()).users.some((user) => user.id === teammate.id), false);
  const deletedLogin = await request("/api/auth/login", {
    method: "POST",
    authenticated: false,
    headers: { Origin: process.env.RENDER_EXTERNAL_URL },
    body: { email: memberEmail, password: resetPassword },
  });
  assert.equal(deletedLogin.status, 401);
  const revokedResetSession = await request("/api/me", {
    authenticated: false,
    headers: { Cookie: resetSessionCookie },
  });
  assert.equal(revokedResetSession.status, 401);
});

async function request(path, { method = "GET", body, authenticated = true, headers = {}, asEditor = false, asAdmin = false } = {}) {
  const requestHeaders = { ...headers };
  const isFormData = body instanceof FormData;
  if (authenticated) {
    requestHeaders.Cookie = asAdmin ? `mla_media_session=${adminToken}`
      : asEditor ? `mla_media_session=${editorToken}` : cookie;
    requestHeaders.Origin = process.env.RENDER_EXTERNAL_URL;
  }
  if (body !== undefined && !isFormData) requestHeaders["Content-Type"] = "application/json";
  return fetch(`${origin}${path}`, {
    method,
    headers: requestHeaders,
    body: body === undefined ? undefined : isFormData ? body : JSON.stringify(body),
  });
}

test("content writes enforce contributor publish and admin permissions", async () => {
  const video = await request("/api/content", {
    method: "POST",
    body: {
      type: "video", title: "New video", status: "published",
      data: { source_url: "https://youtu.be/abcdefghijk" },
    },
  });
  assert.equal(video.status, 403);
  assert.match((await video.json()).error, /editors and admins/i);

  const legacyVideoId = randomUUID();
  db.prepare(`
    INSERT INTO content_items(id,type,status,title,slug,data_json,created_by,updated_by,created_at,updated_at)
    VALUES (?,'video','draft','Legacy video','legacy-video',?,?,?, ?,?)
  `).run(
    legacyVideoId, JSON.stringify({ source_url: "https://youtu.be/zyxwvutsrqp" }),
    userId, userId, now, now,
  );
  const editVideo = await request(`/api/content/${legacyVideoId}`, {
    method: "PATCH",
    body: {
      type: "video", title: "Legacy video", slug: "legacy-video",
      data: { source_url: "https://youtu.be/zyxwvutsrqp" }, status: "draft",
    },
  });
  assert.equal(editVideo.status, 403);
  assert.match((await editVideo.json()).error, /editors and admins/i);

  const removedNewsType = await request("/api/content", {
    method: "POST",
    asEditor: true,
    body: {
      type: "news", title: "Retired news", slug: "retired-news",
      data: { summary: "Summary", body_html: "<p>Body</p>", author: "Staff", language: "en" },
    },
  });
  assert.equal(removedNewsType.status, 400);

  const users = await request("/api/admin/users");
  assert.equal(users.status, 403);
});

test("news is removed from portal access and the public API", async () => {
  const oldNewsId = randomUUID();
  db.prepare(`
    INSERT INTO content_items(id,type,status,title,slug,data_json,created_by,updated_by,created_at,updated_at,published_at)
    VALUES (?,'news','published','Legacy story','legacy-story','{}',?,?,?,?,?)
  `).run(oldNewsId, userId, userId, now, now, now);
  const privateView = await request(`/api/content/${oldNewsId}`, { asEditor: true });
  assert.equal(privateView.status, 404);
  const publicView = await request("/api/v1/news", { authenticated: false });
  assert.equal(publicView.status, 404);
  const dashboard = await request("/api/dashboard");
  assert.equal(dashboard.status, 200);
  const dashboardData = await dashboard.json();
  assert.equal(dashboardData.recent.some((item) => item.id === oldNewsId), false);
  assert.equal(dashboardData.activity.some((item) => item.content_title === "Legacy story"), false);
});

test("content deletion is role-checked and leaves a deleted audit entry", async () => {
  const ownerDraftId = randomUUID();
  const otherDraftId = randomUUID();
  const insertDraft = db.prepare(`
    INSERT INTO content_items(id,type,status,title,slug,data_json,created_by,updated_by,created_at,updated_at)
    VALUES (?,'video','draft',?,?,?, ?,?,?,?)
  `);
  insertDraft.run(
    ownerDraftId, "My removable draft", "my-removable-draft",
    JSON.stringify({ source_url: "https://youtu.be/abcdefghijk" }), userId, userId, now, now,
  );
  insertDraft.run(
    otherDraftId, "Other draft", "other-removable-draft",
    JSON.stringify({ source_url: "https://youtu.be/zyxwvutsrqp" }), editorId, editorId, now, now,
  );
  const denied = await request(`/api/content/${otherDraftId}`, { method: "DELETE" });
  assert.equal(denied.status, 403);

  const removed = await request(`/api/content/${ownerDraftId}`, { method: "DELETE" });
  assert.equal(removed.status, 200);
  assert.equal(db.prepare("SELECT 1 FROM content_items WHERE id=?").get(ownerDraftId), undefined);
  db.prepare("DELETE FROM content_items WHERE id=?").run(otherDraftId);
  const audit = db.prepare(`
    SELECT content_id,details_json FROM audit_log WHERE action='deleted' ORDER BY id DESC LIMIT 1
  `).get();
  assert.equal(audit.content_id, null);
  assert.deepEqual(JSON.parse(audit.details_json), {
    type: "video", title: "My removable draft", slug: "my-removable-draft",
  });
});

test("editor publishes a title-and-link video with the fixed gallery-videos tag", async () => {
  const created = await request("/api/content", {
    method: "POST",
    asEditor: true,
    body: {
      type: "video", title: "Community event video", status: "draft",
      data: { source_url: "https://youtu.be/abcdefghijk" },
    },
  });
  assert.equal(created.status, 201);
  const { item } = await created.json();
  assert.equal(item.slug, "community-event-video");
  assert.equal(item.status, "published");
  assert.ok(item.published_at);
  assert.deepEqual(item.data, { source_url: "https://youtu.be/abcdefghijk", tags: ["gallery-videos"] });

  const duplicateTitle = await request("/api/content", {
    method: "POST",
    asEditor: true,
    body: { type: "video", title: "Community event video", data: { source_url: "https://youtu.be/zyxwvutsrqp" } },
  });
  assert.equal(duplicateTitle.status, 201);
  assert.notEqual((await duplicateTitle.json()).item.slug, item.slug);

  const legacyVideoId = randomUUID();
  db.prepare(`
    INSERT INTO content_items(id,type,status,title,slug,data_json,created_by,updated_by,created_at,updated_at)
    VALUES (?,'video','draft','Old video','old-video',?,?,?, ?,?)
  `).run(
    legacyVideoId, JSON.stringify({ source_url: "https://youtu.be/zyxwvutsrqp" }),
    editorId, editorId, now, now,
  );
  const savedLegacyVideo = await request(`/api/content/${legacyVideoId}`, {
    method: "PATCH",
    asEditor: true,
    body: {
      type: "video", title: "Old video", slug: "old-video",
      data: { source_url: "https://youtu.be/zyxwvutsrqp" }, status: "draft", expected_updated_at: now,
    },
  });
  assert.equal(savedLegacyVideo.status, 200);
  assert.equal((await savedLegacyVideo.json()).item.status, "published");

  const response = await request("/api/v1/videos", { authenticated: false });
  const published = (await response.json()).data.find((video) => video.id === item.id);
  assert.equal(published.tags[0], "gallery-videos");
  assert.equal(published.source_url, "https://youtu.be/abcdefghijk");
  assert.equal("description" in published, false);
});

test("deleting a Cloudinary video removes its saved publication tags", async () => {
  const videoId = randomUUID();
  const publicId = "mla-media/videos/remove-me";
  db.prepare(`
    INSERT INTO content_items(
      id,type,status,title,slug,data_json,created_by,updated_by,created_at,updated_at,published_at
    ) VALUES (?,'video','published','Remove me','remove-me',?,?,?,?,?,?)
  `).run(
    videoId,
    JSON.stringify({
      source_url: `https://res.cloudinary.com/example-cloud/video/upload/v123/${publicId}.mp4`,
      tags: ["staff-video", "gallery-videos"],
    }),
    editorId, editorId, now, now, now,
  );
  const previous = {
    cloudName: process.env.CLOUDINARY_CLOUD_NAME,
    apiKey: process.env.CLOUDINARY_API_KEY,
    apiSecret: process.env.CLOUDINARY_API_SECRET,
    add: cloudinary.uploader.add_tag,
    remove: cloudinary.uploader.remove_tag,
  };
  const removals = [];
  const additions = [];
  process.env.CLOUDINARY_CLOUD_NAME = "example-cloud";
  process.env.CLOUDINARY_API_KEY = "test-key";
  process.env.CLOUDINARY_API_SECRET = "test-secret";
  cloudinary.uploader.add_tag = async (tags, ids, options) => { additions.push({ tags, ids, options }); };
  cloudinary.uploader.remove_tag = async (tags, ids, options) => { removals.push({ tags, ids, options }); };
  try {
    const response = await request(`/api/content/${videoId}`, { method: "DELETE", asEditor: true });
    assert.equal(response.status, 200);
    assert.deepEqual(removals[0], {
      tags: "staff-video,gallery-videos", ids: [publicId], options: { resource_type: "video" },
    });
    assert.deepEqual(additions[0], {
      tags: "media-portal-draft", ids: [publicId], options: { resource_type: "video" },
    });
    assert.equal(db.prepare("SELECT 1 FROM content_items WHERE id=?").get(videoId), undefined);
  } finally {
    db.prepare("DELETE FROM content_items WHERE id=?").run(videoId);
    cloudinary.uploader.add_tag = previous.add;
    cloudinary.uploader.remove_tag = previous.remove;
    if (previous.cloudName === undefined) delete process.env.CLOUDINARY_CLOUD_NAME;
    else process.env.CLOUDINARY_CLOUD_NAME = previous.cloudName;
    if (previous.apiKey === undefined) delete process.env.CLOUDINARY_API_KEY;
    else process.env.CLOUDINARY_API_KEY = previous.apiKey;
    if (previous.apiSecret === undefined) delete process.env.CLOUDINARY_API_SECRET;
    else process.env.CLOUDINARY_API_SECRET = previous.apiSecret;
  }
});

test("public API returns only published records and omits ownership fields", async () => {
  const publishedId = randomUUID();
  const draftId = randomUUID();
  const publishedData = { source_url: "https://youtu.be/abcdefghijk", tags: ["gallery-videos"], email: "private@example.test" };
  const privateData = { source_url: "https://youtu.be/zyxwvutsrqp" };
  const insert = db.prepare(`
    INSERT INTO content_items(id,type,status,title,slug,data_json,created_by,updated_by,created_at,updated_at,published_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)
  `);
  insert.run(publishedId, "video", "published", "Published video", "published-video", JSON.stringify(publishedData), userId, userId, now, now, now);
  insert.run(draftId, "video", "draft", "Draft video", "draft-video", JSON.stringify(privateData), userId, userId, now, now, null);

  const response = await request("/api/v1/videos", { authenticated: false });
  assert.equal(response.status, 200);
  const result = await response.json();
  const published = result.data.find((item) => item.id === publishedId);
  assert.ok(published);
  assert.equal(result.data.some((item) => item.id === draftId), false);
  assert.equal("created_by" in published, false);
  assert.equal("email" in published, false);
  assert.equal("status" in published, false);
});

test("contributors can upload photos but cannot publish or delete them", async () => {
  const contributorResponse = await request("/api/uploads/images", { method: "POST" });
  assert.equal(contributorResponse.status, 503);
  assert.match((await contributorResponse.json()).error, /Cloudinary.*not configured/i);
  const contributorDelete = await request("/api/photos", {
    method: "DELETE", body: { public_id: "mla-media/photos/not-authorized" },
  });
  assert.equal(contributorDelete.status, 403);
  const contributorPublication = await request("/api/photos/publication", {
    method: "POST", body: { public_id: "mla-media/photos/not-authorized", published: false },
  });
  assert.equal(contributorPublication.status, 403);
  const contributorEventDelete = await request(`/api/event-photos/${randomUUID()}`, { method: "DELETE" });
  assert.equal(contributorEventDelete.status, 403);
  const editorResponse = await request("/api/uploads/images", { method: "POST", asEditor: true });
  assert.equal(editorResponse.status, 503);
});

test("photo deletion fails without Cloudinary and keeps the registered item", async () => {
  const publicId = "mla-media/photos/config-required";
  db.prepare(`
    INSERT INTO photo_uploads(public_id,image_url,width,height,uploaded_by,created_at,published_at)
    VALUES (?,?,800,600,?,?,?)
  `).run(
    publicId,
    "https://res.cloudinary.com/example-cloud/image/upload/mla-media/photos/config-required.jpg",
    editorId, now, now,
  );
  try {
    const response = await request("/api/photos", {
      method: "DELETE", asEditor: true, body: { public_id: publicId },
    });
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /Cloudinary.*not configured/i);
    assert.ok(db.prepare("SELECT 1 FROM photo_uploads WHERE public_id=?").get(publicId));
  } finally {
    db.prepare("DELETE FROM photo_uploads WHERE public_id=?").run(publicId);
  }
});

test("photo content metadata cannot bypass the gallery uploader", async () => {
  const response = await request("/api/content", {
    method: "POST",
    body: {
      type: "photo", title: "Unregistered image", slug: "unregistered-image", data: {},
    },
  });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /photo gallery uploader/i);
});

test("published photo API only returns images tagged for the public gallery", async () => {
  db.prepare(`
    INSERT INTO photo_uploads(public_id,image_url,width,height,uploaded_by,created_at,published_at)
    VALUES (?,?,?,?,?,?,?)
  `).run(
    "mla-media/photos/public-photo", "https://res.cloudinary.com/example-cloud/image/upload/mla-media/photos/public-photo.jpg",
    1200, 800, editorId, now, now,
  );
  db.prepare(`
    INSERT INTO photo_uploads(public_id,image_url,width,height,uploaded_by,created_at,published_at)
    VALUES (?,?,?,?,?,?,NULL)
  `).run(
    "mla-media/photos/private-photo", "https://res.cloudinary.com/example-cloud/image/upload/mla-media/photos/private-photo.jpg",
    800, 600, editorId, now,
  );
  const response = await request("/api/v1/photos", { authenticated: false });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.data.length, 1);
  assert.equal(result.data[0].public_id, "mla-media/photos/public-photo");
  assert.equal("uploaded_by" in result.data[0], false);

  const teamGallery = await request("/api/photos");
  assert.equal(teamGallery.status, 200);
  assert.equal((await teamGallery.json()).photos.length, 2);
  const contributorPublish = await request("/api/photos/publication", {
    method: "POST",
    body: { public_id: "mla-media/photos/private-photo", published: true },
  });
  assert.equal(contributorPublish.status, 403);
  const unavailableStorage = await request("/api/photos/publication", {
    method: "POST",
    asEditor: true,
    body: { public_id: "mla-media/photos/public-photo", published: false },
  });
  assert.equal(unavailableStorage.status, 503);
  assert.ok(db.prepare("SELECT published_at FROM photo_uploads WHERE public_id = ?").get("mla-media/photos/public-photo").published_at);
});

test("gallery and public photo API include existing Cloudinary gallery assets", async () => {
  const publicId = "mla-media/photos/existing-cdn-photo";
  const previous = {
    apiKey: process.env.CLOUDINARY_API_KEY,
    apiSecret: process.env.CLOUDINARY_API_SECRET,
    expression: cloudinary.search.expression,
  };
  let searchExpression;
  process.env.CLOUDINARY_API_KEY = "test-key";
  process.env.CLOUDINARY_API_SECRET = "test-secret";
  cloudinary.search.expression = (expression) => {
    searchExpression = expression;
    return {
      with_field() { return this; },
      sort_by() { return this; },
      max_results() { return this; },
      async execute() {
        return {
          resources: [{
            public_id: publicId,
            secure_url: `https://res.cloudinary.com/example-cloud/image/upload/${publicId}.jpg`,
            width: 1200,
            height: 800,
            created_at: now,
            tags: ["gallery-photos", "homepage"],
          }],
        };
      },
    };
  };

  try {
    const response = await request("/api/v1/photos", { authenticated: false });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.data.length, 1);
    assert.equal(result.data[0].public_id, publicId);
    assert.deepEqual(result.data[0].tags, ["gallery-photos"]);
    assert.match(searchExpression, /tags=gallery-photos/);

    const galleryResponse = await request("/api/photos");
    assert.equal(galleryResponse.status, 200);
    const gallery = await galleryResponse.json();
    assert.ok(gallery.photos.some((photo) => photo.public_id === publicId));
    assert.equal(
      db.prepare("SELECT uploaded_by FROM photo_uploads WHERE public_id=?").get(publicId).uploaded_by,
      null,
    );
  } finally {
    db.prepare("DELETE FROM photo_uploads WHERE public_id=?").run(publicId);
    cloudinary.search.expression = previous.expression;
    if (previous.apiKey === undefined) delete process.env.CLOUDINARY_API_KEY;
    else process.env.CLOUDINARY_API_KEY = previous.apiKey;
    if (previous.apiSecret === undefined) delete process.env.CLOUDINARY_API_SECRET;
    else process.env.CLOUDINARY_API_SECRET = previous.apiSecret;
  }
});

test("content list rejects invalid status and date filters", async () => {
  const status = await request("/api/content?type=photo&status=live");
  assert.equal(status.status, 400);
  const date = await request("/api/content?type=photo&from=2026-02-31");
  assert.equal(date.status, 400);
});

test("contributors can upload event photos but cannot create event content directly", async () => {
  const response = await request("/api/content", {
    method: "POST",
    body: {
      type: "event", title: "Community health camp", slug: "community-health-camp", data: {},
    },
  });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /Event Photos uploader/i);

  const contributorUpload = await request("/api/uploads/event-photos", { method: "POST" });
  assert.equal(contributorUpload.status, 503);
  const missingCloudinary = await request("/api/uploads/event-photos", { method: "POST", asEditor: true });
  assert.equal(missingCloudinary.status, 503);
});

test("event photo uploads publish Cloudinary assets with the gallery and title tags", async () => {
  const baselineSettings = {
    photos: ["gallery-photos"],
    event_photos: ["gallery-event", "gallery-photos"],
    videos: ["gallery-videos"],
  };
  const customSettings = {
    photos: ["main-media"],
    event_photos: ["event-gallery"],
    videos: ["video-media"],
  };
  const configured = await request("/api/admin/settings/media-tags", {
    method: "PUT",
    asAdmin: true,
    body: { tags: customSettings },
  });
  assert.equal(configured.status, 200);
  const previous = {
    cloudName: process.env.CLOUDINARY_CLOUD_NAME,
    apiKey: process.env.CLOUDINARY_API_KEY,
    apiSecret: process.env.CLOUDINARY_API_SECRET,
  };
  const originalMethods = {
    upload: cloudinary.uploader.upload_stream,
    add: cloudinary.uploader.add_tag,
    remove: cloudinary.uploader.remove_tag,
  };
  const removedTags = [];
  const restoredTags = [];
  let uploadedTags;
  let uploadedContext;
  let uploadedCount = 0;
  process.env.CLOUDINARY_CLOUD_NAME = "example-cloud";
  process.env.CLOUDINARY_API_KEY = "test-key";
  process.env.CLOUDINARY_API_SECRET = "test-secret";
  cloudinary.uploader.upload_stream = (options, callback) => {
    uploadedTags = options.tags;
    uploadedContext = options.context;
    return new Writable({
      write(_chunk, _encoding, done) { done(); },
      final(done) {
        done();
        uploadedCount++;
        callback(null, {
          secure_url: `https://res.cloudinary.com/example-cloud/image/upload/mla-media/event-photos/camp-${uploadedCount}.jpg`,
          public_id: `mla-media/event-photos/camp-${uploadedCount}`,
          width: 1200,
          height: 800,
        });
      },
    });
  };
  cloudinary.uploader.add_tag = async (tag, publicIds) => { restoredTags.push({ tag, publicIds }); };
  cloudinary.uploader.remove_tag = async (tag, publicIds) => { removedTags.push({ tag, publicIds }); };

  try {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l24AAAAASUVORK5CYII=", "base64");
    async function upload() {
      const body = new FormData();
      body.append("title", "Community Health Camp");
      body.append("image", new Blob([png], { type: "image/png" }), "camp.png");
      const response = await request("/api/uploads/event-photos", {
        method: "POST",
        body,
      });
      const result = await response.json();
      assert.equal(response.status, 201, result.error);
      return result;
    }

    const result = await upload();
    const secondUpload = await upload();
    assert.equal(secondUpload.event.id, result.event.id);
    assert.deepEqual(uploadedTags, ["event-gallery", "ename-community-health-camp"]);
    assert.deepEqual(uploadedContext, { event_title: "Community Health Camp" });
    assert.equal(result.event.title, "Community Health Camp");
    assert.equal(db.prepare("SELECT count(*) AS count FROM event_photo_assets").get().count, 2);

    const contributorDelete = await request("/api/event-photos/photos", {
      method: "DELETE",
      body: { event_id: result.event.id, public_id: "mla-media/event-photos/camp-1" },
    });
    assert.equal(contributorDelete.status, 403);

    const deletePhoto = await request("/api/event-photos/photos", {
      method: "DELETE",
      asEditor: true,
      body: { event_id: result.event.id, public_id: "mla-media/event-photos/camp-1" },
    });
    assert.equal(deletePhoto.status, 200);
    assert.equal(removedTags.at(-1).tag, "event-gallery,ename-community-health-camp");
    assert.equal(restoredTags.at(-1).tag, "media-portal-draft");
    assert.equal(db.prepare("SELECT count(*) AS count FROM event_photo_assets").get().count, 1);

    const deleteAlbum = await request(`/api/event-photos/${result.event.id}`, {
      method: "DELETE",
      asEditor: true,
    });
    assert.equal(deleteAlbum.status, 200);
    assert.equal(db.prepare("SELECT count(*) AS count FROM event_photo_assets").get().count, 0);
    assert.equal(db.prepare("SELECT 1 FROM content_items WHERE id=?").get(result.event.id), undefined);
  } finally {
    try {
      const restored = await request("/api/admin/settings/media-tags", {
        method: "PUT",
        asAdmin: true,
        body: { tags: baselineSettings },
      });
      assert.equal(restored.status, 200);
      const album = db.prepare(`
        SELECT id FROM content_items
        WHERE type='event' AND json_extract(data_json, '$.event_tag')='ename-community-health-camp'
      `).get();
      if (album) {
        db.prepare("DELETE FROM event_photo_assets WHERE event_id=?").run(album.id);
        db.prepare("DELETE FROM content_items WHERE id=?").run(album.id);
      }
    } finally {
      cloudinary.uploader.upload_stream = originalMethods.upload;
      cloudinary.uploader.add_tag = originalMethods.add;
      cloudinary.uploader.remove_tag = originalMethods.remove;
      if (previous.cloudName === undefined) delete process.env.CLOUDINARY_CLOUD_NAME;
      else process.env.CLOUDINARY_CLOUD_NAME = previous.cloudName;
      if (previous.apiKey === undefined) delete process.env.CLOUDINARY_API_KEY;
      else process.env.CLOUDINARY_API_KEY = previous.apiKey;
      if (previous.apiSecret === undefined) delete process.env.CLOUDINARY_API_SECRET;
      else process.env.CLOUDINARY_API_SECRET = previous.apiSecret;
    }
  }
});

test("event gallery and public API import existing Cloudinary event photo sets", async () => {
  const title = "Existing CDN Community Camp";
  const titleTag = `ename-${title.toLowerCase().replaceAll(" ", "-")}`;
  const publicIds = [
    "mla-media/event-photos/existing-cdn-camp-1",
    "mla-media/event-photos/existing-cdn-camp-2",
  ];
  const previous = {
    apiKey: process.env.CLOUDINARY_API_KEY,
    apiSecret: process.env.CLOUDINARY_API_SECRET,
    expression: cloudinary.search.expression,
  };
  process.env.CLOUDINARY_API_KEY = "test-key";
  process.env.CLOUDINARY_API_SECRET = "test-secret";
  cloudinary.search.expression = (expression) => {
    assert.match(expression, /tags=gallery-event/);
    return {
      with_field() { return this; },
      sort_by() { return this; },
      max_results() { return this; },
      async execute() {
        return {
          resources: [
            ...publicIds.map((publicId) => ({
              public_id: publicId,
              secure_url: `https://res.cloudinary.com/example-cloud/image/upload/${publicId}.jpg`,
              width: 1200,
              height: 800,
              created_at: now,
              tags: ["gallery-event", titleTag, "unrelated-tag"],
              context: { custom: { event_title: title } },
            })),
            {
              public_id: "mla-media/photos/not-an-event-album",
              secure_url: "https://res.cloudinary.com/example-cloud/image/upload/mla-media/photos/not-an-event-album.jpg",
              width: 1200,
              height: 800,
              created_at: now,
              tags: ["gallery-photos"],
            },
          ],
        };
      },
    };
  };

  try {
    const response = await request("/api/v1/events", { authenticated: false });
    assert.equal(response.status, 200);
    const result = await response.json();
    const imported = result.data.find((event) => event.title === title);
    assert.ok(imported);
    assert.equal(imported.event_tag, titleTag);
    assert.deepEqual(imported.photos.map((photo) => photo.id).sort(), publicIds);
    assert.deepEqual(imported.photos[0].tags, ["gallery-event", titleTag]);

    const galleryResponse = await request("/api/event-photos");
    assert.equal(galleryResponse.status, 200);
    const gallery = await galleryResponse.json();
    const album = gallery.events.find((event) => event.title === title);
    assert.ok(album);
    assert.equal(album.photo_count, 2);
    assert.equal(db.prepare(
      "SELECT json_extract(data_json, '$.cdn_imported') AS imported FROM content_items WHERE id=?",
    ).get(album.id).imported, 1);
    assert.equal(
      db.prepare("SELECT count(*) AS count FROM event_photo_assets WHERE event_id=?").get(album.id).count,
      2,
    );
  } finally {
    const album = db.prepare(`
      SELECT id FROM content_items
      WHERE type='event' AND json_extract(data_json, '$.event_tag')=?
    `).get(titleTag);
    if (album) {
      db.prepare("DELETE FROM event_photo_assets WHERE event_id=?").run(album.id);
      db.prepare("DELETE FROM content_items WHERE id=?").run(album.id);
    }
    cloudinary.search.expression = previous.expression;
    if (previous.apiKey === undefined) delete process.env.CLOUDINARY_API_KEY;
    else process.env.CLOUDINARY_API_KEY = previous.apiKey;
    if (previous.apiSecret === undefined) delete process.env.CLOUDINARY_API_SECRET;
    else process.env.CLOUDINARY_API_SECRET = previous.apiSecret;
  }
});

test("photo publication and deletion use the configured tag list", async () => {
  const baselineSettings = {
    photos: ["gallery-photos"],
    event_photos: ["gallery-event", "gallery-photos"],
    videos: ["gallery-videos"],
  };
  const customTags = ["portal-main", "staff-gallery"];
  const configured = await request("/api/admin/settings/media-tags", {
    method: "PUT",
    asAdmin: true,
    body: { tags: { ...baselineSettings, photos: customTags } },
  });
  assert.equal(configured.status, 200);

  const previous = {
    cloudName: process.env.CLOUDINARY_CLOUD_NAME,
    apiKey: process.env.CLOUDINARY_API_KEY,
    apiSecret: process.env.CLOUDINARY_API_SECRET,
  };
  const originalMethods = {
    upload: cloudinary.uploader.upload_stream,
    add: cloudinary.uploader.add_tag,
    remove: cloudinary.uploader.remove_tag,
  };
  const additions = [];
  const removals = [];
  let uploadTags;
  process.env.CLOUDINARY_CLOUD_NAME = "example-cloud";
  process.env.CLOUDINARY_API_KEY = "test-key";
  process.env.CLOUDINARY_API_SECRET = "test-secret";
  cloudinary.uploader.upload_stream = (options, callback) => {
    uploadTags = options.tags;
    return new Writable({
      write(_chunk, _encoding, done) { done(); },
      final(done) {
        done();
        callback(null, {
          secure_url: "https://res.cloudinary.com/example-cloud/image/upload/mla-media/photos/configured.jpg",
          public_id: "mla-media/photos/configured",
          width: 800,
          height: 600,
        });
      },
    });
  };
  cloudinary.uploader.add_tag = async (tag, publicIds) => { additions.push({ tag, publicIds }); };
  cloudinary.uploader.remove_tag = async (tag, publicIds) => { removals.push({ tag, publicIds }); };

  try {
    const body = new FormData();
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l24AAAAASUVORK5CYII=", "base64");
    body.append("image", new Blob([png], { type: "image/png" }), "configured.png");
    const upload = await request("/api/uploads/images", { method: "POST", body });
    assert.equal(upload.status, 201);
    assert.deepEqual(uploadTags, ["media-portal-draft"]);
    assert.equal(additions[0].tag, customTags.join(","));
    assert.deepEqual(
      JSON.parse(db.prepare("SELECT tags_json FROM photo_uploads WHERE public_id=?").get("mla-media/photos/configured").tags_json),
      customTags,
    );

    const contributorUnpublish = await request("/api/photos/publication", {
      method: "POST",
      body: { public_id: "mla-media/photos/configured", published: false },
    });
    assert.equal(contributorUnpublish.status, 403);
    const contributorDelete = await request("/api/photos", {
      method: "DELETE",
      body: { public_id: "mla-media/photos/configured" },
    });
    assert.equal(contributorDelete.status, 403);

    const unpublish = await request("/api/photos/publication", {
      method: "POST",
      asEditor: true,
      body: { public_id: "mla-media/photos/configured", published: false },
    });
    assert.equal(unpublish.status, 200);
    assert.equal(removals.at(-1).tag, customTags.join(","));

    const republish = await request("/api/photos/publication", {
      method: "POST",
      asEditor: true,
      body: { public_id: "mla-media/photos/configured", published: true },
    });
    assert.equal(republish.status, 200);
    const remove = await request("/api/photos", {
      method: "DELETE",
      asEditor: true,
      body: { public_id: "mla-media/photos/configured" },
    });
    assert.equal(remove.status, 200);
    assert.equal(removals.at(-1).tag, customTags.join(","));
    assert.equal(additions.at(-1).tag, "media-portal-draft");
    assert.equal(db.prepare("SELECT 1 FROM photo_uploads WHERE public_id=?").get("mla-media/photos/configured"), undefined);
  } finally {
    try {
      db.prepare("DELETE FROM photo_uploads WHERE public_id=?").run("mla-media/photos/configured");
      const restored = await request("/api/admin/settings/media-tags", {
        method: "PUT",
        asAdmin: true,
        body: { tags: baselineSettings },
      });
      assert.equal(restored.status, 200);
    } finally {
      cloudinary.uploader.upload_stream = originalMethods.upload;
      cloudinary.uploader.add_tag = originalMethods.add;
      cloudinary.uploader.remove_tag = originalMethods.remove;
      if (previous.cloudName === undefined) delete process.env.CLOUDINARY_CLOUD_NAME;
      else process.env.CLOUDINARY_CLOUD_NAME = previous.cloudName;
      if (previous.apiKey === undefined) delete process.env.CLOUDINARY_API_KEY;
      else process.env.CLOUDINARY_API_KEY = previous.apiKey;
      if (previous.apiSecret === undefined) delete process.env.CLOUDINARY_API_SECRET;
      else process.env.CLOUDINARY_API_SECRET = previous.apiSecret;
    }
  }
});

test("only admins can configure validated section tags", async () => {
  const defaults = {
    photos: ["gallery-photos"],
    event_photos: ["gallery-event", "gallery-photos"],
    videos: ["gallery-videos"],
  };
  const contributorRead = await request("/api/admin/settings");
  assert.equal(contributorRead.status, 403);
  const editorWrite = await request("/api/admin/settings/media-tags", {
    method: "PUT",
    asEditor: true,
    body: { tags: defaults },
  });
  assert.equal(editorWrite.status, 403);

  const initial = await request("/api/admin/settings", { asAdmin: true });
  assert.equal(initial.status, 200);
  assert.deepEqual((await initial.json()).settings, defaults);

  const invalid = await request("/api/admin/settings/media-tags", {
    method: "PUT",
    asAdmin: true,
    body: { tags: { ...defaults, photos: ["not a valid tag"] } },
  });
  assert.equal(invalid.status, 400);

  const duplicate = await request("/api/admin/settings/media-tags", {
    method: "PUT",
    asAdmin: true,
    body: { tags: { ...defaults, photos: ["Same", "same"] } },
  });
  assert.equal(duplicate.status, 400);

  const configuredTags = { ...defaults, videos: ["media-videos", "gallery-videos"] };
  const configured = await request("/api/admin/settings/media-tags", {
    method: "PUT",
    asAdmin: true,
    body: { tags: configuredTags },
  });
  assert.equal(configured.status, 200);
  const reloadedSettings = await request("/api/admin/settings", { asAdmin: true });
  assert.deepEqual((await reloadedSettings.json()).settings, configuredTags);
  let createdVideoId;
  try {
    const created = await request("/api/content", {
      method: "POST",
      asEditor: true,
      body: {
        type: "video", title: "Configured tag video",
        data: { source_url: "https://youtu.be/abcdefghijk" },
      },
    });
    assert.equal(created.status, 201);
    const { item } = await created.json();
    createdVideoId = item.id;
    assert.deepEqual(item.data.tags, configuredTags.videos);
    const publicResponse = await request("/api/v1/videos");
    const publicResult = await publicResponse.json();
    assert.deepEqual(publicResult.data.find((video) => video.id === item.id).tags, configuredTags.videos);
  } finally {
    if (createdVideoId) db.prepare("DELETE FROM content_items WHERE id=?").run(createdVideoId);
    const restored = await request("/api/admin/settings/media-tags", {
      method: "PUT",
      asAdmin: true,
      body: { tags: defaults },
    });
    assert.equal(restored.status, 200);
  }
});

test("public event API groups only published event photos", async () => {
  const eventId = randomUUID();
  const privateEventId = randomUUID();
  const insertEvent = db.prepare(`
    INSERT INTO content_items(id,type,status,title,slug,data_json,created_by,updated_by,created_at,updated_at,published_at)
    VALUES (?,'event',?,?,?,?,?,?,?,?,?)
  `);
  insertEvent.run(
    eventId, "published", "Community health camp", "event-community-health-camp",
    JSON.stringify({ event_tag: "community-health-camp" }), editorId, editorId, now, now, now,
  );
  insertEvent.run(
    privateEventId, "draft", "Private camp", "event-private-camp",
    JSON.stringify({ event_tag: "private-camp" }), editorId, editorId, now, now, null,
  );
  const insertPhoto = db.prepare(`
    INSERT INTO event_photo_assets(public_id,event_id,image_url,width,height,uploaded_by,created_at,tags_json,published_at)
    VALUES (?,?,?,?,?,?,?,?,?)
  `);
  insertPhoto.run(
    "mla-media/event-photos/camp-1", eventId,
    "https://res.cloudinary.com/example-cloud/image/upload/mla-media/event-photos/camp-1.jpg",
    1200, 800, editorId, now, JSON.stringify(["gallery-event", "community-health-camp"]), now,
  );
  insertPhoto.run(
    "mla-media/event-photos/camp-unpublished", eventId,
    "https://res.cloudinary.com/example-cloud/image/upload/mla-media/event-photos/camp-unpublished.jpg",
    1200, 800, editorId, now, JSON.stringify(["gallery-event", "community-health-camp"]), null,
  );
  insertPhoto.run(
    "mla-media/event-photos/private-1", privateEventId,
    "https://res.cloudinary.com/example-cloud/image/upload/mla-media/event-photos/private-1.jpg",
    1200, 800, editorId, now, JSON.stringify(["gallery-event", "private-camp"]), now,
  );

  const response = await request("/api/v1/events", { authenticated: false });
  assert.equal(response.status, 200);
  const { data } = await response.json();
  assert.equal(data.length, 1);
  assert.equal(data[0].id, eventId);
  assert.equal(data[0].title, "Community health camp");
  assert.equal(data[0].event_tag, "community-health-camp");
  assert.equal(data[0].photos.length, 1);
  assert.deepEqual(data[0].photos[0].tags, ["gallery-event", "community-health-camp"]);
  assert.equal("uploaded_by" in data[0].photos[0], false);

  const attemptedEdit = await request(`/api/content/${eventId}`, {
    method: "PATCH",
    asEditor: true,
    body: {
      type: "event", title: "Renamed event", slug: "renamed-event",
      data: { event_tag: "renamed-event" }, status: "published",
    },
  });
  assert.equal(attemptedEdit.status, 400);
  assert.match((await attemptedEdit.json()).error, /Event Photos/i);

  const privateGallery = await request("/api/event-photos");
  const { events } = await privateGallery.json();
  assert.equal(events.length, 1);
  assert.equal(events[0].photo_count, 2);
});

test("event photos can be unpublished, republished, and deleted", async () => {
  const eventId = randomUUID();
  const publicId = "mla-media/event-photos/event-controls";
  const title = "Event photo controls";
  const tags = ["gallery-event", "gallery-photos", "ename-event-photo-controls"];
  db.prepare(`
    INSERT INTO content_items(
      id,type,status,title,slug,data_json,created_by,updated_by,created_at,updated_at,published_at
    ) VALUES (?,'event','published',?,'event-photo-controls',?,?,?,?,?,?)
  `).run(
    eventId, title, JSON.stringify({ event_tag: tags.at(-1) }), editorId, editorId, now, now, now,
  );
  db.prepare(`
    INSERT INTO event_photo_assets(
      public_id,event_id,image_url,width,height,uploaded_by,created_at,tags_json,published_at
    ) VALUES (?,?,?,?,?,?,?,?,?)
  `).run(
    publicId, eventId, `https://res.cloudinary.com/example-cloud/image/upload/${publicId}.jpg`,
    1200, 800, editorId, now, JSON.stringify(tags), now,
  );
  const previous = {
    cloudName: process.env.CLOUDINARY_CLOUD_NAME,
    apiKey: process.env.CLOUDINARY_API_KEY,
    apiSecret: process.env.CLOUDINARY_API_SECRET,
    add: cloudinary.uploader.add_tag,
    remove: cloudinary.uploader.remove_tag,
  };
  const additions = [];
  const removals = [];
  process.env.CLOUDINARY_CLOUD_NAME = "example-cloud";
  process.env.CLOUDINARY_API_KEY = "test-key";
  process.env.CLOUDINARY_API_SECRET = "test-secret";
  cloudinary.uploader.add_tag = async (tag, ids) => { additions.push({ tag, ids }); };
  cloudinary.uploader.remove_tag = async (tag, ids) => { removals.push({ tag, ids }); };

  try {
    const contributorUnpublish = await request("/api/event-photos/photos/publication", {
      method: "POST",
      body: { event_id: eventId, public_id: publicId, published: false },
    });
    assert.equal(contributorUnpublish.status, 403);
    const contributorDelete = await request("/api/event-photos/photos", {
      method: "DELETE",
      body: { event_id: eventId, public_id: publicId },
    });
    assert.equal(contributorDelete.status, 403);

    const unpublish = await request("/api/event-photos/photos/publication", {
      method: "POST",
      asEditor: true,
      body: { event_id: eventId, public_id: publicId, published: false },
    });
    assert.equal(unpublish.status, 200);
    assert.equal(removals[0].tag, tags.join(","));
    assert.equal(additions[0].tag, "media-portal-draft");
    assert.equal(
      db.prepare("SELECT published_at FROM event_photo_assets WHERE public_id=?").get(publicId).published_at,
      null,
    );

    delete process.env.CLOUDINARY_API_KEY;
    delete process.env.CLOUDINARY_API_SECRET;
    const publicResponse = await request("/api/v1/events", { authenticated: false });
    assert.equal(publicResponse.status, 200);
    assert.equal((await publicResponse.json()).data.some((event) => event.id === eventId), false);
    const galleryResponse = await request("/api/event-photos");
    const gallery = await galleryResponse.json();
    const album = gallery.events.find((event) => event.id === eventId);
    assert.equal(galleryResponse.status, 200);
    assert.ok(album);
    assert.equal(album.photos[0].published_at, null);
    process.env.CLOUDINARY_API_KEY = "test-key";
    process.env.CLOUDINARY_API_SECRET = "test-secret";

    const republish = await request("/api/event-photos/photos/publication", {
      method: "POST",
      asEditor: true,
      body: { event_id: eventId, public_id: publicId, published: true },
    });
    assert.equal(republish.status, 200);
    assert.equal(additions[1].tag, tags.join(","));
    assert.equal(removals[1].tag, "media-portal-draft");

    const remove = await request("/api/event-photos/photos", {
      method: "DELETE",
      asEditor: true,
      body: { event_id: eventId, public_id: publicId },
    });
    assert.equal(remove.status, 200);
    assert.equal(removals[2].tag, tags.join(","));
    assert.equal(additions[2].tag, "media-portal-draft");
    assert.equal(db.prepare("SELECT 1 FROM event_photo_assets WHERE public_id=?").get(publicId), undefined);
    assert.equal(db.prepare("SELECT 1 FROM content_items WHERE id=?").get(eventId), undefined);
  } finally {
    db.prepare("DELETE FROM event_photo_assets WHERE event_id=?").run(eventId);
    db.prepare("DELETE FROM content_items WHERE id=?").run(eventId);
    cloudinary.uploader.add_tag = previous.add;
    cloudinary.uploader.remove_tag = previous.remove;
    if (previous.cloudName === undefined) delete process.env.CLOUDINARY_CLOUD_NAME;
    else process.env.CLOUDINARY_CLOUD_NAME = previous.cloudName;
    if (previous.apiKey === undefined) delete process.env.CLOUDINARY_API_KEY;
    else process.env.CLOUDINARY_API_KEY = previous.apiKey;
    if (previous.apiSecret === undefined) delete process.env.CLOUDINARY_API_SECRET;
    else process.env.CLOUDINARY_API_SECRET = previous.apiSecret;
  }
});

test.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
