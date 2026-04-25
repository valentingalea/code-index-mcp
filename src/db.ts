import Database, { type Database as DB } from "better-sqlite3";
import fs from "fs";
import os from "os";
import path from "path";
import * as sqliteVec from "sqlite-vec";

export const DB_DIR = path.join(os.homedir(), ".local/share/code-index-mcp");
export const DB_PATH = path.join(DB_DIR, "index.db");
export const EMBEDDING_DIM = 384;

export function openDb(dbPath: string = DB_PATH): DB {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  sqliteVec.load(db);
  migrate(db);
  return db;
}

function migrate(db: DB): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS files (
      id INTEGER PRIMARY KEY,
      project TEXT NOT NULL,
      path TEXT NOT NULL UNIQUE,
      mtime INTEGER NOT NULL,
      hash TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_files_project ON files(project);

    CREATE TABLE IF NOT EXISTS chunks (
      id INTEGER PRIMARY KEY,
      file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
      symbol_name TEXT NOT NULL,
      symbol_kind TEXT NOT NULL,
      start_line INTEGER NOT NULL,
      end_line INTEGER NOT NULL,
      content_hash TEXT NOT NULL,
      summary TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chunks_file ON chunks(file_id);
    CREATE INDEX IF NOT EXISTS idx_chunks_name ON chunks(symbol_name);
  `);
  db.exec(
    `CREATE VIRTUAL TABLE IF NOT EXISTS vec_chunks USING vec0(
      chunk_id INTEGER PRIMARY KEY,
      embedding float[${EMBEDDING_DIM}]
    );`,
  );
}
