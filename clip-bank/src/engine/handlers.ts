import fs from 'node:fs';
import path from 'node:path';
import { buildQueries, buildSlots } from '../shared/defaults';
import type { Clip, ClipFilter, Collection, Dependency, ExportOptions, ExportRow, ImportMeta, Job, Permission, Platform, Scene, SearchResult, Settings, Slot, SourceInfo, Tag, Video } from '../shared/types';
import { now } from './db';
import { VIDEO_EXT, type Engine, type VideoRow } from './engine';
import { hasFilter, toolVersion } from './ffmpeg';
import { duplicateGroups } from './frames';
import { linksFromCsv } from './csv';
import { safeName } from './library';
import { logTail } from './logger';
import { ocrAvailable } from './ocr';
import { credKey, score, source, sourceInfo, type Hit } from './sources';
import { hasPhrase, norm } from './tagging';
import { installVision, stopVision, visionInstalled } from './vision';

const PERMS: Permission[] = ['unknown', 'owned', 'permission', 'licensed', 'public_domain'];
const permOf = (s?: string): Permission | null => {
  if (!s) return null; const t = s.toLowerCase();
  if ((PERMS as string[]).includes(t)) return t as Permission;
  return /\bown|mine\b/.test(t) ? 'owned' : /public domain|cc0/.test(t) ? 'public_domain' : /licen|creative commons|pexels/.test(t) ? 'licensed' : /permission|granted|approved|yes/.test(t) ? 'permission' : null;
};
const checkPerm = (p: Permission) => { if (!PERMS.includes(p)) throw new Error('Unknown permission status.'); return p; };
const DUR: Record<string, [number, number]> = { '0-1.5': [0, 1.5], '1.5-2.5': [1.5, 2.5], '2.5-3.5': [2.5, 3.5], '3.5-4.5': [3.5, 4.5], '4.5-999': [4.5, 1e9] };
const marks = (a: unknown[]) => a.map(() => '?').join(',');
const CLIP_COLS = 'c.*, v.platform, v.source_url, v.creator, v.title, v.permission, v.permission_note, v.original_filename, v.imported_at';

export function createHandlers(E: Engine, appInfo: { logDir: string; version: string }) {
  const db = E.db; let vision: { done: number; total: number | null; error: string | null } | null = null;

  const video = (r: any): Video => { const { sha256, download_url, hdr, sar, ...v } = r as VideoRow; return { ...v, category_ids: JSON.parse(r.category_ids) } as Video; };
  function hydrate(rows: any[]): Clip[] {
    if (!rows.length) return [];
    const cats = new Map<number, Clip['categories']>(), tags = new Map<number, Tag[]>();
    for (let i = 0; i < rows.length; i += 500) {
      const ids = rows.slice(i, i + 500).map((r) => r.id);
      for (const c of db.all<any>(`SELECT cc.clip_id,k.id,k.name FROM clip_categories cc JOIN categories k ON k.id=cc.category_id WHERE cc.clip_id IN (${marks(ids)}) ORDER BY k.id`, ...ids)) (cats.get(c.clip_id) ?? cats.set(c.clip_id, []).get(c.clip_id)!).push({ id: c.id, name: c.name });
      for (const t of db.all<any>(`SELECT * FROM clip_tags WHERE clip_id IN (${marks(ids)}) ORDER BY source='manual' DESC, confidence DESC, name`, ...ids)) (tags.get(t.clip_id) ?? tags.set(t.clip_id, []).get(t.clip_id)!).push({ name: t.name, source: t.source, confidence: t.confidence });
    }
    return rows.map((r) => ({ ...r, categories: cats.get(r.id) ?? [], tags: tags.get(r.id) ?? [] }));
  }
  function where(f: ClipFilter) {
    const w: string[] = [], p: any[] = []; const add = (s: string, ...v: any[]) => { w.push(s); p.push(...v); };
    if (f.ids) add(`c.id IN (${marks(f.ids)})`, ...f.ids);
    if (f.video_id) add('c.video_id=?', f.video_id);
    if (f.status && f.status !== 'any') add('c.status=?', f.status);
    if (f.brand_id === 'none') w.push('c.brand_id IS NULL'); else if (f.brand_id) add('c.brand_id=?', f.brand_id);
    if (f.category_id === 'none') w.push('NOT EXISTS(SELECT 1 FROM clip_categories x WHERE x.clip_id=c.id)'); else if (f.category_id) add('EXISTS(SELECT 1 FROM clip_categories x WHERE x.clip_id=c.id AND x.category_id=?)', f.category_id);
    if (f.platform) add('v.platform=?', f.platform);
    if (f.duration && DUR[f.duration]) add('c.duration>=? AND c.duration<?', ...DUR[f.duration]);
    if (f.orientation) add('c.orientation=?', f.orientation);
    if (f.quality) add('c.quality=?', f.quality);
    if (f.permission) add('v.permission=?', f.permission);
    if (f.favorite) w.push('c.favorite=1');
    for (const t of (f.q ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 8)) {
      const l = '%' + t.replace(/[\\%_]/g, '\\$&') + '%', L = "LIKE ? ESCAPE '\\'";
      add(`(v.title ${L} OR v.creator ${L} OR v.original_filename ${L} OR c.ocr_text ${L} OR c.notes ${L} OR EXISTS(SELECT 1 FROM brands b WHERE b.id=c.brand_id AND b.name ${L}) OR EXISTS(SELECT 1 FROM clip_tags t WHERE t.clip_id=c.id AND t.name ${L}) OR EXISTS(SELECT 1 FROM clip_categories x JOIN categories k ON k.id=x.category_id WHERE x.clip_id=c.id AND k.name ${L}))`, ...Array(8).fill(l));
    }
    return { sql: w.length ? 'WHERE ' + w.join(' AND ') : '', p };
  }
  const one = (id: number) => { const c = hydrate(db.all(`SELECT ${CLIP_COLS} FROM clips c JOIN videos v ON v.id=c.video_id WHERE c.id=?`, id))[0]; if (!c) throw new Error('Clip not found.'); return c; };
  const collection = (id: number) => { const c = db.get<Collection>('SELECT * FROM collections WHERE id=?', id); if (!c) throw new Error('Collection not found.'); return c; };

  /** Rank approved clips against a slot using only facts stored in the library. */
  function rank(col: Collection, slot: { label: string; terms: string }, used: Set<number>) {
    const terms = [slot.label, ...slot.terms.split(',')].map((t) => t.trim()).filter(Boolean);
    const rows = hydrate(db.all(`SELECT ${CLIP_COLS} FROM clips c JOIN videos v ON v.id=c.video_id WHERE c.status='approved'`));
    return rows.map((c) => {
      let s = 0; const own = norm(c.tags.map((t) => t.name).join(' | ') + ' | ' + (c.scene_label ?? '')), cat = norm(c.categories.map((k) => k.name).join(' | ')), text = norm([c.title, c.ocr_text, c.notes].filter(Boolean).join(' '));
      for (const t of terms) { if (hasPhrase(own, t)) s += 3; if (hasPhrase(cat, t) || hasPhrase(cat, t + 's')) s += 3; if (hasPhrase(text, t)) s += 1; }
      if (!s) return { c, s: 0 };
      if (col.brand_id) s += c.brand_id === col.brand_id ? 5 : c.brand_id ? -6 : 0;
      s += (c.quality === 'Good' ? 1 : c.quality === 'Poor' ? -2 : 0) + c.favorite + (c.orientation === 'Vertical' ? 1 : 0) + (c.permission === 'unknown' ? -1 : 0) + (c.tags.some((t) => t.name === 'watermark') ? -1 : 0);
      if (used.has(c.id)) s -= 100;
      return { c, s };
    }).filter((x) => x.s > 0).sort((a, b) => b.s - a.s || b.c.id - a.c.id);
  }
  const slotsOf = (id: number): Slot[] => {
    const s = db.all<Slot>('SELECT * FROM slots WHERE collection_id=? ORDER BY position,id', id), ids = s.map((x) => x.clip_id).filter((x): x is number => !!x);
    const clips = new Map(ids.length ? hydrate(db.all(`SELECT ${CLIP_COLS} FROM clips c JOIN videos v ON v.id=c.video_id WHERE c.id IN (${marks(ids)})`, ...ids)).map((c) => [c.id, c]) : []);
    return s.map((x) => ({ ...x, clip: x.clip_id ? clips.get(x.clip_id) ?? null : null }));
  };
  const suggest = (id: number, only: 'empty' | 'all') => {
    const col = collection(id), slots = slotsOf(id), used = new Set(only === 'empty' ? slots.map((s) => s.clip_id).filter((x): x is number => !!x) : []); let filled = 0;
    for (const s of slots) { if (only === 'empty' && s.clip_id) continue; const best = rank(col, s, used).find((x) => !col.brand_id || !x.c.brand_id || x.c.brand_id === col.brand_id); // never auto-pick another store's footage
      db.update('slots', s.id, { clip_id: best?.c.id ?? null }); if (best) { used.add(best.c.id); filled++; } }
    E.changed('collections'); return { filled, slots: slots.length };
  };
  const setStatus = (ids: number[], st: 'approved' | 'rejected' | 'pending') => {
    db.tx(() => { for (const id of ids) {
      const c = db.get<{ status: string; path: string | null }>('SELECT status,path FROM clips WHERE id=?', id); if (!c || (c.status === st && !(st === 'approved' && !c.path))) continue;
      db.update('clips', id, { status: st });
      if (st === 'approved') E.queueCut(id); else if (c.path) { E.lib.remove(c.path); db.update('clips', id, { path: null, cut_state: 'none' }); } else db.update('clips', id, { cut_state: 'none' });
    } });
    E.changed('clips', 'videos', 'stats');
  };

  return {
    /* ----- app ----- */
    'app.info': () => ({ root: E.lib.root, version: appInfo.version, log_dir: appInfo.logDir, free: E.lib.free(), total: E.lib.total(), busy: E.busy() }),
    'app.log': () => logTail(),
    'app.deps': (): Dependency[] => {
      const f = toolVersion('ffmpeg'), p = toolVersion('ffprobe');
      return [
        { name: 'FFmpeg', ok: !!f, detail: f?.split(' Copyright')[0] ?? 'Not found. Reinstall Clip Bank, or put ffmpeg on your PATH.', required: true },
        { name: 'FFprobe', ok: !!p, detail: p?.split(' Copyright')[0] ?? 'Not found. It ships next to FFmpeg.', required: true },
        { name: 'HDR conversion (zscale)', ok: hasFilter('zscale'), detail: hasFilter('zscale') ? 'HDR phone footage is converted to standard color' : 'Missing in this FFmpeg build: HDR footage will look washed out', required: false },
        { name: 'Database (SQLite)', ok: true, detail: 'SQLite ' + db.get<{ v: string }>('SELECT sqlite_version() v')!.v, required: true },
        { name: 'Text recognition (Tesseract)', ok: ocrAvailable(), detail: ocrAvailable() ? 'English data bundled, works offline' : 'Language data missing. On-screen text will not be read.', required: false },
        { name: 'Vision model (CLIP)', ok: visionInstalled(), detail: visionInstalled() ? 'Installed, runs on this computer' : 'Not installed. Scenes are tagged from text and motion only.', required: false },
      ];
    },
    'settings.get': (): Settings => E.settings(),
    'settings.set': (p: Partial<Settings>) => {
      const cur = E.settings(), num = (v: number, a: number, b: number) => Math.min(b, Math.max(a, Number(v) || a));
      if (p.max_jobs !== undefined) p.max_jobs = Math.round(num(p.max_jobs, 1, 8)); if (p.max_clips !== undefined) p.max_clips = Math.round(num(p.max_clips, 1, 500));
      if (p.sensitivity !== undefined) p.sensitivity = num(p.sensitivity, 1, 10); if (p.min_free_gb !== undefined) p.min_free_gb = num(p.min_free_gb, 0, 500);
      if (p.durations) { p.durations = [...new Set(p.durations.map(Number).filter((d) => d >= 0.5 && d <= 60))]; if (!p.durations.length) throw new Error('Pick at least one clip length.'); }
      for (const [k, v] of Object.entries(p)) if (k in cur) db.run('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, JSON.stringify(v));
      E.pump(); E.changed('settings'); return E.settings();
    },
    'vision.install': () => {
      if (vision && !vision.error) return; vision = { done: 0, total: null, error: null };
      void installVision((done, total) => { vision = { done, total, error: null }; E.changed('vision'); })
        .then(() => { vision = null; db.run("INSERT INTO settings VALUES('vision','true') ON CONFLICT(key) DO UPDATE SET value='true'"); void stopVision(); E.changed('vision', 'settings'); }, (e) => { vision = { done: 0, total: null, error: e.cause?.code ? `${e.message}: ${e.cause.code}` : e.message }; E.changed('vision'); });
    },
    'vision.status': () => ({ installed: visionInstalled(), progress: vision }),

    /* ----- taxonomy ----- */
    'brands.list': () => E.brands(),
    'categories.list': () => E.categories(),
    'brands.save': (p: { id?: number; name: string; keywords: string[] }) => {
      const name = p.name.trim(); if (!name) throw new Error('Enter a name.'); const kw = JSON.stringify(p.keywords.map((k) => k.trim().toLowerCase()).filter(Boolean));
      if (db.get('SELECT 1 FROM brands WHERE name=? AND id!=?', name, p.id ?? 0)) throw new Error('That brand already exists.');
      if (p.id) db.update('brands', p.id, { name, keywords: kw }); else { let f = safeName(name), i = 2; const b = f; while (db.get('SELECT 1 FROM brands WHERE folder=?', f)) f = `${b}_${i++}`; db.run('INSERT INTO brands(name,folder,keywords) VALUES(?,?,?)', name, f, kw); }
      E.changed('taxonomy');
    },
    'categories.save': (p: { id?: number; name: string; keywords: string[]; prompt?: string }) => {
      const name = p.name.trim(); if (!name) throw new Error('Enter a name.'); const kw = JSON.stringify(p.keywords.map((k) => k.trim().toLowerCase()).filter(Boolean));
      if (db.get('SELECT 1 FROM categories WHERE name=? AND id!=?', name, p.id ?? 0)) throw new Error('That category already exists.');
      if (p.id) db.update('categories', p.id, { name, keywords: kw, ...(p.prompt === undefined ? {} : { prompt: p.prompt }) }); else db.run('INSERT INTO categories(name,folder,loose,keywords,prompt) VALUES(?,?,?,?,?)', name, safeName(name), safeName(name), kw, p.prompt || name);
      E.changed('taxonomy');
    },
    'taxonomy.remove': (p: { kind: 'brands' | 'categories'; id: number }) => { if (p.kind !== 'brands' && p.kind !== 'categories') throw new Error('Bad request.'); db.run(`DELETE FROM ${p.kind} WHERE id=?`, p.id); E.changed('taxonomy', 'clips'); },

    /* ----- overview ----- */
    'stats': () => {
      const n = (s: string) => db.get<{ n: number }>(s)!.n ?? 0;
      return {
        videos: n('SELECT COUNT(*) n FROM videos WHERE path IS NOT NULL'), waiting: n("SELECT COUNT(*) n FROM videos WHERE status='needs_file'"),
        approved: n("SELECT COUNT(*) n FROM clips WHERE status='approved'"), pending: n("SELECT COUNT(*) n FROM clips WHERE status='pending'"),
        footage: n('SELECT SUM(duration) n FROM videos WHERE path IS NOT NULL'), clip_seconds: n("SELECT SUM(duration) n FROM clips WHERE status='approved'"),
        by_brand: db.all<{ label: string; n: number }>("SELECT COALESCE(b.name,'No brand') label, COUNT(*) n FROM clips c LEFT JOIN brands b ON b.id=c.brand_id WHERE c.status='approved' GROUP BY 1 ORDER BY n DESC"),
        by_source: db.all<{ label: Platform; n: number }>("SELECT v.platform label, COUNT(*) n FROM clips c JOIN videos v ON v.id=c.video_id WHERE c.status='approved' GROUP BY 1 ORDER BY n DESC"),
        recent: db.all<any>("SELECT * FROM videos ORDER BY id DESC LIMIT 6").map(video), free: E.lib.free(), total: E.lib.total(),
        review: db.all<any>("SELECT v.*, COUNT(*) pending_count FROM clips c JOIN videos v ON v.id=c.video_id WHERE c.status='pending' GROUP BY v.id ORDER BY v.id DESC LIMIT 6").map(video),
      };
    },
    'storage': async () => {
      const size = async (d: string): Promise<number> => { let t = 0; for (const e of await fs.promises.readdir(d, { withFileTypes: true }).catch(() => [])) { const p = path.join(d, e.name); if (e.isDirectory()) t += await size(p); else t += (await fs.promises.stat(p).catch(() => null))?.size ?? 0; } return t; };
      return Promise.all(['Originals', 'Clips', 'Exports', 'Thumbnails', 'Database'].map(async (name) => ({ name, bytes: await size(E.lib.abs(name)) })));
    },

    /* ----- sources & discovery ----- */
    'sources.list': (): SourceInfo[] => sourceInfo(E.creds),
    'sources.test': async (p: { id: Platform }) => { const s = source(p.id); if (!s.search) throw new Error('This source has nothing to test.'); const r = await s.search('shopping', { vertical: false, licensed: false }, E.creds[credKey(p.id)] ?? {}); return { count: r.length }; },
    'sources.browseUrl': (p: { id: Platform; q: string }) => source(p.id).browse?.(p.q) ?? null,
    'sources.docs': (p: { id: Platform }) => source(p.id).docs,
    'discover.queries': (p: { brand_id: number | null; category_ids: number[] }) => buildQueries(E.brands().find((b) => b.id === p.brand_id)?.name ?? null, E.categories().filter((c) => p.category_ids.includes(c.id))),
    'discover.search': async (p: { platforms: Platform[]; queries: string[]; brand_id: number | null; vertical: boolean; licensed: boolean; creator?: string }) => {
      const errors: { platform: Platform; query: string; message: string }[] = [], seen = new Map<string, SearchResult>(), brand = E.brands().find((b) => b.id === p.brand_id)?.name ?? null, ready = sourceInfo(E.creds);
      const qs = p.creator ? [''] : p.queries.map((q) => q.trim()).filter(Boolean).slice(0, 10);
      if (!qs.length) throw new Error('Add at least one search query.');
      await Promise.all(p.platforms.map(async (id) => {
        const s = source(id), info = ready.find((r) => r.id === id)!; if (!s.search || info.mode !== 'ready') return;
        for (const q of qs) try {
          for (const h of await s.search(q, { vertical: p.vertical, licensed: p.licensed, creator: p.creator }, E.creds[credKey(id)] ?? {})) {
            if (p.vertical && h.width && h.height && h.width >= h.height) continue;
            const k = (id.startsWith('youtube') ? 'yt' : id) + h.external_id, sc = score(h, brand, q); if ((seen.get(k)?.score ?? -99) >= sc) continue;
            const ex = E.findExisting(h.platform, h.external_id); seen.set(k, { ...h, score: sc, existing: ex ? { video_id: ex.id, status: ex.status } : null });
          }
        } catch (e: any) { errors.push({ platform: id, query: q, message: e.message }); break; } // same key, same error: no point repeating it for every query
      }));
      return { results: [...seen.values()].sort((a, b) => b.score - a.score), errors };
    },
    'discover.import': (p: { hits: Hit[]; meta: ImportMeta }) => p.hits.map((h) => E.addUrl(h.url, h.platform === 'pexels' ? { ...p.meta, permission: 'licensed', permission_note: 'Pexels License' } : p.meta, { title: h.title, creator: h.creator, download_url: h.download_url, platform: h.platform })),
    'queries.list': () => db.all<{ id: number; platform: Platform; text: string }>('SELECT * FROM queries ORDER BY platform,text'),
    'queries.add': (p: { platform: Platform; text: string }) => { if (!p.text.trim()) throw new Error('Enter a keyword.'); db.run('INSERT OR IGNORE INTO queries(platform,text) VALUES(?,?)', p.platform, p.text.trim()); E.changed('sources'); },
    'queries.remove': (p: { id: number }) => { db.run('DELETE FROM queries WHERE id=?', p.id); E.changed('sources'); },
    'creators.list': () => db.all<{ id: number; platform: Platform; handle: string; url: string | null; permission: Permission; permission_note: string | null }>('SELECT * FROM creators ORDER BY platform,handle'),
    'creators.add': (p: { platform: Platform; handle: string; permission: Permission; permission_note?: string }) => {
      let h = p.handle.trim(), url: string | null = null; if (!h) throw new Error('Enter a handle or profile link.');
      if (/^https?:/i.test(h)) { url = h; h = '@' + (new URL(h).pathname.split('/').filter(Boolean)[0] ?? '').replace(/^@/, ''); } else { h = '@' + h.replace(/^@/, ''); const b: Partial<Record<Platform, string>> = { tiktok: 'https://www.tiktok.com/', youtube: 'https://www.youtube.com/', youtube_shorts: 'https://www.youtube.com/', instagram: 'https://www.instagram.com/', x: 'https://x.com/', facebook: 'https://www.facebook.com/', pinterest: 'https://www.pinterest.com/' }; if (b[p.platform]) url = b[p.platform] + (/tiktok|youtube/.test(p.platform) ? h : h.slice(1)); }
      if (h === '@') throw new Error('That link has no profile name in it.');
      db.run('INSERT INTO creators(platform,handle,url,permission,permission_note) VALUES(?,?,?,?,?) ON CONFLICT(platform,handle) DO UPDATE SET url=excluded.url, permission=excluded.permission, permission_note=excluded.permission_note', p.platform, h, url, checkPerm(p.permission), p.permission_note || null); E.changed('sources');
    },
    'creators.remove': (p: { id: number }) => { db.run('DELETE FROM creators WHERE id=?', p.id); E.changed('sources'); },
    'lists.list': () => db.all<{ id: number; name: string; urls: string }>('SELECT * FROM source_lists ORDER BY name'),
    'lists.save': (p: { id?: number; name: string; urls: string }) => { const n = p.name.trim(); if (!n) throw new Error('Name the list.'); if (db.get('SELECT 1 FROM source_lists WHERE name=? AND id!=?', n, p.id ?? 0)) throw new Error('A list with that name exists.'); if (p.id) db.update('source_lists', p.id, { name: n, urls: p.urls }); else db.run('INSERT INTO source_lists(name,urls) VALUES(?,?)', n, p.urls); E.changed('sources'); },
    'lists.remove': (p: { id: number }) => { db.run('DELETE FROM source_lists WHERE id=?', p.id); E.changed('sources'); },

    /* ----- import ----- */
    'import.urls': (p: { text: string; meta: ImportMeta }) => { checkPerm(p.meta.permission); return [...new Set(p.text.split(/[\s,]+/).filter(Boolean))].map((u) => E.addUrl(u, p.meta)); },
    'import.csv': (p: { path: string; meta: ImportMeta }) => {
      const rows = linksFromCsv(fs.readFileSync(p.path, 'utf8')); if (!rows.length) throw new Error('No links found in this CSV.'); const brands = E.brands();
      return rows.map((r) => E.addUrl(r.url, { ...p.meta, title: r.title, creator: r.creator ?? p.meta.creator, permission: permOf(r.permission) ?? p.meta.permission, permission_note: r.note ?? p.meta.permission_note, brand_id: brands.find((b) => b.name.toLowerCase() === r.brand?.toLowerCase())?.id ?? p.meta.brand_id }));
    },
    'import.files': (p: { paths: string[]; meta: ImportMeta }) => {
      checkPerm(p.meta.permission); const files: string[] = [], root = path.resolve(E.lib.root);
      const walk = (f: string, top: boolean) => { let st: fs.Stats; try { st = fs.statSync(f); } catch { return; } if (path.resolve(f) === root) return; if (st.isDirectory()) { for (const e of fs.readdirSync(f)) if (!e.startsWith('.')) walk(path.join(f, e), false); } else if (VIDEO_EXT.has(path.extname(f).toLowerCase()) || top) files.push(f); };
      p.paths.forEach((f) => walk(f, true)); let matched = 0;
      const waiting = db.all<{ id: number; external_id: string }>("SELECT id,external_id FROM videos WHERE status='needs_file' AND platform!='direct' AND length(external_id)>=8");
      for (const f of files) {
        // a saved file usually carries the platform's video ID: attach it to the link that is waiting for it
        const w = waiting.find((x) => path.basename(f).includes(x.external_id)); if (w) { matched++; waiting.splice(waiting.indexOf(w), 1); }
        E.enqueue('ingest', path.basename(f), { video_id: w?.id, payload: { file: f, meta: p.meta, attach_to: w?.id } });
      }
      return { count: files.length, matched };
    },
    'import.attach': (p: { video_id: number; path: string }) => { const v = E.video(p.video_id); if (v.path) throw new Error('This video already has a file.'); E.enqueue('ingest', v.title ?? path.basename(p.path), { video_id: v.id, payload: { file: p.path, meta: { permission: v.permission }, attach_to: v.id } }); },
    'jobs.list': (): { jobs: Job[]; counts: Record<string, number> } => ({
      jobs: db.all<Job>("SELECT id,type,video_id,ref_id,status,label,stage,progress,error,attempts,created_at,finished_at FROM jobs ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END, CASE WHEN status='queued' THEN id ELSE -id END LIMIT 300"),
      counts: Object.fromEntries(db.all<{ status: string; n: number }>('SELECT status,COUNT(*) n FROM jobs GROUP BY status').map((r) => [r.status, r.n])),
    }),
    'jobs.cancel': (p: { id: number }) => E.cancel(p.id),
    'jobs.retry': (p: { id?: number }) => { for (const j of p.id ? [{ id: p.id }] : db.all<{ id: number }>("SELECT id FROM jobs WHERE status='failed'")) E.retry(j.id); },
    'jobs.clear': () => { db.run("DELETE FROM jobs WHERE status IN ('done','duplicate','cancelled')"); E.changed('jobs'); },

    /* ----- videos ----- */
    'videos.list': (p: { status?: 'needs_file' | 'file'; q?: string } = {}) => db.all<any>(`SELECT v.*, (SELECT COUNT(*) FROM clips c WHERE c.video_id=v.id) clip_count, (SELECT COUNT(*) FROM clips c WHERE c.video_id=v.id AND c.status='pending') pending_count, (SELECT COUNT(*) FROM clips c WHERE c.video_id=v.id AND c.status='approved') approved_count
      FROM videos v WHERE ${p.status === 'needs_file' ? "v.status='needs_file'" : p.status === 'file' ? 'v.path IS NOT NULL' : '1'} ORDER BY v.id DESC LIMIT 1000`).map(video),
    'videos.get': (p: { id: number }) => ({ video: video(E.video(p.id)), scenes: db.all<Scene>('SELECT * FROM scenes WHERE video_id=? ORDER BY idx', p.id) }),
    'videos.update': (p: { id: number; title?: string; creator?: string; permission?: Permission; permission_note?: string; brand_id?: number | null }) => {
      const { id, ...s } = p, v = E.video(id), set: Record<string, any> = {};
      for (const k of ['title', 'creator', 'permission_note', 'brand_id'] as const) if (s[k] !== undefined) set[k] = s[k] === '' ? null : s[k];
      if (s.permission) set.permission = checkPerm(s.permission);
      db.update('videos', id, set);
      if (s.brand_id !== undefined) { db.run("UPDATE clips SET brand_id=?, brand_source='import' WHERE video_id=? AND COALESCE(brand_source,'')!='manual'", s.brand_id, id); E.lib.placeOriginal(db, id); for (const c of db.all<{ id: number }>('SELECT id FROM clips WHERE video_id=? AND path IS NOT NULL', id)) E.lib.placeClip(db, c.id); }
      // confirming rights releases a download that was held back
      if (s.permission && s.permission !== 'unknown' && v.status === 'needs_file' && (v.download_url || v.platform === 'direct')) { db.update('videos', id, { status: 'queued' }); E.enqueue('fetch', v.title ?? v.source_url!, { video_id: id }); }
      E.changed('videos', 'clips');
    },
    'videos.remove': (p: { id: number }) => {
      if (db.get("SELECT 1 FROM jobs WHERE video_id=? AND status='running'", p.id)) throw new Error('This video is being processed. Cancel its job first.');
      const v = E.video(p.id), clips = db.all<{ id: number; path: string | null; thumb: string | null }>('SELECT id,path,thumb FROM clips WHERE video_id=?', p.id);
      if (clips.length) db.run(`DELETE FROM jobs WHERE type='cut' AND status='queued' AND ref_id IN (SELECT id FROM clips WHERE video_id=?)`, p.id);
      db.run('DELETE FROM videos WHERE id=?', p.id); [v.path, v.proxy_path, v.thumb, ...clips.flatMap((c) => [c.path, c.thumb]), v.path && `Database/analysis/${v.id}.json`].forEach((f) => E.lib.remove(f)); E.changed('videos', 'clips', 'stats', 'jobs');
    },
    'videos.reanalyze': (p: { id: number; durations?: number[] }) => { const v = E.video(p.id); if (!v.path) throw new Error('Attach the video file first.'); if (db.get("SELECT 1 FROM jobs WHERE video_id=? AND type='analyze' AND status IN ('queued','running')", p.id)) throw new Error('This video is already being analyzed.'); db.update('videos', p.id, { status: 'analyzing', error: null }); E.enqueue('analyze', v.title ?? 'video', { video_id: p.id, payload: { durations: p.durations } }); E.changed('videos'); },

    /* ----- clips ----- */
    'clips.list': (f: ClipFilter) => {
      const { sql, p } = where(f), from = `FROM clips c JOIN videos v ON v.id=c.video_id ${sql}`;
      const order = { new: 'c.id DESC', old: 'c.id', short: 'c.duration', long: 'c.duration DESC', quality: "CASE c.quality WHEN 'Good' THEN 0 WHEN 'Fair' THEN 1 ELSE 2 END, c.id DESC" }[f.sort ?? 'new'];
      if (f.duplicates) {
        const all = hydrate(db.all(`SELECT ${CLIP_COLS} ${from} ORDER BY c.id`, ...p)), g = duplicateGroups(all);
        const out = all.filter((c) => g.has(c.id)).map((c) => ({ ...c, dup_group: g.get(c.id) })).sort((a, b) => a.dup_group! - b.dup_group! || a.id - b.id); return { clips: out, total: out.length };
      }
      const paged = f.video_id ? 'ORDER BY c.start' : `ORDER BY ${order}`;
      return { clips: hydrate(db.all(`SELECT ${CLIP_COLS} ${from} ${paged} LIMIT ? OFFSET ?`, ...p, f.limit ?? 120, f.offset ?? 0)), total: db.get<{ n: number }>(`SELECT COUNT(*) n ${from}`, ...p)!.n };
    },
    'clips.get': (p: { id: number }) => one(p.id),
    'clips.status': (p: { ids: number[]; status: 'approved' | 'rejected' | 'pending' }) => setStatus(p.ids, p.status),
    'clips.create': (p: { video_id: number; start: number; end: number }) => {
      const v = E.video(p.video_id), s = Math.max(0, p.start), e = Math.min(v.duration ?? 0, p.end); if (!(e - s >= 0.2)) throw new Error('A clip must be at least 0.2 seconds long.');
      const id = db.insert('INSERT INTO clips(video_id,start,"end",orientation,manual,created_at) VALUES(?,?,?,?,1,?)', v.id, s, e, v.height! > v.width! * 1.05 ? 'Vertical' : v.width! > v.height! * 1.05 ? 'Horizontal' : 'Square', now());
      E.enqueue('analyze', 'Tag new clip', { video_id: v.id, payload: { only_clip: id } }); E.changed('clips'); return id;
    },
    'clips.trim': (p: { id: number; start: number; end: number }) => {
      const c = one(p.id), v = E.video(c.video_id), s = Math.max(0, p.start), e = Math.min(v.duration ?? 0, p.end); if (!(e - s >= 0.2)) throw new Error('A clip must be at least 0.2 seconds long.');
      db.update('clips', p.id, { start: s, end: e, manual: 1 }); if (c.status === 'approved') E.queueCut(p.id);
      E.enqueue('analyze', 'Re-tag trimmed clip', { video_id: v.id, payload: { only_clip: p.id } }); E.changed('clips');
    },
    'clips.update': (p: { ids: number[]; brand_id?: number | null; category_ids?: number[]; add_category?: number; primary_category_id?: number; add_tags?: string[]; remove_tag?: string; favorite?: boolean; notes?: string; crop_x?: number; quality?: Clip['quality'] }) => {
      db.tx(() => { for (const id of p.ids) {
        const set: Record<string, any> = {};
        if (p.brand_id !== undefined) Object.assign(set, { brand_id: p.brand_id, brand_source: 'manual' }); if (p.favorite !== undefined) set.favorite = +p.favorite; if (p.notes !== undefined) set.notes = p.notes || null; if (p.crop_x !== undefined) set.crop_x = Math.min(1, Math.max(0, p.crop_x)); if (p.quality) set.quality = p.quality;
        db.update('clips', id, set);
        const cur = db.get<{ primary_category_id: number | null }>('SELECT primary_category_id FROM clips WHERE id=?', id); if (!cur) continue;
        if (p.category_ids) { db.run('DELETE FROM clip_categories WHERE clip_id=?', id); for (const k of p.category_ids) db.run("INSERT OR IGNORE INTO clip_categories VALUES(?,?,'manual')", id, k); if (!p.category_ids.includes(cur.primary_category_id ?? -1)) db.update('clips', id, { primary_category_id: p.category_ids[0] ?? null }); }
        if (p.add_category) { db.run("INSERT INTO clip_categories VALUES(?,?,'manual') ON CONFLICT DO UPDATE SET source='manual'", id, p.add_category); if (!cur.primary_category_id) db.update('clips', id, { primary_category_id: p.add_category }); }
        if (p.primary_category_id) { db.run("INSERT INTO clip_categories VALUES(?,?,'manual') ON CONFLICT DO UPDATE SET source='manual'", id, p.primary_category_id); db.update('clips', id, { primary_category_id: p.primary_category_id }); }
        for (const t of p.add_tags ?? []) if (t.trim()) db.run("INSERT INTO clip_tags VALUES(?,?,'manual',NULL) ON CONFLICT DO UPDATE SET source='manual'", id, t.trim().toLowerCase().slice(0, 60));
        if (p.remove_tag) db.run('DELETE FROM clip_tags WHERE clip_id=? AND name=?', id, p.remove_tag);
      } });
      if (p.brand_id !== undefined || p.category_ids || p.add_category || p.primary_category_id) for (const id of p.ids) E.lib.placeClip(db, id);
      E.changed('clips', 'stats');
    },
    'clips.permission': (p: { ids: number[]; permission: Permission; note?: string }) => {
      checkPerm(p.permission); const v = db.all<{ video_id: number }>(`SELECT DISTINCT video_id FROM clips WHERE id IN (${marks(p.ids)})`, ...p.ids);
      for (const x of v) db.update('videos', x.video_id, { permission: p.permission, ...(p.note === undefined ? {} : { permission_note: p.note || null }) }); E.changed('clips', 'videos'); return { videos: v.length };
    },
    'clips.recut': (p: { id: number }) => { if (one(p.id).status !== 'approved') throw new Error('Approve the clip first.'); E.queueCut(p.id); E.changed('clips'); },

    /* ----- collections ----- */
    'collections.list': () => db.all<Collection>('SELECT c.*, (SELECT COUNT(*) FROM slots s WHERE s.collection_id=c.id) slot_count, (SELECT COUNT(clip_id) FROM slots s WHERE s.collection_id=c.id) filled_count FROM collections c ORDER BY id DESC'),
    'collections.get': (p: { id: number }) => ({ ...collection(p.id), slots: slotsOf(p.id) }),
    'collections.create': (p: { name: string; market: string; format: string; angle: string; brand_id: number | null }) => {
      const name = p.name.trim(); if (!name) throw new Error('Name the campaign.'); const brand = p.brand_id ?? E.brands().find((b) => hasPhrase(norm(name + ' ' + p.angle), b.name))?.id ?? null;
      const id = db.tx(() => { const c = db.insert('INSERT INTO collections(name,market,format,angle,brand_id,created_at) VALUES(?,?,?,?,?,?)', name, p.market.trim() || 'USA', p.format.trim(), p.angle.trim(), brand, now()); buildSlots(p.angle).forEach((s, i) => db.run('INSERT INTO slots(collection_id,position,label,terms) VALUES(?,?,?,?)', c, i, s.label, s.terms)); return c; });
      suggest(id, 'all'); return id;
    },
    'collections.update': (p: { id: number; name?: string; market?: string; format?: string; angle?: string; brand_id?: number | null }) => { const { id, ...s } = p; const set: Record<string, any> = {}; for (const k of ['name', 'market', 'format', 'angle', 'brand_id'] as const) if (s[k] !== undefined) set[k] = s[k]; if (set.name === '') throw new Error('Name the campaign.'); db.update('collections', id, set); E.changed('collections'); },
    'collections.remove': (p: { id: number }) => { db.run('DELETE FROM collections WHERE id=?', p.id); E.changed('collections'); },
    'collections.suggest': (p: { id: number; only: 'empty' | 'all' }) => suggest(p.id, p.only),
    'slots.add': (p: { collection_id: number; label: string; terms?: string; clip_id?: number }) => { const n = db.get<{ n: number }>('SELECT COALESCE(MAX(position),-1)+1 n FROM slots WHERE collection_id=?', p.collection_id)!.n; db.run('INSERT INTO slots(collection_id,position,label,terms,clip_id) VALUES(?,?,?,?,?)', p.collection_id, n, p.label.trim() || 'Clip', p.terms ?? '', p.clip_id ?? null); E.changed('collections'); },
    'slots.update': (p: { id: number; label?: string; terms?: string; clip_id?: number | null }) => { const { id, ...s } = p, set: Record<string, any> = {}; for (const k of ['label', 'terms', 'clip_id'] as const) if (s[k] !== undefined) set[k] = s[k]; db.update('slots', id, set); E.changed('collections'); },
    'slots.remove': (p: { id: number }) => { db.run('DELETE FROM slots WHERE id=?', p.id); E.changed('collections'); },
    'slots.reorder': (p: { collection_id: number; ids: number[] }) => { db.tx(() => p.ids.forEach((id, i) => db.run('UPDATE slots SET position=? WHERE id=? AND collection_id=?', i, id, p.collection_id))); E.changed('collections'); },
    'slots.options': (p: { id: number }) => { const s = db.get<Slot>('SELECT * FROM slots WHERE id=?', p.id); if (!s) throw new Error('Slot not found.'); return rank(collection(s.collection_id), s, new Set()).slice(0, 60).map((x) => ({ ...x.c, match: x.s })); },

    /* ----- exports ----- */
    'exports.create': (p: { name: string; items: { clip_id: number; label?: string }[]; options: ExportOptions }) => E.createExport(p.name.trim() || 'Export', p.items, p.options),
    'exports.list': (): ExportRow[] => db.all<any>('SELECT id,name,folder,options,total,done,status,error,created_at FROM exports ORDER BY id DESC LIMIT 200').map((e) => ({ ...e, options: JSON.parse(e.options) })),
    'exports.remove': (p: { id: number }) => { db.run("DELETE FROM exports WHERE id=? AND status NOT IN ('queued','running')", p.id); E.changed('exports'); },

    /* ----- files (used by the main process, never exposes arbitrary paths) ----- */
    'media.path': (p: { kind: string; id: number }) => {
      const r = p.kind === 'video' ? db.get<{ f: string }>('SELECT COALESCE(proxy_path,path) f FROM videos WHERE id=?', p.id) : p.kind === 'original' ? db.get<{ f: string }>('SELECT path f FROM videos WHERE id=?', p.id) : p.kind === 'vthumb' ? db.get<{ f: string }>('SELECT thumb f FROM videos WHERE id=?', p.id)
        : p.kind === 'clip' ? db.get<{ f: string }>('SELECT path f FROM clips WHERE id=?', p.id) : p.kind === 'thumb' ? db.get<{ f: string }>('SELECT thumb f FROM clips WHERE id=?', p.id) : p.kind === 'export' ? db.get<{ f: string }>('SELECT folder f FROM exports WHERE id=?', p.id) : undefined;
      return r?.f ? E.lib.abs(r.f) : null;
    },
  };
}
export type Handlers = ReturnType<typeof createHandlers>;
export type Method = keyof Handlers;
export type Params<M extends Method> = Parameters<Handlers[M]>[0];
export type Result<M extends Method> = Awaited<ReturnType<Handlers[M]>>;
