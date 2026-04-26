# code-index-mcp — Architecture & Operator Guide

A local Claude Code MCP server that indexes coding projects on a single machine and exposes seven search/read tools. Designed to displace shell `grep`/`find`/`rg`/`ag` and large `Read` calls in long agentic sessions, where exploration phases otherwise burn 14–29% of the context budget on full-file reads.

The original brief lives at [`Initial-Prompt.txt`](./Initial-Prompt.txt). Divergences from that brief are flagged in [§ Divergences from `Initial-Prompt.txt`](#divergences-from-initial-prompttxt).

## Operator quick reference

| | |
|---|---|
| **Repo** | `~/code-index-mcp/` |
| **Build** | `npm run build` (TS → `dist/`) |
| **Reindex** | `npm run reindex` (incremental) · `-- --full` · `-- --prune` |
| **Run** | `node dist/index.js` (stdio MCP server; Claude Code spawns it) |
| **Config** | `~/.config/code-index-mcp/config.json` |
| **DB** | `~/.local/share/code-index-mcp/index.db` (SQLite + sqlite-vec) |
| **Model cache** | `~/.cache/code-index-mcp/models/` (~34 MB) |
| **Tools exposed** | `search_code`, `find_symbol`, `list_files`, `list_projects`, `project_structure`, `read_range`, `reindex` |
| **Source size** | 1109 LoC TypeScript across 15 files |

## File layout

```
code-index-mcp/
├── Initial-Prompt.txt         # original spec — verbatim
├── AGENTS.md                  # this doc
├── package.json               # type: module; bin: dist/index.js
├── tsconfig.json              # NodeNext, strict, target ES2022, dist/
├── src/
│   ├── index.ts               # MCP server entry; stdio transport; registers all 7 tools
│   ├── config.ts              # zod-validated JSON config loader; default include/exclude globs
│   ├── walker.ts              # glob-based filesystem walk respecting include/exclude
│   ├── db.ts                  # better-sqlite3 + sqlite-vec; schema + migrations
│   ├── chunker.ts             # tree-sitter symbol extraction for JS/TS/HTML
│   ├── embedder.ts            # @xenova/transformers; lazy-loaded bge-small-en-v1.5
│   ├── indexer.ts             # walk → hash → chunk → embed → upsert (incremental + full)
│   ├── reindex-cli.ts         # CLI entry for `npm run reindex` (--full, --prune)
│   ├── types.d.ts             # ambient module shims for untyped tree-sitter grammars
│   └── tools/
│       ├── search_code.ts     # query embed → vec0 KNN → join chunks/files
│       ├── find_symbol.ts     # exact > prefix > substring SQL ranking
│       ├── list_files.ts      # glob over project roots
│       ├── list_projects.ts   # configured projects passthrough
│       ├── project_structure.ts  # directory tree with file counts
│       └── read_range.ts      # the only tool returning code; sandboxed; ±3 ctx
└── examples/
    ├── claude-mcp-config.json # mcpServers snippet for ~/.claude.json or .mcp.json
    ├── claude-permissions.json # permissions.deny snippet for settings.json
    └── CLAUDE.md.template     # drop-in agent-instruction file for indexed projects
```

## Setup

### 1. Build

```bash
cd ~/code-index-mcp
npm install --legacy-peer-deps    # see § Known gotchas — peer-dep conflict
npm run build
```

`--legacy-peer-deps` is mandatory: `tree-sitter-html@0.23.2` peers `tree-sitter@^0.21` while the JS/TS grammars want `^0.22`. Native ABI is compatible; npm's strict resolution is not.

### 2. Configure indexed projects

Create `~/.config/code-index-mcp/config.json`:

```json
{
  "projects": [
    {
      "name": "myproject",
      "root": "/abs/or/~/relative/path",
      "include": ["**/*.{js,ts,html}"],
      "exclude": ["**/lib/**", "docs/**"]
    }
  ]
}
```

- `name` — free-form ID; used as the `project` filter in tool args. Must be unique.
- `root` — absolute or `~`-relative; resolved to absolute on load.
- `include` (optional) — defaults to `**/*.{js,jsx,mjs,cjs,ts,tsx,html,htm}`.
- `exclude` (optional) — *added on top of* the built-in defaults (`**/node_modules/**`, `**/dist/**`, `**/build/**`, `**/.git/**`, `**/.next/**`, `**/coverage/**`, `**/*.min.js`, `**/*.map`, `**/package-lock.json`, `**/yarn.lock`, `**/pnpm-lock.yaml`).

Missing-config or invalid-shape errors surface as a compact error response on the first tool call (lazy-loaded), not at server startup.

### 3. Initial reindex

```bash
npm run reindex          # incremental — but DB is empty, so it's a full first pass
```

First run downloads `Xenova/bge-small-en-v1.5` (~34 MB) into `~/.cache/code-index-mcp/models/`, then embeds all chunks. CPU-only; ~19 chunks/sec on a typical x64 machine. For ~1000 chunks expect ~50 s. Subsequent incremental runs touch only changed files.

### 4. Register the server with Claude Code

User-scope (one server, available everywhere):
```bash
claude mcp add --scope user code-index node ~/code-index-mcp/dist/index.js
```

Project-scope (`.mcp.json` at repo root) is also fine. The `examples/claude-mcp-config.json` file shows the JSON shape if you'd rather hand-edit.

### 5. Wire up agent enforcement

Drop `examples/CLAUDE.md.template` into each indexed project (or merge into an existing `CLAUDE.md`) to put a strict tool-priority policy in front of every Claude session. Pair with `permissions.deny` rules from `examples/claude-permissions.json` to hard-block shell search:

```json
{ "permissions": { "deny": [
  "Bash(grep:*)", "Bash(find:*)", "Bash(rg:*)", "Bash(ag:*)",
  "Grep", "Glob"
] } }
```

The `Grep` and `Glob` entries cover Claude Code's *built-in* tools (separate from shell `grep`/`find`). Without them the deny is incomplete — agent will simply switch to the in-process tool.

## How it works

### Indexing data flow

```
walkProject(project)        glob include/exclude → absolute paths
   │
   ▼  for each file
read + sha256[:16]          mtime + content hash for change detection
   │
   ▼  three-tier skip
   ├── mtime unchanged                               → skip
   ├── mtime changed but content hash same           → bump mtime, skip
   └── content hash differs                          → re-chunk
   │
   ▼  re-chunk path
chunkFile(path, source)     tree-sitter → symbol chunks + 1 file_header
   │
   ▼
embedTexts(chunks)          batched bge-small forward pass; 384-dim vectors
   │
   ▼  inside one DB transaction
DELETE vec_chunks WHERE chunk_id IN (chunks of this file)
DELETE chunks WHERE file_id = ?
UPDATE files SET mtime, hash WHERE id = ?   (or INSERT if new)
INSERT chunks (×N)
INSERT vec_chunks (×N)      embedding stored as float32 BLOB
```

`vec_chunks` has no FK to `chunks` (sqlite-vec virtual table semantics), so vec rows are explicitly deleted *before* the chunks are deleted — order matters.

With `--prune`, after the file loop a second pass drops files whose path is no longer on disk (vec rows first, then files row, which cascades to chunks via FK).

### Search data flow (`search_code`)

```
embedQuery(query)            bge prefix: "Represent this sentence for searching
                             relevant passages: " + query → 384-dim vector
   │
   ▼
SELECT v.chunk_id, v.distance
  FROM vec_chunks v
  WHERE v.embedding MATCH ? AND k = ?    ← sqlite-vec KNN
  ORDER BY distance
   │  (over-fetches when project filter present)
   ▼
SELECT … FROM chunks JOIN files
  WHERE chunks.id IN (...) [AND files.project = ?]
   │
   ▼
preserve KNN order; trim to top_k        compact { project, path, lines,
                                           symbol_name, symbol_kind,
                                           one_line_summary, distance }
```

`find_symbol` is simpler — single SQL with a CASE expression for exact > prefix > substring ranking, capped at 50, `file_header` chunks excluded.

### Schema (DB version 1)

```sql
files (id INTEGER PK, project TEXT, path TEXT UNIQUE, mtime INT, hash TEXT)
  index: idx_files_project

chunks (id INTEGER PK,
        file_id REFERENCES files(id) ON DELETE CASCADE,
        symbol_name TEXT, symbol_kind TEXT,
        start_line INT, end_line INT,
        content_hash TEXT, summary TEXT)
  indexes: idx_chunks_file, idx_chunks_name

vec_chunks (USING vec0(
  chunk_id INTEGER PRIMARY KEY,
  embedding float[384]
))
```

`PRAGMA journal_mode = WAL` and `PRAGMA foreign_keys = ON` are set at every connection open.

### Chunking strategy

`src/chunker.ts` walks the tree-sitter AST and emits one chunk per:

- top-level `function_declaration`, `generator_function_declaration`
- `class_declaration` (qualified methods like `ClassName.methodName` are emitted from inner `method_definition` nodes — class context tracked on a stack)
- `variable_declarator` whose value is `arrow_function` / `function_expression` (covers `const foo = () => {}` and `const bar = function () {}`)
- TS-only: `interface_declaration`, `type_alias_declaration`, `enum_declaration`
- Plus exactly one `file_header` chunk per file containing everything from line 1 up to (but excluding) the first symbol's start line — so imports + top-level constants stay searchable

A function-depth counter (`fnDepth`) suppresses *nested* function/method emissions: `function inner() {}` inside another function body is not chunked separately. Class methods still emit because the class body is at fnDepth 0.

HTML files use the same JS extractor on the body of every `script_element`. Line numbers are offset by the script's `startPosition.row` so the resulting chunk lines map back to positions in the HTML file (not the inner script). HTML files with no `<script>` produce zero chunks.

Each chunk's `summary` is the first non-blank line of the chunk content, truncated to 120 chars — for symbol chunks this is effectively the signature line (e.g. `export function processFrame(maxStrength = 2) {`). No LLM is called.

### Embedding pipeline

- Model: `Xenova/bge-small-en-v1.5` — 384-dim, ONNX, ~34 MB on disk
- Loaded lazily on the *first* `search_code` call (or first `reindex` call). `find_symbol` and the filesystem-only tools never touch the embedder, so they stay instant in cold sessions.
- `pipeline("feature-extraction", model, { progress_callback })` with `pooling: "mean"` and `normalize: true` so cosine distance ≡ L2 distance on unit vectors
- Cache pinned via `transformers.env.cacheDir = "~/.cache/code-index-mcp/models"`
- Progress writes to `process.stderr` (never stdout — would corrupt stdio JSON-RPC)
- Query strings get the bge retrieval prefix (`"Represent this sentence for searching relevant passages: "`); chunk content is embedded as-is

### Tool semantics

| tool | input | output |
|---|---|---|
| `search_code` | `query`, optional `project`, `top_k` (default 5) | array of compact results sorted by distance |
| `find_symbol` | `name`, optional `project` | up to 50 results, exact > prefix > substring |
| `list_files` | `pattern`, optional `project` | absolute paths matching the glob |
| `list_projects` | — | `[{name, root}]` |
| `project_structure` | `project`, optional `max_depth` (default 3) | `{project, root, total_files, tree}` — files at the deepest visible node include any below it |
| `read_range` | `path`, `start_line`, `end_line` | line-numbered text with `→` marker on requested lines, ±3 lines context, `total_lines`. **Path must be under a configured project root** — otherwise rejected. |
| `reindex` | optional `prune` (default `true`) | totals across all projects |

Every tool is wrapped in `safe()` (in `src/index.ts`), which converts thrown errors into structured `isError: true` responses. The MCP server itself never crashes on a tool-level failure.

## Current state

- **Six checkpoints landed** (skeleton → filesystem tools → schema + chunking + `find_symbol` → embeddings + `search_code` → incremental + `read_range` + `reindex` tool → Claude Code wiring templates)
- **Performance** (CPU-only, x64; numbers are representative, not benchmarks):
  - Cold incremental no-op: ~0.3 s
  - Single-file edit incremental: ~0.6 s (a handful of chunks re-embedded)
  - Full re-embed: ~19 chunks/sec, so ~1000 chunks ≈ 50 s
  - First `search_code` per session: ~1–2 s embedder cold-start; instant after
- **Disk footprint**: SQLite index typically 1–3 MB per 1000 chunks; embedding model fixed at ~34 MB
- **Recommended Claude Code permissions** in indexed projects: `defaultMode: "bypassPermissions"` plus `Bash(grep:*) | Bash(find:*) | Bash(rg:*) | Bash(ag:*) | Grep | Glob` denied, so all code search must go through the MCP

## Known gotchas / lessons learned

1. **`--legacy-peer-deps` is required.** `tree-sitter-html@0.23.2` peers `tree-sitter@^0.21`; the JS/TS grammars want `^0.22`. Strict npm resolution fails. ABI is compatible in practice — revisit if grammars get bumped.
2. **`sqlite-vec` rejects plain JS numbers for the vec0 PK.** `INSERT INTO vec_chunks(chunk_id, embedding) VALUES (?, ?)` with `chunk_id` bound as a JS `number` fails with `Only integers are allows for primary key values on vec_chunks` (sqlite-vec's typo, verbatim). `BigInt(chunkId)` forces a strict INTEGER bind. There's a code comment in `src/indexer.ts` flagging this — do not "simplify" it back to `Number`.
3. **`vec_chunks` has no FK to `chunks`.** When updating or deleting a file's chunks, vec rows must be deleted *first* via subquery (`DELETE FROM vec_chunks WHERE chunk_id IN (SELECT id FROM chunks WHERE file_id = ?)`), then chunks. This ordering is encoded in the `prepareStmts` helper.
4. **stdio MCP is intolerant of stdout chatter.** The Transformers.js `progress_callback` defaults to `console.log` (stdout). Override with a custom callback that writes only to stderr — otherwise download progress bars corrupt the JSON-RPC frame.
5. **Built-in `Grep` / `Glob` are not blocked by `Bash(grep:*)` denies.** They're harness-provided tools, not shell commands. Both must be added to `permissions.deny` separately for the workflow enforcement to be airtight.
6. **The GPU is irrelevant.** Transformers.js on Node uses `onnxruntime-node` CPU. There's a CUDA build of onnxruntime-node, but Transformers.js doesn't wire it up cleanly, and bge-small embeds short chunks in single-digit ms on CPU anyway.
7. **Vendored libraries inflate the index.** A single bundled file like `three.module.js` (~16k lines) can balloon a project's chunk count by thousands of low-value matches. After adding a new project, run `project_structure` and `list_projects` then sanity-check the chunk count via `npm run reindex`'s output — anything that looks bloated probably needs a per-project `exclude` glob (`**/lib/**`, `**/vendor/**`, `**/dist/**`, etc.).
8. **HTML script line-number bookkeeping is easy to break.** When re-parsing a `<script>` body with the JS grammar, chunk line numbers must be offset by the raw_text node's `startPosition.row` so they map to HTML file lines (which is what `read_range` consumes). The current code does this correctly; if you ever refactor `chunker.ts`, write a test for an HTML file with a function inside a script tag.

## Divergences from `Initial-Prompt.txt`

| topic | brief said | as built | reason |
|---|---|---|---|
| Disallowed tools (C6) | `grep`, `find`, `rg`, `ag`, `cat`, `ls` | `grep`, `find`, `rg`, `ag`, plus built-in `Grep` / `Glob` | User explicitly opted out of denying `cat`/`ls` — they're routine non-search ops and denying them produces more harness friction than savings. Built-in `Grep`/`Glob` were added because they're a backdoor the brief didn't anticipate. |
| LoC budget | "≤1000 LoC if possible" | 1109 LoC | 9% over budget. Largely in `chunker.ts` (244 LoC) — the symbol-kind switch and HTML script re-parse are unavoidable. Could trim ~50 LoC by inlining helpers but readability would suffer. |
| Build dependency: `tree-sitter` | One version satisfies all grammars | `--legacy-peer-deps` required | Grammar peer-dep ranges are inconsistent; ABI is fine. Documented above. |
| `vec_chunks` schema | Brief showed `(id, file_id, symbol_name…) + virtual embedding table` | Brief's structure is preserved; `vec_chunks` declared with explicit `chunk_id INTEGER PRIMARY KEY` (not implicit rowid) | Implicit rowid + JS `number` binding hits the sqlite-vec PK type-check bug. Explicit column doesn't fix the binding issue alone, but pairs cleanly with the `BigInt(...)` cast at the call site. |
| `reindex` MCP tool | Brief listed it under C5 as "trigger reindex" | Built with `prune: true` default | Defaulting prune-on means deletions sweep automatically when the agent triggers reindex after out-of-band edits. Configurable per-call. |
| Cold-start strategy | Brief: "Load model on startup" | Lazy on first `search_code` / `reindex` call | Server starts via stdio every Claude Code session; eager load would add 1–2 s to *every* session even if `search_code` is never called. Lazy load means `find_symbol` / FS tools stay instant; only semantic search pays. |
| Embedding model selection | Brief: "Suggested: `Xenova/bge-small-en-v1.5` or similar" | `Xenova/bge-small-en-v1.5` exactly | No deviation. Worth revisiting (see § Future tuning). |

## Future tuning candidates

Open questions where the right answer depends on real-world usage data, not speculation:

1. **Eager embedder preload** — accept ~1–2 s slower startup in exchange for instant first `search_code`. Trade-off worth measuring against actual session counts.
2. **Code-tuned embedding model** — bge-small is a general-purpose model. ONNX small models tuned on code (e.g. Jina-code-v2, CodeBERT-small) might give better ranking on code-specific queries. ~100 MB download + full reindex required.
3. **Token-aware fuzzy boost in `find_symbol`** — current ranking is exact > prefix > substring on the raw symbol name. CamelCase / snake_case token matching would let `"upd trebuch anim"` find `updateTrebuchetAnimation` more reliably than substring.
4. **Tighter default exclude globs** — current defaults cover `node_modules`, `dist`, `build`, `.git`, `.next`, `coverage`, `*.min.js`, `*.map`, lockfiles. Candidates to add: `**/*.bundle.js`, `**/*.min.*`, `**/vendor/**`, `**/.cache/**`.
