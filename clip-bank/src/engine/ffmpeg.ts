import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const exe = process.platform === 'win32' ? '.exe' : '';
let binDir: string | null = null;
export function setBinDir(d: string | null) { binDir = d && fs.existsSync(path.join(d, 'ffmpeg' + exe)) ? d : null; }
export const bin = (n: 'ffmpeg' | 'ffprobe') => (binDir ? path.join(binDir, n + exe) : n);

export class Cancelled extends Error { constructor() { super('Cancelled'); } }

interface RunOpts { signal?: AbortSignal; onProgress?: (sec: number) => void; onData?: (b: Buffer) => void; cwd?: string }

export function run(tool: 'ffmpeg' | 'ffprobe', args: string[], o: RunOpts = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (o.signal?.aborted) return reject(new Cancelled());
    const full = tool === 'ffmpeg' ? ['-hide_banner', '-nostdin', '-loglevel', 'error', ...(o.onProgress ? ['-progress', 'pipe:2', '-nostats'] : []), ...args] : args;
    const p = spawn(bin(tool), full, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, cwd: o.cwd });
    const out: Buffer[] = []; let err = '';
    const abort = () => p.kill('SIGKILL');
    o.signal?.addEventListener('abort', abort, { once: true });
    p.stdout.on('data', (b: Buffer) => (o.onData ? o.onData(b) : out.push(b)));
    p.stderr.on('data', (b: Buffer) => {
      const s = b.toString();
      if (o.onProgress) for (const m of s.matchAll(/out_time_us=(\d+)/g)) o.onProgress(Number(m[1]) / 1e6);
      err = (err + s.replace(/^[a-z_0-9]+=.*$/gm, '')).slice(-4000);
    });
    p.on('error', (e: NodeJS.ErrnoException) => reject(e.code === 'ENOENT' ? new Error(`${tool} was not found. See Settings → Dependencies.`) : e));
    p.on('close', (code) => {
      o.signal?.removeEventListener('abort', abort);
      if (o.signal?.aborted) return reject(new Cancelled());
      if (code === 0) resolve(Buffer.concat(out));
      else reject(new Error(`${tool} failed (${code}): ${err.trim().split('\n').filter(Boolean).slice(-3).join(' | ') || 'no message'}`));
    });
  });
}

export interface Probe {
  duration: number; width: number; height: number; fps: number; vcodec: string; pix_fmt: string; has_audio: boolean; hdr: boolean; sar: number; format: string;
}
export async function probe(file: string): Promise<Probe> {
  let j: any;
  try { j = JSON.parse((await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file])).toString()); }
  catch (e) { if (/was not found/.test(String(e))) throw e; throw new Error('This file is not a readable video.'); }
  const v = j.streams?.find((s: any) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  if (!v) throw new Error('This file has no video track.');
  const ratio = (s?: string) => { const [a, b] = (s ?? '').split(/[/:]/).map(Number); return a && b ? a / b : 0; };
  const rot = Math.abs(Number(v.side_data_list?.find((s: any) => s.rotation !== undefined)?.rotation ?? v.tags?.rotate ?? 0)) % 180;
  const sar = ratio(v.sample_aspect_ratio) || 1;
  // width/height are display dimensions: after rotation and with square pixels
  let w = Math.round(v.width * sar), h = v.height;
  if (rot === 90) [w, h] = [h, w];
  const duration = Number(v.duration) || Number(j.format?.duration) || 0;
  if (!(duration > 0.1)) throw new Error('The video has no usable duration.');
  return {
    duration, width: w, height: h, fps: ratio(v.avg_frame_rate) || ratio(v.r_frame_rate) || 30, vcodec: v.codec_name, pix_fmt: v.pix_fmt ?? '',
    has_audio: j.streams.some((s: any) => s.codec_type === 'audio'), hdr: ['smpte2084', 'arib-std-b67'].includes(v.color_transfer), sar, format: j.format?.format_name ?? '',
  };
}

let filters: string | null = null;
export function hasFilter(n: string) {
  if (filters === null) { try { filters = execFileSync(bin('ffmpeg'), ['-hide_banner', '-filters'], { windowsHide: true }).toString(); } catch { filters = ''; } }
  return new RegExp(`\\s${n}\\s`).test(filters);
}
export function toolVersion(n: 'ffmpeg' | 'ffprobe'): string | null {
  try { return execFileSync(bin(n), ['-version'], { windowsHide: true }).toString().split('\n')[0]; } catch { return null; }
}
/** HDR phone footage is tone-mapped so it does not come out washed-out in SDR H.264. */
export const colorFilter = (hdr: boolean) =>
  hdr && hasFilter('zscale') ? 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,' : '';
export const X264 = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p'];
