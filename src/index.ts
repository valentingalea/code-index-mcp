#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { loadConfig, type Config } from "./config.js";
import { openDb } from "./db.js";
import { listProjects } from "./tools/list_projects.js";
import { listFiles } from "./tools/list_files.js";
import { projectStructure } from "./tools/project_structure.js";
import { findSymbol } from "./tools/find_symbol.js";
import { searchCode } from "./tools/search_code.js";
import { readRange } from "./tools/read_range.js";
import { reindexProjectIncremental } from "./indexer.js";
import type { Database } from "better-sqlite3";

let cachedConfig: Config | null = null;
function getConfig(): Config {
  if (!cachedConfig) cachedConfig = loadConfig();
  return cachedConfig;
}

let cachedDb: Database | null = null;
function getDb(): Database {
  if (!cachedDb) cachedDb = openDb();
  return cachedDb;
}

type ToolResult = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
};

const json = (value: unknown): ToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
});

const errorResult = (e: unknown): ToolResult => ({
  content: [{ type: "text", text: `error: ${(e as Error).message}` }],
  isError: true,
});

function safe<A>(fn: (args: A) => Promise<ToolResult> | ToolResult) {
  return async (args: A): Promise<ToolResult> => {
    try {
      return await fn(args);
    } catch (e) {
      return errorResult(e);
    }
  };
}

const stub = (tool: string) =>
  async (): Promise<ToolResult> => ({
    content: [{ type: "text", text: `${tool}: not implemented yet` }],
    isError: true,
  });

const server = new McpServer({ name: "code-index-mcp", version: "0.1.0" });

server.registerTool(
  "search_code",
  {
    description:
      "Semantic search over indexed code via local bge-small embeddings + sqlite-vec KNN. Returns compact {project,path,start_line,end_line,symbol_name,symbol_kind,one_line_summary,distance} — never raw code. Use read_range to fetch source.",
    inputSchema: {
      query: z.string(),
      project: z.string().optional(),
      top_k: z.number().int().positive().default(5),
    },
  },
  safe(async (args: { query: string; project?: string; top_k?: number }) =>
    json(await searchCode(getDb(), getConfig(), args)),
  ),
);

server.registerTool(
  "find_symbol",
  {
    description:
      "Exact/fuzzy symbol-name lookup from the tree-sitter index. Returns up to 50 results ranked exact > prefix > substring. Same compact result shape as search_code.",
    inputSchema: { name: z.string(), project: z.string().optional() },
  },
  safe(async (args: { name: string; project?: string }) =>
    json(findSymbol(getDb(), getConfig(), args)),
  ),
);

server.registerTool(
  "list_files",
  {
    description:
      "Glob-based path listing across indexed projects (or one project if `project` is given). Replacement for `find`. Returns absolute paths.",
    inputSchema: { pattern: z.string(), project: z.string().optional() },
  },
  safe(async (args: { pattern: string; project?: string }) =>
    json(await listFiles(getConfig(), args)),
  ),
);

server.registerTool(
  "list_projects",
  { description: "Returns configured project names and their root paths.", inputSchema: {} },
  safe(async () => json(listProjects(getConfig()))),
);

server.registerTool(
  "project_structure",
  {
    description:
      "Returns directory tree with file counts up to max_depth. No file contents. File counts at the deepest visible node include any files below it.",
    inputSchema: {
      project: z.string(),
      max_depth: z.number().int().positive().default(3),
    },
  },
  safe(async (args: { project: string; max_depth?: number }) =>
    json(await projectStructure(getConfig(), args)),
  ),
);

server.registerTool(
  "read_range",
  {
    description:
      "The ONLY tool that returns actual code. Returns lines [start_line,end_line] plus ±3 lines of surrounding context, with line numbers and a → marker on requested lines. Path must be under a configured project root.",
    inputSchema: {
      path: z.string(),
      start_line: z.number().int().positive(),
      end_line: z.number().int().positive(),
    },
  },
  safe(async (args: { path: string; start_line: number; end_line: number }) =>
    json(readRange(getConfig(), args)),
  ),
);

server.registerTool(
  "reindex",
  {
    description:
      "Incremental reindex of all configured projects. Skips files whose mtime+content hash are unchanged; re-embeds only files whose content changed. With prune=true (default), drops index rows for files that no longer exist on disk. Use after creating/editing/deleting files outside Claude Code.",
    inputSchema: { prune: z.boolean().default(true) },
  },
  safe(async (args: { prune?: boolean }) => {
    const cfg = getConfig();
    const db = getDb();
    const total = { files_updated: 0, chunks: 0, unchanged: 0, deleted: 0, errors: 0 };
    for (const project of cfg.projects) {
      const stats = await reindexProjectIncremental(db, project, { prune: args.prune });
      total.files_updated += stats.filesIndexed;
      total.chunks += stats.chunksIndexed;
      total.unchanged += stats.unchanged;
      total.deleted += stats.deleted;
      total.errors += stats.errors.length;
    }
    return json(total);
  }),
);

await server.connect(new StdioServerTransport());
