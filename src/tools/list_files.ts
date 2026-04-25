import type { Config } from "../config.js";
import { findProject } from "../config.js";
import { walkProject } from "../walker.js";

export async function listFiles(
  cfg: Config,
  args: { pattern: string; project?: string },
): Promise<{ project: string; path: string }[]> {
  const projects = args.project ? [findProject(cfg, args.project)] : cfg.projects;
  const results: { project: string; path: string }[] = [];
  for (const p of projects) {
    const files = await walkProject(p, args.pattern);
    for (const f of files) results.push({ project: p.name, path: f });
  }
  return results;
}
