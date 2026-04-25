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
  errors: { path: string; error: string }[];
}

export async function reindexProjectFull(
  db: Database,
  project: Project,
): Promise<IndexStats> {
  const stats: IndexStats = { filesIndexed: 0, chunksIndexed: 0, errors: [] };
  db.prepare("DELETE FROM files WHERE project = ?").run(project.name);

  const insertFile = db.prepare(
    "INSERT INTO files (project, path, mtime, hash) VALUES (?, ?, ?, ?)",
  );
  const insertChunk = db.prepare(`
    INSERT INTO chunks (file_id, symbol_name, symbol_kind, start_line, end_line, content_hash, summary)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const insertVec = db.prepare(
    "INSERT INTO vec_chunks(chunk_id, embedding) VALUES (?, ?)",
  );

  const files = await walkProject(project);
  for (const filePath of files) {
    try {
      const stat = fs.statSync(filePath);
      const source = fs.readFileSync(filePath, "utf8");
      const fileHash = sha16(source);
      const chunks = chunkFile(filePath, source);
      const vectors = chunks.length > 0 ? await embedTexts(chunks.map((c) => c.content)) : [];

      const txn = db.transaction(() => {
        const fileResult = insertFile.run(
          project.name,
          filePath,
          Math.floor(stat.mtimeMs),
          fileHash,
        );
        const fileId = fileResult.lastInsertRowid as number;
        for (let i = 0; i < chunks.length; i++) {
          const c = chunks[i]!;
          const r = insertChunk.run(
            fileId,
            c.symbolName,
            c.symbolKind,
            c.startLine,
            c.endLine,
            c.contentHash,
            c.summary,
          );
          const chunkId = r.lastInsertRowid as number;
          // sqlite-vec rejects plain JS numbers for the PK; BigInt forces a strict INTEGER bind.
          insertVec.run(BigInt(chunkId), vectorToBlob(vectors[i]!));
        }
      });
      txn();
      stats.filesIndexed++;
      stats.chunksIndexed += chunks.length;
    } catch (e) {
      stats.errors.push({ path: filePath, error: (e as Error).message });
    }
  }
  return stats;
}

function sha16(s: string): string {
  return crypto.createHash("sha256").update(s).digest("hex").slice(0, 16);
}
