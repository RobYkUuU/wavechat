import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { DEFAULT_BRANDS, DEFAULT_CATEGORIES } from '../shared/defaults';

const SCHEMA_1 = `
CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE brands(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, folder TEXT NOT NULL UNIQUE COLLATE NOCASE, keywords TEXT NOT NULL DEFAULT '[]');
CREATE TABLE categories(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, folder TEXT NOT NULL, loose TEXT NOT NULL, keywords TEXT NOT NULL DEFAULT '[]', prompt TEXT NOT NULL DEFAULT '');
CREATE TABLE collections(id INTEGER PRIMARY KEY, name TEXT NOT NULL, market TEXT NOT NULL DEFAULT 'USA', format TEXT NOT NULL DEFAULT '', angle TEXT NOT NULL DEFAULT '',
  brand_id INTEGER REFERENCES brands(id) ON DELETE SET NULL, created_at TEXT NOT NULL);
CREATE TABLE videos(id INTEGER PRIMARY KEY, platform TEXT NOT NULL, source_url TEXT, external_id TEXT, download_url TEXT,
  creator TEXT, title TEXT, description TEXT, permission TEXT NOT NULL DEFAULT 'unknown', permission_note TEXT,
  original_filename TEXT, path TEXT, sha256 TEXT, size INTEGER, duration REAL, width INTEGER, height INTEGER, fps REAL, vcodec TEXT,
  has_audio INTEGER NOT NULL DEFAULT 0, hdr INTEGER NOT NULL DEFAULT 0, sar REAL NOT NULL DEFAULT 1, proxy_path TEXT, thumb TEXT,
  brand_id INTEGER REFERENCES brands(id) ON DELETE SET NULL, campaign_id INTEGER REFERENCES collections(id) ON DELETE SET NULL,
  category_ids TEXT NOT NULL DEFAULT '[]', keywords TEXT, status TEXT NOT NULL, error TEXT, scan_note TEXT, imported_at TEXT NOT NULL);
CREATE UNIQUE INDEX videos_ext ON videos(platform, external_id) WHERE external_id IS NOT NULL;
CREATE UNIQUE INDEX videos_sha ON videos(sha256) WHERE sha256 IS NOT NULL;
CREATE TABLE scenes(id INTEGER PRIMARY KEY, video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE, idx INTEGER NOT NULL,
  start REAL NOT NULL, "end" REAL NOT NULL, brightness REAL NOT NULL, motion TEXT NOT NULL, activity REAL NOT NULL);
CREATE INDEX scenes_v ON scenes(video_id, idx);
CREATE TABLE clips(id INTEGER PRIMARY KEY, video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE, start REAL NOT NULL, "end" REAL NOT NULL,
  duration REAL GENERATED ALWAYS AS ("end" - start) VIRTUAL, status TEXT NOT NULL DEFAULT 'pending', path TEXT, thumb TEXT, cut_state TEXT NOT NULL DEFAULT 'none',
  brand_id INTEGER REFERENCES brands(id) ON DELETE SET NULL, brand_source TEXT, primary_category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  scene_label TEXT, orientation TEXT NOT NULL, quality TEXT NOT NULL DEFAULT 'Fair', quality_notes TEXT, ocr_text TEXT, motion TEXT, favorite INTEGER NOT NULL DEFAULT 0,
  crop_x REAL NOT NULL DEFAULT 0.5, phash TEXT, notes TEXT, manual INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE INDEX clips_v ON clips(video_id); CREATE INDEX clips_s ON clips(status);
CREATE TABLE clip_categories(clip_id INTEGER NOT NULL REFERENCES clips(id) ON DELETE CASCADE, category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  source TEXT NOT NULL, PRIMARY KEY(clip_id, category_id)) WITHOUT ROWID;
CREATE TABLE clip_tags(clip_id INTEGER NOT NULL REFERENCES clips(id) ON DELETE CASCADE, name TEXT NOT NULL COLLATE NOCASE, source TEXT NOT NULL, confidence REAL,
  PRIMARY KEY(clip_id, name)) WITHOUT ROWID;
CREATE INDEX clip_tags_n ON clip_tags(name);
CREATE TABLE slots(id INTEGER PRIMARY KEY, collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE, position INTEGER NOT NULL,
  label TEXT NOT NULL, terms TEXT NOT NULL DEFAULT '', clip_id INTEGER REFERENCES clips(id) ON DELETE SET NULL);
CREATE TABLE exports(id INTEGER PRIMARY KEY, name TEXT NOT NULL, folder TEXT NOT NULL, options TEXT NOT NULL, items TEXT NOT NULL, total INTEGER NOT NULL,
  done INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'queued', error TEXT, created_at TEXT NOT NULL);
CREATE TABLE queries(id INTEGER PRIMARY KEY, platform TEXT NOT NULL, text TEXT NOT NULL, UNIQUE(platform, text));
CREATE TABLE creators(id INTEGER PRIMARY KEY, platform TEXT NOT NULL, handle TEXT NOT NULL, url TEXT, permission TEXT NOT NULL DEFAULT 'unknown', permission_note TEXT, UNIQUE(platform, handle));
CREATE TABLE source_lists(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, urls TEXT NOT NULL DEFAULT '');
CREATE TABLE jobs(id INTEGER PRIMARY KEY, type TEXT NOT NULL, video_id INTEGER REFERENCES videos(id) ON DELETE CASCADE, ref_id INTEGER, payload TEXT NOT NULL DEFAULT '{}',
  label TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', stage TEXT, progress REAL, error TEXT, attempts INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, finished_at TEXT);
CREATE INDEX jobs_s ON jobs(status);
`;

export class Db {
  raw: DatabaseSync;
  constructor(file: string) {
    this.raw = new DatabaseSync(file);
    this.raw.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL;');
    const v = (this.get<{ user_version: number }>('PRAGMA user_version'))!.user_version;
    if (v > 1) throw new Error('This library was created by a newer version of Clip Bank. Update the app to open it.');
    if (v < 1) this.tx(() => {
      this.raw.exec(SCHEMA_1);
      for (const b of DEFAULT_BRANDS) this.run('INSERT INTO brands(name,folder,keywords) VALUES(?,?,?)', b.name, b.folder, JSON.stringify(b.keywords));
      for (const c of DEFAULT_CATEGORIES) this.run('INSERT INTO categories(name,folder,loose,keywords,prompt) VALUES(?,?,?,?,?)', c.name, c.folder, c.loose, JSON.stringify(c.keywords), c.prompt);
      this.raw.exec('PRAGMA user_version=1');
    });
  }
  all<T>(sql: string, ...p: SQLInputValue[]): T[] { return this.raw.prepare(sql).all(...p) as T[]; }
  get<T>(sql: string, ...p: SQLInputValue[]): T | undefined { return this.raw.prepare(sql).get(...p) as T | undefined; }
  run(sql: string, ...p: SQLInputValue[]) { return this.raw.prepare(sql).run(...p); }
  insert(sql: string, ...p: SQLInputValue[]) { return Number(this.run(sql, ...p).lastInsertRowid); }
  /** Column names come from code, never from user input. */
  update(table: string, id: number, set: Record<string, SQLInputValue>) {
    const k = Object.keys(set); if (!k.length) return;
    this.run(`UPDATE ${table} SET ${k.map((x) => `"${x}"=?`).join(',')} WHERE id=?`, ...k.map((x) => set[x]), id);
  }
  private depth = 0;
  tx<T>(fn: () => T): T {
    if (this.depth) return fn();
    this.raw.exec('BEGIN IMMEDIATE'); this.depth++;
    try { const r = fn(); this.raw.exec('COMMIT'); return r; } catch (e) { this.raw.exec('ROLLBACK'); throw e; } finally { this.depth--; }
  }
  close() { this.raw.close(); }
}
export const now = () => new Date().toISOString();
