# MLA Media Team Portal

Private content workspace for MLA media staff. The UI is plain HTML, CSS, and JavaScript. A small Node.js API enforces authentication and permissions, stores users/content/audit records in SQLite, and uses the existing Cloudinary account for image storage and publication tags. There is no Supabase dependency.

The public website source was not present in this workspace (the repository root initially contained only a README). The portal therefore does not change public-site files. It publishes photos to configurable Cloudinary tags and exposes a versioned API for photos, videos, and event photo sets; connect those endpoints in the public site's repository when that source is available.

## Requirements and services

- Node.js 20.19+ and npm
- Cloudinary account credentials with permission to search assets, upload images, and edit asset tags
- A persistent local disk/volume for the SQLite database
- HTTPS and a stable portal URL in production

Cloudinary is optional for local startup, but image upload and photo publication return explicit errors until it is configured. No service credentials are included in this project.

## Environment

Copy `.env.example` to `.env` and set:

| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP port (default `3000`) |
| `NODE_ENV` | Set to `production` when deployed |
| `PORTAL_ORIGIN` | Exact portal origin, e.g. `https://media.example.org` |
| `PUBLIC_SITE_ORIGIN` | Optional exact public-site origin for read-only API CORS |
| `DATABASE_PATH` | SQLite file path on persistent storage |
| `BOOTSTRAP_ADMIN_EMAIL` | Initial admin email, only used when there is no active admin |
| `BOOTSTRAP_ADMIN_PASSWORD` | Initial admin password (8–128 characters); remove from deployment secrets after first setup |
| `BOOTSTRAP_EDITOR_EMAIL` | Optional editor account to create on first startup when the email is not registered |
| `BOOTSTRAP_EDITOR_PASSWORD` | Password for the optional editor bootstrap account (8–128 characters); only used when creating that account |
| `CLOUDINARY_CLOUD_NAME` | Existing Cloudinary cloud name |
| `CLOUDINARY_API_KEY` | Cloudinary API key |
| `CLOUDINARY_API_SECRET` | Server-only Cloudinary secret; never sent to the browser |
| `TRUST_PROXY` | Set to `1` only when deployed behind a trusted reverse proxy |

Use the Cloudinary account already serving the website. Do not copy Cloudinary secrets into any `public/` file or `NEXT_PUBLIC_*`-style variable.

## Local development

```sh
cd media-portal
npm install
cp .env.example .env
```

Set `PORTAL_ORIGIN=http://localhost:3000`, `DATABASE_PATH=./data/media-portal.sqlite`, and a local bootstrap email/password (minimum 8 characters). The app creates its SQLite schema on first start and creates the first admin only if no active administrator exists.

```sh
npm run dev
```

Open `http://localhost:3000`. An administrator creates accounts from **Team access** by entering the teammate's email, initial password, and role. Passwords are bcrypt-hashed in the server-side SQLite database; they are never written to browser storage or a plaintext file. Share initial and reset passwords through a secure channel. Public account creation is disabled.

Set Cloudinary variables to enable photo uploads. Each upload is sent to the server, checked for actual image content and a 10 MB limit, then transferred to Cloudinary. The Cloudinary secret stays server-side.

## Verification

```sh
npm run lint
npm test
```

The project is static HTML/CSS/JS and has no frontend bundling/build step. Tests exercise server-side role enforcement, state transitions, published-only API results, date/timezone validation, safe serialization, upload limits, and Cloudinary-unconfigured errors.

## Roles and workflow

- **Admin:** all content permissions; create accounts, assign roles, reset passwords, and disable/enable or delete team accounts.
- **Editor:** edit/review/publish/unpublish/archive content.
- **Contributor:** create drafts, edit only their own drafts, submit them for review, and upload gallery and event photos. Contributors cannot unpublish or delete photos.
- Editors and admins can delete gallery photos, event photos/sets, and videos. Contributors can delete only their own draft content. Delete requires confirmation, removes portal/publication records, and retains Cloudinary originals; external video sources are never deleted.
- Status values are `draft`, `in_review`, `published`, and `archived`. Publishing and other status changes are checked by the API, not just hidden in the UI.
- Disabling a user revokes their sessions. The service prevents disabling or demoting the last active administrator.
- Password resets revoke the target account's existing sessions. Deleted accounts are removed from Team access, anonymized, and blocked from signing in; retained content and audit references remain attributable to a deleted account.
- Content changes and team changes add actor/timestamp audit records. Passwords and Cloudinary secrets are never logged or stored in plaintext.
- SQLite transactions keep each database mutation and its audit event together. Cloudinary tag changes are applied with compensating rollback if a database update fails.

## Cloudinary gallery connection

- The Photos section has no title or metadata form: select or drop up to 10 image files per batch. Each file is type-checked, size-limited to 10 MB, uploaded server-side to the `mla-media/photos` folder, and tagged with the configured Photos tags (initially `gallery-photos`).
- Contributors, editors, and admins can upload directly to the gallery. Uploads publish immediately; only editors and admins can unpublish or delete gallery photos.
- Uploaded asset IDs and delivery metadata are registered server-side. The gallery list lets editors/admins unpublish or republish a photo without deleting the Cloudinary original.
- The portal also searches Cloudinary for images carrying the configured Photos tags (including `gallery-photos`) and registers matching existing assets, so photos uploaded before the portal are available in the gallery and published photo API. Search results are cached for 60 seconds; matching assets are not retagged during import.
- The Delete action removes the photo from the portal and publication, but keeps its original Cloudinary file for recovery.
- Unpublishing removes that photo's saved publication tags and restores the `media-portal-draft` tag. Failed Cloudinary tag changes fail the action rather than pretending it succeeded.
- Admins can add or remove tags in **Settings** for Photos, Event Photos, and Videos. Additions/removals save immediately. Each section must retain at least one unique tag; tags may contain letters, numbers, hyphens, and underscores, with up to 20 tags per section. The initial defaults are `gallery-photos` for Photos, `gallery-event` and `gallery-photos` for Event Photos, and `gallery-videos` for Videos. Changes apply to new uploads/content; existing media keeps its original tag snapshot so later settings changes do not silently alter publication.

This assumes the public website's Cloudinary query uses the exact tag `gallery-photos`. Keep that tag in the Photos settings if the site still queries it; changing/removing it requires updating the future integration to use the new tag list. The site implementation was absent, so its search query and expected photo metadata were not independently verified. Confirm the tag/filter behavior in the live site before production publishing.

## Event Photos

The Event Photos section asks for an event title and one or more images. Each image is validated and uploaded server-side to `mla-media/event-photos`, then tagged in Cloudinary with the configured Event Photos tags and a safe `ename-` title tag (for example, `ename-community-health-camp`). The exact event title is also saved as Cloudinary context metadata and with the album in SQLite. Contributors, editors, and admins can upload; uploads publish immediately and are available through the published events API. Only editors and admins can unpublish or delete these photos and sets.

Editors and admins can unpublish or republish individual event photos. Unpublished photos remain in the portal set but are excluded from the published events API. They can also delete an individual photo or its entire set; deleted images are removed from portal/publication records and their Cloudinary originals are retained with the portal draft tag.

The portal also searches Cloudinary for existing images with configured Event Photos tags, reads their `event_title` context and `ename-` tag, and imports them into matching event albums. These imported albums and their photos appear in both the Event Photos section and the published events API. Search results use the same 60-second cache as gallery photos; imports do not retag the assets.

## Videos

The video form asks only for a title and a link. Saving a new video publishes it immediately; saving an existing draft or in-review video as an editor/admin publishes it too. The API does not create video drafts, and contributors cannot create or edit videos because they cannot publish. The portal creates the slug automatically and saves the configured Videos tags with the content. YouTube and Vimeo links are stored as links; their tags are exposed as metadata in the published API, since Cloudinary tags cannot be applied to external URLs. If the link is a video asset from the configured Cloudinary account, publishing/unpublishing also adds/removes the saved tag list on the Cloudinary asset.

Deleting a video removes its portal record and publication tags, but not the Cloudinary original or an external video at its source.

## Published read-only API (v1)

```text
GET /api/v1/photos?page=1&per_page=20
GET /api/v1/videos?page=1&per_page=20
GET /api/v1/events?page=1&per_page=20
```

Only published rows are returned, with a stable envelope:

```json
{
  "data": [
    {
      "id": "uuid",
      "type": "video",
      "title": "Community event",
      "slug": "community-event",
      "published_at": "2026-12-26T12:00:00.000Z",
      "source_url": "https://youtu.be/abcdefghijk",
      "tags": ["gallery-videos"]
    }
  ],
  "pagination": { "page": 1, "per_page": 20, "total": 1, "total_pages": 1 }
}
```

Video responses expose only their source link and saved tag list besides the common fields. Event responses contain published event albums with their title-derived tag and image URLs/dimensions. Photo responses have `id` (the Cloudinary public ID), `type`, `published_at`, `image_url`, `public_id`, `width`, `height`, and configured tag list; they have no title or other user-entered metadata. Responses never include unpublished photos, draft/review/archive content, account information, audit details, passwords, or Cloudinary secrets. Requests are capped at 100 results per page and rate-limited. Browser CORS is disabled unless `PUBLIC_SITE_ORIGIN` is set to the exact public-site origin.

An event response groups its published images under the event title:

```json
{
  "id": "event-uuid",
  "type": "event",
  "title": "Community Health Camp",
  "event_tag": "ename-community-health-camp",
  "photos": [
    {
      "id": "mla-media/event-photos/camp-photo",
      "image_url": "https://res.cloudinary.com/example/image/upload/mla-media/event-photos/camp-photo.jpg",
      "width": 1200,
      "height": 800,
      "tags": ["gallery-event", "ename-community-health-camp"]
    }
  ]
}
```

The News section and `/api/v1/news` endpoint are removed. Existing news rows are preserved in SQLite for historical recovery but are no longer available through portal pages or APIs. The portal does not automatically edit or rewrite public website pages. The public website can query these APIs for content and can continue querying Cloudinary by `gallery-photos` for images.

## Deploy on Render

The repository includes a root-level `render.yaml` Blueprint for this portal. In Render, choose **New + → Blueprint**, connect this repository, and select the branch containing that file. The Blueprint creates a Node web service rooted at `media-portal/`, a persistent disk mounted at `/var/data`, and a `/healthz` health check. It uses Render's paid `0.5c-512mb` service plan because persistent disks are not available on free web services.

Enter these values in Render's environment prompt; keep them in Render, not in Git:

- `BOOTSTRAP_ADMIN_EMAIL` and a unique `BOOTSTRAP_ADMIN_PASSWORD` (8–128 characters)
- Optionally, `BOOTSTRAP_EDITOR_EMAIL` and `BOOTSTRAP_EDITOR_PASSWORD` to create a persistent editor account on first startup. Set these only in Render's environment settings, not in Git; after successful creation the account remains in SQLite even if you remove these values.
- `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET`

The app uses Render's `RENDER_EXTERNAL_URL` automatically for the portal origin and same-origin write protection. If you attach a custom domain, set `PORTAL_ORIGIN` to that exact HTTPS origin. Set `PUBLIC_SITE_ORIGIN` to the exact public-site origin only if browser JavaScript will call the read-only API cross-origin.

After the first successful startup, sign in and create team accounts. Then remove `BOOTSTRAP_ADMIN_PASSWORD` from the service's environment and redeploy; the existing admin account remains. Keep `DATABASE_PATH` on the service's persistent server disk (for example `/var/data/media-portal.sqlite`) so team accounts survive restarts and deployments. The Cloudinary secret is server-only. Configure the intended Cloudinary account and tags before uploading public media.

The SQLite database is stored at `/var/data/media-portal.sqlite`; keep the service to one instance because both SQLite and the built-in rate-limit stores are local. Do not remove the persistent disk or use an ephemeral/free service for production data. Render creates daily disk snapshots, but maintain an independent backup as well.

## Other production hosts

For any other host, use a single Node.js instance with persistent storage, HTTPS, and the environment variables listed above. Configure `NODE_ENV=production`, `PORTAL_ORIGIN=https://…`, and `TRUST_PROXY=1` only when the host's reverse proxy is trusted. Do not use ephemeral serverless storage or multiple replicas with the built-in SQLite/rate-limit stores.

## Owner-provided setup still needed

- Cloudinary cloud name/API key/API secret and confirmation that the website's image query uses the `gallery-photos` tag
- Initial administrator email and a strong bootstrap password
- Portal DNS/HTTPS origin and persistent-volume deployment host
- Public MLA website repository/source if its pages should be updated to consume the published API
