import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_PROJECT_SETTINGS,
  EntityNotFoundError,
  StorageIntegrityError,
  StorageValidationError,
} from './schema.js';

export const STATE_DB_FILENAME = 'state.db';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS project_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS phases (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  phase_id TEXT NOT NULL REFERENCES phases(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL CHECK (status IN ('todo','in_progress','needs_review','blocked','done')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  arch_node_id TEXT,
  created_by TEXT NOT NULL DEFAULT 'agent' CHECK (created_by IN ('agent','user')),
  assignee_agent_id TEXT,
  retry_count INTEGER NOT NULL DEFAULT 0,
  git_baseline TEXT,
  git_summary TEXT,
  started_at TEXT,
  completed_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS task_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  actor TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('todo','in_progress','needs_review','blocked','done')),
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT,
  status TEXT NOT NULL DEFAULT 'working' CHECK (status IN ('working','idle')),
  current_task_id TEXT,
  last_seen_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS architecture_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  mermaid_code TEXT NOT NULL,
  change_summary TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  summary TEXT NOT NULL,
  detail_or_diff TEXT,
  architecture_version_id INTEGER REFERENCES architecture_versions(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected')),
  feedback TEXT,
  annotations TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT
);

CREATE TABLE IF NOT EXISTS user_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL CHECK (event_type IN ('task_created','task_edited','task_reordered','task_deleted','approval_resolved')),
  task_id TEXT,
  summary TEXT NOT NULL,
  acknowledged INTEGER NOT NULL DEFAULT 0 CHECK (acknowledged IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tasks_phase_id ON tasks(phase_id);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
CREATE INDEX IF NOT EXISTS idx_task_logs_task_id ON task_logs(task_id);
CREATE INDEX IF NOT EXISTS idx_approvals_task_id ON approvals(task_id);
CREATE INDEX IF NOT EXISTS idx_user_events_ack ON user_events(acknowledged);
`;

export function openSqliteDatabase(roadmapDir: string): DatabaseSync {
  mkdirSync(roadmapDir, { recursive: true });
  const dbPath = join(roadmapDir, STATE_DB_FILENAME);
  const db = new DatabaseSync(dbPath);

  try {
    // Configure busy_timeout BEFORE any write-locking PRAGMA or DDL
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA synchronous = NORMAL;');
    db.exec(SCHEMA_SQL);
    seedDefaultMeta(db);
    return db;
  } catch (error) {
    db.close();
    throw new StorageIntegrityError(
      `Failed to initialize SQLite database at ${dbPath}: ${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  }
}

function seedDefaultMeta(db: DatabaseSync): void {
  const defaultEntries: ReadonlyArray<readonly [string, string]> = [
    ['projectName', DEFAULT_PROJECT_SETTINGS.projectName],
    ['maxRetryWarning', String(DEFAULT_PROJECT_SETTINGS.maxRetryWarning)],
    ['stuckTaskMinutes', String(DEFAULT_PROJECT_SETTINGS.stuckTaskMinutes)],
    ['agentIdleMinutes', String(DEFAULT_PROJECT_SETTINGS.agentIdleMinutes)],
    ['approvalWaitSec', String(DEFAULT_PROJECT_SETTINGS.approvalWaitSec)],
  ];

  const existingRows = db.prepare('SELECT key FROM project_meta').all() as Array<{ key?: unknown }>;
  const existingKeys = new Set(
    existingRows
      .map((row) => (typeof row.key === 'string' ? row.key : null))
      .filter((key): key is string => key !== null),
  );

  const missing = defaultEntries.filter(([key]) => !existingKeys.has(key));
  if (missing.length === 0) {
    return;
  }

  runInTransaction(db, () => {
    const insertMeta = db.prepare(
      'INSERT OR IGNORE INTO project_meta (key, value) VALUES (?, ?)',
    );
    for (const [key, value] of missing) {
      insertMeta.run(key, value);
    }
  });
}

export function runReadTransaction<T>(db: DatabaseSync, operation: () => T): T {
  db.exec('BEGIN DEFERRED');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback errors if transaction was already aborted.
    }
    if (
      error instanceof StorageValidationError ||
      error instanceof EntityNotFoundError ||
      error instanceof StorageIntegrityError
    ) {
      throw error;
    }
    throw new StorageIntegrityError(
      `SQLite read transaction failed: ${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  }
}

export function runInTransaction<T>(db: DatabaseSync, operation: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback errors if transaction was already aborted by SQLite.
    }
    if (
      error instanceof StorageValidationError ||
      error instanceof EntityNotFoundError ||
      error instanceof StorageIntegrityError
    ) {
      throw error;
    }
    throw new StorageIntegrityError(
      `SQLite transaction failed: ${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  }
}
