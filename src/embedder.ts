import path from "path";
import os from "os";

const MODEL = "Xenova/bge-small-en-v1.5";
const CACHE_DIR = path.join(os.homedir(), ".cache/code-index-mcp/models");
const QUERY_PREFIX = "Represent this sentence for searching relevant passages: ";

let pipelinePromise: Promise<unknown> | null = null;

interface ProgressData {
  status?: string;
  file?: string;
  progress?: number;
}

function progressCallback(data: ProgressData): void {
  if (!data || !data.status) return;
  if (data.status === "progress" && typeof data.progress === "number") {
    process.stderr.write(`  ${data.file ?? "model"}: ${data.progress.toFixed(0)}%\r`);
  } else if (data.status === "done") {
    process.stderr.write(`  ${data.file ?? "model"}: done\n`);
  } else if (data.status === "ready") {
    process.stderr.write(`  embedding model ready\n`);
  }
}

async function getPipeline(): Promise<(...args: unknown[]) => Promise<{ data: Float32Array; dims: number[] }>> {
  if (!pipelinePromise) {
    pipelinePromise = (async () => {
      const m = await import("@xenova/transformers");
      m.env.cacheDir = CACHE_DIR;
      m.env.allowLocalModels = true;
      m.env.allowRemoteModels = true;
      return m.pipeline("feature-extraction", MODEL, { progress_callback: progressCallback });
    })();
  }
  return pipelinePromise as Promise<(...args: unknown[]) => Promise<{ data: Float32Array; dims: number[] }>>;
}

export async function embedTexts(texts: string[]): Promise<Float32Array[]> {
  if (texts.length === 0) return [];
  const pipe = await getPipeline();
  const out = await pipe(texts, { pooling: "mean", normalize: true });
  const dim = out.dims[out.dims.length - 1]!;
  const result: Float32Array[] = [];
  for (let i = 0; i < texts.length; i++) {
    const start = i * dim;
    result.push(new Float32Array(out.data.subarray(start, start + dim)));
  }
  return result;
}

export async function embedQuery(query: string): Promise<Float32Array> {
  const [v] = await embedTexts([QUERY_PREFIX + query]);
  return v!;
}

export function vectorToBlob(vec: Float32Array): Buffer {
  return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
}
