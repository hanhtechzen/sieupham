import { req, EditorJob } from '../api';

/** Export-related editor fields a preset carries (mirrors server/presets.js PRESET_FIELDS). */
export const PRESET_FIELDS = [
  'resolution', 'aspectFill', 'cropPreset', 'filterPreset', 'brightness', 'contrast', 'saturation',
  'effectPreset', 'transitionPreset', 'watermarkOn', 'watermarkText', 'wmConfig', 'removeWmOn', 'removeWmBoxes',
  'cheSubOn', 'cheSubY', 'cheSubH', 'overlayFontSize', 'overlayColor', 'overlayY',
  'subFontName', 'subFontSize', 'subLineHeight', 'subColor', 'subOutline', 'subBg', 'subPresetId', 'subMarginV',
  'muteOriginal', 'replaceOrigAudio', 'voiceVolume', 'bgmVolume', 'volume', 'speed',
  'antiReup', 'antiReupLevel', 'antiReupCut', 'antiReupAudio',
] as const;

export type PresetValues = Record<string, unknown>;

/** Picks the export "look" out of the editor document (never media paths, cues or trims). */
export function pickPresetValues(doc: Record<string, unknown>): PresetValues {
  const out: PresetValues = {};
  for (const k of PRESET_FIELDS) {
    if (doc[k] !== undefined && doc[k] !== null) out[k] = doc[k];
  }
  return out;
}

export interface EditorPreset {
  id: string;
  name: string;
  description?: string;
  builtIn: boolean;
  values: PresetValues;
  createdAt: string | null;
  updatedAt: string | null;
}

/** Live render job as returned by /api/editor/jobs (status includes queue states). */
export type RenderJob = Omit<EditorJob, 'status'> & {
  status: 'queued' | 'running' | 'done' | 'error' | 'cancelled';
  batchId?: string | null;
  finishedAt?: string | null;
};

export interface BatchExportResult {
  batchId: string;
  jobs: RenderJob[];
  errors: Array<{ inputPath: string; error: string }>;
}

export const editorExtraApi = {
  listPresets: () => req<{ presets: EditorPreset[] }>('/api/editor/presets'),
  createPreset: (name: string, values: PresetValues, description = '') =>
    req<EditorPreset>('/api/editor/presets', { method: 'POST', body: JSON.stringify({ name, values, description }) }),
  updatePreset: (id: string, patch: { name?: string; values?: PresetValues; description?: string }) =>
    req<EditorPreset>(`/api/editor/presets/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(patch) }),
  deletePreset: (id: string) => req<{ ok: boolean }>(`/api/editor/presets/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  /** Single export: the server maps the editor document to studio_export options (same mapping as batch). */
  exportDoc: (payload: {
    inputPath: string;
    doc: Record<string, unknown>;
    flags?: { voiceLayerOff?: boolean; subLayerHidden?: boolean; durationSec?: number };
    outputSuffix?: string;
  }) => req<RenderJob>('/api/editor/export-doc', { method: 'POST', body: JSON.stringify(payload) }),
  batchExport: (payload: {
    items: Array<{ inputPath: string; outputSuffix?: string }>;
    presetId?: string;
    values?: PresetValues;
    outputSuffix?: string;
  }) => req<BatchExportResult>('/api/editor/batch-export', { method: 'POST', body: JSON.stringify(payload) }),
  renderJobs: () => req<{ jobs: RenderJob[] }>('/api/editor/jobs'),
  controlRender: (id: string, action: 'cancel' | 'retry' | 'remove') =>
    req<{ ok: boolean }>(`/api/tasks/render/${encodeURIComponent(id)}/${action}`, { method: 'POST' }),
};
