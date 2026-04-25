#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const notImpl = (tool: string) => async () => ({
  content: [{ type: "text" as const, text: `${tool}: not implemented (checkpoint 1 stub)` }],
  isError: true,
});

const server = new McpServer({ name: "code-index-mcp", version: "0.1.0" });

server.registerTool(
  "search_code",
  {
    description:
      "Semantic search over indexed code. Returns compact {path,start_line,end_line,symbol_name,one_line_summary} — never raw code. Use read_range to fetch source.",
    inputSchema: {
      query: z.string(),
      project: z.string().optional(),
      top_k: z.number().int().positive().default(5),
    },
  },
  notImpl("search_code"),
);

server.registerTool(
  "find_symbol",
  {
    description:
      "Exact/fuzzy symbol-name lookup from the tree-sitter index. Same compact result shape as search_code.",
    inputSchema: { name: z.string(), project: z.string().optional() },
  },
  notImpl("find_symbol"),
);

server.registerTool(
  "list_files",
  {
    description: "Glob-based path listing across indexed projects. Replacement for `find`.",
    inputSchema: { pattern: z.string(), project: z.string().optional() },
  },
  notImpl("list_files"),
);

server.registerTool(
  "list_projects",
  { description: "Returns configured project names and their root paths.", inputSchema: {} },
  notImpl("list_projects"),
);

server.registerTool(
  "project_structure",
  {
    description: "Returns directory tree with file counts. No file contents.",
    inputSchema: {
      project: z.string(),
      max_depth: z.number().int().positive().default(3),
    },
  },
  notImpl("project_structure"),
);

server.registerTool(
  "read_range",
  {
    description:
      "The ONLY tool that returns actual code. Returns lines [start_line,end_line] plus ±3 lines of surrounding context.",
    inputSchema: {
      path: z.string(),
      start_line: z.number().int().positive(),
      end_line: z.number().int().positive(),
    },
  },
  notImpl("read_range"),
);

server.registerTool(
  "reindex",
  {
    description:
      "Trigger an incremental reindex of all configured projects. Use after creating/editing files outside of Claude Code.",
    inputSchema: {},
  },
  notImpl("reindex"),
);

await server.connect(new StdioServerTransport());
