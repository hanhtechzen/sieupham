export const API_BASE =
  typeof window !== 'undefined' && window.location.protocol === 'file:'
    ? 'http://127.0.0.1:3847'
    : '';

export interface BinaryStatus {
  available: boolean;
  version: string | null;
  error: string | null;
}

export interface AiProviderInfo {
  id: string;
  label: string;
  defaultModel: string;
  kind: string;
  vision?: boolean;
  local?: boolean;
  free?: boolean;
  configured: boolean;
}

export interface HealthResponse {
  ok: boolean;
  version: string;
  binaries: {
    ytDlp: BinaryStatus;
    ffmpeg: BinaryStatus;
  };
  localAi?: Record<string, boolean | string>;
  aiProviders?: AiProviderInfo[];
}

export interface StudioSettings {
  ytDlpPath: string;
  ffmpegPath: string;
  downloadDir: string;
  openaiApiKey: string;
  elevenLabsApiKey: string;
  geminiApiKey: string;
  activeAiProvider: string;
  activeAiModel: string;
  aiKeys: Record<string, string>;
  ollamaBaseUrl: string;
  lmStudioBaseUrl: string;
  customBaseUrl: string;
  pythonPath: string;
  extraPythonPaths: string[];
  sttModelsDir: string;
  m2m100Dir: string;
  vieneuDir: string;
  ocrRuntimeDir: string;
  cookiesFromBrowser: string;
  proxyUrl: string;
  theme: 'dark' | 'midnight' | 'light';
  accentColor: string;
  /** Masked hints for stored secrets (dotted path -> '••••abcd'); secret fields themselves come back empty. */
  secretHints?: Record<string, string>;
  secretStorage?: { scheme: 'none' | 'dpapi' | 'plain'; protected: boolean; warning: string | null };
}

export interface ProbeResult {
  id: string;
  title: string;
  uploader: string;
  duration: number;
  thumbnail: string | null;
  webpageUrl: string;
  formats: Array<{
    formatId: string;
    ext: string;
    resolution: string;
    filesize: number | null;
    vcodec: string;
    acodec: string;
  }>;
}

export interface DownloadJob {
  id: string;
  url: string;
  mode: 'video' | 'audio';
  quality: string;
  status: 'queued' | 'running' | 'done' | 'error' | 'cancelled';
  progress: number;
  speed: string;
  eta: string;
  filename: string;
  outputPath?: string;
  error: string | null;
  createdAt: string;
  logs: string[];
}

export interface DownloadedFile {
  name: string;
  path: string;
  size: number;
  modifiedAt: string;
  ext: string;
}

export interface StorageSummary {
  downloadDir: string;
  downloads: { bytes: number; files: number };
  exports: { bytes: number; files: number };
  manga: { bytes: number; files: number };
  cache: { bytes: number; files: number };
  totalBytes: number;
}

export interface EditorJob {
  id: string;
  action: string;
  inputPath: string;
  outputPath: string;
  outputName: string;
  status: 'running' | 'done' | 'error';
  progress?: number;
  speed?: string;
  encoder?: string;
  error: string | null;
  createdAt: string;
}

export interface ComicBubble {
  original: string;
  translated: string;
  x: number;
  y: number;
  w?: number;
  h?: number;
}

export interface StudioProject {
  id: string;
  name: string;
  path: string;
  createdAt: string;
}

export interface SystemStats {
  cpu: number;
  gpu: number;
  gpuAvailable?: boolean;
  gpuName?: string | null;
  vramUsedMb?: number;
  vramTotalMb?: number;
  ram: number;
  ramUsedGb?: number;
  ramTotalGb?: number;
}

export interface SearchVideoItem {
  id: string;
  title: string;
  url: string;
  thumbnail: string | null;
  duration: number;
  uploader: string;
  platform?: string;
  isSeries?: boolean;
  episodes: string;
}

export interface EpisodeItem {
  index: number;
  id: string;
  title: string;
  url: string;
  duration: number;
  thumbnail: string | null;
}

export interface PlaylistEpisodesResponse {
  title: string;
  total: number;
  episodes: EpisodeItem[];
}

export interface VoiceProfile {
  id: string;
  name: string;
  samplePath: string;
  filename: string;
  gender?: string;
  pitchShift?: number;
  refText?: string;
  elevenVoiceId?: string;
  createdAt: string;
}

export interface TtsQueueItem {
  id: string;
  text: string;
  provider: string;
  voice: string;
  status: 'pending' | 'running' | 'done' | 'error';
  outputPath: string | null;
  usedProvider: string | null;
  error: string | null;
  createdAt: string;
}

export interface SttQueueItem {
  id: string;
  filePath: string;
  model: string;
  status: 'pending' | 'running' | 'done' | 'error';
  srtPath: string | null;
  srt: string;
  usedProvider: string | null;
  error: string | null;
  createdAt: string;
}

export interface MangaJob {
  id: string;
  chapterId: string;
  mangaTitle: string;
  chapterNum: string;
  status: 'running' | 'done' | 'error';
  saved: number;
  total: number;
  outDir: string;
  error: string | null;
}

export interface LocalMangaSeries {
  title: string;
  dirPath: string;
  coverPath: string;
  chapters: Array<{ name: string; dirPath: string; pageCount: number; pages: string[] }>;
}

export interface WorkflowRun {
  id: string;
  name: string;
  trigger?: string;
  workflowId?: string;
  published?: Array<{ platform: string; jobId: string; url: string }>;
  status: 'running' | 'done' | 'error' | 'cancelled';
  paused: boolean;
  currentNodeId: string | null;
  completedNodes: string[];
  failedNodeId: string | null;
  logs: string[];
  outputs: string[];
  createdAt: string;
  finishedAt: string | null;
}

export async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data as T;
}

export const api = {
  health: () => req<HealthResponse>('/api/health'),
  systemStats: () => req<SystemStats>('/api/system/stats'),
  storageSummary: () => req<StorageSummary>('/api/system/storage'),
  runCleanup: (opts: { cleanCache?: boolean; cleanTemp?: boolean; cleanPartial?: boolean; cleanExports?: boolean }) =>
    req<{ ok: boolean; removedFiles: number; freedBytes: number; summary: StorageSummary }>('/api/system/cleanup', {
      method: 'POST',
      body: JSON.stringify(opts),
    }),
  aiProviders: () => req<{ providers: AiProviderInfo[] }>('/api/ai/providers'),
  testAiProvider: (provider: string, model = '') =>
    req<{ ok: boolean; provider: string; model?: string; latencyMs: number; reply?: string }>('/api/ai/test-provider', {
      method: 'POST',
      body: JSON.stringify({ provider, model }),
    }),
  openFolder: (dirPath?: string) =>
    req<{ ok: boolean; dir: string }>('/api/system/open-folder', {
      method: 'POST',
      body: JSON.stringify({ path: dirPath || '' }),
    }),
  // Projects
  listProjects: () => req<{ projects: StudioProject[] }>('/api/projects'),
  createProject: (name: string) =>
    req<StudioProject>('/api/projects', { method: 'POST', body: JSON.stringify({ name }) }),
  deleteProject: (id: string) => req<{ ok: boolean }>(`/api/projects/${id}`, { method: 'DELETE' }),
  loadProjectState: (id: string) => req<{ state: Record<string, unknown> | null }>(`/api/projects/${id}/state`),
  saveProjectState: (id: string, state: Record<string, unknown>) =>
    req<{ ok: boolean; savedAt: string }>(`/api/projects/${id}/state`, { method: 'PUT', body: JSON.stringify(state) }),
  // Voices
  listVoices: () => req<{ voices: VoiceProfile[] }>('/api/voices'),
  createVoice: (payload: {
    name: string;
    sampleBase64?: string;
    filename?: string;
    gender?: string;
    pitchShift?: number;
    refText?: string;
  }) => req<VoiceProfile>('/api/voices', { method: 'POST', body: JSON.stringify(payload) }),
  deleteVoice: (id: string) => req<{ ok: boolean }>(`/api/voices/${id}`, { method: 'DELETE' }),
  voiceCatalog: () => req<{ catalog: Record<string, Array<{ id: string; label: string }>>; cloneProfiles: VoiceProfile[] }>('/api/voiceover/catalog'),
  // Settings
  getSettings: () => req<StudioSettings>('/api/settings'),
  saveSettings: (payload: Partial<StudioSettings>) =>
    req<StudioSettings>('/api/settings', { method: 'PUT', body: JSON.stringify(payload) }),
  // Downloader
  probeUrl: (url: string) =>
    req<ProbeResult>('/api/downloader/probe', { method: 'POST', body: JSON.stringify({ url }) }),
  searchVideos: (query: string, limit = 16, seriesOnly = true, platform = 'hongguo', page = 1) =>
    req<{ items: SearchVideoItem[]; source?: string; page?: number }>('/api/downloader/search', {
      method: 'POST',
      body: JSON.stringify({ query, limit, seriesOnly, platform, page }),
    }),
  getEpisodes: (url: string) =>
    req<PlaylistEpisodesResponse>('/api/downloader/episodes', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),
  startDownload: (payload: {
    url: string;
    mode: 'video' | 'audio';
    quality: string;
    formatId?: string;
    subfolder?: string;
    prefix?: string;
  }) => req<DownloadJob>('/api/downloader/start', { method: 'POST', body: JSON.stringify(payload) }),
  listJobs: () => req<{ jobs: DownloadJob[] }>('/api/downloader/jobs'),
  cancelJob: (id: string) => req<{ ok: boolean }>(`/api/downloader/jobs/${id}/cancel`, { method: 'POST' }),
  listFiles: () => req<{ files: DownloadedFile[] }>('/api/downloader/files'),
  deleteFile: (name: string) =>
    req<{ ok: boolean }>(`/api/downloader/files/${encodeURIComponent(name)}`, { method: 'DELETE' }),
  streamJob: (id: string, onUpdate: (job: DownloadJob) => void) => {
    const es = new EventSource(`${API_BASE}/api/downloader/jobs/${id}/stream`);
    es.onmessage = (ev) => {
      try {
        const job = JSON.parse(ev.data) as DownloadJob;
        onUpdate(job);
        if (job.status !== 'running' && job.status !== 'queued') es.close();
      } catch {
        // ignore
      }
    };
    es.onerror = () => es.close();
    return () => es.close();
  },
  // Manga
  searchManga: (payload: { query?: string; page?: number; source?: string; lang?: string }) =>
    req<{ source: string; page: number; items: Array<{ id: string; source: string; title: string; status: string; thumbnail: string | null }> }>(
      '/api/manga/search',
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  mangaChapters: (id: string, lang = 'all') =>
    req<{ chapters: Array<{ id: string; chapter: string; title: string; lang: string; pages: number }> }>(
      `/api/manga/${encodeURIComponent(id)}/chapters?lang=${encodeURIComponent(lang)}`
    ),
  mangaChapterPages: (chapterId: string) =>
    req<{ pages: Array<{ index: number; filename: string; url: string; proxyUrl: string }> }>(
      `/api/manga/chapters/${encodeURIComponent(chapterId)}/pages`
    ),
  downloadMangaChapter: (payload: { chapterId: string; mangaTitle: string; chapterNum: string }) =>
    req<MangaJob>('/api/manga/download-chapter', { method: 'POST', body: JSON.stringify(payload) }),
  mangaJobs: () => req<{ jobs: MangaJob[] }>('/api/manga/jobs'),
  mangaLibrary: () => req<{ series: LocalMangaSeries[] }>('/api/manga/library'),
  mangaState: () => req<{ followed: Array<Record<string, unknown>>; history: Array<Record<string, unknown>> }>('/api/manga/state'),
  toggleFollowManga: (item: Record<string, unknown>) =>
    req<{ followed: boolean }>('/api/manga/follow', { method: 'POST', body: JSON.stringify(item) }),
  recordMangaHistory: (entry: Record<string, unknown>) =>
    req<unknown>('/api/manga/history', { method: 'POST', body: JSON.stringify(entry) }),
  // Editor
  editorProbe: (filePath: string) =>
    req<{ duration: number; width: number; height: number; hasAudio: boolean }>('/api/editor/probe', {
      method: 'POST',
      body: JSON.stringify({ filePath }),
    }),
  editorRun: (payload: Record<string, unknown>) =>
    req<EditorJob>('/api/editor/run', { method: 'POST', body: JSON.stringify(payload) }),
  editorJobs: () => req<{ jobs: EditorJob[] }>('/api/editor/jobs'),
  editorExports: () => req<{ files: DownloadedFile[] }>('/api/editor/exports'),
  editorThumbUrl: (filePath: string) => `${API_BASE}/api/editor/thumb?path=${encodeURIComponent(filePath)}`,
  editorFilmstripUrl: (filePath: string) => `${API_BASE}/api/editor/filmstrip?path=${encodeURIComponent(filePath)}`,
  createAiDubbing: (payload: {
    videoPath?: string;
    sourceMode?: 'audio' | 'sub';
    subtitlePath?: string;
    sourceSrt?: string;
    sourceLang?: string;
    targetLang?: string;
    voice?: string;
    provider?: string;
    voiceProfileId?: string;
    addOriginalSub?: boolean;
    addDubSub?: boolean;
    autoCheSub?: boolean;
    outputDir?: string;
    /** Separate vocals from music/SFX so the dub can sit on the full original background. */
    keepBackground?: boolean;
    /** Detect speakers and give each one its own voice. */
    multiSpeaker?: boolean;
    /** Optional speaker label -> voice id overrides (e.g. { S1: 'vi-VN-NamMinhNeural' }). */
    speakerVoices?: Record<string, string>;
  }) =>
    req<{
      audioPath: string;
      ttsProvider: string;
      sttProvider: string;
      translateProvider: string;
      originalSrtPath: string;
      dubSrtPath: string;
      dubbedSrt: string;
      cues?: Array<{ id: string; index: number; startTc: string; endTc: string; startSec: number; endSec: number; text: string; audioPath?: string; audioName?: string; audioDurSec?: number; speaker?: string }>;
      autoCheSub: boolean;
      cueCount: number;
      /** Instrumental / background stem (present when keepBackground was requested and succeeded). */
      backgroundPath?: string;
      separationProvider?: string;
      /** Dub mixed over the background stem at full level (ready-to-use master). */
      mixedAudioPath?: string;
      speakerProvider?: string;
      warnings?: string[];
      speakers?: Array<{ id: string; voice: string; cueCount: number; gender?: 'male' | 'female' | 'unknown' }>;
    }>('/api/editor/dubbing', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  importLocalMedia: async (file: File) => {
    const res = await fetch(`${API_BASE}/api/editor/import-local`, {
      method: 'POST',
      headers: { 'X-Filename': encodeURIComponent(file.name), 'Content-Type': 'application/octet-stream' },
      body: file,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Lỗi nhập phương tiện.');
    return data as DownloadedFile;
  },
  remixDubSegments: (payload: { cues: Array<Record<string, unknown>>; outputDir?: string }) =>
    req<{ audioPath: string; cueCount: number; spedUpCount: number }>('/api/editor/remix-dub', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  listSfx: () =>
    req<{ sfx: Array<{ name: string; filename: string; category: string; path: string; size: number; ext: string }> }>('/api/sfx'),
  listLibraryAssets: () =>
    req<{
      videos: DownloadedFile[];
      audios: DownloadedFile[];
      images: DownloadedFile[];
      subtitles: DownloadedFile[];
      sfx: Array<{ name: string; filename: string; category: string; path: string; size: number; ext: string }>;
      exportsDir: string;
    }>('/api/library/assets'),
  startGpuCloneInstall: () =>
    req<{ status: string; logs: string[]; error?: string | null }>('/api/voiceover/gpu-install', { method: 'POST' }),
  getGpuCloneInstallStatus: () =>
    req<{ status: string; logs: string[]; error?: string | null }>('/api/voiceover/gpu-install'),
  createReviewPhim: (payload: {
    videoPath?: string;
    sourceMode?: 'audio' | 'sub';
    sourceText?: string;
    characterName?: string;
    storyContext?: string;
    language?: string;
    voice?: string;
    provider?: string;
    voiceProfileId?: string;
    includeQuotes?: boolean;
  }) =>
    req<{ script: string; extractedSource: string; audioPath: string; srtPath: string; srtContent: string; ttsProvider: string }>(
      '/api/editor/review',
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  // Voiceover / TTS / STT / Subtitles
  mediaUrl: (filePath: string) => `${API_BASE}/api/media?path=${encodeURIComponent(filePath)}`,
  generateTts: (payload: { text: string; provider: string; voice?: string; rate?: number; pitch?: number; voiceProfileId?: string }) =>
    req<{ path: string; provider: string }>('/api/voiceover/tts', { method: 'POST', body: JSON.stringify(payload) }),
  listTtsQueue: () => req<{ queue: TtsQueueItem[] }>('/api/voiceover/tts/queue'),
  enqueueTts: (items: Array<Record<string, unknown>>) =>
    req<{ added: TtsQueueItem[] }>('/api/voiceover/tts/queue', { method: 'POST', body: JSON.stringify({ items }) }),
  transcribeMedia: (filePath: string, opts?: { model?: string; language?: string; mode?: string; words?: boolean }) =>
    req<{ srt: string; provider: string; language?: string; words?: Array<{ word: string; start: number; end: number }> }>('/api/voiceover/transcribe', {
      method: 'POST',
      body: JSON.stringify({ filePath, ...(opts || {}) }),
    }),
  listSttQueue: () => req<{ queue: SttQueueItem[] }>('/api/voiceover/stt/queue'),
  enqueueStt: (payload: Record<string, unknown>) =>
    req<SttQueueItem>('/api/voiceover/stt/queue', { method: 'POST', body: JSON.stringify(payload) }),
  saveSrt: (payload: { filename: string; content: string }) =>
    req<{ name: string; path: string }>('/api/voiceover/srt/save', { method: 'POST', body: JSON.stringify(payload) }),
  saveAss: (payload: {
    filename: string;
    cues: Array<{ start: string; end: string; text: string }>;
    fontSize: number;
    fontColor: string;
    outlineColor?: string;
    fontName?: string;
    marginV?: number;
  }) => req<{ name: string; path: string }>('/api/voiceover/ass/save', { method: 'POST', body: JSON.stringify(payload) }),
  translateSrt: (payload: { content: string; targetLang: string; mode?: string; provider?: string; sourceLang?: string }) =>
    req<{ translated: string; provider: string }>('/api/voiceover/srt/translate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  // Comics
  comicsOcr: (payload: {
    imageBase64?: string;
    filePath?: string;
    mimeType?: string;
    targetLang: string;
    engine?: string;
    translateProvider?: string;
  }) =>
    req<{ bubbles: ComicBubble[]; cleanedImageBase64: string | null; provider: string }>('/api/comics/ocr', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  comicsExport: (payload: { imageBase64: string; filename: string; subfolder?: string }) =>
    req<{ name: string; path: string }>('/api/comics/export', { method: 'POST', body: JSON.stringify(payload) }),
  comicsFolder: (dirPath: string) =>
    req<{ dirPath: string; images: Array<{ name: string; path: string }> }>('/api/comics/folder', {
      method: 'POST',
      body: JSON.stringify({ dirPath }),
    }),
  // Automation
  listWorkflows: () => req<{ workflows: Array<{ id: string; name: string; nodes: unknown[]; edges: unknown[]; updatedAt: string }> }>('/api/automation/workflows'),
  saveWorkflow: (payload: { id?: string; name: string; nodes: unknown[]; edges: unknown[] }) =>
    req<{ id: string; name: string }>('/api/automation/workflows', { method: 'POST', body: JSON.stringify(payload) }),
  deleteWorkflow: (id: string) => req<{ ok: boolean }>(`/api/automation/workflows/${id}`, { method: 'DELETE' }),
  validateWorkflow: (nodes: unknown[], edges: unknown[]) =>
    req<{ valid: boolean; errors: string[]; order: string[] }>('/api/automation/validate', {
      method: 'POST',
      body: JSON.stringify({ nodes, edges }),
    }),
  runWorkflow: (payload: { name: string; nodes: unknown[]; edges: unknown[] }) =>
    req<WorkflowRun>('/api/automation/run', { method: 'POST', body: JSON.stringify(payload) }),
  listWorkflowRuns: () => req<{ runs: WorkflowRun[] }>('/api/automation/runs'),
  getWorkflowRun: (id: string) => req<WorkflowRun>(`/api/automation/runs/${id}`),
  controlWorkflowRun: (id: string, action: 'pause' | 'resume' | 'cancel') =>
    req<WorkflowRun>(`/api/automation/runs/${id}/${action}`, { method: 'POST' }),
  assistantChat: (message: string, provider = 'auto') =>
    req<{ reply: string; provider: string }>('/api/automation/chat', {
      method: 'POST',
      body: JSON.stringify({ message, provider }),
    }),
  runPipeline: (payload: { inputPath: string; makeShorts: boolean; extractAudio: boolean }) =>
    req<{ jobs: EditorJob[] }>('/api/automation/pipeline', { method: 'POST', body: JSON.stringify(payload) }),
  // Unified task dashboard (downloads, renders, TTS, STT, manga, workflow runs)
  listTasks: () => req<{ tasks: StudioTask[]; counts: Record<string, number> }>('/api/tasks'),
  controlTask: (kind: StudioTask['kind'], id: string, action: 'cancel' | 'retry' | 'remove' | 'pause' | 'resume') =>
    req<{ ok: boolean }>(`/api/tasks/${kind}/${encodeURIComponent(id)}/${action}`, { method: 'POST' }),
  clearFinishedTasks: () => req<{ ok: boolean; removed: number }>('/api/tasks/clear-finished', { method: 'POST' }),
  // Shared glossary (subtitles, dubbing, comics)
  listGlossary: () => req<{ entries: GlossaryEntry[] }>('/api/glossary'),
  saveGlossaryEntry: (entry: Partial<GlossaryEntry> & { source: string; target: string }) =>
    req<GlossaryEntry>('/api/glossary', { method: 'POST', body: JSON.stringify(entry) }),
  deleteGlossaryEntry: (id: string) => req<{ ok: boolean }>(`/api/glossary/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  importGlossary: (text: string, replace = false) =>
    req<{ imported: number; total: number }>('/api/glossary/import', { method: 'POST', body: JSON.stringify({ text, replace }) }),
};

export interface StudioTask {
  kind: 'download' | 'render' | 'tts' | 'stt' | 'manga' | 'workflow' | 'comics' | 'shorts' | 'publish';
  id: string;
  title: string;
  detail: string;
  status: 'queued' | 'running' | 'done' | 'error' | 'cancelled' | 'paused';
  progress: number;
  error: string | null;
  attempts?: number;
  outputPath: string;
  createdAt: string;
  finishedAt: string | null;
  logs: string[];
}

export interface GlossaryEntry {
  id: string;
  source: string;
  target: string;
  note: string;
  scope: 'all' | 'subtitle' | 'comics';
  caseSensitive: boolean;
  updatedAt: string;
}
