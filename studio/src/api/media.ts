// API helpers for downloader extras, manga update checks / exports and comics background jobs.
import { req, ComicBubble, DownloadJob } from '../api';

/** Download job as returned by the server (superset of the legacy DownloadJob type). */
export interface DownloadJobEx extends DownloadJob {
  attempts?: number;
  maxAttempts?: number;
  retryAt?: string | null;
  writeSubs?: boolean;
  subLangs?: string;
  force?: boolean;
  note?: string;
  subfolder?: string;
  finishedAt?: string | null;
}

export interface ExistingMatch {
  type: 'history' | 'file' | 'archive';
  label: string;
  path?: string;
  jobId?: string;
}

export interface ExistingCheck {
  exists: boolean;
  key: { extractor: string; id: string } | null;
  matches: ExistingMatch[];
}

export interface YtDlpInfo {
  available: boolean;
  version: string | null;
  path: string;
  kind: 'standalone' | 'pip' | 'package-manager' | 'unknown';
  error: string | null;
}

export interface YtDlpUpdateResult {
  ok: boolean;
  updated: boolean;
  upToDate: boolean;
  kind: YtDlpInfo['kind'];
  path: string;
  oldVersion: string | null;
  newVersion: string | null;
  message: string;
  hint: string;
  log: string;
}

export interface EnqueueDownloadPayload {
  url: string;
  mode: 'video' | 'audio';
  quality: string;
  formatId?: string;
  subfolder?: string;
  prefix?: string;
  writeSubs?: boolean;
  subLangs?: string;
  force?: boolean;
}

export interface FollowedNewChapter {
  id: string;
  chapter: string;
  title: string;
  lang: string;
  pages: number;
  foundAt: string;
  queued: boolean;
}

export interface FollowedManga {
  id: string;
  source?: string;
  title: string;
  status?: string;
  thumbnail: string | null;
  followedAt?: string;
  lastKnownChapter?: string | null;
  lastCheckedAt?: string | null;
  newChapters?: FollowedNewChapter[];
  autoDownload?: boolean;
  lang?: string;
  unsupported?: boolean;
  checkError?: string | null;
}

export interface MangaUpdateCheckResult {
  checked: number;
  added: number;
  queued: number;
  results: Array<{ id: string; title: string; newCount: number; added?: number; queued?: number; unsupported?: boolean; error?: string; message?: string }>;
  state: { followed: FollowedManga[]; history: Array<Record<string, unknown>>; lastUpdateCheckAt: string | null };
}

export interface MangaExportResult {
  outDir: string;
  files: Array<{ path: string; pages: number; bytes: number }>;
  warnings: string[];
}

export interface ComicJob {
  id: string;
  title: string;
  dirPath: string;
  options: { targetLang: string; engine: string; translateProvider: string; font: string | null };
  status: 'queued' | 'running' | 'done' | 'error' | 'cancelled';
  progress: number;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  outputPath: string;
  logs: string[];
  totalPages: number;
  donePages: number;
  failedPages: number;
  currentPage: string | null;
}

export interface ComicJobResult extends ComicJob {
  pages: Array<{
    name: string;
    path: string;
    status: 'pending' | 'running' | 'done' | 'error';
    error: string | null;
    cleanedPath: string | null;
    bubbles: ComicBubble[];
    provider: string | null;
  }>;
}

export interface WebtoonSplitResult {
  outDir: string;
  sourceImages: number;
  outputPages: number;
  splitImages: number;
  forcedCuts: number;
  items: Array<{ source: string; pages: string[]; split: boolean; forcedCuts?: number }>;
}

const post = (body: unknown) => ({ method: 'POST', body: JSON.stringify(body ?? {}) });

export const mediaApi = {
  // Downloader
  enqueueDownload: (payload: EnqueueDownloadPayload) => req<DownloadJobEx>('/api/downloader/enqueue', post(payload)),
  checkExisting: (url: string) => req<ExistingCheck>('/api/downloader/check-existing', post({ url })),
  checkExistingMany: (urls: string[]) =>
    req<{ results: Record<string, ExistingCheck> }>('/api/downloader/check-existing', post({ urls })),
  retryDownload: (id: string) => req<DownloadJobEx>(`/api/downloader/jobs/${encodeURIComponent(id)}/retry`, { method: 'POST' }),
  removeDownload: (id: string) => req<{ ok: boolean }>(`/api/downloader/jobs/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  ytDlpInfo: () => req<YtDlpInfo>('/api/downloader/ytdlp'),
  updateYtDlp: () => req<YtDlpUpdateResult>('/api/downloader/ytdlp/update', { method: 'POST' }),
  // Manga
  checkMangaUpdates: (id?: string) => req<MangaUpdateCheckResult>('/api/manga/check-updates', post({ id: id || '' })),
  setFollowedOptions: (id: string, opts: { autoDownload?: boolean; lang?: string }) =>
    req<{ item: FollowedManga; queued: number }>(`/api/manga/followed/${encodeURIComponent(id)}/options`, post(opts)),
  markFollowedSeen: (id: string, chapterIds?: string[]) =>
    req<FollowedManga>(`/api/manga/followed/${encodeURIComponent(id)}/seen`, post({ chapterIds: chapterIds || null })),
  exportManga: (payload: { chapterDirs: string[]; format: 'cbz' | 'pdf'; merge?: boolean; title?: string }) =>
    req<MangaExportResult>('/api/manga/export', post(payload)),
  // Comics
  listComicJobs: () => req<{ jobs: ComicJob[] }>('/api/comics/jobs'),
  startComicJob: (payload: { dirPath: string; title?: string; targetLang: string; engine: string; translateProvider?: string; font?: string }) =>
    req<ComicJob>('/api/comics/jobs', post(payload)),
  comicJobResult: (id: string) => req<ComicJobResult>(`/api/comics/jobs/${encodeURIComponent(id)}`),
  controlComicJob: (id: string, action: 'cancel' | 'retry' | 'remove') =>
    req<ComicJob>(`/api/comics/jobs/${encodeURIComponent(id)}/${action}`, { method: 'POST' }),
  saveComicPageBubbles: (id: string, pageName: string, bubbles: ComicBubble[]) =>
    req<{ ok: boolean }>(`/api/comics/jobs/${encodeURIComponent(id)}/pages/${encodeURIComponent(pageName)}`, {
      method: 'PUT',
      body: JSON.stringify({ bubbles }),
    }),
  splitWebtoon: (dirPath: string, targetHeight = 0) =>
    req<WebtoonSplitResult>('/api/comics/webtoon-split', post({ dirPath, targetHeight })),
};
