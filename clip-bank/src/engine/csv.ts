export function parseCsv(text: string): string[][] {
  const t = text.replace(/^\uFEFF/, ''), first = t.split(/\r?\n/, 1)[0];
  const sep = [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows: string[][] = []; let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"' && !cell) q = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some((x) => x.trim())) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell); if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}
export interface LinkRow { url: string; creator?: string; title?: string; permission?: string; brand?: string; note?: string }
/** Uses a header row when there is one; otherwise takes the first URL found on each line. */
export function linksFromCsv(text: string): LinkRow[] {
  const rows = parseCsv(text); if (!rows.length) return [];
  const isUrl = (s?: string) => /^https?:\/\//i.test((s ?? '').trim());
  if (rows[0].some(isUrl)) return rows.map((r) => ({ url: r.find(isUrl)?.trim() ?? '' })).filter((r) => r.url);
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (...n: string[]) => head.findIndex((h) => n.includes(h));
  const c = { url: col('url', 'link', 'video', 'video url', 'video_url', 'source url', 'source_url'), creator: col('creator', 'author', 'username', 'channel'), title: col('title', 'name'), permission: col('permission', 'rights', 'license', 'licence'), brand: col('brand', 'store'), note: col('note', 'notes', 'permission note', 'permission_note') };
  const v = (r: string[], i: number) => (i >= 0 ? r[i]?.trim() || undefined : undefined);
  return rows.slice(1).map((r) => ({ url: v(r, c.url) ?? r.find(isUrl)?.trim() ?? '', creator: v(r, c.creator), title: v(r, c.title), permission: v(r, c.permission), brand: v(r, c.brand), note: v(r, c.note) })).filter((r) => r.url);
}
/** Quote every cell and neutralize spreadsheet formulas coming from third-party titles. */
export const toCsv = (rows: (string | number | null | undefined)[][]) =>
  '\uFEFF' + rows.map((r) => r.map((c) => { let s = String(c ?? ''); if (typeof c === 'string' && /^[=+\-@\t]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; }).join(',')).join('\r\n') + '\r\n';
