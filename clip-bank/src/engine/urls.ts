import type { Platform } from '../shared/types';
export interface ParsedUrl { platform: Platform; external_id: string; url: string; short?: boolean }

/** Identify the platform and a stable ID so the same video is recognized whatever tracking junk the link carries. */
export function parseUrl(input: string): ParsedUrl | null {
  let u: URL; try { u = new URL(input.trim()); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const h = u.hostname.toLowerCase().replace(/^(www|m|mobile|web)\./, ''), p = u.pathname;
  const is = (d: string) => h === d || h.endsWith('.' + d);
  let m: RegExpMatchArray | null;
  if (is('youtube.com') || h === 'youtu.be') {
    if ((m = p.match(/^\/shorts\/([\w-]{11})/))) return { platform: 'youtube_shorts', external_id: m[1], url: `https://www.youtube.com/shorts/${m[1]}` };
    const id = h === 'youtu.be' ? p.slice(1, 12) : u.searchParams.get('v') ?? p.match(/^\/(?:embed|live)\/([\w-]{11})/)?.[1];
    return id && /^[\w-]{11}$/.test(id) ? { platform: 'youtube', external_id: id, url: `https://www.youtube.com/watch?v=${id}` } : null;
  }
  if (is('tiktok.com')) {
    if ((m = p.match(/\/(@[\w.-]+)\/video\/(\d+)/))) return { platform: 'tiktok', external_id: m[2], url: `https://www.tiktok.com/${m[1]}/video/${m[2]}` };
    if (/^v[mt]\./.test(h) || p.startsWith('/t/')) return { platform: 'tiktok', external_id: 'short:' + p.split('/').filter(Boolean).pop(), url: u.href, short: true };
    return null;
  }
  if (is('instagram.com')) return (m = p.match(/\/(?:reels?|p|tv)\/([\w-]+)/)) ? { platform: 'instagram', external_id: m[1], url: `https://www.instagram.com/reel/${m[1]}/` } : null;
  if (is('facebook.com') || h === 'fb.watch') {
    if (h === 'fb.watch') return { platform: 'facebook', external_id: 'short:' + p.split('/').filter(Boolean)[0], url: u.href, short: true };
    const id = p.match(/\/(?:reel|videos(?:\/[^/]+)?)\/(\d+)/)?.[1] ?? u.searchParams.get('v');
    if (id) return { platform: 'facebook', external_id: id, url: `https://www.facebook.com/reel/${id}` };
    return (m = p.match(/^\/share\/[rv]\/([\w-]+)/)) ? { platform: 'facebook', external_id: 'short:' + m[1], url: u.href, short: true } : null;
  }
  if (is('x.com') || is('twitter.com')) return (m = p.match(/^\/([^/]+)\/status\/(\d+)/)) ? { platform: 'x', external_id: m[2], url: `https://x.com/${m[1]}/status/${m[2]}` } : null;
  if (/(^|\.)pinterest\.[a-z.]+$/.test(h)) return (m = p.match(/\/pin\/(?:[^/]*--)?(\d+)/)) ? { platform: 'pinterest', external_id: m[1], url: `https://www.pinterest.com/pin/${m[1]}/` } : null;
  if (h === 'pin.it') return { platform: 'pinterest', external_id: 'short:' + p.split('/').filter(Boolean)[0], url: u.href, short: true };
  if (h === 'pexels.com') return (m = p.match(/\/video\/(?:.*-)?(\d+)\/?$/)) ? { platform: 'pexels', external_id: m[1], url: u.href } : null;
  u.hash = '';
  return { platform: 'direct', external_id: u.href, url: u.href };
}
