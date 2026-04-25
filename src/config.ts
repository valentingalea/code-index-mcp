import fs from "fs";
import os from "os";
import path from "path";
import { z } from "zod";

const ProjectInput = z.object({
  name: z.string().min(1),
  root: z.string().min(1),
  include: z.array(z.string()).optional(),
  exclude: z.array(z.string()).optional(),
});

const ConfigInput = z.object({ projects: z.array(ProjectInput) });

export const DEFAULT_INCLUDE = ["**/*.{js,jsx,mjs,cjs,ts,tsx,html,htm}"];
export const DEFAULT_EXCLUDE = [
  "**/node_modules/**",
  "**/dist/**",
  "**/build/**",
  "**/.git/**",
  "**/.next/**",
  "**/coverage/**",
  "**/*.min.js",
  "**/*.map",
  "**/package-lock.json",
  "**/yarn.lock",
  "**/pnpm-lock.yaml",
];

export interface Project {
  name: string;
  root: string;
  include: string[];
  exclude: string[];
}

export interface Config {
  projects: Project[];
  configPath: string;
}

export const CONFIG_PATH = path.join(os.homedir(), ".config/code-index-mcp/config.json");

const expandHome = (p: string): string =>
  p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p;

export function loadConfig(configPath: string = CONFIG_PATH): Config {
  if (!fs.existsSync(configPath)) {
    throw new Error(
      `config not found: ${configPath}\n` +
        `Create it with the example shape:\n${exampleText()}`,
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(configPath, "utf8"));
  } catch (e) {
    throw new Error(`config parse error in ${configPath}: ${(e as Error).message}`);
  }
  const parsed = ConfigInput.parse(raw);
  const seen = new Set<string>();
  const projects: Project[] = parsed.projects.map((p) => {
    if (seen.has(p.name)) throw new Error(`duplicate project name: ${p.name}`);
    seen.add(p.name);
    const root = path.resolve(expandHome(p.root));
    if (!fs.existsSync(root)) {
      throw new Error(`project "${p.name}" root does not exist: ${root}`);
    }
    return {
      name: p.name,
      root,
      include: p.include ?? DEFAULT_INCLUDE,
      exclude: [...DEFAULT_EXCLUDE, ...(p.exclude ?? [])],
    };
  });
  return { projects, configPath };
}

export function findProject(cfg: Config, name: string): Project {
  const p = cfg.projects.find((x) => x.name === name);
  if (!p) {
    const known = cfg.projects.map((x) => x.name).join(", ") || "(none)";
    throw new Error(`unknown project: ${name}. Configured: ${known}`);
  }
  return p;
}

function exampleText(): string {
  return JSON.stringify(
    {
      projects: [
        {
          name: "myproject",
          root: "~/path/to/project",
          include: ["**/*.{js,ts,html}"],
          exclude: ["docs/**"],
        },
      ],
    },
    null,
    2,
  );
}
