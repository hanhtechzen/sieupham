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
}

export interface MetadataSuggestion {
  titles: string[];
  description: string;
  hashtags: string[];
  tags: string[];
  platform: ShortsPlatform;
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
  thumbnailCandidates: (filePath: string, count: number) =>
    post<{ dir: string; frames: ThumbnailFrame[]; usedSceneTimes: boolean; errors: string[] }>('/api/metadata/thumbnail-candidates', { filePath, count }),
  renderThumbnail: (payload: ThumbnailRenderPayload) => post<ThumbnailResult>('/api/metadata/thumbnail', payload),
};
