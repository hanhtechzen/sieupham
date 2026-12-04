import { req } from '../api';

export type ShortsJobStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled';
export type ShortsPlatform = 'youtube' | 'tiktok' | 'facebook';

export interface ShortsOptions {
  minLen: number;
  maxLen: number;
  maxClips: number;
  sceneThreshold: number;
  silenceDb: number;
  silenceMinSec: number;
  transcribe: boolean;
  sttModel: string;
  sttLanguage: string;
  sttMode: 'auto' | 'local' | 'online';
  useAi: boolean;
  aiProvider: string;
  language: string;
}

export interface ShortsAnalysis {
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
  hasVideo: boolean;
  sceneCount?: number;
  silenceCount?: number;
  hasTranscript?: boolean;
  cueCount?: number;
  hasLoudness?: boolean;
  aiUsed?: boolean;
  aiProvider?: string;
  aiError?: string;
}

export interface ShortsCandidate {
  id: string;
  rank: number;
  start: number;
  end: number;
  duration: number;
  score: number;
  heuristicScore: number;
  aiScore: number | null;
  components: Record<'energy' | 'peaks' | 'hook' | 'scenes' | 'speech' | 'clean', number>;
  cutKinds: string[];
  reasons: string[];
  transcript: string;
  title: string;
  aiReason: string;
}

export interface ShortsExport {
  clipId: string;
  editorJobId: string;
  outputName: string;
  outputPath: string;
  status: string;
  progress: number;
  error?: string | null;
  start: number;
  end: number;
  title: string;
  srtPath: string;
  createdAt: string;
}

export interface ShortsJobSummary {
  id: string;
  title: string;
  filePath: string;
  status: ShortsJobStatus;
  stage: string;
  progress: number;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  outputPath: string;
  options: ShortsOptions;
  analysis: ShortsAnalysis | null;
  candidateCount: number;
  exportCount: number;
  logs: string[];
}

export interface ShortsJobDetail extends ShortsJobSummary {
  srtPath: string;
  candidates: ShortsCandidate[];
  curve: number[];
  sceneTimes: number[];
  exports: ShortsExport[];
}

export interface AnalyzePayload extends Partial<ShortsOptions> {
  filePath: string;
}

export interface ExportPayload {
  jobId: string;
  clips: Array<{ id: string; start?: number; end?: number; title?: string }>;
  aspectFill: 'blur_bg' | 'fill' | 'fit';
  burnSubtitles: boolean;
  overlayTitle: boolean;
  cheSub?: boolean;
  antiReup?: boolean;
  antiReupLevel?: 'light' | 'standard' | 'aggressive';
  antiReupAudio?: boolean;
  antiReupCut?: boolean;
}

export interface FactoryOptions {
  cutMode: 'top_shorts' | 'full_video';
  topCount: number;
  minLen: number;
  maxLen: number;
  resolution: '1080x1920' | '1920x1080';
  aspectFill: 'blur_bg' | 'fill' | 'fit';
  targetLang: string;
  voice?: string;
  metaLang?: string;
  multiSpeaker: boolean;
  keepBackground: boolean;
  burnSubtitles: boolean;
  cheSub: boolean;
  overlayHookTitle: boolean;
  watermarkText?: string;
  filterPreset?: string;
  antiReup: boolean;
  antiReupLevel: 'light' | 'standard' | 'aggressive';
  antiReupAudio: boolean;
  antiReupCut: boolean;
  seriesName?: string;
  episodeNumber?: number;
  trimIntroSec?: number;
  trimOutroSec?: number;
  extraContext?: string;
  autoRenameSeo: boolean;
  autoThumbnail: boolean;
  publishAccountId?: string;
  publishPlatform?: ShortsPlatform;
  publishPrivacy?: 'public' | 'unlisted' | 'private';
  publishAfterMinutes?: number;
  playlistId?: string;
}

export interface DubSyncIssue {
  line: number;
  time: string;
  startSec: number;
  kind: 'missing' | 'voice_switch' | 'overlap' | 'fast';
  detail: string;
}

export interface DubSyncReport {
  totalLines: number;
  timed: boolean;
  missingLines: number;
  overlapLines: number;
  googleFallbackLines: number;
  fastLines: number;
  shortenedLines: number;
  backgroundSeparated: boolean | null;
  needsReview: boolean;
  summary: string;
  issues: DubSyncIssue[];
}

export interface FactoryOutputItem {
  clipIndex: number;
  start: number;
  end: number;
  videoPath: string;
  videoName: string;
  thumbnailPath: string;
  dubProvider: string | null;
  antiReupLevel: string | null;
  audioReport?: DubSyncReport | null;
  needsReview?: boolean;
  kit: MetadataSuggestion;
  publish: { jobId: string; status: string; scheduledFor: string | null } | null;
}

export interface FactoryRun {
  id: string;
  title: string;
  filePath: string;
  status: 'queued' | 'running' | 'done' | 'error' | 'cancelled';
  stage: string;
  stepIndex: number;
  progress: number;
  error: string | null;
  options: FactoryOptions;
  outputs: FactoryOutputItem[];
  logs: string[];
  createdAt: string;
  finishedAt: string | null;
}

export interface MetadataChapter {
  time: string;
  title: string;
}

export interface CommunityPostSuggestion {
  text: string;
  pollQuestion: string;
  pollOptions: string[];
}

export interface PublishGuide {
  audioLanguage: string;
  metadataLanguage: string;
  recommendedPrivacy: string;
  goldenHoursVn: string;
  checklist: string[];
}

export interface MetadataSuggestion {
  primaryKeyword?: string;
  seriesName?: string;
  episodeNumber?: number;
  seriesBadge?: string;
  seoFilename?: string;
  seoThumbFilename?: string;
  titles: string[];
  description: string;
  chapters?: MetadataChapter[];
  chaptersText?: string;
  hashtags: string[];
  tags: string[];
  endScreenScript?: string;
  pinnedComments?: string[];
  communityPost?: CommunityPostSuggestion;
  publishGuide?: PublishGuide;
  platform: ShortsPlatform;
  language?: string;
  aiUsed: boolean;
  aiError?: string;
  provider: string | null;
  model: string | null;
  transcriptUsed: boolean;
  transcriptSource: string;
  notes: string[];
}

export interface ThumbnailFrame {
  path: string;
  time: number;
  label: string;
  fromScene: boolean;
}

export type ThumbnailSize = '1280x720' | '1920x1080' | '1080x1920' | '1080x1080';

export interface ThumbnailRenderPayload {
  framePath: string;
  title: string;
  subtitle?: string;
  style: 'gradient' | 'box' | 'outline';
  size: ThumbnailSize;
  textColor: string;
  strokeColor: string;
  subtitleColor?: string;
  position: 'top' | 'center' | 'bottom';
  font?: string;
  fontScale?: number;
  fit?: 'crop' | 'blur';
}

export interface ThumbnailResult {
  path: string;
  name: string;
  width: number;
  height: number;
  size: number;
  font: string;
}

const post = <T>(path: string, body: unknown) => req<T>(path, { method: 'POST', body: JSON.stringify(body) });

export const shortsApi = {
  analyze: (payload: AnalyzePayload) => post<{ job: ShortsJobDetail }>('/api/shorts/analyze', payload),
  listJobs: () => req<{ jobs: ShortsJobSummary[] }>('/api/shorts/jobs'),
  getJob: (id: string) => req<{ job: ShortsJobDetail }>(`/api/shorts/jobs/${encodeURIComponent(id)}`),
  control: (id: string, action: 'cancel' | 'retry' | 'remove') =>
    post<{ ok: boolean }>(`/api/shorts/jobs/${encodeURIComponent(id)}/${action}`, {}),
  exportClips: (payload: ExportPayload) => post<{ exports: ShortsExport[]; subtitles: boolean }>('/api/shorts/export', payload),
  suggestMetadata: (payload: {
    filePath?: string;
    platform: ShortsPlatform;
    language: string;
    extraContext?: string;
    transcribe?: boolean;
    provider?: string;
  }) => post<MetadataSuggestion>('/api/metadata/suggest', payload),
  renameSeoFile: (filePath: string, newName: string) =>
    post<{ path: string; name: string; unchanged: boolean }>('/api/metadata/rename-seo', { filePath, newName }),
  thumbnailCandidates: (filePath: string, count: number) =>
    post<{ dir: string; frames: ThumbnailFrame[]; usedSceneTimes: boolean; errors: string[] }>('/api/metadata/thumbnail-candidates', { filePath, count }),
  renderThumbnail: (payload: ThumbnailRenderPayload) => post<ThumbnailResult>('/api/metadata/thumbnail', payload),
  startFactory: (payload: { filePath: string } & Partial<FactoryOptions>) => post<{ run: FactoryRun }>('/api/factory/run', payload),
  listFactoryRuns: () => req<{ runs: FactoryRun[] }>('/api/factory/runs'),
  getFactoryRun: (id: string) => req<{ run: FactoryRun }>(`/api/factory/runs/${encodeURIComponent(id)}`),
  controlFactoryRun: (id: string, action: 'cancel' | 'remove') =>
    post<Record<string, unknown>>(`/api/factory/runs/${encodeURIComponent(id)}/${action}`, {}),
};
