import { GoogleGenerativeAI } from "@google/generative-ai";
import { getDb } from "./db.ts";
import { config } from "./config.ts";

// Tier 3 only. Embeddings are generated on write (when a memory is created)
// and queried on read via cosine similarity. Vectors are stored as a packed
// float32 blob in the embeddings table.

let _client: GoogleGenerativeAI | null = null;
function client(): GoogleGenerativeAI {
  if (!config.memory.geminiKey) {
    throw new Error("GEMINI_API_KEY is required for Tier 3 embeddings.");
  }
  if (!_client) _client = new GoogleGenerativeAI(config.memory.geminiKey);
  return _client;
}

export async function embed(text: string): Promise<Float32Array> {
  const model = client().getGenerativeModel({ model: config.memory.embedModel });
  const res = await model.embedContent(text);
  return Float32Array.from(res.embedding.values);
}

function packVector(v: Float32Array): Buffer {
  return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
}
function unpackVector(buf: Buffer, dim: number): Float32Array {
  return new Float32Array(buf.buffer, buf.byteOffset, dim);
}

export async function storeEmbedding(memoryId: number, text: string): Promise<void> {
  const vec = await embed(text);
  const db = getDb();
  db.prepare(
    `INSERT OR REPLACE INTO embeddings (memory_id, dim, vector, model)
     VALUES (?, ?, ?, ?)`,
  ).run(memoryId, vec.length, packVector(vec), config.memory.embedModel);
}

export function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

// Score every stored embedding against the query vector. The set of memories
// is small for a personal system, so a full scan is fine and avoids a vector
// index dependency.
export async function similarMemoryIds(
  queryText: string,
  topK = 20,
): Promise<Array<{ memoryId: number; score: number }>> {
  const q = await embed(queryText);
  const db = getDb();
  const rows = db.prepare("SELECT memory_id, dim, vector FROM embeddings").all() as Array<{
    memory_id: number;
    dim: number;
    vector: Buffer;
  }>;
  const scored = rows.map((r) => ({
    memoryId: r.memory_id,
    score: cosine(q, unpackVector(r.vector, r.dim)),
  }));
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}
