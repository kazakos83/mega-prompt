import Database from "better-sqlite3";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { config } from "./config.ts";

// One SQLite file, many processes (orchestrator, dashboard, voice runtime).
// WAL mode lets readers not block writers; the 5s busy timeout absorbs brief
// lock contention instead of throwing SQLITE_BUSY. Both are mandatory and are
// applied as init pragmas the moment any process opens the connection.

let _db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (_db) return _db;

  mkdirSync(dirname(config.databasePath), { recursive: true });
  const db = new Database(config.databasePath);

  // --- mandatory init pragmas ---
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
  db.pragma("foreign_keys = ON");
  db.pragma("synchronous = NORMAL");

  _db = db;
  return db;
}

// Apply every migration in migrations/ in numeric order, exactly once.
// Idempotent: a schema_migrations table records what has already run.
export function runMigrations(migrationsDir = "migrations"): string[] {
  const db = getDb();
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (datetime('now'))
  );`);

  const applied = new Set(
    db.prepare("SELECT name FROM schema_migrations").all().map((r: any) => r.name),
  );

  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  const ran: string[] = [];
  const record = db.prepare("INSERT INTO schema_migrations (name) VALUES (?)");

  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(join(migrationsDir, file), "utf8");
    const tx = db.transaction(() => {
      db.exec(sql);
      record.run(file);
    });
    tx();
    ran.push(file);
  }
  return ran;
}

export function closeDb(): void {
  if (_db) {
    _db.close();
    _db = null;
  }
}
