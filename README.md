# code-index-mcp

**A local code search MCP server for Claude Code that pays for itself in tokens.**

Long agentic sessions hemorrhage context to `grep`-then-`Read` cycles — exploration phases routinely chew 14–29% of the budget on full-file reads. `code-index-mcp` is the antidote: a single TypeScript MCP server that indexes your projects on disk and exposes seven tools designed to **return locations, not code**. The agent only fetches actual source through one explicit `read_range` tool, with `±3` lines of context. No more 2000-line `Read` calls just to see one signature.

## Why you might want this

- **Compact by design.** Every search tool returns `{path, start_line, end_line, symbol_name, summary}` — never raw code. The agent has to be deliberate about pulling source via `read_range`.
- **Semantic + symbolic, not just one or the other.** `find_symbol` does fast tree-sitter–driven name lookup across all your projects. `search_code` does local embedding KNN for "how does X work" queries. Use both.
- **100% local.** Embeddings run on-device via [Transformers.js](https://github.com/xenova/transformers.js) (`bge-small-en-v1.5`, 384-dim, ONNX, ~34 MB). No OpenAI key. No telemetry. No network calls after the model is cached.
- **One file, no daemon.** SQLite + [`sqlite-vec`](https://github.com/asg017/sqlite-vec) — the entire index is one `index.db`. No Docker, no separate vector DB, no background process. Claude Code spawns the server fresh per session via stdio.
- **Incremental.** mtime+content-hash skip means a no-op reindex is ~0.3 s; a single-file edit is ~0.6 s. Full reindex is only paid once per project.

## Quickstart

```bash
# 1. Build
git clone <your-fork-url> ~/code-index-mcp
cd ~/code-index-mcp
npm install --legacy-peer-deps
npm run build

# 2. Tell it which projects to index
mkdir -p ~/.config/code-index-mcp
cat > ~/.config/code-index-mcp/config.json <<'EOF'
{
  "projects": [
    { "name": "myproject", "root": "~/path/to/your/project" }
  ]
}
EOF

# 3. First reindex (downloads the embedding model on first run)
npm run reindex

# 4. Wire into Claude Code (user-scoped — available in every project)
claude mcp add --scope user code-index node ~/code-index-mcp/dist/index.js
```

In a new Claude Code session, `/mcp` should show `code-index ✓ Connected` with seven tools listed.

## Enforce the workflow

Adding the MCP server only makes the tools *available*. To make Claude actually use them instead of falling back to old habits, drop the policy file and permission rules:

- Copy [`examples/CLAUDE.md.template`](./examples/CLAUDE.md.template) to the root of any project you want governed (or merge into an existing `CLAUDE.md`). It encodes the strict tool order: `find_symbol` → `search_code` → `list_files`/`project_structure` → `read_range` → `Read` (last resort).
- Merge [`examples/claude-permissions.json`](./examples/claude-permissions.json) into your `~/.claude/settings.json` (user) or `.claude/settings.json` (project). It hard-blocks `Bash(grep:*)`, `Bash(find:*)`, `Bash(rg:*)`, `Bash(ag:*)`, plus the built-in `Grep` and `Glob` tools — so the only path for code search is the MCP server.

## The seven tools

| tool | purpose |
|---|---|
| `find_symbol` | Symbol-name lookup, exact > prefix > substring. First call when the agent has a name. |
| `search_code` | Semantic KNN over local embeddings. For intent queries (`"how does X work"`). |
| `list_files` | Glob path listing. Replacement for shell `find`. |
| `list_projects` | Configured project names + roots. |
| `project_structure` | Directory tree with file counts. Orientation, not search. |
| `read_range` | The **only** tool that returns actual code. Line-numbered, with ±3 lines of context. |
| `reindex` | Incremental reindex with optional prune. Trigger after out-of-band edits. |

## Prerequisites

- **Node.js ≥ 18** (tested on 24)
- **Native build tools** for `better-sqlite3` and `tree-sitter`:
  - **Linux / WSL2**: `python3` and `build-essential` (`apt install python3 build-essential`)
  - **macOS**: Xcode Command Line Tools (`xcode-select --install`)
  - **Windows native**: not tested. WSL2 is the supported path.
- **~200 MB disk** for `node_modules`, plus ~34 MB for the cached embedding model on first run.

## Architecture

For depth — schema, data flow, chunking strategy, embedding pipeline, known gotchas, divergences from the original brief — see [`AGENTS.md`](./AGENTS.md). The original spec is preserved verbatim at [`Initial-Prompt.txt`](./Initial-Prompt.txt).

## License

[MIT](./LICENSE).
