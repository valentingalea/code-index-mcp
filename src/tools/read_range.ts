import fs from "fs";
import path from "path";
import type { Config } from "../config.js";

const CONTEXT_LINES = 3;

export interface ReadResult {
  path: string;
  start_line: number;
  end_line: number;
  context_start_line: number;
  context_end_line: number;
  total_lines: number;
  content: string;
}

export function readRange(
  cfg: Config,
  args: { path: string; start_line: number; end_line: number },
): ReadResult {
  const abs = path.resolve(args.path);
  if (!isInProject(abs, cfg)) {
    throw new Error(
      `path is not under any configured project root: ${abs}. Configured roots: ${cfg.projects.map((p) => p.root).join(", ")}`,
    );
  }
  if (!fs.existsSync(abs)) throw new Error(`file not found: ${abs}`);
  if (args.start_line > args.end_line) {
    throw new Error(`start_line (${args.start_line}) > end_line (${args.end_line})`);
  }

  const source = fs.readFileSync(abs, "utf8");
  const lines = source.split("\n");
  const total = lines.length;
  const effEnd = Math.min(total, args.end_line);
  const effStart = Math.min(total, args.start_line);
  const ctxStart = Math.max(1, effStart - CONTEXT_LINES);
  const ctxEnd = Math.min(total, effEnd + CONTEXT_LINES);

  const out: string[] = [];
  const padWidth = String(ctxEnd).length;
  for (let i = ctxStart; i <= ctxEnd; i++) {
    const text = lines[i - 1] ?? "";
    const marker = i >= effStart && i <= effEnd ? "→" : " ";
    out.push(`${marker} ${String(i).padStart(padWidth)}  ${text}`);
  }

  return {
    path: abs,
    start_line: effStart,
    end_line: effEnd,
    context_start_line: ctxStart,
    context_end_line: ctxEnd,
    total_lines: total,
    content: out.join("\n"),
  };
}

function isInProject(abs: string, cfg: Config): boolean {
  return cfg.projects.some((p) => abs === p.root || abs.startsWith(p.root + path.sep));
}
