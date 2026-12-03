import { req } from '../api';

export interface AudioCapabilities {
  ffmpeg: boolean;
  separation: 'demucs' | 'ffmpeg-center-cancel' | 'none';
  diarization: 'resemblyzer' | 'speechbrain' | 'mfcc-pitch-kmeans' | 'pitch-gender-split' | 'none';
  wordTimestamps: 'faster-whisper' | 'openai-api-or-approximate';
  modules: Record<string, boolean>;
}

export interface SeparationResult {
  /** Empty when no tier could run; `message` then says why. */
  backgroundPath: string;
  vocalsPath?: string;
  provider: string;
  approximate: boolean;
  message?: string;
  notes: string[];
}

export interface DiarizeResult {
  labels: string[];
  speakers: Array<{ id: string; cueCount: number; gender: 'male' | 'female' | 'unknown'; medianPitch: number }>;
  provider: string;
  notes: string[];
}

export type KaraokeStyle = 'karaoke' | 'pop';

export interface KaraokeOptions {
  /** Media file (transcribed with word timestamps) or an .srt file (timings approximated). */
  filePath?: string;
  /** SRT text (timings approximated per word). */
  srt?: string;
  /** Exact word timings, e.g. from transcribeMedia(..., { words: true }). */
  words?: Array<{ word: string; start: number; end: number }>;
  style: KaraokeStyle;
  fontName?: string;
  fontSize?: number;
  primaryColor?: string;
  highlightColor?: string;
  outlineColor?: string;
  maxWordsPerLine?: number;
  marginV?: number;
  aspect?: '16:9' | '9:16';
  uppercase?: boolean;
  karaokeMode?: 'fill' | 'instant';
  model?: string;
  language?: string;
  mode?: string;
  filename?: string;
}

export interface KaraokeResult {
  path: string;
  name: string;
  style: KaraokeStyle;
  /** whisper = real word timestamps; approximate = distributed over each cue; words = caller-supplied. */
  timing: 'whisper' | 'approximate' | 'words';
  note?: string;
  provider?: string;
  lineCount: number;
  wordCount: number;
  eventCount: number;
}

export const audioApi = {
  capabilities: () => req<AudioCapabilities>('/api/audio/capabilities'),
  separate: (filePath: string, opts?: { outputDir?: string; useDemucs?: boolean }) =>
    req<SeparationResult>('/api/audio/separate', { method: 'POST', body: JSON.stringify({ filePath, ...(opts || {}) }) }),
  diarize: (payload: { filePath: string; srt?: string; cues?: Array<{ startSec: number; endSec: number }>; maxSpeakers?: number }) =>
    req<DiarizeResult>('/api/audio/diarize', { method: 'POST', body: JSON.stringify(payload) }),
  karaoke: (payload: KaraokeOptions) =>
    req<KaraokeResult>('/api/subtitles/karaoke', { method: 'POST', body: JSON.stringify(payload) }),
};
