import type { Config } from "../config.js";

export function listProjects(cfg: Config): { name: string; root: string }[] {
  return cfg.projects.map((p) => ({ name: p.name, root: p.root }));
}
