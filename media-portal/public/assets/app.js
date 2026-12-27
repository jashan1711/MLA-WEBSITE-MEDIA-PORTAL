const typeNames = { photo: "Photos", event: "Event Photos", video: "Videos" };
const singularNames = { photo: "photo", event: "event photo set", video: "video" };
const allowedTypes = Object.keys(typeNames);
const byId = (id) => document.getElementById(id);
const rememberedViewKey = "mla-media-portal.view";
const rememberedTypeKey = "mla-media-portal.type";
const state = {
  user: null,
  view: "dashboard",
  type: "photo",
  page: 1,
  item: null,
  uploads: [],
  uploadBusy: false,
  tagSettings: null,
  tagSettingsSaving: false,
  passwordResetUserId: null,
};

async function api(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body && !(options.body instanceof FormData)) headers.set("Content-Type", "application/json");
  const response = await fetch(url, { ...options, headers, credentials: "same-origin" });
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error("The server returned an unreadable response.");
  }
  if (!response.ok) throw new Error(result.error || "The request could not be completed.");
  return result;
}

function element(tag, className = "", content = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined && content !== null) node.textContent = String(content);
  return node;
}

function addField(parent, labelText, name, type, value = "", options = {}) {
  const label = element("label", options.className || "");
  label.append(document.createTextNode(labelText));
  let input;
  if (type === "textarea") {
    input = document.createElement("textarea");
    input.rows = options.rows || 3;
    input.value = value ?? "";
  } else if (type === "select") {
    input = document.createElement("select");
    for (const [optionValue, optionLabel] of options.options || []) {
      const option = element("option", "", optionLabel);
      option.value = optionValue;
      input.append(option);
    }
    input.value = value ?? "";
  } else if (type === "checkbox") {
    input = document.createElement("input");
    input.type = "checkbox";
    input.checked = Boolean(value);
  } else {
    input = document.createElement("input");
    input.type = type;
    input.value = value ?? "";
  }
  input.name = name;
  if (options.required) input.required = true;
  if (options.maxLength) input.maxLength = options.maxLength;
  if (options.placeholder) input.placeholder = options.placeholder;
  if (options.accept) input.accept = options.accept;
  if (options.multiple) input.multiple = true;
  if (options.minLength) input.minLength = options.minLength;
  if (options.pattern) input.pattern = options.pattern;
  if (type === "checkbox") {
    label.classList.add("check-label");
    label.append(input);
  } else {
    label.append(input);
  }
  parent.append(label);
  return input;
}

function showView(view) {
  state.view = view;
  if (view !== "editor") {
    sessionStorage.setItem(rememberedViewKey, view);
    sessionStorage.setItem(rememberedTypeKey, state.type);
  }
  for (const section of document.querySelectorAll("#dashboard-view,#photos-view,#event-photos-view,#content-view,#editor-view,#team-view,#settings-view")) {
    section.hidden = section.id !== `${view}-view`;
  }
  document.querySelectorAll(".nav-link").forEach((link) => {
    link.classList.toggle("active", link.dataset.view === view
      || (["content", "photos"].includes(view) && link.dataset.type === state.type)
      || (view === "event-photos" && link.dataset.type === "event"));
  });
  byId("global-error").hidden = true;
}

function setGlobalError(message) {
  const banner = byId("global-error");
  banner.textContent = message;
  banner.hidden = false;
  banner.scrollIntoView({ block: "nearest" });
}

function setFormError(message) {
  const box = byId("form-error");
  box.textContent = message;
  box.hidden = !message;
}

function setStatusLabel(status) {
  return String(status || "").replaceAll("_", " ");
}

function statusBadge(status) {
  return element("span", `status status-${status}`, setStatusLabel(status));
}

function formatDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

function localDateTimeToIso(value, zone) {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!match) return null;
  const expected = match.slice(1).map(Number);
  const wallTime = Date.UTC(expected[0], expected[1] - 1, expected[2], expected[3], expected[4]);
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    });
  } catch {
    return null;
  }
  const partsAt = (time) => Object.fromEntries(formatter.formatToParts(new Date(time))
    .filter((part) => part.type !== "literal").map((part) => [part.type, Number(part.value)]));
  const offsetAt = (time) => {
    const parts = partsAt(time);
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute)
      - Math.floor(time / 60000) * 60000;
  };
  let timestamp = wallTime - offsetAt(wallTime);
  timestamp = wallTime - offsetAt(timestamp);
  const actual = partsAt(timestamp);
  if ([actual.year, actual.month, actual.day, actual.hour, actual.minute].some((part, index) => part !== expected[index])) return null;
  return new Date(timestamp).toISOString();
}

function isoToLocal(value, zone) {
  if (!value) return "";
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
      timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(new Date(value)).filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
  } catch {
    return "";
  }
}

function slugify(value) {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 180);
}

function safeVideoEmbed(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return null;
    if (url.hostname === "youtu.be") {
      const id = url.pathname.split("/").filter(Boolean)[0];
      return id && /^[\w-]{11}$/.test(id) ? `https://www.youtube-nocookie.com/embed/${id}` : null;
    }
    if (["youtube.com", "www.youtube.com"].includes(url.hostname)) {
      const id = url.pathname === "/watch" ? url.searchParams.get("v")
        : url.pathname.match(/^\/(?:embed|shorts)\/([\w-]{11})$/)?.[1];
      return id && /^[\w-]{11}$/.test(id) ? `https://www.youtube-nocookie.com/embed/${id}` : null;
    }
    if (["vimeo.com", "www.vimeo.com"].includes(url.hostname)) {
      const id = url.pathname.match(/^\/(?:video\/)?(\d+)\/?$/)?.[1];
      return id ? `https://player.vimeo.com/video/${id}` : null;
    }
    return null;
  } catch {
    return null;
  }
}

async function boot() {
  try {
    const result = await api("/api/me");
    state.user = result.user;
    byId("user-name").textContent = state.user.display_name || state.user.email;
    byId("user-role").textContent = state.user.role;
    byId("avatar").textContent = (state.user.display_name || state.user.email).slice(0, 1).toUpperCase();
    byId("admin-nav").hidden = state.user.role !== "admin";
    document.querySelector('[data-new-type="video"]').hidden = state.user.role === "contributor";
    bindEvents();
    const rememberedView = sessionStorage.getItem(rememberedViewKey);
    const rememberedType = sessionStorage.getItem(rememberedTypeKey);
    if (rememberedView === "photos") await openPhotos();
    else if (rememberedView === "event-photos") await openEventPhotos();
    else if (rememberedView === "content" && allowedTypes.includes(rememberedType)) {
      await openList(rememberedType);
    } else if (rememberedView === "team" && state.user.role === "admin") {
      await openTeam();
    } else if (rememberedView === "settings" && state.user.role === "admin") {
      await openSettings();
    } else {
      await loadDashboard();
    }
  } catch {
    window.location.replace("/login");
  }
}

async function loadDashboard() {
  showView("dashboard");
  try {
    const result = await api("/api/dashboard");
    byId("count-draft").textContent = result.counts.drafts;
    byId("count-review").textContent = result.counts.in_review;
    byId("count-published").textContent = result.counts.published;
    byId("count-event-albums").textContent = result.counts.event_albums;
    renderRecent(result.recent);
    renderAudit(result.activity);
  } catch (error) {
    setGlobalError(error.message);
  }
}

function renderRecent(items) {
  const list = byId("recent-list");
  list.replaceChildren();
  if (!items.length) {
    list.append(element("li", "empty-note", "Nothing here yet. Create your first item to get started."));
    return;
  }
  for (const item of items) {
    const row = element("li");
    const details = element("div");
    const title = element("button", "", item.title);
    title.type = "button";
    title.addEventListener("click", () => previewItem(item));
    details.append(title, element("small", "", `${typeNames[item.type]} · ${formatDate(item.updated_at)}`));
    row.append(details, statusBadge(item.status));
    list.append(row);
  }
}

function renderAudit(entries) {
  const list = byId("audit-list");
  list.replaceChildren();
  if (!entries.length) {
    list.append(element("li", "empty-note", "No recorded activity yet."));
    return;
  }
  for (const entry of entries) {
    const row = element("li");
    const copy = element("div");
    const actor = entry.display_name || entry.email || "Team member";
    const action = entry.action.replaceAll("_", " ");
    const target = entry.content_title ? ` · ${entry.content_title}` : "";
    copy.append(element("strong", "", `${actor} ${action}${target}`), element("small", "", formatDate(entry.created_at)));
    row.append(element("span", "audit-dot"), copy);
    list.append(row);
  }
}

async function openList(type, preset = {}) {
  if (!allowedTypes.includes(type)) return;
  if (type === "photo") return openPhotos();
  if (type === "event") return openEventPhotos();
  state.type = type;
  state.page = 1;
  showView("content");
  byId("list-title").textContent = typeNames[type];
  byId("new-item").textContent = `＋ New ${singularNames[type]}`;
  byId("new-item").hidden = type === "video" && state.user.role === "contributor";
  byId("from-filter").hidden = type !== "event";
  byId("to-filter").hidden = type !== "event";
  byId("filters").reset();
  for (const [key, value] of Object.entries(preset)) {
    const control = byId("filters").elements.namedItem(key);
    if (control) control.value = value;
  }
  await loadList();
}

async function openEventPhotos() {
  state.type = "event";
  showView("event-photos");
  byId("event-photo-upload-error").hidden = true;
  await loadEventPhotoAlbums();
}

async function openPhotos() {
  state.type = "photo";
  showView("photos");
  byId("photo-upload-error").hidden = true;
  await loadPhotoGallery();
}

async function loadEventPhotoAlbums() {
  const status = byId("event-photo-gallery-status");
  const container = byId("event-photo-albums");
  status.classList.remove("form-error");
  status.textContent = "Loading event galleries…";
  container.replaceChildren();
  try {
    const result = await api("/api/event-photos");
    const events = result.events || [];
    status.textContent = `${events.length} ${events.length === 1 ? "event photo set" : "event photo sets"}`;
    if (!events.length) {
      status.textContent = "No event photo sets yet.";
      return;
    }
    for (const event of events) renderEventPhotoAlbum(event);
  } catch (error) {
    status.textContent = error.message;
    status.classList.add("form-error");
  }
}

function renderEventPhotoAlbum(event) {
  const card = document.createElement("details");
  card.className = "event-album-card";
  card.open = true;
  card.dataset.photoCount = String(event.photo_count);
  const heading = document.createElement("summary");
  heading.className = "event-album-heading";
  heading.append(
    element("strong", "", event.title),
    element("small", "", `${event.photo_count} ${event.photo_count === 1 ? "photo" : "photos"}`),
  );
  card.append(heading);
  const albumActions = element("div", "event-album-actions");
  if (["admin", "editor"].includes(state.user.role)) {
    const removeAlbum = element("button", "text-button danger-text", "Delete set");
    removeAlbum.type = "button";
    removeAlbum.dataset.deleteEventAlbum = event.id;
    removeAlbum.setAttribute("aria-label", `Delete ${event.title} event photo set`);
    albumActions.append(removeAlbum);
  }
  if (albumActions.childElementCount) card.append(albumActions);
  const images = element("div", "event-album-images");
  for (const [index, photo] of event.photos.entries()) {
    const photoCard = element("div", "event-album-photo");
    photoCard.hidden = index >= 2;
    const image = document.createElement("img");
    image.src = photo.image_url;
    image.alt = `${event.title} event photo`;
    image.loading = "lazy";
    photoCard.append(image);
    const photoActions = element("div", "event-photo-actions");
    const published = Boolean(photo.published_at);
    photoActions.append(element(
      "span",
      `status status-${published ? "published" : "draft"}`,
      published ? "Published" : "Unpublished",
    ));
    if (["admin", "editor"].includes(state.user.role)) {
      const buttons = element("div", "event-photo-buttons");
      const publication = element("button", "event-photo-publish", published ? "Unpublish" : "Publish");
      publication.type = "button";
      publication.dataset.eventPhotoId = photo.public_id;
      publication.dataset.eventId = event.id;
      publication.dataset.published = String(!published);
      publication.setAttribute("aria-label", `${published ? "Unpublish" : "Publish"} photo from ${event.title}`);
      buttons.append(publication);
      const removePhoto = element("button", "event-photo-delete", "🗑");
      removePhoto.type = "button";
      removePhoto.dataset.deleteEventPhoto = photo.public_id;
      removePhoto.dataset.eventId = event.id;
      removePhoto.setAttribute("aria-label", `Delete photo from ${event.title}`);
      removePhoto.title = "Delete photo";
      buttons.append(removePhoto);
      photoActions.append(buttons);
    }
    photoCard.append(photoActions);
    images.append(photoCard);
  }
  card.append(images);
  if (event.photos.length > 2) {
    const showMore = element("button", "text-button event-album-more", `Show ${event.photos.length - 2} more photos`);
    showMore.type = "button";
    showMore.dataset.toggleEventPhotos = "";
    showMore.setAttribute("aria-expanded", "false");
    card.append(showMore);
  }
  byId("event-photo-albums").append(card);
}

async function openSettings() {
  showView("settings");
  byId("settings-error").hidden = true;
  byId("settings-status").textContent = "Loading settings…";
  try {
    const result = await api("/api/admin/settings");
    state.tagSettings = result.settings;
    renderTagSettings();
    byId("settings-status").textContent = "Tag changes save immediately and apply to new media. Existing assets keep their assigned tags.";
  } catch (error) {
    byId("settings-status").textContent = "";
    byId("settings-error").textContent = error.message;
    byId("settings-error").hidden = false;
  }
}

function renderTagSettings() {
  const sections = [
    { key: "photos", title: "Photos", help: "Tags applied to photos uploaded to the main gallery." },
    { key: "event_photos", title: "Event Photos", help: "These tags are applied along with an automatic tag derived from the event title." },
    { key: "videos", title: "Videos", help: "Tags applied to Cloudinary-hosted videos when published; external links use these tags in the public API." },
  ];
  const root = byId("media-tag-settings");
  root.replaceChildren();
  for (const section of sections) {
    const panel = element("section", "panel media-tag-panel");
    panel.append(
      element("h2", "", section.title),
      element("p", "muted", section.help),
    );
    const tagList = element("ul", "media-tag-list");
    for (const tag of state.tagSettings[section.key]) {
      const chip = element("li", "media-tag-chip");
      chip.append(element("span", "", tag));
      const remove = element("button", "tag-remove", "Remove");
      remove.type = "button";
      remove.setAttribute("aria-label", `Remove ${tag} from ${section.title}`);
      remove.addEventListener("click", () => removeMediaTag(section.key, tag, section.title));
      chip.append(remove);
      tagList.append(chip);
    }
    panel.append(tagList);
    const addRow = element("div", "tag-add-row");
    const label = element("label", "", "Add a tag");
    const input = document.createElement("input");
    input.id = `media-tag-${section.key}`;
    input.type = "text";
    input.maxLength = 64;
    input.placeholder = "e.g. community-gallery";
    input.autocomplete = "off";
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      addMediaTag(section.key, section.title);
    });
    label.append(input);
    const add = element("button", "button secondary", "Add tag");
    add.type = "button";
    add.addEventListener("click", () => addMediaTag(section.key, section.title));
    addRow.append(label, add);
    panel.append(addRow);
    root.append(panel);
  }
}

function addMediaTag(section, label) {
  const input = byId(`media-tag-${section}`);
  const tag = input.value.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(tag)) {
    byId("settings-error").textContent = "Tags must start with a letter or number and contain only letters, numbers, hyphens, or underscores.";
    byId("settings-error").hidden = false;
    input.focus();
    return;
  }
  const tags = state.tagSettings[section];
  if (tags.some((current) => current.toLowerCase() === tag.toLowerCase())) {
    byId("settings-error").textContent = `${label} already has the “${tag}” tag.`;
    byId("settings-error").hidden = false;
    input.focus();
    return;
  }
  if (tags.length >= 20) {
    byId("settings-error").textContent = "Each section can have up to 20 tags.";
    byId("settings-error").hidden = false;
    return;
  }
  state.tagSettings[section].push(tag);
  byId("settings-error").hidden = true;
  renderTagSettings();
  byId(`media-tag-${section}`).focus();
  void saveTagSettings();
}

function removeMediaTag(section, tag, label) {
  const tags = state.tagSettings[section];
  if (tags.length <= 1) {
    byId("settings-error").textContent = `Keep at least one tag for ${label}.`;
    byId("settings-error").hidden = false;
    return;
  }
  state.tagSettings[section] = tags.filter((current) => current !== tag);
  byId("settings-error").hidden = true;
  renderTagSettings();
  byId(`media-tag-${section}`).focus();
  void saveTagSettings();
}

async function saveTagSettings(event) {
  event?.preventDefault();
  if (!state.tagSettings || state.tagSettingsSaving) return;
  const button = byId("save-settings");
  state.tagSettingsSaving = true;
  byId("settings-form").querySelectorAll("button, input").forEach((control) => { control.disabled = true; });
  button.disabled = true;
  byId("settings-error").hidden = true;
  byId("settings-status").textContent = "Saving…";
  try {
    const result = await api("/api/admin/settings/media-tags", {
      method: "PUT",
      body: JSON.stringify({ tags: state.tagSettings }),
    });
    state.tagSettings = result.settings;
    byId("settings-status").textContent = "Tag settings saved. Existing assets keep their assigned tags.";
  } catch (error) {
    byId("settings-status").textContent = "";
    byId("settings-error").textContent = error.message;
    byId("settings-error").hidden = false;
  } finally {
    state.tagSettingsSaving = false;
    byId("settings-form").querySelectorAll("button, input").forEach((control) => { control.disabled = false; });
  }
}

async function loadPhotoGallery() {
  const status = byId("photo-gallery-status");
  status.classList.remove("form-error");
  status.textContent = "Loading photos…";
  byId("photo-grid").replaceChildren();
  try {
    const result = await api("/api/photos");
    const photos = result.photos || [];
    status.textContent = `${photos.length} ${photos.length === 1 ? "photo" : "photos"}`;
    if (!photos.length) {
      status.textContent = "No photos uploaded yet.";
      return;
    }
    for (const photo of photos) renderPhotoCard(photo);
  } catch (error) {
    status.textContent = error.message;
    status.classList.add("form-error");
  }
}

function renderPhotoCard(photo) {
  const card = element("article", "photo-card");
  const image = document.createElement("img");
  image.src = photo.image_url;
  image.alt = "Uploaded gallery photo";
  image.loading = "lazy";
  card.append(image);
  const copy = element("div", "photo-card-copy");
  copy.append(
    element("small", "", formatDate(photo.created_at)),
    element("div", "photo-card-actions"),
  );
  const actions = copy.lastElementChild;
  const published = Boolean(photo.published_at);
  actions.append(element(`span`, `status status-${published ? "published" : "draft"}`, published ? "Published" : "Unpublished"));
  if (["admin", "editor"].includes(state.user.role)) {
    const button = element("button", "text-button", published ? "Unpublish" : "Publish");
    button.type = "button";
    button.dataset.photoId = photo.public_id;
    button.dataset.published = String(!published);
    actions.append(button);
    const remove = element("button", "text-button danger-text", "Delete");
    remove.type = "button";
    remove.dataset.deletePhoto = photo.public_id;
    remove.setAttribute("aria-label", "Delete this photo from the portal");
    actions.append(remove);
  }
  card.append(copy);
  byId("photo-grid").append(card);
}

async function setPhotoPublication(publicId, published) {
  const action = published ? "publish" : "unpublish";
  if (!window.confirm(`${action[0].toUpperCase()}${action.slice(1)} this photo ${published ? "to" : "from"} the public gallery?`)) return;
  try {
    await api("/api/photos/publication", {
      method: "POST",
      body: JSON.stringify({ public_id: publicId, published }),
    });
    await Promise.all([loadPhotoGallery(), loadDashboard()]);
  } catch (error) {
    byId("photo-upload-error").textContent = error.message;
    byId("photo-upload-error").hidden = false;
  }
}

async function deletePhoto(publicId) {
  if (!window.confirm("Delete this photo from the portal and public gallery? Its original file will remain in Cloudinary.")) return;
  try {
    await api("/api/photos", { method: "DELETE", body: JSON.stringify({ public_id: publicId }) });
    await Promise.all([loadPhotoGallery(), loadDashboard()]);
  } catch (error) {
    setGlobalError(error.message);
  }
}

async function deleteEventPhoto(eventId, publicId) {
  if (!window.confirm("Delete this photo from its event set and public gallery? Its original file will remain in Cloudinary.")) return;
  try {
    await api("/api/event-photos/photos", {
      method: "DELETE",
      body: JSON.stringify({ event_id: eventId, public_id: publicId }),
    });
    await Promise.all([loadEventPhotoAlbums(), loadDashboard()]);
  } catch (error) {
    setGlobalError(error.message);
  }
}

async function setEventPhotoPublication(eventId, publicId, published) {
  const action = published ? "publish" : "unpublish";
  if (!window.confirm(`${action[0].toUpperCase()}${action.slice(1)} this photo ${published ? "to" : "from"} the public event gallery?`)) return;
  try {
    await api("/api/event-photos/photos/publication", {
      method: "POST",
      body: JSON.stringify({ event_id: eventId, public_id: publicId, published }),
    });
    await Promise.all([loadEventPhotoAlbums(), loadDashboard()]);
  } catch (error) {
    setGlobalError(error.message);
  }
}

async function deleteEventAlbum(eventId, title, photoCount) {
  if (!window.confirm(`Delete “${title}” and remove its ${photoCount} ${photoCount === 1 ? "photo" : "photos"} from the portal? The original files will remain in Cloudinary.`)) return;
  try {
    await api(`/api/event-photos/${encodeURIComponent(eventId)}`, { method: "DELETE" });
    await Promise.all([loadEventPhotoAlbums(), loadDashboard()]);
  } catch (error) {
    setGlobalError(error.message);
  }
}

async function loadList() {
  const form = byId("filters");
  const params = new URLSearchParams({ type: state.type, page: String(state.page), per_page: "20" });
  for (const key of ["search", "status", "category", "from", "to", "sort"]) {
    const value = String(new FormData(form).get(key) || "");
    if (value) params.set(key, value);
  }
  byId("list-status").textContent = "Loading content…";
  byId("table-body").replaceChildren();
  byId("table-head").replaceChildren();
  try {
    const result = await api(`/api/content?${params}`);
    const eventList = state.type === "event";
    const columns = ["Title", "Status", ...(eventList ? ["Event date"] : []), "Category", "Last edited", "Actions"];
    const row = document.createElement("tr");
    columns.forEach((column) => row.append(element("th", "", column)));
    byId("table-head").append(row);
    byId("page-label").textContent = `Page ${result.pagination.page} of ${Math.max(1, result.pagination.total_pages)}`;
    byId("previous-page").disabled = state.page <= 1;
    byId("next-page").disabled = state.page >= result.pagination.total_pages;
    byId("list-status").textContent = `${result.pagination.total} ${result.pagination.total === 1 ? "item" : "items"}`;
    if (!result.data.length) {
      const empty = element("div", "empty-state");
      empty.append(element("span", "empty-icon", "✳"), element("strong", "", `No ${typeNames[state.type].toLowerCase()} found`),
        element("p", "", "Change your filters, or create a new item."));
      const emptyRow = document.createElement("tr");
      const emptyCell = document.createElement("td");
      emptyCell.colSpan = columns.length;
      emptyCell.append(empty);
      emptyRow.append(emptyCell);
      byId("table-body").append(emptyRow);
      return;
    }
    for (const item of result.data) renderListRow(item, eventList);
  } catch (error) {
    byId("list-status").textContent = error.message;
    byId("list-status").classList.add("form-error");
  }
}

function renderListRow(item, eventList) {
  const row = document.createElement("tr");
  const titleCell = document.createElement("td");
  const title = element("button", "item-title text-button", item.title);
  title.type = "button";
  title.addEventListener("click", () => previewItem(item));
  titleCell.append(title, element("small", "", `/${item.slug}`));
  row.append(titleCell);
  const statusCell = document.createElement("td");
  statusCell.append(statusBadge(item.status));
  row.append(statusCell);
  if (eventList) {
    const start = item.data.starts_at;
    const dateCell = element("td", "", formatDate(start));
    if (start) dateCell.append(element("small", "", new Date(start) >= new Date() ? "Upcoming" : "Past"));
    row.append(dateCell);
  }
  row.append(
    element("td", "", item.data.category || "—"),
    Object.assign(document.createElement("td"), {
      textContent: formatDate(item.updated_at),
    }),
  );
  row.lastElementChild.append(element("small", "", item.updated_by_name || "Team member"));
  const actions = element("td", "row-actions");
  actions.append(actionButton("View", "view", item.id));
  if (state.user.role !== "contributor" || (item.created_by === state.user.id && item.status === "draft")) {
    actions.append(actionButton("Edit", "edit", item.id));
  }
  if (state.user.role === "contributor" && item.created_by === state.user.id && item.status === "draft") {
    actions.append(actionButton("Submit for review", "review", item.id));
  }
  if (state.user.role !== "contributor" || (item.created_by === state.user.id && item.status === "draft")) {
    actions.append(actionButton("Delete", "delete", item.id, "danger-text"));
  }
  if (["admin", "editor"].includes(state.user.role)) {
    if (!["published", "archived"].includes(item.status)) actions.append(actionButton("Publish", "publish", item.id));
    if (item.status === "published") actions.append(actionButton("Unpublish", "unpublish", item.id));
    if (item.status !== "archived") actions.append(actionButton("Archive", "archive", item.id, "danger-text"));
  }
  row.append(actions);
  byId("table-body").append(row);
}

function actionButton(label, action, id, extraClass = "") {
  const button = element("button", `text-button ${extraClass}`, label);
  button.type = "button";
  button.dataset.action = action;
  button.dataset.id = id;
  return button;
}

async function handleRowAction(action, id) {
  try {
    const { item } = await api(`/api/content/${encodeURIComponent(id)}`);
    if (action === "view") return previewItem(item);
    if (action === "edit") return openEditor(item.type, item);
    if (action === "delete") {
      if (!window.confirm(`Delete “${item.title}” from the portal? Cloudinary originals remain stored, and external video links are not deleted.`)) return;
      await api(`/api/content/${encodeURIComponent(id)}`, { method: "DELETE" });
      await Promise.all([loadList(), loadDashboard()]);
      return;
    }
    const status = { review: "in_review", publish: "published", unpublish: "draft", archive: "archived" }[action];
    if (!status) return;
    if (["publish", "unpublish", "archive"].includes(action)
      && !window.confirm(`${action[0].toUpperCase()}${action.slice(1)} “${item.title}”?`)) return;
    await api(`/api/content/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ ...item, expected_updated_at: item.updated_at, status }),
    });
    await Promise.all([loadList(), loadDashboard()]);
  } catch (error) {
    setGlobalError(error.message);
  }
}

function fieldValue(item, key, fallback = "") {
  const value = item?.data?.[key];
  return typeof value === "string" ? value : fallback;
}

function buildEditor(type, item = null) {
  state.type = type;
  state.item = item;
  state.uploads = [];
  state.uploadBusy = false;
  setFormError("");
  showView("editor");
  byId("editor-eyebrow").textContent = item ? `EDIT · ${type.toUpperCase()}` : "CREATE CONTENT";
  byId("editor-title").textContent = item ? item.title : `New ${singularNames[type]}`;
  const videoWillPublish = type === "video" && (!item || ["draft", "in_review"].includes(item.status));
  byId("form-status").textContent = videoWillPublish
    ? "Saving this video publishes it immediately."
    : item ? `Current status: ${setStatusLabel(item.status)}` : "New content saves as a private draft.";
  const fields = byId("editor-fields");
  fields.replaceChildren();
  const titleInput = addField(fields, "Title", "title", "text", item?.title || "", { className: "field-span", required: true, maxLength: 180 });
  if (type !== "video") {
    const slugInput = addField(fields, "Stable slug", "slug", "text", item?.slug || "", { className: "field-span", required: true, maxLength: 180, pattern: "[a-z0-9]+(?:-[a-z0-9]+)*" });
    const slugHelp = element("small", "field-span", "Lowercase letters, numbers, and hyphens.");
    fields.append(slugHelp);
    let slugTouched = Boolean(item);
    titleInput.addEventListener("input", () => {
      if (!slugTouched) slugInput.value = slugify(titleInput.value);
    });
    slugInput.addEventListener("input", () => { slugTouched = true; });
  }

  if (type === "photo") {
    const picker = addField(fields, "Images (select one or more)", "photos", "file", "", {
      className: "field-span", accept: "image/jpeg,image/png,image/webp,image/avif", multiple: true,
    });
    const note = element("small", "field-span inline-hint", "Each selected image becomes a separate photo record. Editing replaces the current image with the first selected file.");
    fields.append(note);
    const progress = element("div", "field-span upload-progress");
    progress.id = "upload-progress";
    progress.hidden = true;
    fields.append(progress);
    const previews = element("div", "field-span image-preview");
    previews.id = "upload-previews";
    if (item?.data?.image_url) {
      const img = document.createElement("img");
      img.src = item.data.image_url;
      img.alt = item.data.alt_text || "Current photo";
      img.loading = "lazy";
      previews.append(img);
    }
    fields.append(previews);
    picker.addEventListener("change", () => {
      const selected = Array.from(picker.files || []);
      picker.value = "";
      void uploadSelectedFiles(selected);
    });
    addField(fields, "Caption", "caption", "textarea", fieldValue(item, "caption"), { rows: 3, maxLength: 2000 });
    addField(fields, "Alt text", "alt_text", "text", fieldValue(item, "alt_text"), { required: true, maxLength: 300 });
    addField(fields, "Category", "category", "text", fieldValue(item, "category"), { maxLength: 100 });
    addField(fields, "Tags, separated by commas", "tags", "text", (item?.data?.tags || []).join(", "));
    addField(fields, "Photographer / credit", "credit", "text", fieldValue(item, "credit"), { maxLength: 200 });
    addField(fields, "Date taken", "taken_at", "date", fieldValue(item, "taken_at"));
    addField(fields, "Feature this photo", "featured", "checkbox", item?.data?.featured === true);
  } else if (type === "video") {
    const urlInput = addField(fields, "Video link", "source_url", "url", fieldValue(item, "source_url"), { className: "field-span", required: true, placeholder: "https://youtu.be/…" });
    const videoPreview = element("div", "field-span video-preview");
    videoPreview.id = "video-url-preview";
    fields.append(videoPreview);
    urlInput.addEventListener("input", () => renderVideoInputPreview(urlInput.value, videoPreview));
    renderVideoInputPreview(urlInput.value, videoPreview);
  } else {
    const timezone = fieldValue(item, "timezone", Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
    addField(fields, "Description", "description", "textarea", fieldValue(item, "description"), { className: "field-span", required: true, rows: 5, maxLength: 10000 });
    addField(fields, "Starts", "starts_local", "datetime-local", isoToLocal(fieldValue(item, "starts_at"), timezone), { required: true });
    addField(fields, "Ends", "ends_local", "datetime-local", isoToLocal(fieldValue(item, "ends_at"), timezone), { required: true });
    addField(fields, "Timezone", "timezone", "text", timezone, { required: true, maxLength: 80 });
    addField(fields, "Location", "location", "text", fieldValue(item, "location"), { required: true, maxLength: 300 });
    addField(fields, "Map link", "map_url", "url", fieldValue(item, "map_url"));
    addField(fields, "Cover image URL", "cover_image_url", "url", fieldValue(item, "cover_image_url"));
    addField(fields, "Category", "category", "text", fieldValue(item, "category"));
  }

  const contributorDraft = state.user.role === "contributor" && (!item || item.status === "draft");
  byId("save-draft").hidden = !contributorDraft;
  byId("submit-review").hidden = !contributorDraft;
  byId("save-content").hidden = contributorDraft;
  byId("save-content").textContent = videoWillPublish
    ? "Publish video" : item ? "Save changes" : `Save ${singularNames[type]} draft`;
  byId("save-content").dataset.status = videoWillPublish ? "published" : item?.status || "draft";
  if (contributorDraft && !item) byId("save-draft").classList.add("primary");
  else byId("save-draft").classList.remove("primary");
  if (contributorDraft) byId("submit-review").classList.add("primary");
  else byId("submit-review").classList.remove("primary");
}

function openEditor(type, item = null) {
  if (!allowedTypes.includes(type)) return;
  if (type === "photo") return openPhotos();
  if (type === "event") return openEventPhotos();
  if (type === "video" && state.user.role === "contributor") {
    setGlobalError("Only editors and admins can publish videos.");
    return;
  }
  buildEditor(type, item);
  byId("editor-eyebrow").textContent = item ? "EDIT CONTENT" : "CREATE CONTENT";
  byId("editor-title").textContent = `${item ? "Edit" : "New"} ${singularNames[type]}`;
  showView("editor");
}

function renderVideoInputPreview(url, container) {
  container.replaceChildren();
  const embed = safeVideoEmbed(url);
  if (!embed) return;
  const frame = document.createElement("iframe");
  frame.className = "video-frame";
  frame.src = embed;
  frame.title = "Safe video preview";
  frame.loading = "lazy";
  frame.referrerPolicy = "strict-origin-when-cross-origin";
  frame.allow = "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share";
  frame.allowFullscreen = true;
  container.append(frame);
}

function uploadOne(file, onProgress, endpoint = "/api/uploads/images", fields = {}) {
  return new Promise((resolve, reject) => {
    const body = new FormData();
    for (const [name, value] of Object.entries(fields)) body.append(name, value);
    body.append("image", file);
    const request = new XMLHttpRequest();
    request.open("POST", endpoint);
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    };
    request.onerror = () => reject(new Error("Upload failed. Check your connection and try again."));
    request.onload = () => {
      let result;
      try {
        result = JSON.parse(request.responseText);
      } catch {
        reject(new Error("Image storage returned an unreadable response."));
        return;
      }
      if (request.status < 200 || request.status >= 300) {
        reject(new Error(result.error || "Image storage rejected the upload."));
        return;
      }
      resolve({ ...result.image, file_name: file.name });
    };
    request.send(body);
  });
}

async function uploadSelectedFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  const errorBox = byId("photo-upload-error");
  const progress = byId("photo-upload-progress");
  const picker = byId("photos-picker");
  const dropZone = byId("photo-drop-zone");
  const results = byId("photo-upload-results");
  errorBox.hidden = true;
  results.replaceChildren();
  if (files.length > 10) {
    errorBox.textContent = "Upload up to 10 photos in one batch.";
    errorBox.hidden = false;
    return;
  }
  state.uploadBusy = true;
  picker.disabled = true;
  dropZone.classList.add("is-uploading");
  progress.hidden = false;
  let uploaded = 0;
  let failed = 0;
  for (const [index, file] of files.entries()) {
    const row = element("li");
    try {
      await uploadOne(file, (percent) => {
        progress.textContent = `Uploading photo ${index + 1} of ${files.length} · ${percent}%`;
      });
      uploaded++;
      row.className = "success-message";
      row.textContent = `${file.name} — added to the gallery`;
    } catch (error) {
      failed++;
      row.className = "form-error";
      row.textContent = `${file.name} — ${error.message}`;
    }
    results.append(row);
  }
  progress.textContent = `${uploaded} of ${files.length} ${files.length === 1 ? "photo" : "photos"} added to the gallery.`;
  state.uploadBusy = false;
  picker.disabled = false;
  dropZone.classList.remove("is-uploading");
  if (failed) {
    errorBox.textContent = `${failed} ${failed === 1 ? "upload failed" : "uploads failed"}. Review the list above and try again.`;
    errorBox.hidden = false;
  }
  await Promise.all([loadPhotoGallery(), loadDashboard()]);
}

async function uploadSelectedEventPhotos(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  const titleInput = byId("event-photo-title");
  const title = titleInput.value.trim();
  const errorBox = byId("event-photo-upload-error");
  const progress = byId("event-photo-upload-progress");
  const picker = byId("event-photos-picker");
  const dropZone = byId("event-photo-drop-zone");
  const results = byId("event-photo-upload-results");
  errorBox.hidden = true;
  results.replaceChildren();
  if (!title) {
    errorBox.textContent = "Enter an event title before choosing photos.";
    errorBox.hidden = false;
    titleInput.focus();
    return;
  }
  if (files.length > 10) {
    errorBox.textContent = "Upload up to 10 event photos in one batch.";
    errorBox.hidden = false;
    return;
  }
  if (!window.confirm(`Upload and publish ${files.length} ${files.length === 1 ? "photo" : "photos"} for “${title}”?`)) return;

  state.uploadBusy = true;
  picker.disabled = true;
  titleInput.disabled = true;
  dropZone.classList.add("is-uploading");
  progress.hidden = false;
  let uploaded = 0;
  let failed = 0;
  for (const [index, file] of files.entries()) {
    const row = element("li");
    try {
      await uploadOne(file, (percent) => {
        progress.textContent = `Uploading event photo ${index + 1} of ${files.length} · ${percent}%`;
      }, "/api/uploads/event-photos", { title });
      uploaded++;
      row.className = "success-message";
      row.textContent = `${file.name} — linked to ${title}`;
    } catch (error) {
      failed++;
      row.className = "form-error";
      row.textContent = `${file.name} — ${error.message}`;
    }
    results.append(row);
  }
  progress.textContent = `${uploaded} of ${files.length} event ${files.length === 1 ? "photo" : "photos"} uploaded.`;
  state.uploadBusy = false;
  picker.disabled = false;
  titleInput.disabled = false;
  dropZone.classList.remove("is-uploading");
  if (failed) {
    errorBox.textContent = `${failed} ${failed === 1 ? "upload failed" : "uploads failed"}. Review the list above and try again.`;
    errorBox.hidden = false;
  }
  await Promise.all([loadEventPhotoAlbums(), loadDashboard()]);
}

function readFormData(form) {
  const values = new FormData(form);
  const tags = String(values.get("tags") || "").split(",").map((tag) => tag.trim()).filter(Boolean);
  const get = (name) => String(values.get(name) || "");
  let data;
  if (state.type === "photo") {
    const original = state.item?.data || {};
    data = {
      caption: get("caption"), alt_text: get("alt_text"), category: get("category"), tags,
      credit: get("credit"), taken_at: get("taken_at"), featured: values.get("featured") === "on",
    };
    if (!state.uploads.length) {
      Object.assign(data, {
        image_url: original.image_url, public_id: original.public_id,
        width: original.width, height: original.height,
      });
    }
  } else if (state.type === "video") {
    data = { source_url: get("source_url") };
  } else {
    const zone = get("timezone");
    const starts = localDateTimeToIso(get("starts_local"), zone);
    const ends = localDateTimeToIso(get("ends_local"), zone);
    if (!starts || !ends) throw new Error("Enter valid event dates and timezone. Check for daylight-saving time gaps.");
    data = {
      description: get("description"), starts_at: starts, ends_at: ends, timezone: zone,
      location: get("location"), map_url: get("map_url"), cover_image_url: get("cover_image_url"),
      category: get("category"),
    };
  }
  return {
    title: get("title"),
    slug: get("slug") || state.item?.slug || slugify(get("title")) || "video",
    data,
  };
}

async function saveContent(event) {
  event.preventDefault();
  if (state.uploadBusy) return setFormError("Wait for image uploads to finish.");
  if (state.type === "video" && (!state.item || ["draft", "in_review"].includes(state.item.status))
    && !window.confirm(`Publish “${byId("content-form").elements.namedItem("title").value}” now?`)) return;
  setFormError("");
  const submitter = event.submitter;
  const status = submitter?.dataset.status || state.item?.status || "draft";
  const submitButtons = [...byId("content-form").querySelectorAll('button[type="submit"]')];
  submitButtons.forEach((button) => { button.disabled = true; });
  try {
    const fields = readFormData(byId("content-form"));
    const photos = state.type === "photo" && state.uploads.length ? state.uploads : [null];
    let firstSaved = null;
    let savedCount = 0;
    for (const [index, photo] of photos.entries()) {
      const multi = photos.length > 1;
      const base = {
        type: state.type,
        title: multi && index > 0 ? `${fields.title} — ${photo.file_name.replace(/\.[^.]+$/, "")}`.slice(0, 180) : fields.title,
        slug: multi && index > 0
          ? `${fields.slug.slice(0, 110).replace(/-+$/g, "")}-${slugify(photo.file_name.replace(/\.[^.]+$/, "")).slice(0, 60) || index + 1}`
          : fields.slug,
        status: index === 0 ? status : "draft",
        data: state.type === "photo" && photo
          ? { ...fields.data, image_url: photo.image_url, public_id: photo.public_id, width: photo.width, height: photo.height }
          : fields.data,
      };
      if (state.item && index === 0) base.expected_updated_at = state.item.updated_at;
      const existing = Boolean(state.item && index === 0);
      let result;
      try {
        result = await api(existing ? `/api/content/${state.item.id}` : "/api/content", {
          method: existing ? "PATCH" : "POST",
          body: JSON.stringify(base),
        });
      } catch (error) {
        if (savedCount) throw new Error(`Saved ${savedCount} photo(s), but another save failed: ${error.message}`);
        throw error;
      }
      firstSaved ||= result.item;
      savedCount++;
    }
    if (!firstSaved) throw new Error("The save did not return a content item.");
    await loadDashboard();
    await openList(state.type);
    await previewItem(firstSaved);
  } catch (error) {
    setFormError(error.message);
  } finally {
    submitButtons.forEach((button) => { button.disabled = false; });
  }
}

async function previewItem(item) {
  try {
    const result = item.data ? { item } : await api(`/api/content/${encodeURIComponent(item.id)}`);
    const current = result.item;
    const root = byId("preview-content");
    root.replaceChildren();
    const heading = element("header", "section-heading");
    const titleBlock = element("div");
    titleBlock.append(element("p", "eyebrow", `CONTENT PREVIEW · ${current.type.toUpperCase()}`), element("h2", "", current.title));
    heading.append(titleBlock, statusBadge(current.status));
    root.append(heading);
    const metadata = element("div", "preview-meta");
    metadata.append(
      element("span", "", `Slug: ${current.slug}`),
      element("span", "", `Created by ${current.created_by_name || "Team member"} · ${formatDate(current.created_at)}`),
      element("span", "", `Last edited by ${current.updated_by_name || "Team member"} · ${formatDate(current.updated_at)}`),
    );
    root.append(metadata);
    const data = current.data || {};
    const imageUrl = data.image_url || data.cover_image_url || data.thumbnail_url;
    if (imageUrl) {
      const image = document.createElement("img");
      image.className = "preview-image";
      image.src = imageUrl;
      image.alt = data.alt_text || "";
      image.loading = "lazy";
      root.append(image);
    }
    if (current.type === "photo") {
      root.append(element("div", "preview-copy", `${data.caption || ""}\n\nAlt text: ${data.alt_text || "—"}\nCredit: ${data.credit || "—"}`));
    } else if (current.type === "video") {
      const embed = safeVideoEmbed(data.source_url || "");
      if (embed) {
        const frame = document.createElement("iframe");
        frame.className = "video-frame";
        frame.src = embed;
        frame.title = `Video: ${current.title}`;
        frame.loading = "lazy";
        frame.referrerPolicy = "strict-origin-when-cross-origin";
        frame.allow = "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share";
        frame.allowFullscreen = true;
        root.append(frame);
      }
      const source = document.createElement("a");
      source.href = data.source_url;
      source.target = "_blank";
      source.rel = "noopener noreferrer";
      source.className = "text-button";
      source.textContent = "Open video source ↗";
      root.append(source);
    } else {
      root.append(element("div", "preview-copy", `${data.description || ""}\n\nWhen: ${formatDate(data.starts_at)} — ${formatDate(data.ends_at)} (${data.timezone || "UTC"})\nWhere: ${data.location || "—"}`));
      if (data.map_url) {
        const map = document.createElement("a");
        map.href = data.map_url;
        map.rel = "noopener noreferrer";
        map.target = "_blank";
        map.className = "text-button";
        map.textContent = "Open map link ↗";
        root.append(map);
      }
    }
    if (!["photo", "event"].includes(current.type)) {
      const edit = element("button", "button secondary", "Edit item");
      edit.type = "button";
      edit.addEventListener("click", () => {
        byId("preview-dialog").close();
        void openEditor(current.type, current);
      });
      if (state.user.role !== "contributor" || (current.created_by === state.user.id && current.status === "draft")) root.append(edit);
      if (state.user.role !== "contributor" || (current.created_by === state.user.id && current.status === "draft")) {
        const remove = element("button", "button secondary danger-text", "Delete");
        remove.type = "button";
        remove.addEventListener("click", async () => {
          if (!window.confirm(`Delete “${current.title}” from the portal? Cloudinary originals remain stored, and external video links are not deleted.`)) return;
          try {
            await api(`/api/content/${encodeURIComponent(current.id)}`, { method: "DELETE" });
            byId("preview-dialog").close();
            await Promise.all([loadList(), loadDashboard()]);
          } catch (error) {
            setGlobalError(error.message);
          }
        });
        root.append(remove);
      }
    }
    byId("preview-dialog").showModal();
  } catch (error) {
    setGlobalError(error.message);
  }
}

function bindEvents() {
  document.querySelectorAll("[data-view]").forEach((button) => button.addEventListener("click", () => {
    if (button.dataset.view === "dashboard") void loadDashboard();
    if (button.dataset.view === "team") void openTeam();
    if (button.dataset.view === "settings") void openSettings();
  }));
  document.querySelectorAll("[data-type]").forEach((button) => button.addEventListener("click", () => {
    if (button.dataset.type === "photo") {
      void openPhotos();
      return;
    }
    const status = button.dataset.filterStatus;
    const preset = status ? { status } : button.dataset.filterUpcoming
      ? { from: new Date().toISOString().slice(0, 10), status: "published" } : {};
    void openList(button.dataset.type, preset);
  }));
  document.querySelectorAll("[data-new-type]").forEach((button) => button.addEventListener("click", () => {
    const type = button.dataset.newType;
    if (type === "photo") void openPhotos();
    else if (allowedTypes.includes(type)) openEditor(type);
  }));
  const photoPicker = byId("photos-picker");
  const photoDropZone = byId("photo-drop-zone");
  photoPicker.addEventListener("change", () => {
    const files = Array.from(photoPicker.files || []);
    photoPicker.value = "";
    void uploadSelectedFiles(files);
  });
  photoDropZone.addEventListener("dragover", (event) => {
    event.preventDefault();
    if (!state.uploadBusy) photoDropZone.classList.add("drag-over");
  });
  photoDropZone.addEventListener("dragleave", (event) => {
    if (!photoDropZone.contains(event.relatedTarget)) photoDropZone.classList.remove("drag-over");
  });
  photoDropZone.addEventListener("drop", (event) => {
    event.preventDefault();
    photoDropZone.classList.remove("drag-over");
    if (!state.uploadBusy) void uploadSelectedFiles(event.dataTransfer.files);
  });
  const eventPhotoPicker = byId("event-photos-picker");
  const eventPhotoDropZone = byId("event-photo-drop-zone");
  eventPhotoPicker.addEventListener("change", () => {
    const files = Array.from(eventPhotoPicker.files || []);
    eventPhotoPicker.value = "";
    void uploadSelectedEventPhotos(files);
  });
  eventPhotoDropZone.addEventListener("dragover", (event) => {
    event.preventDefault();
    if (!state.uploadBusy) eventPhotoDropZone.classList.add("drag-over");
  });
  eventPhotoDropZone.addEventListener("dragleave", (event) => {
    if (!eventPhotoDropZone.contains(event.relatedTarget)) eventPhotoDropZone.classList.remove("drag-over");
  });
  eventPhotoDropZone.addEventListener("drop", (event) => {
    event.preventDefault();
    eventPhotoDropZone.classList.remove("drag-over");
    if (!state.uploadBusy) void uploadSelectedEventPhotos(event.dataTransfer.files);
  });
  byId("photo-grid").addEventListener("click", (event) => {
    const remove = event.target.closest("[data-delete-photo]");
    if (remove) {
      void deletePhoto(remove.dataset.deletePhoto);
      return;
    }
    const button = event.target.closest("[data-photo-id]");
    if (button) void setPhotoPublication(button.dataset.photoId, button.dataset.published === "true");
  });
  byId("event-photo-albums").addEventListener("click", (event) => {
    const togglePhotos = event.target.closest("[data-toggle-event-photos]");
    if (togglePhotos) {
      const album = togglePhotos.closest(".event-album-card");
      const expanded = togglePhotos.getAttribute("aria-expanded") !== "true";
      album.querySelectorAll(".event-album-photo").forEach((photo, index) => {
        photo.hidden = !expanded && index >= 2;
      });
      togglePhotos.setAttribute("aria-expanded", String(expanded));
      togglePhotos.textContent = expanded ? "Show fewer photos" : `Show ${album.querySelectorAll(".event-album-photo").length - 2} more photos`;
      return;
    }
    const publication = event.target.closest("[data-event-photo-id]");
    if (publication) {
      void setEventPhotoPublication(
        publication.dataset.eventId,
        publication.dataset.eventPhotoId,
        publication.dataset.published === "true",
      );
      return;
    }
    const removePhoto = event.target.closest("[data-delete-event-photo]");
    if (removePhoto) {
      void deleteEventPhoto(removePhoto.dataset.eventId, removePhoto.dataset.deleteEventPhoto);
      return;
    }
    const removeAlbum = event.target.closest("[data-delete-event-album]");
    if (removeAlbum) {
      const album = removeAlbum.closest(".event-album-card");
      const title = album.querySelector(".event-album-heading strong").textContent;
      const photoCount = Number(album.dataset.photoCount);
      void deleteEventAlbum(removeAlbum.dataset.deleteEventAlbum, title, photoCount);
    }
  });
  byId("logout").addEventListener("click", async () => {
    try {
      await api("/api/auth/logout", { method: "POST" });
      sessionStorage.removeItem(rememberedViewKey);
      sessionStorage.removeItem(rememberedTypeKey);
      window.location.replace("/login");
    } catch (error) {
      setGlobalError(error.message);
    }
  });
  byId("filters").addEventListener("submit", (event) => {
    event.preventDefault();
    state.page = 1;
    void loadList();
  });
  byId("previous-page").addEventListener("click", () => { state.page = Math.max(1, state.page - 1); void loadList(); });
  byId("next-page").addEventListener("click", () => { state.page++; void loadList(); });
  byId("new-item").addEventListener("click", () => openEditor(state.type));
  byId("cancel-edit").addEventListener("click", () => void openList(state.type));
  byId("content-form").addEventListener("submit", (event) => void saveContent(event));
  byId("settings-form").addEventListener("submit", (event) => void saveTagSettings(event));
  byId("table-body").addEventListener("click", (event) => {
    const button = event.target.closest("[data-action]");
    if (button) void handleRowAction(button.dataset.action, button.dataset.id);
  });
  byId("team-account-form").addEventListener("submit", (event) => void createTeamUser(event));
  byId("team-body").addEventListener("change", (event) => {
    const select = event.target.closest("[data-role-id]");
    if (select) void updateRole(select.dataset.roleId, select.value);
  });
  byId("team-body").addEventListener("click", (event) => {
    const reset = event.target.closest("[data-reset-password-id]");
    if (reset) {
      openTeamPasswordDialog(reset.dataset.resetPasswordId, reset.dataset.resetPasswordEmail);
      return;
    }
    const remove = event.target.closest("[data-delete-user-id]");
    if (remove) {
      void deleteTeamUser(remove.dataset.deleteUserId, remove.dataset.deleteUserEmail);
      return;
    }
    const button = event.target.closest("[data-disable-id]");
    if (button) void setUserDisabled(button.dataset.disableId, button.dataset.disabled === "true");
  });
  byId("team-password-form").addEventListener("submit", (event) => void resetTeamPassword(event));
  byId("team-password-cancel").addEventListener("click", () => byId("team-password-dialog").close());
  document.querySelector("[data-new-choice]").addEventListener("click", () => {
    const choice = window.prompt("Create event photos, a photo, or a video:");
    const chosen = ({
      "event photos": "event", event: "event", events: "event",
      photos: "photo", photo: "photo", videos: "video", video: "video",
    })[choice?.toLowerCase().trim()];
    if (chosen === "photo") void openPhotos();
    else if (chosen === "event") void openEventPhotos();
    else if (chosen) openEditor(chosen);
  });
}

async function createTeamUser(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  byId("team-account-error").hidden = true;
  byId("team-account-status").textContent = "";
  try {
    const values = new FormData(form);
    await api("/api/admin/users", {
      method: "POST",
      body: JSON.stringify({
        display_name: values.get("display_name"),
        email: values.get("email"),
        password: values.get("password"),
        role: values.get("role"),
      }),
    });
    const email = values.get("email");
    form.reset();
    await loadTeam();
    byId("team-account-status").textContent = `Account created for ${email}. Share the initial password securely.`;
  } catch (error) {
    byId("team-account-error").textContent = error.message;
    byId("team-account-error").hidden = false;
  } finally {
    button.disabled = false;
  }
}

async function openTeam() {
  if (state.user.role !== "admin") return setGlobalError("Administrator access required.");
  showView("team");
  await loadTeam();
}

async function loadTeam() {
  try {
    const result = await api("/api/admin/users");
    const body = byId("team-body");
    body.replaceChildren();
    for (const member of result.users) {
      const row = document.createElement("tr");
      const info = element("td");
      info.append(element("strong", "", member.display_name || member.email));
      if (member.display_name) info.append(element("small", "", member.email));
      if (member.disabled_at) info.append(element("small", "danger-text", "Disabled"));
      const role = document.createElement("td");
      const select = document.createElement("select");
      select.dataset.roleId = member.id;
      select.setAttribute("aria-label", `Role for ${member.email}`);
      for (const value of ["admin", "editor", "contributor"]) {
        const option = element("option", "", value);
        option.value = value;
        select.append(option);
      }
      select.value = member.role;
      select.disabled = Boolean(member.disabled_at) || (member.id === state.user.id && member.role === "admin");
      role.append(select);
      const joined = element("td", "", new Date(member.created_at).toLocaleDateString());
      const actions = element("td", "team-actions");
      const reset = element("button", "text-button", "Reset password");
      reset.type = "button";
      reset.dataset.resetPasswordId = member.id;
      reset.dataset.resetPasswordEmail = member.email;
      actions.append(reset);
      if (member.id !== state.user.id) {
        const disable = actionButton(member.disabled_at ? "Enable" : "Disable", "unused", member.id, "danger-text");
        disable.dataset.disableId = member.id;
        disable.dataset.disabled = String(Boolean(member.disabled_at));
        actions.append(disable);
        const remove = element("button", "text-button danger-text", "Delete");
        remove.type = "button";
        remove.dataset.deleteUserId = member.id;
        remove.dataset.deleteUserEmail = member.email;
        actions.append(remove);
      }
      row.append(info, role, joined, actions);
      body.append(row);
    }
  } catch (error) {
    setGlobalError(error.message);
  }
}

function openTeamPasswordDialog(id, email) {
  state.passwordResetUserId = id;
  byId("team-password-title").textContent = `Reset password for ${email}`;
  byId("team-password-form").reset();
  byId("team-password-error").hidden = true;
  byId("team-password-dialog").showModal();
  byId("team-new-password").focus();
}

async function resetTeamPassword(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const password = byId("team-new-password").value;
  const confirmation = byId("team-confirm-password").value;
  const error = byId("team-password-error");
  if (password !== confirmation) {
    error.textContent = "The passwords do not match.";
    error.hidden = false;
    return;
  }
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  error.hidden = true;
  try {
    const result = await api(`/api/admin/users/${encodeURIComponent(state.passwordResetUserId)}/password`, {
      method: "PATCH",
      body: JSON.stringify({ password }),
    });
    if (result.signed_out) {
      window.location.replace("/login");
      return;
    }
    byId("team-password-dialog").close();
    form.reset();
    byId("team-account-status").textContent = "Password reset. The account must use the new password at its next sign-in.";
    await loadTeam();
  } catch (caught) {
    error.textContent = caught.message;
    error.hidden = false;
  } finally {
    button.disabled = false;
  }
}

async function deleteTeamUser(id, email) {
  if (!window.confirm(`Delete the account for ${email}? Their access will be revoked and their credentials removed.`)) return;
  try {
    await api(`/api/admin/users/${encodeURIComponent(id)}`, { method: "DELETE" });
    byId("team-account-status").textContent = `Account deleted for ${email}.`;
    await loadTeam();
  } catch (error) {
    setGlobalError(error.message);
  }
}

async function updateRole(id, role) {
  if (!window.confirm(`Change this team member's role to ${role}?`)) return void loadTeam();
  try {
    await api(`/api/admin/users/${encodeURIComponent(id)}/role`, {
      method: "PATCH", body: JSON.stringify({ role }),
    });
    await loadTeam();
  } catch (error) {
    setGlobalError(error.message);
    await loadTeam();
  }
}

async function setUserDisabled(id, disabled) {
  const action = disabled ? "enable" : "disable";
  if (!window.confirm(`${action[0].toUpperCase()}${action.slice(1)} this team member?`)) return;
  try {
    await api(`/api/admin/users/${encodeURIComponent(id)}/disabled`, {
      method: "PATCH", body: JSON.stringify({ disabled: !disabled }),
    });
    await loadTeam();
  } catch (error) {
    setGlobalError(error.message);
  }
}

void boot();
