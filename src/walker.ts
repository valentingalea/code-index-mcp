import { glob } from "glob";
import type { Project } from "./config.js";

export async function walkProject(
  project: Project,
  patternOverride?: string,
): Promise<string[]> {
  const patterns = patternOverride ? [patternOverride] : project.include;
  const files = new Set<string>();
  for (const pattern of patterns) {
    const matches = await glob(pattern, {
      cwd: project.root,
      ignore: project.exclude,
      nodir: true,
      dot: false,
      absolute: true,
    });
    for (const m of matches) files.add(m);
  }
  return [...files].sort();
}
