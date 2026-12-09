import { DatabaseSync } from 'node:sqlite';
import path from 'path';

// The database is a single file in the project root
const DB_PATH = path.join(__dirname, '..', 'timesheets.db');

const raw = new DatabaseSync(DB_PATH);

// Make SQLite enforce foreign keys (it is off by default)
raw.exec('PRAGMA foreign_keys = ON');

type Param = string | number | bigint | null;

// Small wrapper so the rest of the project can use db.prepare(...).run/get/all
// and db.transaction(...) without caring which SQLite driver is underneath.
export const db = {
  exec: (sql: string): void => raw.exec(sql),

  prepare(sql: string) {
    const stmt = raw.prepare(sql);
    return {
      run: (...params: Param[]) => stmt.run(...params),
      get: (...params: Param[]): unknown => stmt.get(...params),
      all: (...params: Param[]): unknown[] => stmt.all(...params),
    };
  },

  transaction<T>(fn: () => T): () => T {
    return () => {
      raw.exec('BEGIN');
      try {
        const result = fn();
        raw.exec('COMMIT');
        return result;
      } catch (err) {
        raw.exec('ROLLBACK');
        throw err;
      }
    };
  },
};

export function initDatabase(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT NOT NULL,
      email      TEXT NOT NULL UNIQUE,
      role       TEXT NOT NULL CHECK (role IN ('employee', 'manager', 'admin')),
      createdAt  TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS projects (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT NOT NULL,
      client      TEXT NOT NULL,
      hourlyRate  REAL NOT NULL CHECK (hourlyRate >= 0),
      isActive    INTEGER NOT NULL DEFAULT 1,
      createdAt   TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      projectId   INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name        TEXT NOT NULL,
      isBillable  INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS timesheets (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      userId       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      weekStart    TEXT NOT NULL,
      status       TEXT NOT NULL DEFAULT 'draft'
                   CHECK (status IN ('draft', 'submitted', 'approved', 'rejected')),
      submittedAt  TEXT,
      reviewedBy   INTEGER REFERENCES users(id),
      UNIQUE (userId, weekStart)
    );

    CREATE TABLE IF NOT EXISTS timeEntries (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      userId       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      taskId       INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      description  TEXT NOT NULL DEFAULT '',
      startTime    TEXT NOT NULL,
      endTime      TEXT,
      timesheetId  INTEGER REFERENCES timesheets(id) ON DELETE SET NULL,
      CHECK (endTime IS NULL OR endTime >= startTime)
    );

    CREATE INDEX IF NOT EXISTS idx_entries_user_start ON timeEntries(userId, startTime);
    CREATE INDEX IF NOT EXISTS idx_entries_task ON timeEntries(taskId);
  `);
}

// Runs only when you execute this file directly (npm run db:init)
if (require.main === module) {
  initDatabase();
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as { name: string }[];
  console.log('Database ready. Tables:', tables.map((t) => t.name).join(', '));
}