import { colorFilter, run } from './ffmpeg';
import type { Quality } from '../shared/types';

export interface Sample { w: number; h: number; frames: Buffer[] }
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** Three RGB frames spread across a clip: used for quality, duplicate hashing and the vision model. */
export async function sampleFrames(file: string, start: number, end: number, W: number, H: number, hdr: boolean, signal?: AbortSignal): Promise<Sample> {
  const k = Math.min(1, 480 / Math.min(W, H)), w = even(W * k), h = even(H * k), d = end - start;
  const frames: Buffer[] = [];
  for (const f of [0.15, 0.5, 0.85]) {
    const b = await run('ffmpeg', ['-ss', (start + d * f).toFixed(3), '-i', file, '-map', '0:v:0', '-frames:v', '1', '-vf', `${colorFilter(hdr)}scale=${w}:${h},setsar=1,format=rgb24`, '-f', 'rawvideo', 'pipe:1'], { signal });
    if (b.length === w * h * 3) frames.push(b);
  }
  if (!frames.length) throw new Error(`No frame could be read at ${start.toFixed(2)}s.`);
  return { w, h, frames };
}

export async function jpeg(file: string, t: number, out: string, W: number, H: number, short: number, hdr: boolean, signal?: AbortSignal) {
  const k = Math.min(1, short / Math.min(W, H));
  await run('ffmpeg', ['-y', '-ss', Math.max(0, t).toFixed(3), '-i', file, '-map', '0:v:0', '-frames:v', '1', '-vf', `${colorFilter(hdr)}scale=${even(W * k)}:${even(H * k)},setsar=1`, '-q:v', '3', out], { signal });
}

export function quality(s: Sample, shortSide: number): { quality: Quality; notes: string[]; brightness: number; sharpness: number } {
  let sharp = 0, bright = 0;
  for (const f of s.frames) {
    const n = s.w * s.h, g = new Float32Array(n); let l = 0;
    for (let i = 0; i < n; i++) { g[i] = f[i * 3] * 0.299 + f[i * 3 + 1] * 0.587 + f[i * 3 + 2] * 0.114; l += g[i]; }
    let a = 0, a2 = 0, c = 0;
    for (let y = 1; y < s.h - 1; y++) for (let x = 1; x < s.w - 1; x++) { const i = y * s.w + x, v = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - s.w] - g[i + s.w]; a += v; a2 += v * v; c++; }
    sharp = Math.max(sharp, a2 / c - (a / c) ** 2); bright += l / n;
  }
  bright /= s.frames.length;
  const bad: string[] = [], meh: string[] = [];
  if (bright < 35) bad.push('dark'); else if (bright < 60) meh.push('dim');
  if (bright > 235) bad.push('overexposed');
  if (sharp < 15) bad.push('blurry'); else if (sharp < 50) meh.push('soft focus');
  if (shortSide < 360) bad.push('low resolution'); else if (shortSide < 700) meh.push('below 720p');
  return { quality: bad.length ? 'Poor' : meh.length ? 'Fair' : 'Good', notes: [...bad, ...meh], brightness: bright, sharpness: sharp };
}

/** 64-bit difference hash per sampled frame, joined as hex. */
export function phash(s: Sample): string {
  return s.frames.map((f) => {
    const g: number[] = [];
    for (let gy = 0; gy < 8; gy++) for (let gx = 0; gx < 9; gx++) {
      const x0 = Math.floor((gx * s.w) / 9), x1 = Math.floor(((gx + 1) * s.w) / 9), y0 = Math.floor((gy * s.h) / 8), y1 = Math.floor(((gy + 1) * s.h) / 8);
      let t = 0, n = 0; for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) { const i = (y * s.w + x) * 3; t += f[i] + 2 * f[i + 1] + f[i + 2]; n++; }
      g.push(t / n);
    }
    let bits = ''; for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += g[y * 9 + x] > g[y * 9 + x + 1] + 1 ? '1' : '0';
    return bits.match(/.{4}/g)!.map((b) => parseInt(b, 2).toString(16)).join('');
  }).join('');
}
const POP = Array.from({ length: 16 }, (_, i) => i.toString(2).replace(/0/g, '').length);
export function hamming(a: string, b: string) { if (a.length !== b.length) return Infinity; let d = 0; for (let i = 0; i < a.length; i++) d += POP[parseInt(a[i], 16) ^ parseInt(b[i], 16)]; return d; }
/** A nearly blank hash carries no information, so it never counts as a match. */
export const informative = (h: string) => { let n = 0; for (const c of h) n += POP[parseInt(c, 16)]; return n >= h.length * 0.25 && n <= h.length * 3.75; };

export function duplicateGroups(items: { id: number; phash: string | null; duration: number }[]): Map<number, number> {
  const list = items.filter((i) => i.phash && informative(i.phash)), parent = new Map(list.map((i) => [i.id, i.id]));
  const root = (x: number): number => { while (parent.get(x) !== x) x = parent.get(x)!; return x; };
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    if (hamming(list[i].phash!, list[j].phash!) <= list[i].phash!.length * 0.3) parent.set(root(list[j].id), root(list[i].id));
  }
  const size = new Map<number, number>(); for (const i of list) size.set(root(i.id), (size.get(root(i.id)) ?? 0) + 1);
  return new Map(list.filter((i) => size.get(root(i.id))! > 1).map((i) => [i.id, root(i.id)]));
}
