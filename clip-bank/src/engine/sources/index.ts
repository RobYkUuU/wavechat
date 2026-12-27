import type { CredentialField, Platform, SearchResult, SourceInfo } from '../../shared/types';
import { redact } from '../logger';

export type Creds = Record<string, string>;
export type Hit = Omit<SearchResult, 'existing' | 'score'>;
export interface SearchOpts { vertical: boolean; licensed: boolean; creator?: string }
export interface Meta { title?: string | null; creator?: string | null; description?: string | null; thumbnail?: string | null; download_url?: string | null; url?: string }

interface Source {
  id: Platform; name: string; summary: string; manualSummary?: string; docs: string | null; fields: CredentialField[];
  search?: (q: string, o: SearchOpts, c: Creds) => Promise<Hit[]>;
  /** metadata (and, where the official API offers one, a file URL) for a single link */
  lookup?: (url: string, id: string, c: Creds) => Promise<Meta>;
  browse: ((q: string) => string) | null; can_download: boolean;
}

export async function getJson(url: string, headers: Record<string, string> = {}): Promise<any> {
  let r: Response;
  try { r = await fetch(url, { headers, signal: AbortSignal.timeout(20000) }); }
  catch (e: any) { throw new Error(`Could not reach ${new URL(url).hostname}: ${redact(e?.cause?.code ?? e?.message ?? String(e))}`); }
  const text = await r.text(); let j: any = null; try { j = JSON.parse(text); } catch { /* not JSON */ }
  if (!r.ok) {
    const msg = j?.error?.message ?? j?.detail ?? j?.title ?? j?.message ?? (typeof j?.error === 'string' ? j.error : null) ?? r.statusText;
    const hint = r.status === 401 ? ' Check the credentials in Sources.' : r.status === 429 ? ' The rate limit or quota is used up; try again later.' : r.status === 402 ? ' This API needs a paid plan or credits.' : '';
    throw new Error(`${new URL(url).hostname} answered ${r.status}: ${redact(String(msg)).slice(0, 300)}.${hint}`);
  }
  if (!j) throw new Error(`${new URL(url).hostname} did not return JSON.`);
  return j;
}
const qs = (o: Record<string, string | number | undefined>) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])).toString();
export const isoDuration = (s?: string) => { const m = s?.match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/); return m ? (+(m[1] ?? 0)) * 86400 + (+(m[2] ?? 0)) * 3600 + (+(m[3] ?? 0)) * 60 + +(m[4] ?? 0) : null; };
const handle = (s: string) => s.trim().replace(/^https?:\/\/[^/]+\//, '').replace(/^@/, '').replace(/\/.*$/, '');

/* ---------- YouTube Data API v3 ---------- */
const YT = 'https://www.googleapis.com/youtube/v3/';
const ytSearch = (shorts: boolean) => async (q: string, o: SearchOpts, c: Creds): Promise<Hit[]> => {
  let ids: string[];
  if (o.creator) {
    const ch = await getJson(YT + 'channels?' + qs({ part: 'contentDetails', forHandle: '@' + handle(o.creator), key: c.key }));
    const list = ch.items?.[0]?.contentDetails?.relatedPlaylists?.uploads; if (!list) throw new Error(`No YouTube channel found for "${o.creator}".`);
    ids = ((await getJson(YT + 'playlistItems?' + qs({ part: 'contentDetails', playlistId: list, maxResults: 50, key: c.key }))).items ?? []).map((i: any) => i.contentDetails.videoId);
  } else {
    const r = await getJson(YT + 'search?' + qs({ part: 'snippet', type: 'video', q, maxResults: 50, regionCode: 'US', relevanceLanguage: 'en', safeSearch: 'moderate', videoDuration: shorts ? 'short' : undefined, videoLicense: o.licensed ? 'creativeCommon' : undefined, key: c.key }));
    ids = (r.items ?? []).map((i: any) => i.id?.videoId).filter(Boolean);
  }
  if (!ids.length) return [];
  const v = await getJson(YT + 'videos?' + qs({ part: 'snippet,contentDetails,status', id: ids.join(','), key: c.key }));
  return (v.items ?? []).map((i: any): Hit => ({
    platform: shorts ? 'youtube_shorts' : 'youtube', external_id: i.id, url: shorts ? `https://www.youtube.com/shorts/${i.id}` : `https://www.youtube.com/watch?v=${i.id}`,
    title: i.snippet?.title ?? null, creator: i.snippet?.channelTitle ?? null, duration: isoDuration(i.contentDetails?.duration), thumbnail: i.snippet?.thumbnails?.medium?.url ?? null,
    width: null, height: null, published_at: i.snippet?.publishedAt ?? null, license: i.status?.license === 'creativeCommon' ? 'Creative Commons BY' : 'Standard YouTube license', download_url: null,
  })).filter((h: Hit) => (shorts ? (h.duration ?? 0) <= 180 : (h.duration ?? 0) > 180) && (!o.licensed || h.license!.startsWith('Creative')));
};
const oembed = (base: string) => async (url: string): Promise<Meta> => { const j = await getJson(base + encodeURIComponent(url)); return { title: j.title ?? null, creator: j.author_name ?? null, thumbnail: j.thumbnail_url ?? null }; };

/* ---------- X API v2 ---------- */
const XF = { 'tweet.fields': 'created_at,author_id,attachments', expansions: 'attachments.media_keys,author_id', 'media.fields': 'type,duration_ms,preview_image_url,variants,width,height', 'user.fields': 'username' };
function xHits(j: any): Hit[] {
  const media = new Map((j.includes?.media ?? []).map((m: any) => [m.media_key, m])), users = new Map((j.includes?.users ?? []).map((u: any) => [u.id, u.username]));
  return [j.data].flat().filter(Boolean).flatMap((t: any): Hit[] => {
    const m: any = (t.attachments?.media_keys ?? []).map((k: string) => media.get(k)).find((x: any) => x?.type === 'video'); if (!m) return [];
    const best = (m.variants ?? []).filter((v: any) => v.content_type === 'video/mp4').sort((a: any, b: any) => (b.bit_rate ?? 0) - (a.bit_rate ?? 0))[0], user = users.get(t.author_id) as string | undefined;
    return [{ platform: 'x', external_id: t.id, url: `https://x.com/${user ?? 'i'}/status/${t.id}`, title: t.text ?? null, creator: user ? '@' + user : null, duration: m.duration_ms ? m.duration_ms / 1000 : null, thumbnail: m.preview_image_url ?? null, width: m.width ?? null, height: m.height ?? null, published_at: t.created_at ?? null, license: null, download_url: best?.url ?? null }];
  });
}
const xAuth = (c: Creds) => ({ Authorization: 'Bearer ' + c.token });

/* ---------- Meta Graph API ---------- */
const GRAPH = 'https://graph.facebook.com/v24.0/';
const IG_FIELDS = 'id,caption,media_type,media_url,permalink,timestamp';
const igHit = (m: any, user: string | null): Hit | null => {
  if (m.media_type !== 'VIDEO') return null;
  const code = m.permalink?.match(/\/(?:reels?|p|tv)\/([\w-]+)/)?.[1]; if (!code) return null;
  return { platform: 'instagram', external_id: code, url: m.permalink, title: m.caption ?? null, creator: user ? '@' + user : null, duration: null, thumbnail: m.thumbnail_url ?? null, width: null, height: null, published_at: m.timestamp ?? null, license: null, download_url: m.media_url ?? null };
};

/* ---------- Registry ---------- */
export const SOURCES: Source[] = [
  { id: 'local', name: 'Local files & folders', summary: 'Import from disk or drag files into the window. Always available.', docs: null, fields: [], browse: null, can_download: true },
  { id: 'direct', name: 'Direct video URLs', summary: 'Downloads links that point straight at a video file (mp4, mov, webm…).', docs: null, fields: [], browse: null, can_download: true },
  { id: 'tiktok', name: 'TikTok', summary: 'TikTok has no search or download API for commercial tools. Paste links to save title and creator, then attach the file your creator sent you or that you exported from your own account.',
    docs: 'https://developers.tiktok.com/doc/embed-videos', fields: [], can_download: false, browse: (q) => 'https://www.tiktok.com/search/video?q=' + encodeURIComponent(q),
    lookup: oembed('https://www.tiktok.com/oembed?url=') },
  { id: 'instagram', name: 'Instagram Reels', summary: 'Hashtag search and public business-account media through the Instagram Graph API.', manualSummary: 'Needs a professional account and a Meta app token. Without one, paste links and attach files manually.',
    docs: 'https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/hashtag-search', can_download: true, browse: (q) => 'https://www.instagram.com/explore/tags/' + encodeURIComponent(q.toLowerCase().replace(/[^a-z0-9]/g, '')) + '/',
    fields: [{ key: 'user_id', label: 'Instagram user ID', help: 'Numeric ID of your professional account' }, { key: 'token', label: 'Access token', help: 'Needs instagram_basic; hashtag search also needs Instagram Public Content Access' }],
    async search(q, o, c) {
      if (o.creator) {
        const u = handle(o.creator); const j = await getJson(GRAPH + c.user_id + '?' + qs({ fields: `business_discovery.username(${u}){media.limit(50){${IG_FIELDS}}}`, access_token: c.token }));
        return (j.business_discovery?.media?.data ?? []).map((m: any) => igHit(m, u)).filter(Boolean);
      }
      const tag = q.toLowerCase().replace(/[^a-z0-9]/g, ''); // the API searches single hashtags only
      const id = (await getJson(GRAPH + 'ig_hashtag_search?' + qs({ user_id: c.user_id, q: tag, access_token: c.token }))).data?.[0]?.id; if (!id) return [];
      return ((await getJson(GRAPH + id + '/top_media?' + qs({ user_id: c.user_id, fields: IG_FIELDS, limit: 50, access_token: c.token }))).data ?? []).map((m: any) => igHit(m, null)).filter(Boolean);
    } },
  { id: 'facebook', name: 'Facebook Reels', summary: 'Lists videos from a Page you manage. Meta offers no public Reels search.', manualSummary: 'Needs a Page access token, and covers only your own Page. For anything else, paste links and attach files manually.',
    docs: 'https://developers.facebook.com/docs/graph-api/reference/page/videos/', can_download: true, browse: (q) => 'https://www.facebook.com/search/videos/?q=' + encodeURIComponent(q),
    fields: [{ key: 'page_id', label: 'Page ID', help: 'A Page you manage' }, { key: 'token', label: 'Page access token', help: 'Needs pages_read_engagement' }],
    async search(q, _o, c) {
      const j = await getJson(GRAPH + encodeURIComponent(c.page_id) + '/videos?' + qs({ type: 'uploaded', fields: 'id,title,description,length,source,picture,created_time,from,permalink_url', limit: 100, access_token: c.token }));
      const words = q.toLowerCase().split(/\s+/).filter(Boolean);
      return (j.data ?? []).filter((v: any) => { const t = `${v.title ?? ''} ${v.description ?? ''}`.toLowerCase(); return !words.length || words.some((w) => t.includes(w)); }).map((v: any): Hit => ({ platform: 'facebook', external_id: v.id, url: v.permalink_url ? new URL(v.permalink_url, 'https://www.facebook.com').href : `https://www.facebook.com/reel/${v.id}`, title: v.title ?? v.description ?? null, creator: v.from?.name ?? null, duration: v.length ?? null, thumbnail: v.picture ?? null, width: null, height: null, published_at: v.created_time ?? null, license: 'Your Page', download_url: v.source ?? null }));
    } },
  { id: 'x', name: 'X / Twitter', summary: 'Recent video search and single-post import through the X API v2.', manualSummary: 'Needs a bearer token from a paid or credit-based X developer plan. Without one, paste links and attach files manually.',
    docs: 'https://docs.x.com/x-api/posts/search-recent-posts', can_download: true, browse: (q) => 'https://x.com/search?f=video&q=' + encodeURIComponent(q),
    fields: [{ key: 'token', label: 'Bearer token', help: 'From your project on the X developer portal' }],
    async search(q, o, c) { return xHits(await getJson('https://api.x.com/2/tweets/search/recent?' + qs({ query: (o.creator ? `from:${handle(o.creator)}` : `${q} lang:en`) + ' has:videos -is:retweet', max_results: 50, ...XF }), xAuth(c))); },
    async lookup(_u, id, c) {
      if (!c.token) return {};
      const h = xHits(await getJson(`https://api.x.com/2/tweets/${id}?` + qs(XF), xAuth(c)))[0]; if (!h) throw new Error('This post has no video, or it is not public.');
      return { title: h.title, creator: h.creator, thumbnail: h.thumbnail, download_url: h.download_url, url: h.url };
    } },
  { id: 'pinterest', name: 'Pinterest', summary: 'Searches Pins on your own account. Pinterest does not offer public Pin search to normal apps.', manualSummary: 'Needs a Pinterest API token, and covers only your own Pins. For anything else, paste links and attach files manually.',
    docs: 'https://developers.pinterest.com/docs/api/v5/search-user_pins-list', can_download: true, browse: (q) => 'https://www.pinterest.com/search/videos/?q=' + encodeURIComponent(q),
    fields: [{ key: 'token', label: 'Access token', help: 'Needs pins:read and boards:read' }],
    async search(q, _o, c) {
      const j = await getJson('https://api.pinterest.com/v5/search/pins?' + qs({ query: q }), { Authorization: 'Bearer ' + c.token });
      return (j.items ?? []).filter((p: any) => p.media?.media_type === 'video').map((p: any): Hit => ({ platform: 'pinterest', external_id: p.id, url: `https://www.pinterest.com/pin/${p.id}/`, title: p.title || p.description || null, creator: p.board_owner?.username ?? null, duration: p.media.duration ? p.media.duration / 1000 : null, thumbnail: p.media.cover_image_url ?? p.media.images?.['600x']?.url ?? null, width: p.media.width ?? null, height: p.media.height ?? null, published_at: p.created_at ?? null, license: 'Your Pins', download_url: p.media.video_url ?? null }));
    } },
  ...([['youtube_shorts', 'YouTube Shorts', true], ['youtube', 'YouTube daily vlogs', false]] as const).map(([id, name, shorts]): Source => ({
    id, name, summary: 'Search and creator uploads through the YouTube Data API. YouTube has no download API: results are saved as links, then you attach the file.', manualSummary: 'Search needs a free YouTube Data API key. Pasted links work without one. Files are always attached manually.',
    docs: 'https://developers.google.com/youtube/v3/getting-started', can_download: false, browse: (q) => 'https://www.youtube.com/results?search_query=' + encodeURIComponent(q + (shorts ? ' #shorts' : '')),
    fields: [{ key: 'key', label: 'API key', help: 'Google Cloud → enable YouTube Data API v3 → create API key. One key covers Shorts and vlogs.' }], search: ytSearch(shorts), lookup: oembed('https://www.youtube.com/oembed?format=json&url=') })),
  { id: 'pexels', name: 'Pexels (licensed stock)', summary: 'Free-to-use stock video with direct import. The only source here where search results are licensed for reuse by default.', manualSummary: 'Needs a free Pexels API key.',
    docs: 'https://www.pexels.com/api/documentation/', can_download: true, browse: (q) => 'https://www.pexels.com/search/videos/' + encodeURIComponent(q) + '/',
    fields: [{ key: 'key', label: 'API key', help: 'Free from pexels.com/api' }],
    async search(q, o, c) {
      const j = await getJson('https://api.pexels.com/videos/search?' + qs({ query: q, per_page: 40, orientation: o.vertical ? 'portrait' : undefined, locale: 'en-US' }), { Authorization: c.key });
      return (j.videos ?? []).map((v: any): Hit => {
        const f = (v.video_files ?? []).filter((x: any) => x.file_type === 'video/mp4' && Math.min(x.width, x.height) <= 1440).sort((a: any, b: any) => b.width * b.height - a.width * a.height)[0];
        const slug = String(v.url ?? '').match(/\/video\/(.*?)-?\d+\/?$/)?.[1]?.replace(/-/g, ' ') || null;
        return { platform: 'pexels', external_id: String(v.id), url: v.url, title: slug, creator: v.user?.name ?? null, duration: v.duration ?? null, thumbnail: v.image ?? null, width: v.width ?? null, height: v.height ?? null, published_at: null, license: 'Pexels License', download_url: f?.link ?? null };
      });
    } },
];
export const source = (id: Platform) => SOURCES.find((s) => s.id === id)!;
/** Shorts and vlogs share one Google key. */
export const credKey = (id: Platform) => (id === 'youtube_shorts' ? 'youtube' : id);
export function sourceInfo(creds: Record<string, Creds>): SourceInfo[] {
  return SOURCES.map((s) => {
    const c = creds[credKey(s.id)] ?? {}, configured = s.fields.length > 0 && s.fields.every((f) => c[f.key]);
    const auto = !s.fields.length && s.can_download;
    return { id: s.id, name: s.name, mode: auto || configured ? 'ready' : s.fields.length ? 'needs_credentials' : 'manual', can_search: !!s.search, can_download: s.can_download, summary: configured || !s.manualSummary ? s.summary : s.manualSummary, fields: s.fields, configured, docs: s.docs, browse: !!s.browse };
  });
}

/** Ranking hint only: US retail, natural vlog wording and vertical framing first; ads and compilations last. */
export function score(h: Hit, brand: string | null, query: string) {
  const t = `${h.title ?? ''} ${h.creator ?? ''}`.toLowerCase(); let s = 0;
  if (brand && t.includes(brand.toLowerCase())) s += 4;
  for (const w of query.toLowerCase().split(/\s+/)) if (w.length > 3 && t.includes(w)) s += 1;
  if (/vlog|shop with me|haul|come with|pov|day in|grocery|restock|unbox/.test(t)) s += 2;
  if (/\b(usa|u\.s\.|texas|florida|california|ohio|georgia|new york)\b/.test(t)) s += 1;
  if (h.width && h.height) s += h.height > h.width ? 3 : -1;
  if (/official|commercial|trailer|compilation|news|lawsuit|stock price|india|uk\b|canada|australia|mexico/.test(t)) s -= 3;
  if (h.license && /creative|pexels|your/i.test(h.license)) s += 2;
  return s;
}
