import type { Database } from "better-sqlite3";
import type { Config } from "../config.js";
import { findProject } from "../config.js";
import { embedQuery, vectorToBlob } from "../embedder.js";

export interface SearchResult {
  project: string;
  path: string;
  start_line: number;
  end_line: number;
  symbol_name: string;
  symbol_kind: string;
  one_line_summary: string;
  distance: number;
}

export async function searchCode(
  db: Database,
  cfg: Config,
  args: { query: string; project?: string; top_k?: number },
): Promise<SearchResult[]> {
  const k = args.top_k ?? 5;
  const project = args.project ? findProject(cfg, args.project) : null;

  const queryVec = await embedQuery(args.query);
  const blob = vectorToBlob(queryVec);
  const fetchK = project ? Math.min(k * 8, 200) : k;

  const knnRows = db
    .prepare(
      `SELECT v.chunk_id AS chunk_id, v.distance AS distance
       FROM vec_chunks v
       WHERE v.embedding MATCH ? AND k = ?
       ORDER BY distance`,
    )
    .all(blob, fetchK) as Array<{ chunk_id: number; distance: number }>;

  if (knnRows.length === 0) return [];

  const ids = knnRows.map((r) => r.chunk_id);
  const placeholders = ids.map(() => "?").join(",");
  const params: (number | string)[] = [...ids];
  let projectClause = "";
  if (project) {
    projectClause = "AND f.project = ?";
    params.push(project.name);
  }

  const chunkRows = db
    .prepare(
      `SELECT c.id AS id, c.symbol_name AS symbol_name, c.symbol_kind AS symbol_kind,
              c.start_line AS start_line, c.end_line AS end_line, c.summary AS summary,
              f.project AS project, f.path AS path
       FROM chunks c JOIN files f ON f.id = c.file_id
       WHERE c.id IN (${placeholders}) ${projectClause}`,
    )
    .all(...params) as Array<{
      id: number;
      symbol_name: string;
      symbol_kind: string;
      start_line: number;
      end_line: number;
      summary: string;
      project: string;
      path: string;
    }>;

  const byId = new Map(chunkRows.map((r) => [r.id, r]));
  const results: SearchResult[] = [];
  for (const r of knnRows) {
    const c = byId.get(r.chunk_id);
    if (!c) continue;
    results.push({
      project: c.project,
      path: c.path,
      start_line: c.start_line,
      end_line: c.end_line,
      symbol_name: c.symbol_name,
      symbol_kind: c.symbol_kind,
      one_line_summary: c.summary,
      distance: Math.round(r.distance * 1000) / 1000,
    });
    if (results.length >= k) break;
  }
  return results;
}
