import type { Brand, Category, TagSource } from '../shared/types';

export const norm = (s: string) => ` ${s.toLowerCase().replace(/[’`]/g, "'").replace(/[^a-z0-9&'$%@]+/g, ' ').trim()} `;
/** whole-word match; "sam's" and "sams" are equivalent */
export function hasPhrase(normText: string, phrase: string) {
  const p = norm(phrase); if (p.trim() === '') return false;
  return normText.includes(p) || normText.replace(/'/g, '').includes(p.replace(/'/g, ''));
}

/** Brand by whole-word keyword. Longest matching keyword wins, so "sam's club" beats a stray "target". */
export function matchBrand(text: string, brands: Brand[]): Brand | null {
  const t = norm(text); let best: Brand | null = null, len = 0;
  for (const b of brands) for (const k of [b.name, ...b.keywords]) if (k.length > len && hasPhrase(t, k)) { best = b; len = k.length; }
  return best;
}
/** OCR drops and swaps letters, so logos are also accepted with one wrong character (names of 6+ letters only). */
export function matchBrandOcr(text: string, brands: Brand[]): Brand | null {
  const exact = matchBrand(text, brands); if (exact) return exact;
  const words = norm(text).trim().split(' ');
  for (const b of brands) {
    const name = b.name.toLowerCase().replace(/[^a-z]/g, ''); if (name.length < 6) continue;
    const parts = b.name.split(' ').length;
    for (let i = 0; i + parts <= words.length; i++) { const w = words.slice(i, i + parts).join('').replace(/[^a-z0-9]/g, ''); if (w[0] === name[0] && Math.abs(w.length - name.length) <= 1 && lev(w, name) <= 1) return b; }
  }
  return null;
}
function lev(a: string, b: string) {
  let p = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { const c = [i]; for (let j = 1; j <= b.length; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = c; }
  return p[b.length];
}
export function matchCategories(text: string, cats: Category[]): Category[] {
  const t = norm(text);
  return cats.filter((c) => [c.name, ...c.keywords].some((k) => hasPhrase(t, k)));
}

const PRODUCT_WORDS = ['tv', 'laptop', 'headphones', 'toys', 'lego', 'candle', 'skincare', 'makeup', 'perfume', 'snacks', 'chips', 'cookies', 'cereal', 'milk', 'eggs', 'chicken', 'beef', 'turkey', 'ham', 'pizza', 'bread',
  'cheese', 'fruit', 'vegetables', 'coffee', 'water', 'soda', 'candy', 'chocolate', 'diapers', 'detergent', 'paper towels', 'toilet paper', 'christmas', 'holiday', 'thanksgiving', 'halloween', 'decor', 'gift card', 'clearance', 'rollback', 'sale'];
export const productTags = (text: string) => { const t = norm(text); return PRODUCT_WORDS.filter((w) => hasPhrase(t, w)); };
export const hashtags = (text: string) => [...text.matchAll(/#([\p{L}\d_]{3,30})/gu)].map((m) => m[1].toLowerCase()).slice(0, 12);

/** Platform watermark or @handle burned into the picture. */
export function watermark(ocr: string): string | null {
  const t = norm(ocr); const p = ['tiktok', 'capcut', 'instagram', 'snapchat', 'shutterstock', 'getty images', 'kwai', 'inshot'].find((w) => hasPhrase(t, w));
  if (p) return p;
  return ocr.match(/(?:^|\s)@[a-z0-9_.]{3,}/i)?.[0].trim() ?? null;
}
/** Drop OCR noise: keep words Tesseract is reasonably sure of and that look like text. */
export const cleanOcr = (words: { text: string; confidence: number }[]) =>
  words.filter((w) => w.confidence >= 60 && /[a-z0-9]{2,}/i.test(w.text) && !/(.)\1{3,}/.test(w.text)).map((w) => w.text).join(' ').slice(0, 1000);

export class TagSet {
  map = new Map<string, { name: string; source: TagSource; confidence: number | null }>();
  add(name: string, source: TagSource, confidence: number | null = null) { const n = name.trim().toLowerCase(); if (n && !this.map.has(n)) this.map.set(n, { name: n, source, confidence }); }
  list() { return [...this.map.values()]; }
}
