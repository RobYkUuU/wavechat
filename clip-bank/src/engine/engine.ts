import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_SETTINGS } from '../shared/defaults';
import type { Brand, Category, ExportOptions, ImportMeta, JobType, Permission, Platform, Settings, Video } from '../shared/types';
import { Db, now } from './db';
import { Cancelled, probe, run, X264, colorFilter } from './ffmpeg';
import { jpeg, phash, quality, sampleFrames } from './frames';
import { Library, safeName } from './library';
import { log } from './logger';
import { ocr, ocrAvailable, stopOcr } from './ocr';
import { render } from './render';
import { describe, detectScenes, propose, scan, type Scan } from './scan';
import { credKey, source, type Creds } from './sources';
import { hashtags, matchBrand, matchBrandOcr, matchCategories, productTags, TagSet, watermark } from './tagging';
import { parseUrl } from './urls';
import { classify, stopVision, visionInstalled } from './vision';
import { OBJECT_PROMPTS } from '../shared/defaults';
import { toCsv } from './csv';

export type VideoRow = Omit<Video, 'category_ids'> & { category_ids: string; sha256: string | null; download_url: string | null; hdr: number; sar: number };
interface JobRow { id: number; type: JobType; video_id: number | null; ref_id: number | null; payload: string; label: string; attempts: number }
interface Ctx { job: JobRow; signal: AbortSignal; stage: (s: string, p?: number | null) => void }
class Duplicate extends Error {}

export const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi', '.mpg', '.mpeg', '.mts', '.m2ts', '.3gp', '.wmv', '.flv']);
const orient = (w: number, h: number) => (Math.abs(w - h) / Math.max(w, h) < 0.05 ? 'Square' : h > w ? 'Vertical' : 'Horizontal');

export class Engine {
  db: Db; lib: Library; creds: Record<string, Creds> = {};
  private running = new Map<number, AbortController>();
  private stopped = false; private emitTimer: NodeJS.Timeout | null = null; private pending = new Set<string>();

  constructor(root: string, private emit: (topic: string) => void) {
    this.lib = new Library(root);
    this.db = new Db(path.join(root, 'Database', 'clipbank.db'));
    // jobs that were running when the app closed start over; every job is safe to repeat
    this.db.run("UPDATE jobs SET status='queued', stage=NULL, progress=NULL WHERE status='running'");
    this.db.run("DELETE FROM jobs WHERE status IN ('done','cancelled') AND finished_at < ?", new Date(Date.now() - 14 * 864e5).toISOString());
  }
  settings(): Settings {
    const s: any = { ...DEFAULT_SETTINGS };
    for (const r of this.db.all<{ key: string; value: string }>('SELECT * FROM settings')) if (r.key in s) s[r.key] = JSON.parse(r.value);
    return s;
  }
  brands() { return this.db.all<any>('SELECT * FROM brands ORDER BY id').map((b) => ({ ...b, keywords: JSON.parse(b.keywords) })) as Brand[]; }
  categories() { return this.db.all<any>('SELECT * FROM categories ORDER BY id').map((b) => ({ ...b, keywords: JSON.parse(b.keywords) })) as Category[]; }
  video(id: number) { const v = this.db.get<VideoRow>('SELECT * FROM videos WHERE id=?', id); if (!v) throw new Error('Video not found.'); return v; }

  /** Coalesced change events: the UI refetches what it shows. */
  changed(...t: string[]) {
    t.forEach((x) => this.pending.add(x));
    this.emitTimer ??= setTimeout(() => { this.emitTimer = null; const p = [...this.pending]; this.pending.clear(); if (!this.stopped) p.forEach((x) => this.emit(x)); }, 150);
  }

  /* ---------------- job queue ---------------- */
  enqueue(type: JobType, label: string, o: { video_id?: number | null; ref_id?: number | null; payload?: object } = {}) {
    const id = this.db.insert('INSERT INTO jobs(type,video_id,ref_id,payload,label,created_at) VALUES(?,?,?,?,?,?)', type, o.video_id ?? null, o.ref_id ?? null, JSON.stringify(o.payload ?? {}), label, now());
    this.changed('jobs'); setImmediate(() => this.pump()); return id;
  }
  busy() { return this.running.size; }
  pump() {
    if (this.stopped) return;
    const max = Math.max(1, this.settings().max_jobs);
    while (this.running.size < max) {
      // cutting and exporting are what the user is waiting for, so they go ahead of new analysis
      const j = this.db.get<JobRow>("SELECT * FROM jobs WHERE status='queued' ORDER BY CASE type WHEN 'cut' THEN 0 WHEN 'export' THEN 0 WHEN 'fetch' THEN 1 WHEN 'ingest' THEN 1 ELSE 2 END, id LIMIT 1");
      if (!j) break;
      const ac = new AbortController(); this.running.set(j.id, ac);
      this.db.run("UPDATE jobs SET status='running', attempts=attempts+1, error=NULL, progress=NULL, finished_at=NULL WHERE id=?", j.id);
      void this.exec(j, ac);
    }
    this.changed('jobs');
  }
  private async exec(job: JobRow, ac: AbortController) {
    let last = 0;
    const stage = (s: string, p: number | null = null) => { const t = Date.now(); if (p !== null && p < 1 && t - last < 200) return; last = t; this.db.run('UPDATE jobs SET stage=?, progress=? WHERE id=?', s, p, job.id); this.changed('jobs'); };
    const finish = (status: string, error: string | null) => this.db.run('UPDATE jobs SET status=?, error=?, progress=?, finished_at=? WHERE id=?', status, error, status === 'done' ? 1 : null, now(), job.id);
    try {
      await this[`do_${job.type}`]({ job, signal: ac.signal, stage });
      finish('done', null);
    } catch (e: any) {
      if (this.stopped) return; // stays "running" in the database and is re-queued on next start
      const msg = String(e?.message ?? e), status = e instanceof Duplicate ? 'duplicate' : e instanceof Cancelled || ac.signal.aborted ? 'cancelled' : 'failed';
      finish(status, status === 'cancelled' ? null : msg);
      if (status === 'failed') log('error', `Job ${job.id} ${job.type} "${job.label}": ${e?.stack ?? msg}`);
      if (status !== 'duplicate' && job.video_id && ['fetch', 'analyze'].includes(job.type) && !job.payload.includes('only_clip')) this.db.run("UPDATE videos SET status='failed', error=? WHERE id=?", status === 'cancelled' ? 'Cancelled' : msg, job.video_id);
      if (job.type === 'cut' && job.ref_id) this.db.run("UPDATE clips SET cut_state='failed' WHERE id=?", job.ref_id);
      if (job.type === 'export' && job.ref_id) this.db.run('UPDATE exports SET status=?, error=? WHERE id=?', status, msg, job.ref_id);
    } finally {
      this.running.delete(job.id);
      if (!this.stopped) { this.changed('jobs', 'videos', 'clips', 'exports', 'stats'); this.pump(); }
    }
  }
  cancel(id: number) {
    const r = this.running.get(id); if (r) return r.abort();
    this.db.run("UPDATE jobs SET status='cancelled', finished_at=? WHERE id=? AND status='queued'", now(), id);
    const j = this.db.get<JobRow>('SELECT * FROM jobs WHERE id=?', id);
    if (j?.type === 'cut' && j.ref_id) this.db.run("UPDATE clips SET cut_state='failed' WHERE id=?", j.ref_id);
    if (j?.type === 'export' && j.ref_id) this.db.run("UPDATE exports SET status='cancelled' WHERE id=?", j.ref_id);
    if (j?.video_id && ['fetch', 'analyze'].includes(j.type) && !j.payload.includes('only_clip')) this.db.run("UPDATE videos SET status='failed', error='Cancelled' WHERE id=?", j.video_id);
    this.changed('jobs', 'videos', 'clips', 'exports');
  }
  retry(id: number) {
    const j = this.db.get<JobRow & { status: string }>('SELECT * FROM jobs WHERE id=?', id); if (!j || !['failed', 'cancelled'].includes(j.status)) return;
    if (j.type === 'cut' && j.ref_id) this.db.run("UPDATE clips SET cut_state='queued' WHERE id=?", j.ref_id);
    if (j.type === 'export' && j.ref_id) this.db.run("UPDATE exports SET status='queued', error=NULL WHERE id=?", j.ref_id);
    if (j.video_id && !j.payload.includes('only_clip')) this.db.run("UPDATE videos SET status=CASE ? WHEN 'fetch' THEN 'queued' WHEN 'analyze' THEN 'analyzing' ELSE status END, error=NULL WHERE id=?", j.type, j.video_id);
    this.db.run("UPDATE jobs SET status='queued', error=NULL, stage=NULL WHERE id=?", id); this.pump(); this.changed('videos', 'clips', 'exports');
  }
  async stop() {
    this.stopped = true; if (this.emitTimer) clearTimeout(this.emitTimer);
    for (const a of this.running.values()) a.abort();
    for (let i = 0; i < 100 && this.running.size; i++) await new Promise((r) => setTimeout(r, 50));
    await Promise.all([stopOcr(), stopVision()]); this.db.close();
  }

  /* ---------------- importing ---------------- */
  findExisting(platform: Platform, external_id: string) {
    const p = platform.startsWith('youtube') ? ['youtube', 'youtube_shorts'] : [platform, platform];
    return this.db.get<{ id: number; status: Video['status']; path: string | null }>('SELECT id,status,path FROM videos WHERE platform IN (?,?) AND external_id=?', p[0], p[1], external_id);
  }
  addUrl(raw: string, meta: ImportMeta, extra: { title?: string | null; creator?: string | null; download_url?: string | null; platform?: Platform } = {}): { url: string; outcome: 'queued' | 'duplicate' | 'invalid' | 'needs_rights'; message: string } {
    const p = parseUrl(raw); if (!p) return { url: raw, outcome: 'invalid', message: 'Not a video link this app recognizes.' };
    const platform = extra.platform ?? p.platform;
    if (this.findExisting(platform, p.external_id)) return { url: p.url, outcome: 'duplicate', message: 'Already in the library.' };
    if (platform === 'direct' && meta.permission === 'unknown') return { url: p.url, outcome: 'needs_rights', message: 'Choose a usage right before downloading.' };
    if (meta.permission === 'unknown') { // an agreement saved for this creator covers their links
      const c = this.db.all<{ handle: string; permission: Permission; permission_note: string | null }>("SELECT * FROM creators WHERE permission!='unknown' AND (platform=? OR (platform LIKE 'youtube%' AND ? LIKE 'youtube%'))", platform, platform).find((x) => { const h = x.handle.toLowerCase().replace(/^@/, ''); return p.url.toLowerCase().split('/').some((s) => s.replace(/^@/, '') === h) || (extra.creator ?? meta.creator ?? '').toLowerCase().replace(/^@/, '') === h; });
      if (c) meta = { ...meta, permission: c.permission, permission_note: c.permission_note ?? undefined };
    }
    const id = this.insertVideo({ platform, source_url: p.url, external_id: p.external_id, download_url: extra.download_url ?? null, title: extra.title ?? meta.title ?? null, creator: extra.creator ?? meta.creator ?? null }, meta, 'queued');
    this.enqueue('fetch', extra.title?.slice(0, 80) || p.url, { video_id: id }); this.changed('videos');
    return { url: p.url, outcome: 'queued', message: 'Added to the queue.' };
  }
  private insertVideo(v: { platform: Platform; source_url: string | null; external_id: string | null; download_url?: string | null; title: string | null; creator: string | null }, m: ImportMeta, status: Video['status']) {
    return this.db.insert(`INSERT INTO videos(platform,source_url,external_id,download_url,title,creator,permission,permission_note,brand_id,campaign_id,category_ids,keywords,status,imported_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      v.platform, v.source_url, v.external_id, v.download_url ?? null, v.title, v.creator, m.permission, m.permission_note || null, m.brand_id ?? null, m.campaign_id ?? null, JSON.stringify(m.category_ids ?? []), m.keywords || null, status, now());
  }

  /** Resolve a link: metadata through official endpoints, file only where the source provides one. */
  async do_fetch({ job, signal, stage }: Ctx) {
    let v = this.video(job.video_id!); const src = source(v.platform);
    stage('Reading link');
    if (v.external_id?.startsWith('short:')) {
      const r = await fetch(v.source_url!, { redirect: 'follow', signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]) }).catch((e) => { throw new Error(`The short link could not be opened: ${e.cause?.code ?? e.message}`); });
      void r.body?.cancel(); const p = parseUrl(r.url);
      if (p && !p.short && p.platform !== 'direct') {
        const ex = this.findExisting(p.platform, p.external_id); if (ex) { this.replaceBy(job, v.id, ex.id); throw new Duplicate('Already in the library.'); }
        this.db.update('videos', v.id, { external_id: p.external_id, source_url: p.url }); v = this.video(v.id);
      }
    }
    if (src.lookup && !v.download_url) {
      try {
        const m = await src.lookup(v.source_url!, v.external_id!, this.creds[credKey(v.platform)] ?? {});
        this.db.update('videos', v.id, { title: v.title ?? m.title ?? null, creator: v.creator ?? m.creator ?? null, download_url: m.download_url ?? null });
        if (m.title) this.db.run('UPDATE jobs SET label=? WHERE id=?', m.title.slice(0, 80), job.id);
      } catch (e: any) {
        // the link is still useful without a title; the failure is kept visible in the log
        log('warn', `Metadata for ${v.source_url}: ${e.message}`);
        if (v.platform === 'x' && this.creds.x?.token) throw e;
      }
      v = this.video(v.id);
    }
    const url = v.platform === 'direct' ? v.source_url : v.download_url;
    if (!url || v.permission === 'unknown') {
      this.db.update('videos', v.id, { status: 'needs_file', error: null });
      stage(url ? 'Saved. Confirm usage rights to download' : 'Saved. Attach the video file'); return;
    }
    this.db.update('videos', v.id, { status: 'downloading', error: null }); this.changed('videos');
    const tmp = this.lib.abs(`Originals/.incoming/dl-${job.id}`);
    try {
      const name = await this.download(url, tmp, signal, stage);
      await this.ingest({ job, signal, stage }, tmp, v.original_filename ?? name, true, v.id, null);
    } finally { fs.rmSync(tmp, { force: true }); }
  }
  private async download(url: string, to: string, signal: AbortSignal, stage: Ctx['stage']): Promise<string> {
    const idle = new AbortController(); let timer: NodeJS.Timeout | undefined; const kick = () => { clearTimeout(timer); timer = setTimeout(() => idle.abort(), 45000); };
    kick();
    try {
      const r = await fetch(url, { signal: AbortSignal.any([signal, idle.signal]), headers: { Accept: 'video/*,application/octet-stream;q=0.9,*/*;q=0.5' } });
      if (!r.ok || !r.body) throw new Error(`The server answered ${r.status} ${r.statusText}`.trim() + ([401, 403].includes(r.status) ? '. The file is private or the link expired.' : '.'));
      const type = r.headers.get('content-type') ?? '';
      if (/text\/html|application\/json|mpegurl|dash\+xml/i.test(type)) throw new Error('This link opens a web page or a stream, not a video file. Save the file yourself and import it from disk.');
      const total = Number(r.headers.get('content-length')) || 0, min = this.settings().min_free_gb; this.lib.ensureSpace(total, min);
      const out = fs.createWriteStream(to); let done = 0, check = 0, werr: Error | null = null; out.on('error', (e) => { werr = e; });
      try {
        for await (const c of r.body as any as AsyncIterable<Uint8Array>) {
          kick(); if (werr) throw werr;
          if (!out.write(c)) await new Promise<void>((k) => { out.once('drain', k); out.once('error', () => k()); });
          done += c.length; if (done - check > 2e8) { check = done; this.lib.ensureSpace(0, min); }
          stage(`Downloading ${(done / 1e6).toFixed(1)}${total ? ' of ' + (total / 1e6).toFixed(1) : ''} MB`, total ? Math.min(0.999, done / total) : null);
        }
      } finally { await new Promise<void>((k) => { if (out.destroyed) k(); else out.end(() => k()); }); }
      if (werr) throw werr;
      if (total && done < total && !r.headers.get('content-encoding')) throw new Error('The download was cut off. Retry it.');
      const cd = r.headers.get('content-disposition')?.match(/filename="?([^";]+)/)?.[1];
      let base = cd ?? path.posix.basename(new URL(r.url).pathname); try { base = decodeURIComponent(base); } catch { /* keep raw */ }
      base = path.basename(base) || 'video';
      return VIDEO_EXT.has(path.extname(base).toLowerCase()) ? base : base + (/webm/.test(type) ? '.webm' : /quicktime/.test(type) ? '.mov' : '.mp4');
    } catch (e: any) {
      if (signal.aborted) throw new Cancelled();
      if (idle.signal.aborted) throw new Error('The download stalled for 45 seconds. Retry it.');
      throw e?.message === 'fetch failed' ? new Error(`Could not connect: ${e.cause?.code ?? e.cause?.message ?? 'network error'}`) : e;
    } finally { clearTimeout(timer); }
  }
  /** Hand the queue entry over to the video we already have, then drop the redundant row. */
  private replaceBy(job: JobRow, dropId: number | null, keepId: number) {
    this.db.run('UPDATE jobs SET video_id=? WHERE id=?', keepId, job.id); job.video_id = keepId;
    if (dropId && dropId !== keepId) this.db.run('DELETE FROM videos WHERE id=? AND path IS NULL', dropId);
  }
  async do_ingest(ctx: Ctx) {
    const p = JSON.parse(ctx.job.payload) as { file: string; meta: ImportMeta; attach_to?: number };
    if (!fs.existsSync(p.file)) throw new Error('The file is no longer at ' + p.file);
    await this.ingest(ctx, p.file, path.basename(p.file), false, p.attach_to ?? null, p.meta);
  }
  /** Copy + hash in one pass, reject exact duplicates, then file it under Originals/. */
  private async ingest({ job, signal, stage }: Ctx, file: string, name: string, owned: boolean, videoId: number | null, meta: ImportMeta | null) {
    stage('Checking file'); const info = await probe(file), size = fs.statSync(file).size;
    if (!owned) this.lib.ensureSpace(size, this.settings().min_free_gb);
    const tmp = owned ? file : this.lib.abs(`Originals/.incoming/cp-${job.id}`), hash = createHash('sha256');
    try {
      const rd = fs.createReadStream(file, { highWaterMark: 1 << 20, signal }), wr = owned ? null : fs.createWriteStream(tmp); let done = 0, werr: Error | null = null;
      wr?.on('error', (e) => { werr = e; });
      try {
        for await (const c of rd as AsyncIterable<Buffer>) { if (werr) throw werr; hash.update(c); if (wr && !wr.write(c)) await new Promise<void>((k) => { wr.once('drain', k); wr.once('error', () => k()); }); done += c.length; stage(owned ? 'Checking for duplicates' : 'Copying to library', Math.min(0.999, done / size)); }
      } catch (e) { throw signal.aborted ? new Cancelled() : e; } finally { if (wr && !wr.destroyed) await new Promise<void>((k) => wr.end(() => k())); }
      if (werr) throw werr;
      const sha = hash.digest('hex'), same = this.db.get<{ id: number; title: string; original_filename: string }>('SELECT id,title,original_filename FROM videos WHERE sha256=?', sha);
      if (same && same.id !== videoId) { this.replaceBy(job, videoId, same.id); throw new Duplicate(`Same file as "${same.title ?? same.original_filename}".`); }

      const id = videoId ?? this.insertVideo({ platform: meta?.platform ?? 'local', source_url: null, external_id: null, title: meta?.title ?? path.parse(name).name, creator: meta?.creator ?? null }, meta!, 'analyzing');
      job.video_id = id; this.db.run('UPDATE jobs SET video_id=? WHERE id=?', id, job.id);
      const v = this.video(id);
      if (!v.brand_id) { const b = matchBrand([v.title, v.keywords, name].filter(Boolean).join(' '), this.brands()); if (b) { v.brand_id = b.id; this.db.update('videos', id, { brand_id: b.id }); } }
      const folder = v.brand_id ? this.db.get<{ folder: string }>('SELECT folder FROM brands WHERE id=?', v.brand_id)!.folder : 'Unsorted';
      this.lib.dir('Originals', folder);
      const ext = path.extname(name).toLowerCase(), rel = this.lib.unique(`Originals/${folder}/${safeName(path.parse(name).name)}_${id}${VIDEO_EXT.has(ext) ? ext : '.mp4'}`);
      fs.renameSync(tmp, this.lib.abs(rel));
      this.db.update('videos', id, { path: rel, sha256: sha, size, original_filename: name, duration: info.duration, width: info.width, height: info.height, fps: info.fps, vcodec: info.vcodec, has_audio: +info.has_audio, hdr: +info.hdr, sar: info.sar, status: 'analyzing', error: null });
      const playable = ['h264', 'vp8', 'vp9', 'av1'].includes(info.vcodec) && ['yuv420p', 'yuvj420p'].includes(info.pix_fmt) && /mp4|webm/.test(info.format);
      this.enqueue('analyze', v.title ?? name, { video_id: id, payload: { proxy: !playable } });
    } finally { if (!owned) fs.rmSync(tmp, { force: true }); }
  }

  /* ---------------- analysis ---------------- */
  async do_analyze({ job, signal, stage }: Ctx) {
    const opt = JSON.parse(job.payload) as { proxy?: boolean; durations?: number[]; only_clip?: number };
    const v = this.video(job.video_id!), S = this.settings(); if (!v.path) throw new Error('No video file is attached yet.');
    const file = this.lib.abs(v.path); if (!fs.existsSync(file)) throw new Error('The original file is missing: ' + v.path);
    const info = { duration: v.duration!, width: v.width!, height: v.height!, fps: v.fps!, hdr: !!v.hdr };
    if (opt.only_clip) { stage('Tagging clip'); await this.tagClip(opt.only_clip, v, S, signal); return; }
    this.lib.ensureSpace(5e7, S.min_free_gb);

    if (!v.thumb) { const t = `Thumbnails/video_${v.id}.jpg`; await jpeg(file, Math.min(1, info.duration / 3), this.lib.abs(t), info.width, info.height, 360, info.hdr, signal); this.db.update('videos', v.id, { thumb: t }); this.changed('videos'); }
    if (opt.proxy && !v.proxy_path) {
      const p = `Database/previews/${v.id}.mp4`, part = this.lib.abs(p + '.part');
      await run('ffmpeg', ['-y', '-i', file, '-map', '0:v:0', '-map', '0:a:0?', '-vf', `${colorFilter(info.hdr)}scale='if(gt(iw,ih),-2,min(iw,540))':'if(gt(iw,ih),min(ih,540),-2)',scale=trunc(iw/2)*2:trunc(ih/2)*2`, ...X264, '-crf', '26', '-preset', 'veryfast', '-c:a', 'aac', '-ac', '2', '-movflags', '+faststart', '-f', 'mp4', part], { signal, onProgress: (t) => stage('Making a preview copy (this format cannot play directly)', Math.min(0.999, t / info.duration)) });
      fs.renameSync(part, this.lib.abs(p)); this.db.update('videos', v.id, { proxy_path: p });
    }
    const cache = this.lib.abs(`Database/analysis/${v.id}.json`); let sc: Scan;
    if (fs.existsSync(cache)) sc = JSON.parse(fs.readFileSync(cache, 'utf8'));
    else { sc = await scan(file, info, signal, (p) => stage('Detecting scenes', p)); fs.writeFileSync(cache + '.tmp', JSON.stringify(sc)); fs.renameSync(cache + '.tmp', cache); }

    const scenes = detectScenes(sc, info.duration, S.sensitivity), all = propose(sc, scenes, opt.durations?.length ? opt.durations : S.durations, 1e6), picked = propose(sc, scenes, opt.durations?.length ? opt.durations : S.durations, S.max_clips);
    const ids: number[] = [];
    this.db.tx(() => {
      this.db.run('DELETE FROM scenes WHERE video_id=?', v.id);
      scenes.forEach((r, i) => { const d = describe(sc, r); this.db.run('INSERT INTO scenes(video_id,idx,start,"end",brightness,motion,activity) VALUES(?,?,?,?,?,?,?)', v.id, i, r.start, r.end, d.brightness, d.motion, d.activity); });
      for (const c of this.db.all<{ id: number; thumb: string | null }>("SELECT id,thumb FROM clips WHERE video_id=? AND status='pending' AND manual=0", v.id)) { this.lib.remove(c.thumb); this.db.run('DELETE FROM clips WHERE id=?', c.id); }
      const kept = this.db.all<{ start: number; end: number }>('SELECT start,"end" FROM clips WHERE video_id=?', v.id);
      for (const r of picked) {
        // never re-propose something already approved, rejected or cut by hand
        if (kept.some((k) => Math.min(k.end, r.end) - Math.max(k.start, r.start) > 0.5 * (r.end - r.start))) continue;
        ids.push(this.db.insert('INSERT INTO clips(video_id,start,"end",orientation,created_at) VALUES(?,?,?,?,?)', v.id, r.start, r.end, orient(info.width, info.height), now()));
      }
      this.db.update('videos', v.id, { scan_note: all.length > picked.length ? `${all.length} possible segments, best ${picked.length} proposed (limit in Settings)` : null });
    });
    this.changed('clips', 'videos');
    let ocrError: string | null = null;
    for (let i = 0; i < ids.length; i++) { stage(`Tagging clip ${i + 1} of ${ids.length}`, i / ids.length); ocrError = (await this.tagClip(ids[i], this.video(v.id), S, signal)) ?? ocrError; this.changed('clips'); }

    // a brand that is legible in the footage can file an original that arrived without one
    if (!v.brand_id) {
      const top = this.db.get<{ brand_id: number }>('SELECT brand_id FROM clips WHERE video_id=? AND brand_id IS NOT NULL GROUP BY brand_id ORDER BY COUNT(*) DESC LIMIT 1', v.id);
      if (top) { this.db.update('videos', v.id, { brand_id: top.brand_id }); this.lib.placeOriginal(this.db, v.id); this.db.run("UPDATE clips SET brand_id=?, brand_source='text' WHERE video_id=? AND brand_id IS NULL AND status='pending'", top.brand_id, v.id); }
    }
    this.db.update('videos', v.id, { status: 'ready', error: ocrError });
  }

  /** Tags one clip. Returns a message when an optional detector failed; the clip is still usable. */
  private async tagClip(id: number, v: VideoRow, S: Settings, signal: AbortSignal): Promise<string | null> {
    const c = this.db.get<{ start: number; end: number; brand_id: number | null; brand_source: string | null; scene_label: string | null; primary_category_id: number | null }>('SELECT * FROM clips WHERE id=?', id); if (!c) return null;
    const file = this.lib.abs(v.path!), W = v.width!, H = v.height!, hdr = !!v.hdr, mid = (c.start + c.end) / 2; let warn: string | null = null;
    const s = await sampleFrames(file, c.start, c.end, W, H, hdr, signal), q = quality(s, Math.min(W, H));
    const thumb = `Thumbnails/clip_${id}.jpg`; await jpeg(file, mid, this.lib.abs(thumb), W, H, 360, hdr, signal);

    let text = '';
    if (S.ocr && ocrAvailable()) {
      const big = this.lib.abs(`Thumbnails/.ocr_${id}.jpg`);
      try { await jpeg(file, mid, big, W, H, 1080, hdr, signal); text = await ocr(big); } catch (e: any) { if (signal.aborted) throw new Cancelled(); warn = 'Text recognition failed: ' + e.message; log('warn', warn); } finally { fs.rmSync(big, { force: true }); }
    }
    const brands = this.brands(), cats = this.categories(), tags = new TagSet();
    const about = [v.title, v.description, v.keywords, v.original_filename].filter(Boolean).join(' ');
    let brand = v.brand_id, bsrc = v.brand_id ? 'import' : null;
    const seen = matchBrandOcr(text, brands); if (seen) { brand = seen.id; bsrc = 'ocr'; tags.add('logo or sign visible', 'ocr'); }

    const cat = new Map<number, string>();
    for (const i of JSON.parse(v.category_ids) as number[]) if (cats.some((k) => k.id === i)) cat.set(i, 'import');
    for (const k of matchCategories(text, cats)) if (!cat.has(k.id)) cat.set(k.id, 'ocr');
    let primary: number | null = null, label: string | null = null;

    if (S.vision && visionInstalled()) try {
      const none = ['a blurry picture of nothing in particular', 'a plain text graphic', 'an outdoor landscape', 'an animal or a pet', 'a vehicle or a machine', 'a monument or a tower', 'a cup or a plate on a table'];
      const obj = Object.entries(OBJECT_PROMPTS), cp = cats.filter((k) => k.prompt);
      const [pc, po, pb] = await classify(s, [[...cp.map((k) => k.prompt), ...none], [...obj.map(([, p]) => p), ...none], [...brands.map((b) => `a ${b.name} store with its logo`), 'a store without any visible brand', 'the inside of a home', ...none]]);
      const bi = pc.indexOf(Math.max(...pc)); if (bi < cp.length && pc[bi] >= 0.35) { primary = cp[bi].id; label = cp[bi].name; if (!cat.has(primary)) cat.set(primary, 'vision'); tags.add(cp[bi].name, 'vision', pc[bi]); }
      po.forEach((p, i) => { if (i < obj.length && p >= 0.2) tags.add(obj[i][0], 'vision', p); });
      const gi = pb.indexOf(Math.max(...pb)); if (!brand && gi < brands.length && pb[gi] >= 0.6) { brand = brands[gi].id; bsrc = 'vision'; tags.add(brands[gi].name, 'vision', pb[gi]); }
    } catch (e: any) { if (signal.aborted) throw new Cancelled(); warn = 'Vision tagging failed: ' + e.message; log('warn', warn); }
    // the title describes the whole video, so it only fills in when the picture itself gave no answer
    const fromTitle = matchCategories(about, cats); for (const k of fromTitle) if (!cat.has(k.id)) cat.set(k.id, 'text');
    if (primary === null) primary = [...cat.keys()].find((k) => cat.get(k) === 'ocr') ?? [...cat.keys()][0] ?? null;

    const wm = watermark(text); if (wm) tags.add('watermark', 'ocr'); if (wm && !wm.startsWith('@')) tags.add(wm, 'ocr');
    if (text.split(' ').length >= 3) tags.add('on-screen text', 'ocr');
    productTags(text).forEach((t) => tags.add(t, 'ocr')); productTags(about).forEach((t) => tags.add(t, 'text')); hashtags(about).forEach((t) => tags.add(t, 'text'));
    const sc = this.db.get<{ motion: string }>('SELECT motion FROM scenes WHERE video_id=? AND start<=? ORDER BY start DESC LIMIT 1', v.id, mid);
    if (sc) tags.add(sc.motion, 'signal'); q.notes.forEach((n) => tags.add(n, 'signal'));

    this.db.tx(() => {
      const manualBrand = c.brand_source === 'manual';
      this.db.update('clips', id, { thumb, quality: q.quality, quality_notes: q.notes.join(', ') || null, ocr_text: text || null, motion: sc?.motion ?? null, phash: phash(s), scene_label: label ?? c.scene_label, ...(manualBrand ? {} : { brand_id: brand, brand_source: bsrc }) });
      this.db.run("DELETE FROM clip_tags WHERE clip_id=? AND source!='manual'", id);
      for (const t of tags.list()) this.db.run('INSERT OR IGNORE INTO clip_tags(clip_id,name,source,confidence) VALUES(?,?,?,?)', id, t.name, t.source, t.confidence);
      if (!this.db.get("SELECT 1 FROM clip_categories WHERE clip_id=? AND source='manual'", id)) {
        this.db.run('DELETE FROM clip_categories WHERE clip_id=?', id); for (const [k, src] of cat) this.db.run('INSERT INTO clip_categories VALUES(?,?,?)', id, k, src);
        this.db.update('clips', id, { primary_category_id: primary });
      }
    });
    return warn;
  }

  /* ---------------- cutting & exporting ---------------- */
  queueCut(id: number) {
    const c = this.db.get<{ title: string | null; start: number }>('SELECT v.title,c.start FROM clips c JOIN videos v ON v.id=c.video_id WHERE c.id=?', id); if (!c) return;
    if (this.db.get("SELECT 1 FROM jobs WHERE type='cut' AND ref_id=? AND status='queued'", id)) return;
    this.db.update('clips', id, { cut_state: 'queued' }); this.enqueue('cut', `Clip ${id} · ${(c.title ?? 'video').slice(0, 60)}`, { ref_id: id });
  }
  clipSource(id: number) {
    return this.db.get<any>(`SELECT c.*, v.path vpath, v.width, v.height, v.hdr, v.has_audio, v.title vtitle, v.permission, v.permission_note, v.source_url, v.creator, v.platform, v.original_filename, v.imported_at, v.size vsize, v.duration vdur, b.name brand, b.folder bfolder, k.name category
      FROM clips c JOIN videos v ON v.id=c.video_id LEFT JOIN brands b ON b.id=c.brand_id LEFT JOIN categories k ON k.id=c.primary_category_id WHERE c.id=?`, id);
  }
  async do_cut({ job, signal, stage }: Ctx) {
    const c = this.clipSource(job.ref_id!); if (!c || c.status !== 'approved') return;
    const src = this.lib.abs(c.vpath); if (!fs.existsSync(src)) throw new Error('The original file is missing: ' + c.vpath);
    this.lib.ensureSpace(Math.max(2e7, (c.vsize / c.vdur) * c.duration * 3), this.settings().min_free_gb);
    const tmp = this.lib.abs(`Database/cut-${job.id}.mp4`);
    try {
      await render({ file: src, start: c.start, duration: c.duration, hdr: !!c.hdr, has_audio: !!c.has_audio, crop_x: c.crop_x }, tmp, { framing: 'original', height: 1920, mute: false }, signal, (p) => stage('Cutting', p));
      const fresh = this.clipSource(c.id); if (!fresh || fresh.status !== 'approved') return;
      const folder = this.lib.clipFolder(this.db, fresh.brand_id, fresh.primary_category_id), old = fresh.path;
      this.lib.dir(...folder.split('/')); const rel = this.lib.unique(`${folder}/${safeName([fresh.brand, fresh.category ?? 'clip'].filter(Boolean).join('_'))}_${c.id}.mp4`);
      fs.renameSync(tmp, this.lib.abs(rel)); this.db.update('clips', c.id, { path: rel, cut_state: 'ready' }); if (old && old !== rel) this.lib.remove(old);
      await jpeg(src, (c.start + c.end) / 2, this.lib.abs(`Thumbnails/clip_${c.id}.jpg`), c.width, c.height, 360, !!c.hdr, signal).catch(() => {});
    } finally { fs.rmSync(tmp, { force: true }); }
  }
  createExport(name: string, items: { clip_id: number; label?: string }[], options: ExportOptions) {
    if (!items.length) throw new Error('Select at least one clip.');
    const rows = items.map((i) => ({ ...i, c: this.clipSource(i.clip_id) })).filter((r) => r.c);
    const pend = rows.filter((r) => r.c.status !== 'approved').length; if (pend) throw new Error(`${pend} selected clip${pend > 1 ? 's are' : ' is'} not approved yet.`);
    const un = rows.filter((r) => r.c.permission === 'unknown').length; if (un) throw new Error(`${un} selected clip${un > 1 ? 's have' : ' has'} no confirmed usage rights. Set the permission status first.`);
    let folder = `Exports/${safeName(name)}`; const base = folder; for (let i = 2; fs.existsSync(this.lib.abs(folder)) || this.db.get('SELECT 1 FROM exports WHERE folder=?', folder); i++) folder = `${base}_${i}`;
    const id = this.db.insert('INSERT INTO exports(name,folder,options,items,total,created_at) VALUES(?,?,?,?,?,?)', name, folder, JSON.stringify(options), JSON.stringify(rows.map(({ clip_id, label }) => ({ clip_id, label }))), rows.length, now());
    this.enqueue('export', `Export · ${name}`, { ref_id: id }); this.changed('exports'); return id;
  }
  async do_export({ job, signal, stage }: Ctx) {
    const e = this.db.get<{ id: number; name: string; folder: string; options: string; items: string; total: number }>('SELECT * FROM exports WHERE id=?', job.ref_id!); if (!e) return;
    const o = JSON.parse(e.options) as ExportOptions, items = JSON.parse(e.items) as { clip_id: number; label?: string }[], pad = String(items.length).length < 2 ? 2 : String(items.length).length;
    this.db.update('exports', e.id, { status: 'running', done: 0, error: null }); this.lib.dir(...e.folder.split('/'));
    const sheet: (string | number | null)[][] = [['file', 'label', 'brand', 'category', 'start_seconds', 'end_seconds', 'source_platform', 'source_url', 'creator', 'permission', 'permission_note', 'original_filename', 'import_date', 'tags']];
    const missing: string[] = [];
    for (let i = 0; i < items.length; i++) {
      const c = this.clipSource(items[i].clip_id), at = (p: number) => stage(`Exporting ${i + 1} of ${items.length}`, (i + p) / items.length); at(0);
      if (!c) { missing.push(`#${i + 1}`); continue; }
      const file = `${String(i + 1).padStart(pad, '0')}_${safeName([items[i].label ?? c.category, c.brand].filter(Boolean).join('_') || 'clip')}_${c.id}.mp4`, out = this.lib.abs(`${e.folder}/${file}`), part = out + '.part';
      const clip = c.path && c.cut_state === 'ready' && fs.existsSync(this.lib.abs(c.path)) ? this.lib.abs(c.path) : null, orig = fs.existsSync(this.lib.abs(c.vpath)) ? this.lib.abs(c.vpath) : null;
      this.lib.ensureSpace(3e7, this.settings().min_free_gb);
      try {
        if (o.framing === 'original' && !o.mute && clip) await fs.promises.copyFile(clip, part); // already a clean master: no second encode
        else if (orig) await render({ file: orig, start: c.start, duration: c.duration, hdr: !!c.hdr, has_audio: !!c.has_audio, crop_x: c.crop_x }, part, o, signal, at);
        else if (clip) await render({ file: clip, start: 0, duration: c.duration, hdr: false, has_audio: !!c.has_audio, crop_x: c.crop_x }, part, o, signal, at);
        else { missing.push(`clip ${c.id}`); continue; }
        fs.renameSync(part, out);
      } finally { fs.rmSync(part, { force: true }); }
      const tags = this.db.all<{ name: string }>('SELECT name FROM clip_tags WHERE clip_id=?', c.id).map((t) => t.name).join(', ');
      sheet.push([file, items[i].label ?? null, c.brand, c.category, c.start, c.end, c.platform, c.source_url, c.creator, c.permission as Permission, c.permission_note, c.original_filename, c.imported_at, tags]);
      this.db.update('exports', e.id, { done: i + 1 }); this.changed('exports');
    }
    fs.writeFileSync(this.lib.abs(`${e.folder}/sources.csv`), toCsv(sheet));
    if (missing.length) throw new Error(`Skipped, no video file found: ${missing.join(', ')}`);
    this.db.update('exports', e.id, { status: 'done' });
  }
}
