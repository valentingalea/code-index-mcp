import fs from "fs";
import crypto from "crypto";
import type { Database } from "better-sqlite3";
import type { Project } from "./config.js";
import { walkProject } from "./walker.js";
import { chunkFile } from "./chunker.js";

export interface IndexStats {
  filesIndexed: number;
  chunksIndexed: number;
  errors: { path: string; error: string }[];
}

export async function reindexProjectFull(db: Database, project: Project): Promise<IndexStats> {
  const stats: IndexStats = { filesIndexed: 0, chunksIndexed: 0, errors: [] };
  db.prepare("DELETE FROM files WHERE project = ?").run(project.name);

  const insertFile = db.prepare(
    "INSERT INTO files (project, path, mtime, hash) VALUES (?, ?, ?, ?)",
  );
  const insertChunk = db.prepare(`
    INSERT INTO chunks (file_id, symbol_name, symbol_kind, start_line, end_line, content_hash, summary)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const indexOne = db.transaction((filePath: string) => {
    const stat = fs.statSync(filePath);
    const source = fs.readFileSync(filePath, "utf8");
    const fileHash = sha16(source);
    const chunks = chunkFile(filePath, source);
    const result = insertFile.run(project.name, filePath, Math.floor(stat.mtimeMs), fileHash);
    const fileId = result.lastInsertRowid as number;
    for (const c of chunks) {
      insertChunk.run(
        fileId,
        c.symbolName,
        c.symbolKind,
        c.startLine,
        c.endLine,
        c.contentHash,
        c.summary,
      );
    }
    stats.filesIndexed++;
    stats.chunksIndexed += chunks.length;
  });

  const files = await walkProject(project);
  for (const f of files) {
    try {
      indexOne(f);
    } catch (e) {
      stats.errors.push({ path: f, error: (e as Error).message });
    }
  }
  return stats;
}

function sha16(s: string): string {
  return crypto.createHash("sha256").update(s).digest("hex").slice(0, 16);
}
