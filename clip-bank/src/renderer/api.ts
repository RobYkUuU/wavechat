import { useCallback, useEffect, useRef, useState } from 'react';
import type { Method, Params, Result } from '../engine/handlers';
declare global { interface Window { clipbank: { call(m: string, p: unknown): Promise<{ ok?: any; error?: string }>; shell(a: string, p: unknown): Promise<{ ok?: any; error?: string }>; on(f: (e: string, d: any) => void): () => void; pathOf(f: File): string } } }
const un = (r: { ok?: any; error?: string }) => { if (r.error !== undefined) throw new Error(r.error); return r.ok; };
export async function call<M extends Method>(m: M, ...p: Params<M> extends undefined ? [] : undefined extends Params<M> ? [Params<M>?] : [Params<M>]): Promise<Result<M>> { return un(await window.clipbank.call(m, p[0])); }
export async function sh<T = void>(a: string, p?: unknown): Promise<T> { return un(await window.clipbank.shell(a, p)); }

const subs = new Set<(topic: string) => void>();
let hooked = false;
export function onChange(f: (t: string) => void) { if (!hooked) { hooked = true; window.clipbank.on((e, d) => { if (e === 'changed') subs.forEach((s) => s(d)); }); } subs.add(f); return () => { subs.delete(f); }; }

/** Loads a request and refetches when the engine reports a change to one of `topics`. Late answers are ignored. */
export function useData<M extends Method>(m: M | null, p: Params<M>, topics: string[]) {
  const [data, set] = useState<Result<M> | null>(null), [error, setError] = useState<string | null>(null), seq = useRef(0), key = JSON.stringify(p ?? null);
  const load = useCallback(async () => { if (!m) { set(null); return; } const n = ++seq.current; try { const r = await (call as any)(m, p); if (n === seq.current) { set(r); setError(null); } } catch (e: any) { if (n === seq.current) setError(e.message); } }, [m, key]);
  useEffect(() => { void load(); return () => { seq.current++; }; }, [load]);
  useEffect(() => onChange((t) => { if (t === '*' || topics.includes(t)) void load(); }), [load, topics.join()]);
  return { data, error, reload: load };
}
export const fmtDur = (s: number | null | undefined) => { if (s == null) return '–'; if (s < 60) return s.toFixed(1) + 's'; const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = Math.floor(s % 60); return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`; };
export const fmtLong = (s: number) => { const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h ? `${h}h ${m}m` : m ? `${m}m ${Math.floor(s % 60)}s` : `${Math.round(s)}s`; };
export const fmtBytes = (b: number) => (b >= 1e12 ? (b / 1e12).toFixed(2) + ' TB' : b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b >= 1e6 ? (b / 1e6).toFixed(0) + ' MB' : Math.ceil(b / 1e3) + ' KB');
export const fmtDate = (s: string) => new Date(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
