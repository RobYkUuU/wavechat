import type { ExportOptions } from '../shared/types';
import { colorFilter, run, X264 } from './ffmpeg';

export interface Src { file: string; start: number; duration: number; hdr: boolean; has_audio: boolean; crop_x: number }

export function framingFilter(o: Pick<ExportOptions, 'framing' | 'height'>, cropX: number): string {
  // square pixels first, so nothing below can stretch the picture
  const base = 'scale=trunc(iw*sar/2)*2:trunc(ih/2)*2,setsar=1';
  if (o.framing === 'original') return base;
  const H = o.height, W = (H * 9) / 16, x = Math.min(1, Math.max(0, cropX));
  const cover = (pos: number) => `scale=${W}:${H}:force_original_aspect_ratio=increase:force_divisible_by=2:flags=lanczos,crop=${W}:${H}:(iw-${W})*${pos}:(ih-${H})/2`;
  const fit = `scale=${W}:${H}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos`;
  if (o.framing === 'crop') return `${base},${cover(x)},setsar=1`;
  if (o.framing === 'bars') return `${base},${fit},pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:black,setsar=1`;
  return `${base},split[a][b];[a]${cover(0.5)},gblur=sigma=28,eq=brightness=-0.08[bg];[b]${fit}[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1`;
}

/** One encode straight from the original: near-transparent H.264 (CRF 16), source frame rate, frame-accurate edges. */
export async function render(s: Src, out: string, o: ExportOptions, signal?: AbortSignal, onProgress?: (p: number) => void) {
  await run('ffmpeg', ['-y', '-ss', s.start.toFixed(4), '-i', s.file, '-t', s.duration.toFixed(4), '-map', '0:v:0', ...(s.has_audio && !o.mute ? ['-map', '0:a:0?', '-c:a', 'aac', '-b:a', '192k'] : ['-an']),
    '-vf', colorFilter(s.hdr) + framingFilter(o, s.crop_x), ...X264, '-crf', '16', '-preset', 'medium', '-sn', '-dn', '-map_metadata', '-1', '-movflags', '+faststart', '-f', 'mp4', out],
    { signal, onProgress: onProgress ? (t) => onProgress(Math.min(1, t / s.duration)) : undefined });
}
