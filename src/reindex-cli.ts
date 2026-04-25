#!/usr/bin/env node
import { loadConfig } from "./config.js";
import { openDb } from "./db.js";
import { reindexProjectIncremental, reindexProjectFull } from "./indexer.js";

const argv = process.argv.slice(2);
const full = argv.includes("--full");
const prune = argv.includes("--prune");

const cfg = loadConfig();
const db = openDb();
const t0 = Date.now();
const total = { files: 0, chunks: 0, unchanged: 0, deleted: 0, errors: 0 };

const mode = full ? "full" : "incremental";
const flags = prune ? " + prune" : "";

for (const project of cfg.projects) {
  process.stderr.write(`indexing ${project.name} (${mode}${flags})...\n`);
  const stats = full
    ? await reindexProjectFull(db, project)
    : await reindexProjectIncremental(db, project, { prune });
  process.stderr.write(
    `  ${stats.filesIndexed} updated, ${stats.unchanged} unchanged, ${stats.deleted} deleted, ${stats.chunksIndexed} chunks`,
  );
  if (stats.errors.length > 0) process.stderr.write(`, ${stats.errors.length} errors`);
  process.stderr.write("\n");
  for (const e of stats.errors) process.stderr.write(`    ${e.path}: ${e.error}\n`);
  total.files += stats.filesIndexed;
  total.chunks += stats.chunksIndexed;
  total.unchanged += stats.unchanged;
  total.deleted += stats.deleted;
  total.errors += stats.errors.length;
}

const dt = ((Date.now() - t0) / 1000).toFixed(1);
process.stderr.write(
  `done: ${total.files} updated, ${total.unchanged} unchanged, ${total.deleted} deleted, ${total.chunks} chunks, ${total.errors} errors in ${dt}s\n`,
);
db.close();
