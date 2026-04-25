#!/usr/bin/env node
import { loadConfig } from "./config.js";
import { openDb } from "./db.js";
import { reindexProjectFull } from "./indexer.js";

const cfg = loadConfig();
const db = openDb();
const t0 = Date.now();
let totalFiles = 0;
let totalChunks = 0;
let totalErrors = 0;

for (const project of cfg.projects) {
  process.stderr.write(`indexing ${project.name} (${project.root})...\n`);
  const stats = await reindexProjectFull(db, project);
  process.stderr.write(`  ${stats.filesIndexed} files, ${stats.chunksIndexed} chunks`);
  if (stats.errors.length > 0) process.stderr.write(`, ${stats.errors.length} errors`);
  process.stderr.write("\n");
  for (const e of stats.errors) {
    process.stderr.write(`    ${e.path}: ${e.error}\n`);
  }
  totalFiles += stats.filesIndexed;
  totalChunks += stats.chunksIndexed;
  totalErrors += stats.errors.length;
}

const dt = ((Date.now() - t0) / 1000).toFixed(1);
process.stderr.write(
  `done: ${totalFiles} files, ${totalChunks} chunks, ${totalErrors} errors in ${dt}s\n`,
);
db.close();
