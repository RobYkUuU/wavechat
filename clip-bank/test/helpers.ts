import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Engine } from '../src/engine/engine';
import { createHandlers } from '../src/engine/handlers';
export const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'clipbank-'));
export const ff = (...a: string[]) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...a]);
const FONT = process.platform === 'win32' ? 'C\\:/Windows/Fonts/arialbd.ttf' : execFileSync('fc-match', ['-f', '%{file}', 'sans:bold']).toString();
/** Three visually different shots (2.0s, 3.0s, 7.0s) with audio. Shot 2 carries a readable store sign. */
export function makeVideo(out: string, size = '720x1280', sign = 'WALMART', extra: string[] = []) {
  ff('-f', 'lavfi', '-i', `testsrc2=s=${size}:r=30:d=2`, '-f', 'lavfi', '-i', `color=c=0x2050a0:s=${size}:r=30:d=3`, '-f', 'lavfi', '-i', `gradients=s=${size}:r=30:d=7:c0=orange:c1=darkgreen:c2=white:nb_colors=3:seed=7:speed=0.04`, '-f', 'lavfi', '-i', 'sine=440:d=12',
    '-filter_complex', `[1]drawtext=fontfile='${FONT}':text='${sign}':fontsize=110:fontcolor=white:x=(w-tw)/2:y=300,drawtext=fontfile='${FONT}':text='CHECKOUT':fontsize=80:fontcolor=white:x=(w-tw)/2:y=600+20*t[b];[2]trim=duration=7,setpts=PTS-STARTPTS[c];[0]setsar=1[a];[b]setsar=1[b1];[c]setsar=1[c1];[a][b1][c1]concat=n=3:v=1:a=0,format=yuv420p[v]`,
    '-map', '[v]', '-map', '3:a', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '20', '-c:a', 'aac', '-t', '12', ...extra, out);
}
export function open(root: string) { const e = new Engine(root, () => {}); return { e, h: createHandlers(e, { logDir: root, version: 'test' }) }; }
export async function idle(e: Engine, ms = 90000) {
  const t = Date.now();
  for (;;) { const n = e.db.get<{ n: number }>("SELECT COUNT(*) n FROM jobs WHERE status IN ('queued','running')")!.n; if (!n && !e.busy()) return; if (Date.now() - t > ms) throw new Error('Jobs did not finish: ' + JSON.stringify(e.db.all('SELECT * FROM jobs'))); await new Promise((r) => setTimeout(r, 50)); }
}
export const probeRaw = (f: string) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', f]).toString());
