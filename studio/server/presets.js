/**
 * Editor export presets ("Mẫu xuất"): named snapshots of the export-related editor fields.
 * User presets live in <DATA_DIR>/editor-presets.json; built-ins are read-only and defined here.
 * Media paths, cues, clips and trims are never part of a preset.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA_DIR, ensureDir } = require('./config');

const PRESETS_FILE = path.join(DATA_DIR, 'editor-presets.json');

/** Export-related EditorView doc fields a preset may carry, with their JS type. */
const PRESET_FIELDS = {
  resolution: 'string',
  aspectFill: 'string',
  cropPreset: 'string',
  filterPreset: 'string',
  brightness: 'number',
  contrast: 'number',
  saturation: 'number',
  effectPreset: 'string',
  transitionPreset: 'string',
  watermarkOn: 'boolean',
  watermarkText: 'string',
  wmConfig: 'object',
  removeWmOn: 'boolean',
  removeWmBoxes: 'array',
  cheSubOn: 'boolean',
  cheSubY: 'number',
  cheSubH: 'number',
  overlayFontSize: 'number',
  overlayColor: 'string',
  overlayY: 'number',
  subFontName: 'string',
  subFontSize: 'number',
  subLineHeight: 'number',
  subColor: 'string',
  subOutline: 'string',
  subBg: 'string',
  subPresetId: 'string',
  subMarginV: 'number',
  muteOriginal: 'boolean',
  replaceOrigAudio: 'boolean',
  voiceVolume: 'number',
  bgmVolume: 'number',
  volume: 'number',
  speed: 'number',
  antiReup: 'boolean',
  antiReupLevel: 'string',
  antiReupCut: 'boolean',
  antiReupAudio: 'boolean',
};

const ENUMS = {
  aspectFill: ['fit', 'fill', 'blur_bg'],
  antiReupLevel: ['light', 'standard', 'aggressive'],
  resolution: null, // validated by pattern below
};

/** Keep only known preset fields with the right type (drops media paths, cues, junk). */
function pickPresetValues(values) {
  const out = {};
  if (!values || typeof values !== 'object') return out;
  for (const [k, type] of Object.entries(PRESET_FIELDS)) {
    const v = values[k];
    if (v === undefined || v === null) continue;
    if (type === 'array') {
      if (Array.isArray(v)) out[k] = JSON.parse(JSON.stringify(v.slice(0, 20)));
    } else if (type === 'object') {
      if (typeof v === 'object' && !Array.isArray(v)) out[k] = JSON.parse(JSON.stringify(v));
    } else if (type === 'number') {
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    } else if (typeof v === type) {
      out[k] = type === 'string' ? v.slice(0, 300) : v;
    }
  }
  if (out.aspectFill && !ENUMS.aspectFill.includes(out.aspectFill)) delete out.aspectFill;
  if (out.antiReupLevel && !ENUMS.antiReupLevel.includes(out.antiReupLevel)) delete out.antiReupLevel;
  if (out.resolution && !/^\d{3,4}x\d{3,4}$/.test(out.resolution)) delete out.resolution;
  return out;
}

const BUILT_IN_PRESETS = [
  {
    id: 'builtin_tiktok_blur',
    name: 'TikTok 9:16 nền mờ',
    description: '1080×1920, video gốc đặt giữa trên nền mờ, màu rực rỡ, phụ đề vàng to.',
    values: {
      resolution: '1080x1920', aspectFill: 'blur_bg', cropPreset: 'none', filterPreset: 'vivid',
      brightness: 0, contrast: 1, saturation: 1, effectPreset: 'none', transitionPreset: 'fade_in_out',
      subFontName: 'Arial', subFontSize: 36, subLineHeight: 1.25, subColor: '#fde047', subOutline: '#1c1917',
      subBg: 'transparent', subPresetId: 'gold_glow', subMarginV: 120, overlayFontSize: 52, overlayColor: '#ffffff', overlayY: 10,
      speed: 1, volume: 1,
    },
  },
  {
    id: 'builtin_youtube_1080',
    name: 'YouTube 1080p',
    description: '1920×1080 giữ nguyên khung, màu điện ảnh nhẹ, phụ đề trắng viền đen.',
    values: {
      resolution: '1920x1080', aspectFill: 'fit', cropPreset: 'none', filterPreset: 'cinema',
      brightness: 0, contrast: 1, saturation: 1, effectPreset: 'none', transitionPreset: 'none',
      subFontName: 'Arial', subFontSize: 30, subLineHeight: 1.25, subColor: '#ffffff', subOutline: '#000000',
      subBg: 'transparent', subPresetId: 'clean_white', subMarginV: 44, overlayFontSize: 40, overlayColor: '#ffffff', overlayY: 14,
      speed: 1, volume: 1,
    },
  },
  {
    id: 'builtin_reels_square',
    name: 'Reels vuông 1:1',
    description: '1080×1080 nền mờ, tăng tương phản nhẹ, phụ đề có hộp nền.',
    values: {
      resolution: '1080x1080', aspectFill: 'blur_bg', cropPreset: 'none', filterPreset: 'none',
      brightness: 0.02, contrast: 1.08, saturation: 1.1, effectPreset: 'none', transitionPreset: 'fade_in_out',
      subFontName: 'Arial', subFontSize: 32, subLineHeight: 1.25, subColor: '#f8fafc', subOutline: '#000000',
      subBg: 'rgba(15,23,42,0.78)', subPresetId: 'cinema_box', subMarginV: 80, overlayFontSize: 44, overlayColor: '#ffffff', overlayY: 12,
      speed: 1, volume: 1,
    },
  },
  {
    id: 'builtin_review_chesub',
    name: 'Review phim che sub',
    description: '1920×1080 lấp đầy, che sub gốc phía dưới, lật ngang chống trùng lặp, giọng lồng nổi trên nhạc nền.',
    values: {
      resolution: '1920x1080', aspectFill: 'fill', cropPreset: 'none', filterPreset: 'cinema',
      brightness: 0, contrast: 1.05, saturation: 1.05, effectPreset: 'mirror_h', transitionPreset: 'none',
      cheSubOn: true, cheSubY: 80, cheSubH: 14,
      subFontName: 'Arial', subFontSize: 30, subLineHeight: 1.25, subColor: '#ffe500', subOutline: '#000000',
      subBg: 'rgba(0,0,0,0.68)', subPresetId: 'yellow_box', subMarginV: 44, overlayFontSize: 40, overlayColor: '#ffffff', overlayY: 14,
      muteOriginal: false, replaceOrigAudio: false, voiceVolume: 1.25, bgmVolume: 0.22, speed: 1, volume: 1,
    },
  },
  {
    id: 'builtin_antireup_pro',
    name: 'Anti-Reup Pro • Chống trùng lặp sâu',
    description: '9:16 nền mờ, zoom quỹ đạo động, lật gương, xoay & lệch tốc độ ngẫu nhiên mỗi bản xuất, xóa sạch metadata + đổi vân tay âm.',
    values: {
      resolution: '1080x1920', aspectFill: 'blur_bg', cropPreset: 'none', filterPreset: 'cinema',
      brightness: 0, contrast: 1.06, saturation: 1.08, effectPreset: 'none', transitionPreset: 'fade_in_out',
      cheSubOn: true, cheSubY: 80, cheSubH: 14,
      subFontName: 'Arial', subFontSize: 34, subLineHeight: 1.25, subColor: '#fde047', subOutline: '#000000',
      subBg: 'transparent', subPresetId: 'gold_glow', subMarginV: 110, overlayFontSize: 48, overlayColor: '#ffffff', overlayY: 10,
      muteOriginal: false, replaceOrigAudio: false, voiceVolume: 1.3, bgmVolume: 0.22, speed: 1, volume: 1,
      antiReup: true, antiReupLevel: 'standard', antiReupCut: false, antiReupAudio: true,
    },
  },
].map((p) => ({ ...p, builtIn: true, createdAt: null, updatedAt: null }));

function readUserPresets() {
  try {
    const raw = JSON.parse(fs.readFileSync(PRESETS_FILE, 'utf8'));
    return Array.isArray(raw?.presets) ? raw.presets.filter((p) => p && p.id && p.name) : [];
  } catch {
    return [];
  }
}

function writeUserPresets(presets) {
  ensureDir(DATA_DIR);
  const tmp = `${PRESETS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, presets }, null, 2), 'utf8');
  fs.renameSync(tmp, PRESETS_FILE);
}

function listPresets() {
  const user = readUserPresets().map((p) => ({ ...p, builtIn: false }));
  return [...BUILT_IN_PRESETS, ...user];
}

function getPreset(id) {
  return listPresets().find((p) => p.id === id) || null;
}

function cleanName(name) {
  const n = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!n) throw new Error('Tên mẫu xuất không được để trống.');
  return n;
}

function assertUniqueName(name, exceptId) {
  const clash = listPresets().find((p) => p.id !== exceptId && p.name.toLowerCase() === name.toLowerCase());
  if (clash) throw new Error(`Đã có mẫu xuất tên "${clash.name}".`);
}

function createPreset({ name, values, description = '' } = {}) {
  const n = cleanName(name);
  assertUniqueName(n);
  const picked = pickPresetValues(values);
  if (Object.keys(picked).length === 0) throw new Error('Mẫu xuất không có thông số nào hợp lệ.');
  const now = new Date().toISOString();
  const preset = {
    id: `preset_${crypto.randomBytes(5).toString('hex')}`,
    name: n,
    description: String(description || '').slice(0, 200),
    values: picked,
    createdAt: now,
    updatedAt: now,
  };
  const user = readUserPresets();
  user.push(preset);
  writeUserPresets(user);
  return { ...preset, builtIn: false };
}

function updatePreset(id, patch = {}) {
  if (BUILT_IN_PRESETS.some((p) => p.id === id)) throw new Error('Mẫu có sẵn chỉ đọc — hãy "Lưu thành mẫu mới" để tùy chỉnh.');
  const user = readUserPresets();
  const idx = user.findIndex((p) => p.id === id);
  if (idx < 0) return null;
  const next = { ...user[idx] };
  if (patch.name !== undefined) {
    next.name = cleanName(patch.name);
    assertUniqueName(next.name, id);
  }
  if (patch.description !== undefined) next.description = String(patch.description || '').slice(0, 200);
  if (patch.values !== undefined) {
    const picked = pickPresetValues(patch.values);
    if (Object.keys(picked).length === 0) throw new Error('Mẫu xuất không có thông số nào hợp lệ.');
    next.values = picked;
  }
  next.updatedAt = new Date().toISOString();
  user[idx] = next;
  writeUserPresets(user);
  return { ...next, builtIn: false };
}

function deletePreset(id) {
  if (BUILT_IN_PRESETS.some((p) => p.id === id)) throw new Error('Không thể xoá mẫu có sẵn.');
  const user = readUserPresets();
  const rest = user.filter((p) => p.id !== id);
  if (rest.length === user.length) return false;
  writeUserPresets(rest);
  return true;
}

module.exports = {
  PRESETS_FILE,
  PRESET_FIELDS,
  BUILT_IN_PRESETS,
  pickPresetValues,
  listPresets,
  getPreset,
  createPreset,
  updatePreset,
  deletePreset,
};
