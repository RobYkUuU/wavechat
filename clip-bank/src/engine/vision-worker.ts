import fs from 'node:fs';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import * as ort from 'onnxruntime-web';
import { Tokenizer } from '@huggingface/tokenizers';

const dir: string = workerData.dir;
ort.env.wasm.numThreads = 1;
const load = (n: string) => ort.InferenceSession.create(fs.readFileSync(path.join(dir, n)), { executionProviders: ['wasm'] });
let vis: Promise<ort.InferenceSession> | null = null, txt: Promise<ort.InferenceSession> | null = null, tok: Tokenizer | null = null;
const cache = new Map<string, Float32Array>();

const unit = (v: Float32Array) => { let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1; return v.map((x) => x / n); };
async function embedText(t: string) {
  const hit = cache.get(t); if (hit) return hit;
  tok ??= new Tokenizer(JSON.parse(fs.readFileSync(path.join(dir, 'tokenizer.json'), 'utf8')), {});
  const ids = tok.encode('a photo of ' + t).ids.slice(0, 77), s = await (txt ??= load('text_model_quantized.onnx'));
  const big = (a: number[]) => new ort.Tensor('int64', BigInt64Array.from(a.map(BigInt)), [1, a.length]);
  const feeds: Record<string, ort.Tensor> = { input_ids: big(ids) };
  if (s.inputNames.includes('attention_mask')) feeds.attention_mask = big(ids.map(() => 1));
  const v = unit((await s.run(feeds)).text_embeds.data as Float32Array); cache.set(t, v); return v;
}
async function handle(m: { images: Float32Array[]; groups: string[][] }) {
  const s = await (vis ??= load('vision_model_quantized.onnx'));
  const sums = m.groups.map((g) => g.map(() => 0));
  for (const img of m.images) {
    const e = unit((await s.run({ pixel_values: new ort.Tensor('float32', img, [1, 3, 224, 224]) })).image_embeds.data as Float32Array);
    for (let gi = 0; gi < m.groups.length; gi++) {
      const l: number[] = []; for (const t of m.groups[gi]) { const v = await embedText(t); let d = 0; for (let i = 0; i < v.length; i++) d += v[i] * e[i]; l.push(d * 100); }
      const mx = Math.max(...l), ex = l.map((x) => Math.exp(x - mx)), z = ex.reduce((a, b) => a + b, 0); ex.forEach((x, i) => { sums[gi][i] += x / z / m.images.length; });
    }
  }
  return sums;
}
let chain = Promise.resolve();
parentPort!.on('message', (m) => { chain = chain.then(() => handle(m).then((value) => parentPort!.postMessage({ id: m.id, value }), (e) => parentPort!.postMessage({ id: m.id, error: String(e?.message ?? e) }))); });
