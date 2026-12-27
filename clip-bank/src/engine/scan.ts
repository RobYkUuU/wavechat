import { colorFilter, run } from './ffmpeg';

/** Signals gathered in a single low-resolution decode of the whole video. */
export interface Scan {
  fps: number; frames: number;
  /** frame-to-frame change in HSV space, 0-255 (same measure as PySceneDetect's ContentDetector) */
  diff: number[];
  luma: number[];
  /** camera shift samples, ~5 per second, as a fraction of frame width per second */
  motion: { t: number; dx: number; dy: number; zoom: number }[];
}

export async function scan(file: string, info: { duration: number; width: number; height: number; fps: number; hdr: boolean },
  signal?: AbortSignal, onProgress?: (p: number) => void): Promise<Scan> {
  const fps = Math.min(30, Math.max(5, Math.round(info.fps)));
  const k = 72 / Math.min(info.width, info.height);
  const w = Math.max(16, Math.round((info.width * k) / 2) * 2), h = Math.max(16, Math.round((info.height * k) / 2) * 2);
  const px = w * h, size = px * 3;
  const out: Scan = { fps, frames: 0, diff: [], luma: [], motion: [] };
  let prev = new Uint8Array(px * 3), cur = new Uint8Array(px * 3);
  const step = Math.max(1, Math.round(fps / 5));
  let ref: Uint8Array | null = null;
  const buf = Buffer.alloc(size); let fill = 0;

  const frame = () => {
    let sum = 0, lum = 0;
    for (let i = 0, j = 0; i < px; i++, j += 3) {
      const r = buf[j], g = buf[j + 1], b = buf[j + 2];
      const mx = r > g ? (r > b ? r : b) : g > b ? g : b, mn = r < g ? (r < b ? r : b) : g < b ? g : b, d = mx - mn;
      let H = 0;
      if (d) { H = mx === r ? (g - b) / d : mx === g ? 2 + (b - r) / d : 4 + (r - g) / d; if (H < 0) H += 6; H *= 30; }
      const S = mx ? (d * 255) / mx : 0;
      cur[j] = H; cur[j + 1] = S; cur[j + 2] = mx;
      const dh = Math.abs(cur[j] - prev[j]);
      sum += Math.min(dh, 180 - dh) + Math.abs(cur[j + 1] - prev[j + 1]) + Math.abs(mx - prev[j + 2]);
      lum += r * 0.299 + g * 0.587 + b * 0.114;
    }
    out.diff.push(out.frames ? round(sum / px / 3) : 0);
    out.luma.push(round(lum / px));
    if (out.frames % step === 0) {
      const gray = new Uint8Array(px); for (let i = 0; i < px; i++) gray[i] = cur[i * 3 + 2];
      if (ref) {
        const L = shift(ref, gray, w, h, 0, w >> 1), R = shift(ref, gray, w, h, w >> 1, w), s = fps / step / w;
        out.motion.push({ t: round(out.frames / fps), dx: round(((L.x + R.x) / 2) * s), dy: round(((L.y + R.y) / 2) * s), zoom: round((R.x - L.x) * s) });
      }
      ref = gray;
    }
    [prev, cur] = [cur, prev]; out.frames++;
    if (onProgress && out.frames % 60 === 0) onProgress(Math.min(1, out.frames / fps / info.duration));
  };

  await run('ffmpeg', ['-i', file, '-map', '0:v:0', '-an', '-sn', '-vf', `fps=${fps},${colorFilter(info.hdr)}scale=${w}:${h}:flags=area,setsar=1,format=rgb24`, '-f', 'rawvideo', 'pipe:1'], {
    signal,
    onData: (b) => { let o = 0; while (o < b.length) { const n = Math.min(size - fill, b.length - o); b.copy(buf, fill, o, o + n); fill += n; o += n; if (fill === size) { frame(); fill = 0; } } },
  });
  if (!out.frames) throw new Error('No frames could be decoded from this video.');
  return out;
}
const round = (n: number) => Math.round(n * 1000) / 1000;

/** Best whole-pixel shift of columns [x0,x1) between two brightness images (coarse-to-fine SAD). */
function shift(a: Uint8Array, b: Uint8Array, w: number, h: number, x0: number, x1: number) {
  const R = 8;
  const cost = (dx: number, dy: number, st: number) => {
    let s = 0, n = 0;
    for (let y = R; y < h - R; y += st) for (let x = Math.max(x0, R); x < Math.min(x1, w - R); x += st) { s += Math.abs(a[y * w + x] - b[(y + dy) * w + x + dx]); n++; }
    return s / (n || 1);
  };
  // a small distance penalty keeps flat, featureless frames at "no movement"
  const pen = (dx: number, dy: number) => 0.12 * (Math.abs(dx) + Math.abs(dy));
  let bx = 0, by = 0, best = cost(0, 0, 3);
  for (let dy = -R; dy <= R; dy += 2) for (let dx = -R; dx <= R; dx += 2) { const c = cost(dx, dy, 3) + pen(dx, dy); if (c < best) { best = c; bx = dx; by = dy; } }
  const cx = bx, cy = by; best = Infinity;
  for (let dy = cy - 1; dy <= cy + 1; dy++) for (let dx = cx - 1; dx <= cx + 1; dx++) {
    if (Math.abs(dx) > R || Math.abs(dy) > R) continue;
    const c = cost(dx, dy, 2) + pen(dx, dy); if (c < best) { best = c; bx = dx; by = dy; }
  }
  return { x: bx, y: by };
}

export interface SceneRange { start: number; end: number }

/**
 * Adaptive scene detection, equivalent to PySceneDetect's AdaptiveDetector: a cut is a frame whose
 * change is large in absolute terms AND stands out from its neighbours, so handheld movement and
 * whip pans do not register as cuts. sensitivity 1 (few cuts) … 10 (many).
 */
export function detectScenes(s: Scan, duration: number, sensitivity = 5): SceneRange[] {
  const min = 26 - 2 * sensitivity, ratio = 4.2 - 0.2 * sensitivity, W = 2, minLen = Math.round(0.4 * s.fps);
  const cuts: number[] = []; let last = 0;
  for (let i = 1; i < s.diff.length; i++) {
    const v = s.diff[i];
    if (v < min || i - last < minLen) continue;
    let sum = 0, n = 0;
    for (let k = -W; k <= W; k++) if (k && i + k > 0 && i + k < s.diff.length) { sum += s.diff[i + k]; n++; }
    const avg = n ? sum / n : 0;
    if (avg < 0.5 || v / avg >= ratio) { cuts.push(i); last = i; }
  }
  const t = [0, ...cuts.map((c) => c / s.fps), duration];
  const out: SceneRange[] = [];
  for (let i = 0; i < t.length - 1; i++) if (t[i + 1] - t[i] > 0.05) out.push({ start: round(t[i]), end: round(t[i + 1]) });
  return out;
}

export function describe(s: Scan, r: SceneRange) {
  const a = Math.floor(r.start * s.fps) + 1, b = Math.max(a + 1, Math.floor(r.end * s.fps));
  const luma = mean(s.luma.slice(a, b)), activity = mean(s.diff.slice(a, b));
  const step = 0.21;
  const m = s.motion.filter((x) => x.t - step >= r.start && x.t <= r.end);
  const dx = mean(m.map((x) => x.dx)), dy = mean(m.map((x) => x.dy)), zoom = mean(m.map((x) => x.zoom));
  const jit = mean(m.map((x) => Math.hypot(x.dx - dx, x.dy - dy)));
  let motion = 'static';
  // image content moving left means the camera is panning right
  if (Math.abs(dx) > 0.12 && Math.abs(dx) >= Math.abs(dy)) motion = dx < 0 ? 'pan right' : 'pan left';
  else if (Math.abs(dy) > 0.12) motion = dy < 0 ? 'tilt down' : 'tilt up';
  else if (zoom > 0.1) motion = 'moving forward';
  else if (zoom < -0.1) motion = 'moving back';
  else if (jit > 0.05 || activity > 4) motion = 'handheld';
  return { brightness: round(luma), activity: round(activity), motion };
}
const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);

/**
 * Turn scenes into clip proposals.
 *  - A scene close to a target length is kept whole, edges on the real cuts.
 *  - A long continuous take is divided at its calmest moments, near a target length. If no calm moment
 *    is in reach the action is still running, so the segment is extended (up to 2x the longest target).
 */
export function propose(s: Scan, scenes: SceneRange[], targets: number[], maxClips: number): SceneRange[] {
  const T = [...new Set(targets.filter((t) => t >= 0.5))].sort((a, b) => a - b); if (!T.length) T.push(3);
  const lo = T[0], hi = T[T.length - 1], pad = 1 / s.fps;
  const smooth = movingAvg(s.diff, Math.max(1, Math.round(s.fps * 0.15)));
  const at = (t: number) => smooth[Math.min(smooth.length - 1, Math.max(0, Math.round(t * s.fps)))] ?? 0;
  const out: (SceneRange & { score: number })[] = [];
  const push = (start: number, end: number) => {
    const a = Math.floor(start * s.fps) + 1, b = Math.ceil(end * s.fps) - 1;
    const luma = mean(s.luma.slice(a, b)), act = mean(s.diff.slice(a, b));
    // prefer exposed, moving footage; near-black and frozen stretches sort last
    const score = Math.min(act, 12) / 12 + (luma < 35 ? -1 : luma > 235 ? -0.7 : 0.5) - (act < 0.05 ? 0.4 : 0);
    out.push({ start: round(start), end: round(end), score });
  };
  for (const sc of scenes) {
    // one frame in from each cut so the neighbouring shot never flashes in
    const a = sc.start + (sc.start > 0 ? pad / 2 : 0), end = sc.end - (sc.end < scenes[scenes.length - 1].end ? pad / 2 : 0);
    const len = end - a;
    if (len < Math.min(0.6, lo * 0.6)) continue;
    if (len <= hi * 1.35) { push(a, end); continue; }
    let t = a, i = 0;
    const avg = mean(smooth.slice(Math.floor(a * s.fps), Math.ceil(end * s.fps)));
    while (end - t > lo * 0.6) {
      const rest = end - t;
      if (rest <= hi * 1.35) { push(t, end); break; }
      const want = T[i++ % T.length];
      const find = (from: number, to: number) => { let bt = from, bv = Infinity; for (let x = from; x <= to; x += pad) { const v = at(t + x) + Math.abs(x - want) * 0.15; if (v < bv) { bv = v; bt = x; } } return { x: bt, v: at(t + bt) }; };
      let c = find(want * 0.8, Math.min(want * 1.3, rest));
      if (avg > 1.5 && c.v > avg * 0.9) { const l = find(want * 1.3, Math.min(hi * 2, rest)); if (l.v < avg * 0.7) c = l; }
      push(t, t + c.x); t += c.x;
    }
  }
  return out.sort((x, y) => y.score - x.score).slice(0, maxClips).sort((x, y) => x.start - y.start).map(({ start, end }) => ({ start, end }));
}
function movingAvg(a: number[], r: number) {
  const o: number[] = []; let sum = 0; const n = 2 * r + 1;
  for (let i = -r; i < a.length; i++) { sum += (a[i + r] ?? 0) - (a[i - r - 1] ?? 0); if (i >= 0) o.push(sum / n); }
  return o;
}
