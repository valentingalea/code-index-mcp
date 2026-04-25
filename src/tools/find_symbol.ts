import type { Database } from "better-sqlite3";
import type { Config } from "../config.js";
import { findProject } from "../config.js";

export interface SymbolResult {
  project: string;
  path: string;
  start_line: number;
  end_line: number;
  symbol_name: string;
  symbol_kind: string;
  one_line_summary: string;
}

export function findSymbol(
  db: Database,
  cfg: Config,
  args: { name: string; project?: string },
): SymbolResult[] {
  const project = args.project ? findProject(cfg, args.project) : null;
  const params = {
    exact: args.name,
    prefix: `${args.name}%`,
    sub: `%${args.name}%`,
    project: project ? project.name : null,
  };
  const rows = db
    .prepare(
      `
      SELECT f.project AS project, f.path AS path,
             c.start_line AS start_line, c.end_line AS end_line,
             c.symbol_name AS symbol_name, c.symbol_kind AS symbol_kind,
             c.summary AS summary,
             CASE
               WHEN c.symbol_name = :exact THEN 0
               WHEN c.symbol_name LIKE :prefix THEN 1
               ELSE 2
             END AS rank
      FROM chunks c
      JOIN files f ON f.id = c.file_id
      WHERE c.symbol_kind != 'file_header'
        AND (c.symbol_name = :exact OR c.symbol_name LIKE :prefix OR c.symbol_name LIKE :sub)
        AND (:project IS NULL OR f.project = :project)
      ORDER BY rank, f.project, f.path, c.start_line
      LIMIT 50
      `,
    )
    .all(params) as Array<{
      project: string;
      path: string;
      start_line: number;
      end_line: number;
      symbol_name: string;
      symbol_kind: string;
      summary: string;
      rank: number;
    }>;

  return rows.map((r) => ({
    project: r.project,
    path: r.path,
    start_line: r.start_line,
    end_line: r.end_line,
    symbol_name: r.symbol_name,
    symbol_kind: r.symbol_kind,
    one_line_summary: r.summary,
  }));
}
