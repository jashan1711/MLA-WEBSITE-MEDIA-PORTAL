import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { db, nowIso } from "./db.js";

export const sessionCookie = "mla_media_session";
export const sessionLifetimeMs = 8 * 60 * 60 * 1000;

export function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

export function createSession(user, res) {
  const token = randomBytes(32).toString("base64url");
  const now = nowIso();
  const expiresAt = new Date(Date.now() + sessionLifetimeMs).toISOString();
  db.prepare("INSERT INTO sessions(token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)")
    .run(hashToken(token), user.id, expiresAt, now);
  res.cookie(sessionCookie, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: sessionLifetimeMs,
  });
}

export function clearSession(req, res) {
  const token = req.cookies?.[sessionCookie];
  if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
  res.clearCookie(sessionCookie, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
  });
}

export function attachSession(req, _res, next) {
  const token = req.cookies?.[sessionCookie];
  if (!token || token.length > 128) return next();
  const row = db.prepare(`
    SELECT users.id, users.email, users.display_name, users.role, users.disabled_at, users.deleted_at, sessions.expires_at
    FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ?
  `).get(hashToken(token));
  if (!row) return next();
  if (row.disabled_at || row.deleted_at || row.expires_at <= nowIso()) {
    db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
    return next();
  }
  const { disabled_at: _disabled, deleted_at: _deleted, expires_at: _expiry, ...user } = row;
  req.user = user;
  next();
}

export function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: "Sign in to continue." });
  next();
}

export function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: "Sign in to continue." });
    if (!allowedRoles.includes(req.user.role)) return res.status(403).json({ error: "You do not have permission to do that." });
    next();
  };
}

export async function bootstrapAdministrator() {
  if (db.prepare("SELECT 1 FROM users WHERE role = 'admin' AND disabled_at IS NULL AND deleted_at IS NULL LIMIT 1").get()) return;
  const email = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;
  if (!email || !password) {
    console.warn("No administrator exists. Configure BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD to bootstrap one.");
    return;
  }
  if (password.length < 8 || password.length > 128) throw new Error("BOOTSTRAP_ADMIN_PASSWORD must be between 8 and 128 characters.");
  const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
  const passwordHash = await bcrypt.hash(password, 12);
  if (existing) {
    db.prepare("UPDATE users SET role = 'admin', password_hash = ?, updated_at = ? WHERE id = ?")
      .run(passwordHash, nowIso(), existing.id);
  } else {
    db.prepare(`
      INSERT INTO users(id, email, display_name, password_hash, role, created_at, updated_at)
      VALUES (?, ?, '', ?, 'admin', ?, ?)
    `).run(randomBytes(16).toString("hex"), email, passwordHash, nowIso(), nowIso());
  }
  console.info("Bootstrapped the first portal administrator from environment configuration.");
}

export async function bootstrapEditorAccount() {
  const configuredEmail = process.env.BOOTSTRAP_EDITOR_EMAIL;
  const password = process.env.BOOTSTRAP_EDITOR_PASSWORD;
  if (!configuredEmail && !password) return;
  if (!configuredEmail || !password) {
    throw new Error("BOOTSTRAP_EDITOR_EMAIL and BOOTSTRAP_EDITOR_PASSWORD must both be configured.");
  }

  const parsedEmail = z.string().trim().email().max(254).safeParse(configuredEmail);
  if (!parsedEmail.success) throw new Error("BOOTSTRAP_EDITOR_EMAIL must be a valid email address.");
  if (password.length < 8 || password.length > 128) {
    throw new Error("BOOTSTRAP_EDITOR_PASSWORD must be between 8 and 128 characters.");
  }

  const email = parsedEmail.data.toLowerCase();
  const existing = db.prepare(`
    SELECT role,disabled_at,deleted_at FROM users WHERE email=? COLLATE NOCASE
  `).get(email);
  if (existing) {
    if (existing.role !== "editor" || existing.disabled_at || existing.deleted_at) {
      throw new Error("The configured bootstrap editor email is already assigned to an inactive or non-editor account.");
    }
    return;
  }

  const admin = db.prepare(`
    SELECT id FROM users
    WHERE role='admin' AND disabled_at IS NULL AND deleted_at IS NULL
    ORDER BY created_at ASC, id ASC LIMIT 1
  `).get();
  if (!admin) throw new Error("An active administrator is required to bootstrap the editor account.");

  const id = randomBytes(16).toString("hex");
  const now = nowIso();
  const passwordHash = await bcrypt.hash(password, 12);
  const create = db.transaction(() => {
    db.prepare(`
      INSERT INTO users(id,email,display_name,password_hash,role,created_at,updated_at)
      VALUES (?,?,'',?,'editor',?,?)
    `).run(id, email, passwordHash, now, now);
    db.prepare(`
      INSERT INTO audit_log(actor_id,action,target_user_id,details_json,created_at)
      VALUES (?,'created_user',?,?,?)
    `).run(admin.id, id, JSON.stringify({ role: "editor", source: "environment_bootstrap" }), now);
  });
  create();
  console.info("Bootstrapped the configured editor account.");
}
