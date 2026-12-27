/** Downloads the FFmpeg + FFprobe build that ships inside the Windows app and checks it against the published SHA-256. */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
const NAME = 'ffmpeg-master-latest-win64-gpl-shared.zip', BASE = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/';
const out = path.resolve('build/bin/win32');
if (fs.existsSync(path.join(out, 'ffmpeg.exe')) && fs.existsSync(path.join(out, 'ffprobe.exe')) && !process.argv.includes('--force')) { console.log('FFmpeg already in', out); process.exit(0); }
const get = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error(`${r.status} for ${u}`); return r; };
fs.mkdirSync(out, { recursive: true }); const zip = path.join(out, NAME);
console.log('Downloading', NAME, '(about 90 MB)…');
await pipeline(Readable.fromWeb((await get(BASE + NAME)).body), fs.createWriteStream(zip));
const want = (await (await get(BASE + 'checksums.sha256')).text()).split('\n').find((l) => l.trim().endsWith(NAME))?.split(/\s+/)[0];
const h = createHash('sha256'); await pipeline(fs.createReadStream(zip), h); const got = h.digest('hex');
if (!want || want !== got) { fs.rmSync(zip); throw new Error(`Checksum mismatch: expected ${want}, got ${got}`); }
const tmp = path.join(out, 'x'); fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp);
// bsdtar ships with Windows 10+ and reads zip files; elsewhere use unzip
if (process.platform === 'win32') execFileSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', tmp]); else execFileSync('unzip', ['-q', zip, '-d', tmp]);
const root = path.join(tmp, fs.readdirSync(tmp)[0]);
for (const f of fs.readdirSync(path.join(root, 'bin'))) if (f !== 'ffplay.exe') fs.copyFileSync(path.join(root, 'bin', f), path.join(out, f));
fs.copyFileSync(path.join(root, 'LICENSE.txt'), path.join(out, 'FFMPEG-LICENSE.txt'));
fs.rmSync(tmp, { recursive: true }); fs.rmSync(zip); console.log('FFmpeg ready in', out);
