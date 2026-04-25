import path from "path";
import type { Config } from "../config.js";
import { findProject } from "../config.js";
import { walkProject } from "../walker.js";

interface DirNode {
  name: string;
  files: number;
  dirs: DirNode[];
}

export async function projectStructure(
  cfg: Config,
  args: { project: string; max_depth?: number },
): Promise<{ project: string; root: string; total_files: number; tree: DirNode }> {
  const project = findProject(cfg, args.project);
  const maxDepth = args.max_depth ?? 3;
  const files = await walkProject(project);
  const root: DirNode = { name: ".", files: 0, dirs: [] };
  for (const abs of files) {
    const rel = path.relative(project.root, abs);
    const parts = rel.split(path.sep);
    let node = root;
    for (let i = 0; i < parts.length - 1 && i < maxDepth; i++) {
      const dirName = parts[i]!;
      let child = node.dirs.find((d) => d.name === dirName);
      if (!child) {
        child = { name: dirName, files: 0, dirs: [] };
        node.dirs.push(child);
      }
      node = child;
    }
    node.files++;
  }
  sortTree(root);
  return { project: project.name, root: project.root, total_files: files.length, tree: root };
}

function sortTree(node: DirNode): void {
  node.dirs.sort((a, b) => a.name.localeCompare(b.name));
  for (const d of node.dirs) sortTree(d);
}
