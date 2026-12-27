import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { bootstrapAdministrator } from "./auth.js";
import { app } from "./api.js";
import { db } from "./db.js";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicDirectory = path.join(projectRoot, "public");
const dashboardFile = path.join(projectRoot, "private", "dashboard.html");
const portalOrigin = process.env.PORTAL_ORIGIN || process.env.RENDER_EXTERNAL_URL || "http://localhost:3000";

if (process.env.NODE_ENV === "production" && !portalOrigin.startsWith("https://")) {
  throw new Error("PORTAL_ORIGIN must use HTTPS in production.");
}
if (process.env.PUBLIC_SITE_ORIGIN) new URL(process.env.PUBLIC_SITE_ORIGIN);

app.use("/assets", express.static(path.join(publicDirectory, "assets"), {
  maxAge: process.env.NODE_ENV === "production" ? "1h" : 0,
  fallthrough: true,
}));
app.get("/", (req, res) => res.redirect(req.user ? "/app" : "/login"));
app.get("/login", (req, res) => {
  if (req.user) return res.redirect("/app");
  res.set("Cache-Control", "no-store");
  return res.sendFile(path.join(publicDirectory, "login.html"));
});
app.get("/accept-invite", (_req, res) => {
  res.set("Cache-Control", "no-store");
  return res.sendFile(path.join(publicDirectory, "accept-invite.html"));
});
app.get("/app", (req, res) => {
  if (!req.user) return res.redirect("/login");
  res.set("Cache-Control", "no-store");
  return res.sendFile(dashboardFile);
});

export async function start() {
  await bootstrapAdministrator();
  const activeAdmin = db.prepare("SELECT 1 FROM users WHERE role='admin' AND disabled_at IS NULL LIMIT 1").get();
  if (process.env.NODE_ENV === "production" && !activeAdmin) {
    throw new Error("No administrator exists. Configure the bootstrap administrator environment variables before deployment.");
  }
  const port = Number(process.env.PORT || 3000);
  const server = app.listen(port, () => {
    console.info(`MLA Media Portal listening on ${portalOrigin}`);
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 35_000;
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await start();
}

export { app };
