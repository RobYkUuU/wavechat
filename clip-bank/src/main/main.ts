import { app, BrowserWindow, dialog, ipcMain, net, protocol, safeStorage, shell, utilityProcess, type UtilityProcess } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

app.setName('Clip Bank');
if (process.env.CLIPBANK_USER_DATA) app.setPath('userData', process.env.CLIPBANK_USER_DATA);
if (!app.requestSingleInstanceLock()) app.quit();
protocol.registerSchemesAsPrivileged([{ scheme: 'media', privileges: { stream: true, supportFetchAPI: true, standard: true, secure: true } }, { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

const DATA = app.getPath('userData'), CONFIG = path.join(DATA, 'config.json'), CREDS = path.join(DATA, 'credentials.bin'), LOGS = path.join(DATA, 'logs');
const DEV = process.env.CLIPBANK_DEV_URL;
let win: BrowserWindow | null = null, engine: UtilityProcess | null = null, seq = 0, quitting = false;
const waiting = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>();
const readConfig = (): { library?: string } => { try { return JSON.parse(fs.readFileSync(CONFIG, 'utf8')); } catch { return {}; } };
const writeConfig = (c: object) => { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(CONFIG + '.tmp', JSON.stringify(c, null, 2)); fs.renameSync(CONFIG + '.tmp', CONFIG); };

/* API keys: encrypted with the Windows account key (DPAPI), decrypted only in memory */
type Creds = Record<string, Record<string, string>>;
const readCreds = (): Creds => { try { return JSON.parse(safeStorage.decryptString(fs.readFileSync(CREDS))); } catch { return {}; } };
const writeCreds = (c: Creds) => { if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows secure storage is not available, so the key was not saved.'); fs.writeFileSync(CREDS, safeStorage.encryptString(JSON.stringify(c))); };

function startEngine() {
  const p = (engine = utilityProcess.fork(path.join(__dirname, '../engine/index.cjs').replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked'), [], { serviceName: 'Clip Bank engine', stdio: 'pipe' }));
  p.stderr?.on('data', (b) => { try { fs.appendFileSync(path.join(LOGS, 'engine-stderr.log'), b); } catch { /* logging only */ } });
  p.on('message', (m: any) => {
    if (m.event) return win?.webContents.send('event', m.event, m.data);
    const w = waiting.get(m.id); waiting.delete(m.id); if (m.error) w?.no(new Error(m.error)); else w?.ok(m.result);
  });
  p.on('exit', (code) => {
    for (const w of waiting.values()) w.no(new Error('The engine restarted. Try again.')); waiting.clear(); if (engine === p) engine = null;
    if (!quitting) { fs.appendFileSync(path.join(LOGS, 'engine-stderr.log'), `\nengine exited with ${code}\n`); setTimeout(() => { startEngine(); void openLibrary(readConfig().library).then(() => win?.webContents.send('event', 'changed', '*')); }, 1000); }
  });
  const binDir = app.isPackaged ? path.join(process.resourcesPath, 'bin') : path.join(app.getAppPath(), 'build', 'bin', process.platform);
  p.postMessage({ init: { logDir: LOGS, binDir, modelDir: path.join(DATA, 'models', 'clip-vit-base-patch32') } });
}
function call(method: string, params?: unknown): Promise<any> {
  if (!engine) return Promise.reject(new Error('The engine is starting. Try again in a moment.'));
  const id = ++seq; return new Promise((ok, no) => { waiting.set(id, { ok, no }); engine!.postMessage({ id, method, params }); });
}
let libraryError: string | null = null;
async function openLibrary(root?: string, copyFrom?: string) {
  if (!root) return;
  // an unplugged drive must not silently become a new empty library
  if (!copyFrom && readConfig().library === root && !fs.existsSync(path.join(root, 'Database', 'clipbank.db'))) { libraryError = `The library at ${root} cannot be found. Reconnect the drive, or choose another folder.`; return; }
  try { await call('$open', { root, copyFrom, creds: readCreds(), app: { logDir: LOGS, version: app.getVersion() } }); libraryError = null; } catch (e: any) { libraryError = e.message; throw e; }
}

const TYPES: Record<string, string> = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.jpg': 'image/jpeg' };
/** media://<kind>/<id>: only files the database knows about, with range requests so seeking works */
async function serveMedia(req: Request): Promise<Response> {
  const u = new URL(req.url), file: string | null = await call('media.path', { kind: u.hostname, id: Number(u.pathname.slice(1)) }).catch(() => null);
  if (!file || u.hostname === 'export') return new Response(null, { status: 404 });
  let size: number; try { size = (await fs.promises.stat(file)).size; } catch { return new Response(null, { status: 404 }); }
  const type = TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream', m = req.headers.get('range')?.match(/bytes=(\d*)-(\d*)/);
  let a = 0, b = size - 1, status = 200;
  if (m && (m[1] || m[2])) { if (m[1]) { a = +m[1]; if (m[2]) b = Math.min(b, +m[2]); } else a = Math.max(0, size - +m[2]); status = 206; if (a > b) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } }); }
  const s = fs.createReadStream(file, { start: a, end: b }); s.on('error', () => {});
  return new Response(Readable.toWeb(s) as any, { status, headers: { 'Content-Type': type, 'Content-Length': String(b - a + 1), 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache', ...(status === 206 ? { 'Content-Range': `bytes ${a}-${b}/${size}` } : {}) } });
}
const isWeb = (u: string) => { try { return ['https:', 'http:'].includes(new URL(u).protocol); } catch { return false; } };

const actions: Record<string, (p: any) => unknown> = {
  boot: () => ({ library: libraryError ? null : readConfig().library ?? null, error: libraryError, suggested: readConfig().library ?? path.join(app.getPath('videos'), 'Clip_Bank'), platform: process.platform }),
  /** pick = parent folder or drive; the library itself is always a Clip_Bank folder */
  pickLibrary: async () => { const r = await dialog.showOpenDialog(win!, { title: 'Choose a drive or folder', properties: ['openDirectory', 'createDirectory'] }); if (r.canceled) return null; const d = r.filePaths[0]; return fs.existsSync(path.join(d, 'Database', 'clipbank.db')) || path.basename(d) === 'Clip_Bank' ? d : path.join(d, 'Clip_Bank'); },
  setLibrary: async (p: { root: string; copy: boolean }) => { const cur = readConfig().library; await openLibrary(p.root, p.copy ? cur : undefined); writeConfig({ ...readConfig(), library: p.root }); win?.webContents.send('event', 'changed', '*'); },
  pickVideos: async () => { const r = await dialog.showOpenDialog(win!, { title: 'Choose videos', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Video', extensions: ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', 'mpg', 'mpeg', 'mts', 'm2ts', '3gp', 'wmv', 'flv'] }, { name: 'All files', extensions: ['*'] }] }); return r.canceled ? [] : r.filePaths; },
  pickFolder: async () => { const r = await dialog.showOpenDialog(win!, { title: 'Choose a folder of videos', properties: ['openDirectory'] }); return r.canceled ? [] : r.filePaths; },
  pickCsv: async () => { const r = await dialog.showOpenDialog(win!, { title: 'Choose a CSV', properties: ['openFile'], filters: [{ name: 'CSV', extensions: ['csv', 'txt', 'tsv'] }] }); return r.canceled ? null : r.filePaths[0]; },
  openExternal: (p: { url: string }) => { if (!isWeb(p.url)) throw new Error('Only web links can be opened.'); return shell.openExternal(p.url); },
  reveal: async (p: { kind: string; id: number }) => { const f: string | null = await call('media.path', p); if (!f || !fs.existsSync(f)) throw new Error('The file does not exist on disk.'); if (p.kind === 'export') { const e = await shell.openPath(f); if (e) throw new Error(e); } else shell.showItemInFolder(f); },
  openFolder: async (p: { which: 'library' | 'logs' }) => { const e = await shell.openPath(p.which === 'logs' ? LOGS : readConfig().library ?? LOGS); if (e) throw new Error(e); },
  setCreds: async (p: { id: string; values: Record<string, string> | null }) => { const c = readCreds(); if (p.values) c[p.id] = Object.fromEntries(Object.entries(p.values).map(([k, v]) => [k, v.trim()])); else delete c[p.id]; writeCreds(c); await call('$creds', c); },
};

app.whenReady().then(async () => {
  fs.mkdirSync(LOGS, { recursive: true });
  protocol.handle('media', serveMedia);
  const web = path.join(__dirname, '../renderer');
  protocol.handle('app', (req) => { const p = path.normalize(path.join(web, decodeURIComponent(new URL(req.url).pathname))); return p.startsWith(web) ? net.fetch(pathToFileURL(p).href) : new Response(null, { status: 403 }); });
  const wrap = async (fn: () => unknown) => { try { return { ok: await fn() }; } catch (e: any) { return { error: String(e?.message ?? e) }; } };
  const ours = (e: Electron.IpcMainInvokeEvent) => e.sender === win?.webContents;
  ipcMain.handle('engine', (e, m: string, p) => (ours(e) && !m.startsWith('$') ? wrap(() => call(m, p)) : { error: 'Not allowed.' }));
  ipcMain.handle('shell', (e, a: string, p) => (ours(e) && Object.hasOwn(actions, a) ? wrap(() => actions[a](p)) : { error: 'Not allowed.' }));
  startEngine(); await openLibrary(readConfig().library).catch(() => {});

  win = new BrowserWindow({ width: 1440, height: 900, minWidth: 1024, minHeight: 680, backgroundColor: '#0b0b0f', show: false, autoHideMenuBar: true, title: 'Clip Bank', icon: path.join(app.getAppPath(), 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false } });
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(({ url }) => { if (isWeb(url)) void shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.once('ready-to-show', () => win!.show()); win.on('closed', () => { win = null; });
  await win.loadURL(DEV ?? 'app://ui/index.html');
});
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());
app.on('before-quit', (e) => {
  if (quitting) return; quitting = true; e.preventDefault();
  // let the engine stop FFmpeg and close the database; never hang on exit
  void Promise.race([call('$stop').catch(() => {}), new Promise((r) => setTimeout(r, 6000))]).then(() => { engine?.kill(); app.quit(); });
});
