/** Engine process: owns the database, the job queue and every FFmpeg call. Runs as an Electron utility process. */
import fs from 'node:fs';
import path from 'node:path';
import { Engine } from './engine';
import { setBinDir } from './ffmpeg';
import { createHandlers, type Handlers } from './handlers';
import { initLog, log } from './logger';
import { setModelDir } from './vision';

const port = (process as any).parentPort as { on(e: 'message', f: (m: { data: any }) => void): void; postMessage(m: any): void };
let engine: Engine | null = null, handlers: Handlers | null = null;

async function copyLibrary(from: string, to: string) {
  const src = path.resolve(from), dst = path.resolve(to);
  if (dst === src || dst.startsWith(src + path.sep) || src.startsWith(dst + path.sep)) throw new Error('Choose a folder outside the current library.');
  if (fs.existsSync(path.join(dst, 'Database', 'clipbank.db'))) throw new Error('That folder already holds a library. Use "Open library" instead.');
  const files: { p: string; size: number }[] = [];
  const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push({ p, size: fs.statSync(p).size }); } };
  walk(src); fs.mkdirSync(dst, { recursive: true });
  const total = files.reduce((a, f) => a + f.size, 0), s = fs.statfsSync(dst); if (s.bavail * s.bsize < total * 1.02) throw new Error(`The new drive needs ${(total / 1e9).toFixed(1)} GB free.`);
  let done = 0;
  for (const f of files) {
    const t = path.join(dst, path.relative(src, f.p)); fs.mkdirSync(path.dirname(t), { recursive: true }); await fs.promises.copyFile(f.p, t);
    if (fs.statSync(t).size !== f.size) throw new Error('Copy check failed for ' + f.p); done += f.size; port.postMessage({ event: 'library-copy', data: { done, total } });
  }
}
async function control(m: any) {
  switch (m.method) {
    case '$open': {
      const prev = engine?.lib.root ?? null;
      if (m.params.copyFrom && engine?.busy()) throw new Error('Wait for running jobs to finish, or cancel them, before moving the library.');
      if (engine) { await engine.stop(); engine = null; handlers = null; }
      const open = (root: string) => { engine = new Engine(root, (topic) => port.postMessage({ event: 'changed', data: topic })); engine.creds = m.params.creds; handlers = createHandlers(engine, m.params.app); engine.pump(); log('info', 'Library opened: ' + root); };
      try { if (m.params.copyFrom) await copyLibrary(m.params.copyFrom, m.params.root); open(m.params.root); } catch (e) { if (prev) open(prev); throw e; }
      return;
    }
    case '$creds': if (engine) { engine.creds = m.params; engine.changed('sources'); } return;
    case '$stop': await engine?.stop(); engine = null; return;
  }
}
port.on('message', async ({ data: m }) => {
  if (m.init) { initLog(m.init.logDir); setBinDir(m.init.binDir); setModelDir(m.init.modelDir); return; }
  try {
    if (m.method.startsWith('$')) return port.postMessage({ id: m.id, result: await control(m) });
    const h = (handlers as any)?.[m.method]; if (!h) throw new Error(handlers ? 'Unknown request: ' + m.method : 'No library is open.');
    port.postMessage({ id: m.id, result: (await h(m.params)) ?? null });
  } catch (e: any) { log('warn', `${m.method}: ${e?.stack ?? e}`); port.postMessage({ id: m.id, error: String(e?.message ?? e) }); }
});
process.on('unhandledRejection', (e: any) => log('error', 'Unhandled: ' + (e?.stack ?? e)));
process.on('uncaughtException', (e) => log('error', 'Uncaught: ' + (e?.stack ?? e)));
