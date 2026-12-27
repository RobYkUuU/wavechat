export type Platform =
  | 'local' | 'direct' | 'tiktok' | 'instagram' | 'facebook' | 'x' | 'pinterest'
  | 'youtube_shorts' | 'youtube' | 'pexels';

export type Permission = 'unknown' | 'owned' | 'permission' | 'licensed' | 'public_domain';
export type VideoStatus = 'queued' | 'needs_file' | 'downloading' | 'analyzing' | 'ready' | 'failed';
export type ClipStatus = 'pending' | 'approved' | 'rejected';
export type Quality = 'Good' | 'Fair' | 'Poor';
export type Orientation = 'Vertical' | 'Horizontal' | 'Square';
export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'duplicate' | 'cancelled';
export type JobType = 'fetch' | 'ingest' | 'analyze' | 'cut' | 'export';
export type TagSource = 'manual' | 'import' | 'text' | 'ocr' | 'vision' | 'signal';

export interface Brand { id: number; name: string; folder: string; keywords: string[] }
export interface Category { id: number; name: string; folder: string; keywords: string[]; prompt: string }
export interface Tag { name: string; source: TagSource; confidence: number | null }

export interface Video {
  id: number; platform: Platform; source_url: string | null; external_id: string | null;
  creator: string | null; title: string | null; description: string | null;
  permission: Permission; permission_note: string | null; original_filename: string | null;
  path: string | null; size: number | null; duration: number | null; width: number | null; height: number | null;
  fps: number | null; vcodec: string | null; has_audio: number; proxy_path: string | null; thumb: string | null;
  brand_id: number | null; campaign_id: number | null; category_ids: number[]; keywords: string | null;
  status: VideoStatus; error: string | null; imported_at: string; scan_note: string | null;
  clip_count?: number; pending_count?: number; approved_count?: number;
}
export interface Scene {
  id: number; video_id: number; idx: number; start: number; end: number;
  brightness: number; motion: string; activity: number;
}
export interface Clip {
  id: number; video_id: number; start: number; end: number; duration: number; status: ClipStatus;
  path: string | null; thumb: string | null; brand_id: number | null; primary_category_id: number | null;
  scene_label: string | null; orientation: Orientation; quality: Quality; quality_notes: string | null;
  ocr_text: string | null; motion: string | null; favorite: number; crop_x: number; phash: string | null;
  notes: string | null; created_at: string; cut_state: 'none' | 'queued' | 'ready' | 'failed';
  // joined from the source video
  platform: Platform; source_url: string | null; creator: string | null; title: string | null;
  permission: Permission; permission_note: string | null; original_filename: string | null; imported_at: string;
  categories: { id: number; name: string }[]; tags: Tag[]; dup_group?: number;
}
export interface ClipFilter {
  q?: string; brand_id?: number | 'none'; platform?: Platform; category_id?: number | 'none';
  duration?: '0-1.5' | '1.5-2.5' | '2.5-3.5' | '3.5-4.5' | '4.5-999'; orientation?: Orientation; quality?: Quality;
  permission?: Permission; favorite?: boolean; status?: ClipStatus | 'any'; video_id?: number; ids?: number[];
  duplicates?: boolean; sort?: 'new' | 'old' | 'short' | 'long' | 'quality'; limit?: number; offset?: number;
}
export interface Job {
  id: number; type: JobType; video_id: number | null; ref_id: number | null; status: JobStatus; label: string;
  stage: string | null; progress: number | null; error: string | null; attempts: number;
  created_at: string; finished_at: string | null;
}
export interface Slot { id: number; collection_id: number; position: number; label: string; terms: string; clip_id: number | null; clip?: Clip | null }
export interface Collection {
  id: number; name: string; market: string; format: string; angle: string; brand_id: number | null;
  created_at: string; slot_count?: number; filled_count?: number; slots?: Slot[];
}
export type Framing = 'original' | 'crop' | 'blur' | 'bars';
export interface ExportOptions { framing: Framing; height: 1920 | 1280; mute: boolean }
export interface ExportRow {
  id: number; name: string; folder: string; options: ExportOptions; total: number; done: number;
  status: string; error: string | null; created_at: string;
}
export interface SearchResult {
  platform: Platform; external_id: string; url: string; title: string | null; creator: string | null;
  duration: number | null; thumbnail: string | null; width: number | null; height: number | null;
  published_at: string | null; license: string | null; download_url: string | null;
  existing: { video_id: number; status: VideoStatus } | null; score: number;
}
export interface ImportMeta {
  permission: Permission; permission_note?: string; brand_id?: number | null; category_ids?: number[];
  campaign_id?: number | null; creator?: string; keywords?: string; title?: string; platform?: Platform;
}
export interface Settings {
  max_jobs: number; durations: number[]; max_clips: number; sensitivity: number; ocr: boolean; vision: boolean;
  min_free_gb: number;
}
export type SourceMode = 'ready' | 'needs_credentials' | 'manual';
export interface CredentialField { key: string; label: string; help: string }
export interface SourceInfo {
  id: Platform; name: string; mode: SourceMode; can_search: boolean; can_download: boolean;
  summary: string; fields: CredentialField[]; configured: boolean; docs: string | null; browse: boolean;
}
export interface Dependency { name: string; ok: boolean; detail: string; required: boolean }
export const PERMISSION_LABEL: Record<Permission, string> = {
  unknown: 'Not confirmed', owned: 'I own this', permission: 'Creator gave permission',
  licensed: 'Licensed', public_domain: 'Public domain',
};
export const PLATFORM_LABEL: Record<Platform, string> = {
  local: 'Local file', direct: 'Direct URL', tiktok: 'TikTok', instagram: 'Instagram Reels', facebook: 'Facebook Reels',
  x: 'X / Twitter', pinterest: 'Pinterest', youtube_shorts: 'YouTube Shorts', youtube: 'YouTube vlogs', pexels: 'Pexels (stock)',
};
