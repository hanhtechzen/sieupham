// Speaker detection for multi-speaker dubbing + automatic voice casting.
// Tier 1: resemblyzer / speechbrain embeddings (python worker) when importable.
// Tier 2: numpy MFCC + pitch k-means with silhouette-chosen k (python worker).
// Tier 3: pitch-only male/female split computed here in Node from FFmpeg-decoded PCM.
const { findLanguage } = require('./languages');
const fs = require('fs');
const path = require('path');
const { loadSettings, DATA_DIR, ensureDir } = require('./config');
const { ffmpegAvailable, decodeMonoPcm, FFMPEG_MISSING_MSG } = require('./audio_utils');

const TEMP_DIR = path.join(DATA_DIR, 'temp');
const voiceover = () => require('./voiceover');

const GENDER_SPLIT_HZ = 165;
const MAX_SPEAKERS = 4;

// ---------------------------------------------------------------- tier 3: pitch in Node

/** Median F0 (Hz) of voiced frames, normalised autocorrelation over 70..400 Hz. 0 = no voiced frames. */
function estimateMedianPitch(pcm, sampleRate, startSec, endSec) {
  const s0 = Math.max(0, Math.floor(startSec * sampleRate));
  const s1 = Math.min(pcm.length, Math.floor(endSec * sampleRate));
  const frame = Math.round(sampleRate * 0.05);
  const hop = Math.round(sampleRate * 0.04);
  if (s1 - s0 < frame) return 0;
  const lo = Math.floor(sampleRate / 400);
  const hi = Math.ceil(sampleRate / 70);
  const totalFrames = Math.floor((s1 - s0 - frame) / hop) + 1;
  const step = Math.max(1, Math.floor(totalFrames / 80)); // analyse at most ~80 frames per cue
  const x = new Float64Array(frame);
  const frames = [];
  let maxRms = 0;
  for (let f = 0; f < totalFrames; f += step) {
    const off = s0 + f * hop;
    let mean = 0;
    for (let i = 0; i < frame; i++) mean += pcm[off + i];
    mean /= frame;
    let e = 0;
    for (let i = 0; i < frame; i++) {
      const v = (pcm[off + i] - mean) / 32768;
      e += v * v;
    }
    const rms = Math.sqrt(e / frame);
    if (rms > maxRms) maxRms = rms;
    frames.push({ off, mean, rms, e });
  }
  const gate = Math.max(0.004, maxRms * 0.25);
  const f0s = [];
  for (const fr of frames) {
    if (fr.rms < gate || fr.e <= 0) continue;
    for (let i = 0; i < frame; i++) x[i] = (pcm[fr.off + i] - fr.mean) / 32768;
    const ac = new Float64Array(hi + 1);
    let best = 0;
    for (let lag = lo; lag <= hi && lag < frame; lag++) {
      let r = 0;
      for (let i = 0; i + lag < frame; i++) r += x[i] * x[i + lag];
      // unbiased-ish normalisation so long lags are not penalised by fewer products
      ac[lag] = (r / fr.e) * (frame / (frame - lag));
      if (ac[lag] > best) best = ac[lag];
    }
    if (best < 0.45) continue;
    let lagPick = lo;
    for (let lag = lo; lag <= hi && lag < frame; lag++) {
      if (ac[lag] >= best * 0.9) { lagPick = lag; break; } // shortest strong lag avoids octave-down errors
    }
    f0s.push(sampleRate / lagPick);
  }
  if (f0s.length < 3) return 0;
  f0s.sort((a, b) => a - b);
  return f0s[Math.floor(f0s.length / 2)];
}

/** Pitch-only 1-or-2 speaker split (male vs female). Returns zero-based labels. */
function pitchGenderSplit(pitches) {
  const genders = pitches.map((p) => (p > 0 ? (p < GENDER_SPLIT_HZ ? 'male' : 'female') : null));
  const males = genders.filter((g) => g === 'male').length;
  const females = genders.filter((g) => g === 'female').length;
  const minority = Math.min(males, females);
  const n = pitches.length;
  const twoSpeakers = minority >= 2 || (n < 6 && minority >= 1);
  if (!twoSpeakers) return { labels: pitches.map(() => 0), k: 1 };
  const firstGender = genders.find(Boolean);
  const raw = genders.map((g) => (g ? (g === firstGender ? 0 : 1) : -1));
  return { labels: fillUnlabeled(raw), k: 2 };
}

function fillUnlabeled(labels) {
  const out = labels.slice();
  let last = -1;
  for (let i = 0; i < out.length; i++) {
    if (out[i] >= 0) last = out[i];
    else if (last >= 0) out[i] = last;
  }
  let next = -1;
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i] >= 0) next = out[i];
    else if (next >= 0) out[i] = next;
  }
  return out.map((l) => (l >= 0 ? l : 0));
}

function median(list) {
  const v = list.filter((x) => x > 0).sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)] : 0;
}

function genderFromPitch(hz) {
  if (!hz) return 'unknown';
  return hz < GENDER_SPLIT_HZ ? 'male' : 'female';
}

/**
 * Labels every cue with a speaker id ('S1'..'S4').
 * @param {{mediaPath: string, cues: Array<{startSec:number,endSec:number}>, maxSpeakers?: number}} opts
 * @returns {Promise<{labels: string[], speakers: Array<{id:string,cueCount:number,gender:string,medianPitch:number}>, provider: string, notes: string[]}>}
 */
async function detectSpeakers({ mediaPath, cues, maxSpeakers = MAX_SPEAKERS }) {
  if (!mediaPath || !fs.existsSync(mediaPath)) throw new Error('Cần tệp video/âm thanh gốc để nhận diện người nói.');
  if (!Array.isArray(cues) || cues.length === 0) throw new Error('Chưa có câu thoại nào để nhận diện người nói.');
  const notes = [];
  const settings = loadSettings();
  const hasFfmpeg = await ffmpegAvailable();
  if (!hasFfmpeg && !/\.wav$/i.test(mediaPath)) throw new Error(FFMPEG_MISSING_MSG);
  const k = Math.max(1, Math.min(MAX_SPEAKERS, Number(maxSpeakers) || MAX_SPEAKERS));

  let labels = null;
  let pitches = null;
  let provider = '';

  // Tier 1 + 2 (python, needs numpy)
  const { probeLocalAiCapabilities, runPythonWorker } = voiceover();
  let caps = await probeLocalAiCapabilities();
  if (!caps.numpy) caps = await probeLocalAiCapabilities(true);
  if (caps.numpy) {
    ensureDir(TEMP_DIR);
    const payloadFile = path.join(TEMP_DIR, `diarize_${Date.now()}.json`);
    fs.writeFileSync(
      payloadFile,
      JSON.stringify({
        media: mediaPath,
        max_speakers: k,
        cues: cues.map((c) => ({ start: Number(c.startSec) || 0, end: Number(c.endSec) || 0 })),
      }),
      'utf8'
    );
    try {
      const res = await runPythonWorker('diarize', ['--input', payloadFile, '--ffmpeg', settings.ffmpegPath || 'ffmpeg', '--model-dir', settings.sttModelsDir || ''], 20 * 60 * 1000);
      if (Array.isArray(res.labels) && res.labels.length === cues.length && res.provider !== 'none') {
        labels = res.labels.map((l) => Number(l) || 0);
        pitches = Array.isArray(res.pitches) ? res.pitches.map((p) => Number(p) || 0) : null;
        provider = res.provider;
        for (const n of res.notes || []) notes.push(`Bỏ qua ${n}`);
      } else {
        notes.push('Python không phân tích được đoạn thoại nào, chuyển sang tách theo cao độ giọng.');
      }
    } catch (e) {
      notes.push(`Phân cụm giọng bằng Python lỗi (${String(e.message || e).slice(0, 160)}), chuyển sang tách theo cao độ giọng.`);
    } finally {
      try { fs.unlinkSync(payloadFile); } catch { /* ignore */ }
    }
  } else {
    notes.push('Chưa có numpy trong Python — chỉ tách được giọng nam / nữ theo cao độ (tối đa 2 người nói).');
  }

  // Tier 3 (Node, pitch only)
  if (!labels) {
    if (!hasFfmpeg) throw new Error(FFMPEG_MISSING_MSG);
    const sr = 8000;
    const pcm = await decodeMonoPcm(mediaPath, sr);
    pitches = cues.map((c) => estimateMedianPitch(pcm, sr, Number(c.startSec) || 0, Number(c.endSec) || 0));
    labels = k >= 2 ? pitchGenderSplit(pitches).labels : cues.map(() => 0);
    provider = 'pitch-gender-split';
  }
  if (!pitches || pitches.length !== cues.length) pitches = cues.map(() => 0);

  const ids = labels.map((l) => `S${l + 1}`);
  const speakers = [];
  for (const id of [...new Set(ids)].sort()) {
    const idx = ids.map((s, i) => (s === id ? i : -1)).filter((i) => i >= 0);
    const mp = median(idx.map((i) => pitches[i]));
    speakers.push({ id, cueCount: idx.length, gender: genderFromPitch(mp), medianPitch: Math.round(mp) });
  }
  return { labels: ids, speakers, provider, notes };
}

// ---------------------------------------------------------------- voice casting

const EDGE_GENDER = {
  'vi-VN-HoaiMyNeural': 'female',
  'vi-VN-NamMinhNeural': 'male',
  'en-US-JennyNeural': 'female',
  'en-US-GuyNeural': 'male',
  'en-US-AriaNeural': 'female',
  'zh-CN-XiaoxiaoNeural': 'female',
  'zh-CN-YunxiNeural': 'male',
  'ja-JP-NanamiNeural': 'female',
  'ko-KR-SunHiNeural': 'female',
  'ja-JP-KeitaNeural': 'male',
  'ko-KR-InJoonNeural': 'male',
  'es-MX-DaliaNeural': 'female',
  'es-MX-JorgeNeural': 'male',
  'es-ES-ElviraNeural': 'female',
  'es-ES-AlvaroNeural': 'male',
  'pt-BR-FranciscaNeural': 'female',
  'pt-BR-AntonioNeural': 'male',
};

function langKeyFromTarget(targetLang) {
  // Same keys as the voice catalog's `lang` field ('vi', 'en', 'es', 'es-MX', 'pt-BR', 'zh', 'ja', 'ko').
  return findLanguage(targetLang).key;
}

/** Which provider a voice id belongs to, so per-speaker overrides can mix catalogs. */
function providerForVoice(voice, fallback = 'edge') {
  const v = String(voice || '');
  if (v.startsWith('voice_')) return 'clone';
  if (v.startsWith('capcut-')) return 'capcut';
  if (/Neural$/.test(v)) return 'edge';
  if (v.startsWith('openai-')) return 'openai';
  if (v === 'elevenlabs') return 'elevenlabs';
  if (v === 'vieneu' || v === 'sapi') return 'local';
  return fallback;
}

function voiceGender(voice, catalog) {
  const v = String(voice || '');
  if (EDGE_GENDER[v]) return EDGE_GENDER[v];
  const preset = (catalog.capcut || []).find((p) => p.id === v);
  if (preset) return EDGE_GENDER[preset.baseVoice] || 'unknown';
  if (v === 'openai-onyx') return 'male';
  if (v === 'openai-nova') return 'female';
  return 'unknown';
}

/**
 * Builds a distinct voice per speaker. Neural voices are scarce for some languages (Vietnamese has
 * one male + one female Edge voice), so extra speakers of the same gender get a pitch/rate variant.
 */
function assignSpeakerVoices(speakers, { targetLang, mainVoice, mainProvider, voiceProfileId, overrides, catalog }) {
  const lang = langKeyFromTarget(targetLang);
  const edge = catalog.edge || [];
  const pool = (g) => {
    const same = edge.filter((v) => v.lang === lang && EDGE_GENDER[v.id] === g).map((v) => v.id);
    if (same.length) return same;
    return edge.filter((v) => v.lang === lang).map((v) => v.id);
  };
  const variants = [
    { pitch: '+0Hz', rate: '+0%' },
    { pitch: '-12Hz', rate: '-4%' },
    { pitch: '+12Hz', rate: '+6%' },
    { pitch: '-20Hz', rate: '+2%' },
  ];
  const used = {};
  const ordered = [...speakers].sort((a, b) => b.cueCount - a.cueCount);
  const out = {};

  // The user's chosen voice goes to the busiest speaker of a matching gender (or the busiest overall).
  const mainId = voiceProfileId || mainVoice;
  if (mainId) {
    const mg = voiceProfileId ? 'unknown' : voiceGender(mainVoice, catalog);
    const target = ordered.find((s) => mg === 'unknown' || s.gender === mg || s.gender === 'unknown') || ordered[0];
    if (target) {
      out[target.id] = {
        voice: mainId,
        provider: voiceProfileId ? 'clone' : providerForVoice(mainVoice, mainProvider || 'capcut'),
        voiceProfileId: voiceProfileId || '',
        pitch: '',
        rate: '',
        auto: false,
      };
      const base = (catalog.capcut || []).find((p) => p.id === mainVoice)?.baseVoice || mainVoice;
      used[base] = 1;
    }
  }

  for (const s of ordered) {
    if (out[s.id]) continue;
    const g = s.gender === 'unknown' ? 'male' : s.gender;
    const candidates = pool(g);
    const voice = candidates.slice().sort((a, b) => (used[a] || 0) - (used[b] || 0))[0] || 'vi-VN-HoaiMyNeural';
    const n = used[voice] || 0;
    used[voice] = n + 1;
    const variant = variants[n % variants.length];
    out[s.id] = { voice, provider: 'edge', voiceProfileId: '', pitch: variant.pitch, rate: variant.rate, auto: true };
  }

  for (const [sid, v] of Object.entries(overrides || {})) {
    if (!out[sid] || !v) continue;
    const isClone = String(v).startsWith('voice_');
    out[sid] = {
      voice: v,
      provider: providerForVoice(v, mainProvider || 'edge'),
      voiceProfileId: isClone ? v : '',
      pitch: '',
      rate: '',
      auto: false,
    };
  }
  return out;
}

module.exports = {
  detectSpeakers,
  assignSpeakerVoices,
  estimateMedianPitch,
  pitchGenderSplit,
  providerForVoice,
  langKeyFromTarget,
  GENDER_SPLIT_HZ,
};
