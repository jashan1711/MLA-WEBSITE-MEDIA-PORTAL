import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

const inMemory = process.env.DATABASE_PATH === ":memory:";
const filename = inMemory ? ":memory:" : path.resolve(process.env.DATABASE_PATH || "./data/media-portal.sqlite");
if (!inMemory) fs.mkdirSync(path.dirname(filename), { recursive: true });

export const db = new Database(filename);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.pragma("busy_timeout = 5000");

db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
)`);

const migrationsDirectory = new URL("./migrations/", import.meta.url);
const migrationFiles = fs.readdirSync(migrationsDirectory)
  .filter((name) => /^\d+_.+\.sql$/.test(name))
  .sort();
for (const name of migrationFiles) {
  const version = Number.parseInt(name, 10);
  if (db.prepare("SELECT 1 FROM schema_migrations WHERE version = ?").get(version)) continue;
  const migration = fs.readFileSync(new URL(name, migrationsDirectory), "utf8");
  const apply = db.transaction(() => {
    db.exec(migration);
    db.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(version, new Date().toISOString());
  });
  apply();
}

export function nowIso() {
  return new Date().toISOString();
}

export function parseContentRow(row) {
  if (!row) return null;
  const { data_json, ...item } = row;
  return { ...item, data: JSON.parse(data_json) };
}
