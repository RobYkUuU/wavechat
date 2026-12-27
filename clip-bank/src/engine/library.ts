import fs from 'node:fs';
import path from 'node:path';
import { FOLDER_OVERRIDES, FOLDER_TREE } from '../shared/defaults';
import type { Db } from './db';
import { log } from './logger';

export const safeName = (s: string, max = 60) => {
  const n = s.normalize('NFKD').replace(/[\u0300-\u036f']/g, '').replace(/[^\w.-]+/g, '_').replace(/_+/g, '_').replace(/^[_.]+|[_.]+$/g, '').slice(0, max);
  return !n || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n) ? '_' + n : n;
};

/** Everything on disk. The database stores paths relative to the root, so the library can change drive. */
export class Library {
  constructor(public root: string) {
    for (const d of ['Originals', 'Clips', 'Thumbnails', 'Exports', 'Database', 'Database/analysis', 'Database/previews', 'Originals/.incoming']) this.dir(d);
    for (const b of ['Walmart', 'Target', 'Costco', 'Sams_Club']) this.dir('Originals', b);
    for (const [b, subs] of Object.entries(FOLDER_TREE)) { this.dir('Clips', b); subs.forEach((s) => this.dir('Clips', b, s)); }
    // leftovers from an interrupted copy or download are always incomplete
    for (const f of fs.readdirSync(this.abs('Originals/.incoming'))) fs.rmSync(this.abs('Originals/.incoming/' + f), { force: true });
  }
  abs(rel: string) {
    const p = path.resolve(this.root, rel);
    if (p !== path.resolve(this.root) && !p.startsWith(path.resolve(this.root) + path.sep)) throw new Error('Path is outside the library.');
    return p;
  }
  dir(...p: string[]) { const d = path.join(this.root, ...p); fs.mkdirSync(d, { recursive: true }); return d; }
  rel(p: string) { return path.relative(this.root, p).split(path.sep).join('/'); }
  free() { const s = fs.statfsSync(this.root); return s.bavail * s.bsize; }
  total() { const s = fs.statfsSync(this.root); return s.blocks * s.bsize; }
  ensureSpace(bytes: number, minGb: number) {
    const free = this.free(), min = minGb * 1e9;
    if (free - bytes < min) throw new Error(`Not enough disk space: ${(free / 1e9).toFixed(1)} GB free, this needs ${(bytes / 1e9).toFixed(2)} GB and ${minGb} GB must stay free (Settings).`);
  }
  unique(rel: string) { const e = path.extname(rel), b = rel.slice(0, -e.length || undefined); let r = rel, i = 2; while (fs.existsSync(this.abs(r))) r = `${b}_${i++}${e}`; return r; }
  /** Move inside the library. On Windows a file being played is locked: keep it where it is, the database still points to it. */
  move(from: string, to: string): string {
    if (from === to) return from;
    const target = this.unique(to); fs.mkdirSync(path.dirname(this.abs(target)), { recursive: true });
    try { fs.renameSync(this.abs(from), this.abs(target)); return target; } catch (e: any) { log('warn', `Could not move ${from} to ${to}: ${e.message}`); return from; }
  }
  remove(rel: string | null) { if (rel) try { fs.rmSync(this.abs(rel), { force: true }); } catch (e: any) { log('warn', `Could not delete ${rel}: ${e.message}`); } }

  clipFolder(db: Db, brandId: number | null, categoryId: number | null) {
    const b = brandId ? db.get<{ name: string; folder: string }>('SELECT name,folder FROM brands WHERE id=?', brandId) : undefined;
    const c = categoryId ? db.get<{ folder: string; loose: string }>('SELECT folder,loose FROM categories WHERE id=?', categoryId) : undefined;
    if (b) return ['Clips', b.folder, ...(c ? [FOLDER_OVERRIDES[b.name]?.[c.folder] ?? c.folder] : [])].join('/');
    return 'Clips/' + (c ? c.loose : 'Unsorted');
  }
  placeClip(db: Db, id: number) {
    const c = db.get<{ path: string | null; brand_id: number | null; primary_category_id: number | null }>('SELECT path,brand_id,primary_category_id FROM clips WHERE id=?', id);
    if (!c?.path) return;
    const folder = this.clipFolder(db, c.brand_id, c.primary_category_id); if (path.posix.dirname(c.path) === folder) return;
    db.update('clips', id, { path: this.move(c.path, `${folder}/${path.posix.basename(c.path)}`) });
  }
  placeOriginal(db: Db, id: number) {
    const v = db.get<{ path: string | null; folder: string | null }>('SELECT v.path,b.folder FROM videos v LEFT JOIN brands b ON b.id=v.brand_id WHERE v.id=?', id);
    if (!v?.path) return;
    const folder = 'Originals/' + (v.folder ?? 'Unsorted'); if (path.posix.dirname(v.path) === folder) return;
    db.update('videos', id, { path: this.move(v.path, `${folder}/${path.posix.basename(v.path)}`) });
  }
}
