import Parser from "tree-sitter";
import JS from "tree-sitter-javascript";
import TSPackage from "tree-sitter-typescript";
import HTML from "tree-sitter-html";
import path from "path";
import crypto from "crypto";

const TS_TYPESCRIPT = (TSPackage as { typescript: unknown }).typescript;
const TS_TSX = (TSPackage as { tsx: unknown }).tsx;

export interface Chunk {
  symbolName: string;
  symbolKind: string;
  startLine: number;
  endLine: number;
  content: string;
  contentHash: string;
  summary: string;
}

interface RawSymbol {
  name: string;
  kind: string;
  startRow: number;
  endRow: number;
}

type Node = Parser.SyntaxNode;

export function chunkFile(filePath: string, source: string): Chunk[] {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".js" || ext === ".jsx" || ext === ".mjs" || ext === ".cjs") {
    return chunkCode(source, JS, 0);
  }
  if (ext === ".ts") return chunkCode(source, TS_TYPESCRIPT, 0);
  if (ext === ".tsx") return chunkCode(source, TS_TSX, 0);
  if (ext === ".html" || ext === ".htm") return chunkHtml(source);
  return [];
}

function chunkCode(source: string, language: unknown, lineOffset: number): Chunk[] {
  const parser = new Parser();
  parser.setLanguage(language as Parser.Language);
  const tree = parser.parse(source);
  const symbols = extractSymbols(tree.rootNode);
  return finalizeChunks(source, symbols, lineOffset, /*emitFileHeader*/ true);
}

function chunkHtml(source: string): Chunk[] {
  const parser = new Parser();
  parser.setLanguage(HTML as Parser.Language);
  const tree = parser.parse(source);
  const out: Chunk[] = [];
  walk(tree.rootNode, (node) => {
    if (node.type !== "script_element") return;
    const rawText = node.namedChildren.find((c) => c.type === "raw_text");
    if (!rawText) return;
    const innerSource = rawText.text;
    const lineOffset = rawText.startPosition.row;
    out.push(...chunkCode(innerSource, JS, lineOffset));
  });
  return out;
}

function extractSymbols(root: Node): RawSymbol[] {
  const symbols: RawSymbol[] = [];
  const classStack: string[] = [];

  function visit(node: Node, fnDepth: number): void {
    const kind = node.type;
    let entersFn = false;
    let pushedClass = false;

    if (kind === "class_declaration" || kind === "class") {
      const name = nameOf(node) ?? "(anonymous class)";
      symbols.push({
        name,
        kind: "class",
        startRow: node.startPosition.row,
        endRow: node.endPosition.row,
      });
      classStack.push(name);
      pushedClass = true;
    } else if (
      kind === "function_declaration" ||
      kind === "generator_function_declaration"
    ) {
      if (fnDepth === 0) {
        const name = nameOf(node) ?? "(anonymous function)";
        symbols.push({
          name,
          kind: kind === "generator_function_declaration" ? "generator" : "function",
          startRow: node.startPosition.row,
          endRow: node.endPosition.row,
        });
      }
      entersFn = true;
    } else if (kind === "method_definition") {
      if (fnDepth === 0) {
        const name = nameOf(node) ?? "(anonymous method)";
        const cls = classStack[classStack.length - 1];
        symbols.push({
          name: cls ? `${cls}.${name}` : name,
          kind: "method",
          startRow: node.startPosition.row,
          endRow: node.endPosition.row,
        });
      }
      entersFn = true;
    } else if (kind === "variable_declarator") {
      if (fnDepth === 0) {
        const nameNode = node.childForFieldName("name");
        const valueNode = node.childForFieldName("value");
        if (
          nameNode?.type === "identifier" &&
          valueNode &&
          (valueNode.type === "arrow_function" || valueNode.type === "function" ||
            valueNode.type === "function_expression")
        ) {
          symbols.push({
            name: nameNode.text,
            kind: "function",
            startRow: node.startPosition.row,
            endRow: node.endPosition.row,
          });
        }
      }
    } else if (kind === "arrow_function" || kind === "function_expression" || kind === "function") {
      entersFn = true;
    } else if (kind === "interface_declaration") {
      const name = nameOf(node);
      if (name) {
        symbols.push({
          name,
          kind: "interface",
          startRow: node.startPosition.row,
          endRow: node.endPosition.row,
        });
      }
    } else if (kind === "type_alias_declaration") {
      const name = nameOf(node);
      if (name) {
        symbols.push({
          name,
          kind: "type",
          startRow: node.startPosition.row,
          endRow: node.endPosition.row,
        });
      }
    } else if (kind === "enum_declaration") {
      const name = nameOf(node);
      if (name) {
        symbols.push({
          name,
          kind: "enum",
          startRow: node.startPosition.row,
          endRow: node.endPosition.row,
        });
      }
    }

    const childDepth = fnDepth + (entersFn ? 1 : 0);
    for (let i = 0; i < node.namedChildCount; i++) {
      visit(node.namedChild(i)!, childDepth);
    }
    if (pushedClass) classStack.pop();
  }

  visit(root, 0);
  return symbols;
}

function nameOf(node: Node): string | null {
  return node.childForFieldName("name")?.text ?? null;
}

function walk(node: Node, visit: (n: Node) => void): void {
  visit(node);
  for (let i = 0; i < node.namedChildCount; i++) walk(node.namedChild(i)!, visit);
}

function finalizeChunks(
  source: string,
  symbols: RawSymbol[],
  lineOffset: number,
  emitFileHeader: boolean,
): Chunk[] {
  const lines = source.split("\n");
  symbols.sort((a, b) => a.startRow - b.startRow || a.endRow - b.endRow);
  const chunks: Chunk[] = [];

  if (emitFileHeader) {
    const firstSymRow = symbols.length > 0 ? symbols[0]!.startRow : lines.length;
    if (firstSymRow > 0) {
      const headerLines = lines.slice(0, firstSymRow);
      if (headerLines.some((l) => l.trim().length > 0)) {
        const content = headerLines.join("\n");
        chunks.push({
          symbolName: "<file_header>",
          symbolKind: "file_header",
          startLine: 1 + lineOffset,
          endLine: firstSymRow + lineOffset,
          content,
          contentHash: hash16(content),
          summary: firstNonBlank(headerLines) ?? "(file header)",
        });
      }
    }
  }

  for (const s of symbols) {
    const segment = lines.slice(s.startRow, s.endRow + 1);
    const content = segment.join("\n");
    chunks.push({
      symbolName: s.name,
      symbolKind: s.kind,
      startLine: s.startRow + 1 + lineOffset,
      endLine: s.endRow + 1 + lineOffset,
      content,
      contentHash: hash16(content),
      summary: oneLineSummary(segment),
    });
  }

  return chunks;
}

function oneLineSummary(lines: string[]): string {
  return firstNonBlank(lines) ?? "(empty)";
}

function firstNonBlank(lines: string[]): string | null {
  for (const l of lines) {
    const t = l.trim();
    if (t.length > 0) return t.length > 120 ? t.slice(0, 117) + "..." : t;
  }
  return null;
}

function hash16(s: string): string {
  return crypto.createHash("sha256").update(s).digest("hex").slice(0, 16);
}

export const _internal = { hash16 };
