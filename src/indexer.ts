import fs from "fs";
import crypto from "crypto";
import type { Database } from "better-sqlite3";
import type { Project } from "./config.js";
import { walkProject } from "./walker.js";
import { chunkFile } from "./chunker.js";
import { embedTexts, vectorToBlob } from "./embedder.js";

export interface IndexStats {
  filesIndexed: number;
  chunksIndexed: number;
  unchanged: number;
  deleted: number;
  errors: { path: string; error: string }[];
}

export async function reindexProjectIncremental(
  db: Database,
  project: Project,
  options: { prune?: boolean } = {},
): Promise<IndexStats> {
  const stats: IndexStats = {
    filesIndexed: 0,
    chunksIndexed: 0,
    unchanged: 0,
    deleted: 0,
    errors: [],
  };
  const stmts = prepareStmts(db);

  const files = await walkProject(project);
  const fileSet = new Set(files);

  const existing = db
    .prepare("SELECT id, path, mtime, hash FROM files WHERE project = ?")
    .all(project.name) as Array<{ id: number; path: string; mtime: number; hash: string }>;
  const existingByPath = new Map(existing.map((e) => [e.path, e]));

  for (const filePath of files) {
    try {
      const stat = fs.statSync(filePath);
      const mtime = Math.floor(stat.mtimeMs);
      const old = existingByPath.get(filePath);

      if (old && old.mtime === mtime) {
        stats.unchanged++;
        continue;
      }

      const source = fs.readFileSync(filePath, "utf8");
      const fileHash = sha16(source);

      if (old && old.hash === fileHash) {
        stmts.touchMtime.run(mtime, old.id);
        stats.unchanged++;
        continue;
      }

      const chunks = chunkFile(filePath, source);
      const vectors = chunks.length > 0 ? await embedTexts(chunks.map((c) => c.content)) : [];

      const tx = db.transaction(() => {
        let fileId: number;
        if (old) {
          stmts.deleteVecForFile.run(old.id);
          stmts.deleteChunks.run(old.id);
          stmts.updateFile.run(mtime, fileHash, old.id);
          fileId = old.id;
        } else {
          const r = stmts.insertFile.run(project.name, filePath, mtime, fileHash);
          fileId = Number(r.lastInsertRowid);
        }
        for (let i = 0; i < chunks.length; i++) {
          const c = chunks[i]!;
          const cr = stmts.insertChunk.run(
            fileId,
            c.symbolName,
            c.symbolKind,
            c.startLine,
            c.endLine,
            c.contentHash,
            c.summary,
          );
          // sqlite-vec rejects plain JS numbers for the PK; BigInt forces a strict INTEGER bind.
          stmts.insertVec.run(BigInt(cr.lastInsertRowid as number), vectorToBlob(vectors[i]!));
        }
      });
      tx();

      stats.filesIndexed++;
      stats.chunksIndexed += chunks.length;
    } catch (e) {
      stats.errors.push({ path: filePath, error: (e as Error).message });
    }
  }

  if (options.prune) {
    for (const e of existing) {
      if (!fileSet.has(e.path)) {
        const tx = db.transaction(() => {
          stmts.deleteVecForFile.run(e.id);
          stmts.deleteFile.run(e.id);
        });
        tx();
        stats.deleted++;
      }
    }
  }

  return stats;
}

export async function reindexProjectFull(db: Database, project: Project): Promise<IndexStats> {
  const tx = db.transaction(() => {
    db.prepare(
      `DELETE FROM vec_chunks WHERE chunk_id IN (
         SELECT c.id FROM chunks c JOIN files f ON f.id = c.file_id WHERE f.project = ?
       )`,
    ).run(project.name);
    db.prepare("DELETE FROM files WHERE project = ?").run(project.name);
  });
  tx();
  return reindexProjectIncremental(db, project);
}

function prepareStmts(db: Database) {
  return {
    insertFile: db.prepare(
      "INSERT INTO files (project, path, mtime, hash) VALUES (?, ?, ?, ?)",
    ),
    updateFile: db.prepare("UPDATE files SET mtime = ?, hash = ? WHERE id = ?"),
    touchMtime: db.prepare("UPDATE files SET mtime = ? WHERE id = ?"),
    deleteFile: db.prepare("DELETE FROM files WHERE id = ?"),
    insertChunk: db.prepare(`
      INSERT INTO chunks (file_id, symbol_name, symbol_kind, start_line, end_line, content_hash, summary)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `),
    deleteChunks: db.prepare("DELETE FROM chunks WHERE file_id = ?"),
    insertVec: db.prepare("INSERT INTO vec_chunks(chunk_id, embedding) VALUES (?, ?)"),
    deleteVecForFile: db.prepare(
      "DELETE FROM vec_chunks WHERE chunk_id IN (SELECT id FROM chunks WHERE file_id = ?)",
    ),
  };
}

function sha16(s: string): string {
  return crypto.createHash("sha256").update(s).digest("hex").slice(0, 16);
}
