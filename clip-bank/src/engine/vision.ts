import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { Sample } from './frames';

/**
 * Optional zero-shot image tagging with CLIP ViT-B/32 (quantized ONNX, WebAssembly runtime).
 * The model is downloaded once, on request, and then runs entirely on this computer.
 */
const BASE = 'https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/main/';
const FILES = [
  { name: 'vision_model_quantized.onnx', url: BASE + 'onnx/vision_model_quantized.onnx', min: 5e7 },
  { name: 'text_model_quantized.onnx', url: BASE + 'onnx/text_model_quantized.onnx', min: 4e7 },
  { name: 'tokenizer.json', url: BASE + 'tokenizer.json', min: 1e5 },
];
let dir = '';
export const setModelDir = (d: string) => { dir = d; };
export const visionInstalled = () => FILES.every((f) => { try { return fs.statSync(path.join(dir, f.name)).size >= f.min; } catch { return false; } });

export async function installVision(onProgress: (done: number, total: number | null) => void, signal?: AbortSignal) {
  fs.mkdirSync(dir, { recursive: true });
  let done = 0, total = 0;
  const heads = await Promise.all(FILES.map((f) => fetch(f.url, { method: 'HEAD', signal }).then((r) => Number(r.headers.get('content-length')) || 0)));
  total = heads.every(Boolean) ? heads.reduce((a, b) => a + b, 0) : 0;
  for (const f of FILES) {
    const r = await fetch(f.url, { signal }); if (!r.ok || !r.body) throw new Error(`Model download failed: HTTP ${r.status} for ${f.name}`);
    const part = path.join(dir, f.name + '.part'), out = fs.createWriteStream(part);
    try {
      for await (const c of r.body as any as AsyncIterable<Uint8Array>) { if (!out.write(c)) await new Promise((k) => out.once('drain', k)); done += c.length; onProgress(done, total || null); }
    } finally { await new Promise((k) => out.end(k)); }
    if (fs.statSync(part).size < f.min) throw new Error(`Model file ${f.name} is incomplete.`);
    fs.renameSync(part, path.join(dir, f.name));
  }
}

let worker: Worker | null = null, seq = 0;
const waiting = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>();
function call(msg: object, transfer: ArrayBuffer[] = []): Promise<any> {
  if (!worker) {
    worker = new Worker(path.join(__dirname, 'vision-worker.cjs'), { workerData: { dir } });
    const fail = (e: Error) => { for (const w of waiting.values()) w.no(e); waiting.clear(); worker = null; };
    worker.on('message', (m) => { const w = waiting.get(m.id); waiting.delete(m.id); if (m.error) w?.no(new Error(m.error)); else w?.ok(m.value); });
    worker.on('error', fail); worker.on('exit', (c) => { if (c) fail(new Error('Vision worker stopped.')); });
  }
  const id = ++seq;
  return new Promise((ok, no) => { waiting.set(id, { ok, no }); worker!.postMessage({ id, ...msg }, transfer); });
}
export async function stopVision() { await worker?.terminate(); worker = null; }

/** Center-crop to 224x224 and apply CLIP's normalization. */
export function preprocess(f: Buffer, w: number, h: number): Float32Array {
  const S = 224, side = Math.min(w, h), ox = (w - side) / 2, oy = (h - side) / 2, out = new Float32Array(3 * S * S);
  const M = [0.48145466, 0.4578275, 0.40821073], D = [0.26862954, 0.26130258, 0.27577711], k = side / S;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const x0 = Math.floor(ox + x * k), y0 = Math.floor(oy + y * k), x1 = Math.max(x0 + 1, Math.floor(ox + (x + 1) * k)), y1 = Math.max(y0 + 1, Math.floor(oy + (y + 1) * k));
    for (let c = 0; c < 3; c++) {
      let s = 0, n = 0; for (let yy = y0; yy < y1 && yy < h; yy++) for (let xx = x0; xx < x1 && xx < w; xx++) { s += f[(yy * w + xx) * 3 + c]; n++; }
      out[c * S * S + y * S + x] = (s / (n || 1) / 255 - M[c]) / D[c];
    }
  }
  return out;
}
/** Mean probability of each caption over the sampled frames, softmaxed within each group. */
export async function classify(s: Sample, groups: string[][]): Promise<number[][]> {
  const px = s.frames.map((f) => preprocess(f, s.w, s.h));
  return call({ images: px, groups });
}
