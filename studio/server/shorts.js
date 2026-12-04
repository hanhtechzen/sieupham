// Auto Shorts: analyse a long video (scene cuts, loudness, silences, optional transcript), propose
// short vertical clips scored by a documented heuristic (optionally re-ranked by an LLM) and export
// the chosen clips through the editor's persistent render queue.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadSettings, DATA_DIR, ensureDir } = require('./config');
const { createJobStore, onShutdown, INTERRUPTED_NOTE } = require('./jobstore');
const { probeMedia, startEdit, listEditorJobs, primeSourceInfo } = require('./editor');
const { transcribeMedia } = require('./voiceover');
const { generateText } = require('./ai');

const SHORTS_DIR = path.join(DATA_DIR, 'shorts');
const TRANSCRIPT_DIR = path.join(SHORTS_DIR, 'transcripts');
const CLIP_SUBS_DIR = path.join(SHORTS_DIR, 'subs');

const FFMPEG_MISSING_MSG =
  'Không tìm thấy FFmpeg/FFprobe. Hãy cài FFmpeg hoặc chỉ đúng đường dẫn ffmpeg.exe trong Thiết lập chung rồi thử lại.';

// ---------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const clamp01 = (v) => clamp(Number.isFinite(v) ? v : 0, 0, 1);
const round = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isMissingBinaryError(err) {
  return Boolean(err && (err.code === 'ENOENT' || /\bENOENT\b|not recognized as an internal|is not recognized/i.test(String(err.message || ''))));
}

function friendlyFfmpegError(err) {
  if (isMissingBinaryError(err)) return new Error(FFMPEG_MISSING_MSG);
  return err instanceof Error ? err : new Error(String(err));
}

/** Seconds -> "HH:MM:SS.mmm" (ffmpeg time syntax). */
function secToTc(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const totalMs = Math.round(s * 1000);
  const h = Math.floor(totalMs / 3600000);
  const m = Math.floor((totalMs % 3600000) / 60000);
  const r = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = clamp((sorted.length - 1) * p, 0, sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function fileKey(filePath) {
  const st = fs.statSync(filePath);
  return crypto.createHash('md5').update(`${path.resolve(filePath)}|${st.size}|${Math.round(st.mtimeMs)}`).digest('hex').slice(0, 16);
}

// ---------------------------------------------------------------------------------------------
// SRT helpers (parse / slice / re-time / serialise)
// ---------------------------------------------------------------------------------------------

function tcToSec(tc) {
  const m = String(tc || '').trim().match(/(?:(\d+):)?(\d+):(\d+)(?:[.,](\d+))?/);
  if (!m) return 0;
  const frac = m[4] ? Number(`0.${m[4]}`) : 0;
  return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + frac;
}

/** Parse SRT (or WebVTT-ish) text into [{start, end, text}] in seconds, sorted by start. */
function parseSrt(raw) {
  const blocks = String(raw || '').replace(/^\uFEFF/, '').replace(/\r/g, '').trim().split(/\n\s*\n+/);
  const cues = [];
  for (const b of blocks) {
    const lines = b.split('\n');
    const tIdx = lines.findIndex((l) => l.includes('-->'));
    if (tIdx < 0) continue;
    const [a, z] = lines[tIdx].split('-->');
    const start = tcToSec(a);
    const end = tcToSec(String(z || '').trim().split(/\s+/)[0]);
    const text = lines.slice(tIdx + 1).join('\n').trim();
    if (!text || !(end > start)) continue;
    cues.push({ start, end, text });
  }
  return cues.sort((x, y) => x.start - y.start);
}

function formatSrtTime(sec) {
  return secToTc(sec).replace('.', ',');
}

function buildSrt(cues) {
  return cues.map((c, i) => `${i + 1}\n${formatSrtTime(c.start)} --> ${formatSrtTime(c.end)}\n${c.text}\n`).join('\n');
}

/**
 * Keep cues overlapping [start, end], clip them to the window and shift them so the clip starts at 0.
 * Fragments shorter than minDur (a word cut in half at the boundary) are dropped.
 */
function sliceCues(cues, start, end, { minDur = 0.3 } = {}) {
  const out = [];
  const len = end - start;
  for (const c of cues) {
    if (c.end <= start || c.start >= end) continue;
    const s = Math.max(0, c.start - start);
    const e = Math.min(len, c.end - start);
    if (e - s < minDur) continue;
    out.push({ start: round(s, 3), end: round(e, 3), text: c.text });
  }
  return out;
}

function sliceSrt(raw, start, end, opts) {
  return buildSrt(sliceCues(parseSrt(raw), start, end, opts));
}

function assTime(sec) {
  const cs = Math.round(Math.max(0, sec) * 100);
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
}

/** Vertical (1080x1920) ASS caption file so burnt-in subtitles are sized for Shorts, not 16:9. */
function buildVerticalAss(cues, { fontName = 'Arial', fontSize = 66 } = {}) {
  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    'PlayResX: 1080',
    'PlayResY: 1920',
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${fontName},${fontSize},&H00FFFFFF,&H000000FF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,5,1,2,70,70,380,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ].join('\n');
  const events = cues.map((c) => {
    const text = String(c.text || '').replace(/[{}]/g, '').replace(/\\/g, '/').replace(/\r?\n/g, '\\N');
    return `Dialogue: 0,${assTime(c.start)},${assTime(c.end)},Default,,0,0,0,,${text}`;
  });
  return `\uFEFF${header}\n${events.join('\n')}\n`;
}

// ---------------------------------------------------------------------------------------------
// FFmpeg log parsers (pure; unit-testable with captured log text)
// ---------------------------------------------------------------------------------------------

/** `select='gt(scene,X)',showinfo` lines -> sorted pts_time list (seconds). */
function parseShowinfoSceneTimes(text) {
  const times = [];
  for (const line of String(text || '').split(/\r?\n|\r/)) {
    if (!/showinfo/i.test(line)) continue;
    const m = line.match(/pts_time:\s*(-?[\d.]+(?:e[-+]?\d+)?)/i);
    if (m) {
      const t = Number(m[1]);
      if (Number.isFinite(t) && t >= 0) times.push(t);
    }
  }
  return Array.from(new Set(times.map((t) => round(t, 3)))).sort((a, b) => a - b);
}

/** ebur128 per-frame lines -> [{t, m, s}] (momentary / short-term loudness in LUFS). */
function parseEbur128(text) {
  const out = [];
  const num = (v) => {
    if (v === undefined) return NaN;
    const n = Number(v);
    return /inf/i.test(v) ? -Infinity : n;
  };
  for (const line of String(text || '').split(/\r?\n|\r/)) {
    if (!/ebur128/i.test(line)) continue;
    const m = line.match(/\bt:\s*([\d.]+)\s.*?\bM:\s*(-?(?:inf|[\d.]+))(?:\s+S:\s*(-?(?:inf|[\d.]+)))?/i);
    if (!m) continue;
    const t = Number(m[1]);
    if (!Number.isFinite(t)) continue;
    out.push({ t, m: num(m[2]), s: num(m[3]) });
  }
  return out;
}

/** silencedetect lines -> [{start, end, duration}]; an unterminated silence runs to `duration`. */
function parseSilencedetect(text, duration = 0) {
  const out = [];
  let open = null;
  for (const line of String(text || '').split(/\r?\n|\r/)) {
    const s = line.match(/silence_start:\s*(-?[\d.]+)/);
    if (s) {
      open = Math.max(0, Number(s[1]));
      continue;
    }
    const e = line.match(/silence_end:\s*(-?[\d.]+)/);
    if (e) {
      const end = Number(e[1]);
      const d = line.match(/silence_duration:\s*([\d.]+)/);
      const start = open !== null ? open : Math.max(0, end - Number(d ? d[1] : 0));
      if (end > start) out.push({ start: round(start, 3), end: round(end, 3), duration: round(end - start, 3) });
      open = null;
    }
  }
  if (open !== null && duration > open) out.push({ start: round(open, 3), end: round(duration, 3), duration: round(duration - open, 3) });
  return out;
}

/** `-progress pipe:1` key=value output -> seconds processed (or null). */
function parseProgressSeconds(line) {
  const us = String(line).match(/^out_time_(?:us|ms)=(\d+)/);
  if (us) return Number(us[1]) / 1e6;
  const tc = String(line).match(/^out_time=(\d+):(\d+):([\d.]+)/);
  if (tc) return Number(tc[1]) * 3600 + Number(tc[2]) * 60 + Number(tc[3]);
  return null;
}

/** Streaming collector: feed stderr lines one by one, get parsed results at the end. */
function createAnalysisCollector() {
  const sceneLines = [];
  const loudness = [];
  const silenceLines = [];
  const tail = [];
  return {
    feed(line) {
      if (!line) return;
      if (/showinfo/i.test(line) && /pts_time/.test(line)) sceneLines.push(line);
      else if (/ebur128/i.test(line) && /\bM:/.test(line)) {
        const p = parseEbur128(line);
        if (p.length) loudness.push(p[0]);
      } else if (/silence_(start|end)/.test(line)) silenceLines.push(line);
      else {
        tail.push(line);
        if (tail.length > 30) tail.shift();
      }
    },
    result(duration) {
      return {
        sceneTimes: parseShowinfoSceneTimes(sceneLines.join('\n')),
        loudness,
        silences: parseSilencedetect(silenceLines.join('\n'), duration),
        tail: tail.slice(),
      };
    },
  };
}

/**
 * One decode pass that collects everything: scene cuts (video), loudness + silences (audio).
 * Separate null outputs so the sparse scene-select stream never blocks the audio muxer; the tiny
 * 1 fps branch keeps `-progress` moving on videos without audio.
 */
function buildAnalysisArgs({ inputPath, hasVideo = true, hasAudio = true, sceneThreshold = 0.3, sceneFps = 5, silenceDb = -35, silenceMinSec = 0.35 }) {
  const th = clamp(Number(sceneThreshold) || 0.3, 0.05, 0.9).toFixed(3);
  const fps = clamp(Number(sceneFps) || 5, 1, 30);
  const db = clamp(Number(silenceDb) || -35, -80, -10);
  const dmin = clamp(Number(silenceMinSec) || 0.35, 0.1, 5);
  const graph = [];
  const outs = [];
  if (hasVideo) {
    graph.push(`[0:v:0]fps=${fps},scale=320:-2,split=2[sv0][sv1]`);
    graph.push(`[sv0]select='gt(scene,${th})',showinfo[scn]`);
    graph.push('[sv1]fps=1,scale=16:-2[prg]');
    outs.push('[scn]', '[prg]');
  }
  if (hasAudio) {
    graph.push(`[0:a:0]ebur128,silencedetect=noise=${db}dB:d=${dmin}[aud]`);
    outs.push('[aud]');
  }
  const args = ['-hide_banner', '-nostats', '-progress', 'pipe:1', '-i', inputPath, '-filter_complex', graph.join(';')];
  for (const o of outs) args.push('-map', o, '-f', 'null', '-');
  return args;
}

// ---------------------------------------------------------------------------------------------
// Features, cut points and scoring
// ---------------------------------------------------------------------------------------------

/**
 * Per-second feature arrays:
 *  energy[i]  0..1  loudness of second i normalised against this video's own p10..p95 LUFS range
 *  scene[i]   count of scene cuts in second i
 *  silence[i] 0..1  fraction of second i inside a detected silence
 *  speech[i]  0..1  fraction covered by transcript cues (or 1 - silence when there is no transcript)
 */
function buildFeatures({ duration, sceneTimes = [], loudness = [], silences = [], cues = [], hasAudio = true }) {
  const n = Math.max(1, Math.ceil(duration));
  const acc = new Array(n).fill(0);
  const cnt = new Array(n).fill(0);
  for (const s of loudness) {
    const val = Number.isFinite(s.m) ? Math.max(-70, s.m) : -70;
    // ebur128 reports the time at the end of each 100 ms step.
    const i = clamp(Math.floor(s.t - 0.05), 0, n - 1);
    acc[i] += 10 ** (val / 10);
    cnt[i] += 1;
  }
  const lufs = acc.map((a, i) => (cnt[i] ? 10 * Math.log10(a / cnt[i]) : null));
  const hasLoudness = lufs.some((v) => v !== null);
  let last = -70;
  for (let i = 0; i < n; i++) {
    if (lufs[i] === null) lufs[i] = last;
    else last = lufs[i];
  }
  const sorted = lufs.filter((v) => v > -69.9).sort((a, b) => a - b);
  const p10 = sorted.length ? percentile(sorted, 0.1) : -50;
  const p95 = sorted.length ? percentile(sorted, 0.95) : -15;
  const range = Math.max(6, p95 - p10);
  const energy = lufs.map((v) => (hasLoudness ? clamp01((v - p10) / range) : 0.5));

  const scene = new Array(n).fill(0);
  for (const t of sceneTimes) if (t >= 0 && t < duration) scene[Math.min(n - 1, Math.floor(t))] += 1;

  const coverage = (intervals) => {
    const arr = new Array(n).fill(0);
    for (const iv of intervals) {
      const a = Math.max(0, iv.start);
      const b = Math.min(duration, iv.end);
      for (let i = Math.floor(a); i < Math.ceil(b) && i < n; i++) {
        arr[i] += Math.max(0, Math.min(b, i + 1) - Math.max(a, i));
      }
    }
    return arr.map((v) => clamp01(v));
  };
  const silence = coverage(silences);
  const speech = cues.length ? coverage(cues) : silence.map((v) => (hasAudio ? 1 - v : 0));

  return { n, duration, lufs, energy, scene, silence, speech, hasLoudness, hasTranscript: cues.length > 0, hasAudio, hasVideo: true };
}

/** Candidate cut points with a quality q (1 = cleanest). Points closer than 0.4 s are merged. */
function buildCutPoints({ duration, sceneTimes = [], silences = [], cues = [], gridStep = 5 }) {
  const starts = [];
  const ends = [];
  for (const s of silences) {
    // Start a clip just before speech resumes, end it just after speech stops.
    starts.push({ t: Math.max(s.start, s.end - 0.15), q: 1, kind: 'silence' });
    ends.push({ t: Math.min(s.end, s.start + 0.25), q: 1, kind: 'silence' });
  }
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    const prev = cues[i - 1];
    const next = cues[i + 1];
    const gapBefore = prev ? c.start - prev.end : 9;
    const gapAfter = next ? next.start - c.end : 9;
    const sentenceEnd = /[.!?…。！？]["')\]]*$/.test(c.text.trim());
    starts.push({ t: Math.max(0, c.start - 0.1), q: gapBefore >= 0.3 ? 0.85 : 0.5, kind: 'speech' });
    ends.push({ t: c.end + 0.15, q: sentenceEnd ? 0.9 : gapAfter >= 0.3 ? 0.8 : 0.45, kind: 'speech' });
  }
  for (const t of sceneTimes) {
    starts.push({ t, q: 0.7, kind: 'scene' });
    ends.push({ t: Math.max(0, t - 0.04), q: 0.7, kind: 'scene' });
  }
  starts.push({ t: 0, q: 0.6, kind: 'start' });
  ends.push({ t: duration, q: 0.6, kind: 'end' });
  for (let t = gridStep; t < duration; t += gridStep) {
    starts.push({ t, q: 0.1, kind: 'grid' });
    ends.push({ t, q: 0.1, kind: 'grid' });
  }
  const merge = (pts) => {
    const sorted = pts
      .map((p) => ({ ...p, t: clamp(p.t, 0, duration) }))
      .sort((a, b) => a.t - b.t);
    const out = [];
    for (const p of sorted) {
      const lastP = out[out.length - 1];
      if (lastP && p.t - lastP.t < 0.4) {
        if (p.q > lastP.q) out[out.length - 1] = p;
      } else out.push(p);
    }
    return out;
  };
  return { starts: merge(starts), ends: merge(ends) };
}

/**
 * Heuristic score (0..100) of the window [start, end). Each component is 0..1:
 *   energy  (w .28) mean normalised loudness — overall liveliness
 *   peaks   (w .17) mean of the 3 loudest seconds — climaxes, laughter, cheering, drops
 *   hook    (w .12) mean loudness of the first 3 s — does the clip open strong?
 *   scenes  (w .15) 1 - exp(-cutsPer10s / 1.5) — editing pace
 *   speech  (w .18) share of the window with speech (transcript cues, else non-silence)
 *   clean   (w .10) quality of both cut points (silence > sentence end > scene cut > grid)
 * Components without data (no audio / no video) are dropped and the weights renormalised.
 * Then: minus 0.25 x silence share, times a length factor (up to -8 % away from the preferred length).
 */
const SCORE_WEIGHTS = { energy: 0.28, peaks: 0.17, hook: 0.12, scenes: 0.15, speech: 0.18, clean: 0.1 };

function scoreWindow(f, start, end, qStart, qEnd, { minLen, maxLen, prefLen }) {
  const a = clamp(Math.floor(start), 0, f.n - 1);
  const b = clamp(Math.ceil(end), a + 1, f.n);
  const len = end - start;
  let eSum = 0;
  let sil = 0;
  let sp = 0;
  let cuts = 0;
  const es = [];
  for (let i = a; i < b; i++) {
    eSum += f.energy[i];
    sil += f.silence[i];
    sp += f.speech[i];
    cuts += f.scene[i];
    es.push(f.energy[i]);
  }
  const count = b - a;
  es.sort((x, y) => y - x);
  const top = es.slice(0, 3);
  let hookSum = 0;
  const hookEnd = Math.min(b, a + 3);
  for (let i = a; i < hookEnd; i++) hookSum += f.energy[i];

  const comp = {
    energy: eSum / count,
    peaks: top.reduce((s, v) => s + v, 0) / top.length,
    hook: hookSum / Math.max(1, hookEnd - a),
    scenes: 1 - Math.exp(-((cuts / Math.max(1, len)) * 10) / 1.5),
    speech: sp / count,
    clean: (qStart + qEnd) / 2,
  };
  const active = { ...SCORE_WEIGHTS };
  if (!f.hasLoudness) {
    delete active.energy;
    delete active.peaks;
    delete active.hook;
  }
  if (!f.hasVideo) delete active.scenes;
  if (!f.hasAudio && !f.hasTranscript) delete active.speech;
  const wSum = Object.values(active).reduce((s, w) => s + w, 0) || 1;
  let base = 0;
  for (const [k, w] of Object.entries(active)) base += (w / wSum) * clamp01(comp[k]);
  const silenceShare = sil / count;
  const halfRange = Math.max(1, (maxLen - minLen) / 2);
  const lengthFactor = 1 - 0.08 * Math.min(1, Math.abs(len - prefLen) / halfRange);
  const score = clamp01(base - 0.25 * silenceShare) * lengthFactor * 100;
  return { score: round(score, 1), components: Object.fromEntries(Object.entries(comp).map(([k, v]) => [k, round(clamp01(v), 3)])), silenceShare: round(silenceShare, 3) };
}

function describeComponents(c, silenceShare, f) {
  const r = [];
  if (f.hasLoudness && c.peaks >= 0.8) r.push('Có cao trào âm thanh (tiếng cười, hò reo hoặc nhạc mạnh)');
  if (f.hasLoudness && c.hook >= 0.7) r.push('Mở đầu sôi động, dễ giữ chân người xem');
  if (f.hasLoudness && c.energy >= 0.65) r.push('Năng lượng âm thanh cao suốt đoạn');
  if (c.scenes >= 0.6) r.push('Nhịp dựng nhanh, nhiều chuyển cảnh');
  if (c.speech >= 0.7) r.push(f.hasTranscript ? 'Lời thoại dày, nội dung liền mạch' : 'Ít khoảng lặng');
  if (c.clean >= 0.9) r.push('Điểm cắt gọn tại khoảng lặng / hết câu');
  if (silenceShare >= 0.3) r.push('Lưu ý: có nhiều khoảng lặng');
  if (!r.length) r.push('Đoạn cân bằng giữa âm thanh, hình ảnh và lời thoại');
  return r;
}

function cueTextBetween(cues, start, end, maxChars = 1200) {
  const text = cues
    .filter((c) => c.end > start && c.start < end)
    .map((c) => c.text.replace(/\s*\n\s*/g, ' '))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

/**
 * Generate non-overlapping candidate clips. Every (start cut point, end cut point) pair whose length
 * is within [minLen, maxLen] is scored; the best 3 windows per start are kept, then a greedy
 * non-maximum suppression picks the highest scores that do not overlap already chosen clips.
 */
function generateCandidates(features, { cues = [], sceneTimes = [], silences = [], minLen = 20, maxLen = 60, maxClips = 8 } = {}) {
  const duration = features.duration;
  const lo = clamp(Number(minLen) || 20, 3, 600);
  const hi = clamp(Math.max(Number(maxLen) || 60, lo + 1), lo + 1, 900);
  const prefLen = (lo + hi) / 2;
  const { starts, ends } = buildCutPoints({ duration, sceneTimes, silences, cues, gridStep: hi <= 30 ? 3 : 5 });
  const windows = [];
  let j0 = 0;
  for (const s of starts) {
    while (j0 < ends.length && ends[j0].t < s.t + lo) j0++;
    const local = [];
    for (let j = j0; j < ends.length && ends[j].t <= s.t + hi; j++) {
      const e = ends[j];
      const r = scoreWindow(features, s.t, e.t, s.q, e.q, { minLen: lo, maxLen: hi, prefLen });
      local.push({ start: s.t, end: e.t, startKind: s.kind, endKind: e.kind, ...r });
    }
    local.sort((x, y) => y.score - x.score);
    windows.push(...local.slice(0, 3));
  }
  // Videos shorter than minLen + rounding: fall back to the whole video.
  if (!windows.length && duration >= Math.min(lo, 3)) {
    const r = scoreWindow(features, 0, duration, 0.6, 0.6, { minLen: lo, maxLen: hi, prefLen });
    windows.push({ start: 0, end: duration, startKind: 'start', endKind: 'end', ...r });
  }
  windows.sort((x, y) => y.score - x.score || x.start - y.start);
  const picked = [];
  const limit = clamp(Number(maxClips) || 8, 1, 30);
  for (const w of windows) {
    if (picked.length >= limit) break;
    if (picked.some((p) => w.start < p.end && w.end > p.start)) continue;
    picked.push(w);
  }
  return picked.map((w, i) => ({
    id: `clip_${String(i + 1).padStart(2, '0')}`,
    rank: i + 1,
    start: round(w.start, 2),
    end: round(w.end, 2),
    duration: round(w.end - w.start, 2),
    score: w.score,
    heuristicScore: w.score,
    aiScore: null,
    components: w.components,
    cutKinds: [w.startKind, w.endKind],
    reasons: describeComponents(w.components, w.silenceShare, features),
    transcript: cueTextBetween(cues, w.start, w.end),
    title: '',
    aiReason: '',
  }));
}

function downsample(arr, maxPoints = 300) {
  if (arr.length <= maxPoints) return arr.map((v) => round(v, 3));
  const out = [];
  const step = arr.length / maxPoints;
  for (let i = 0; i < maxPoints; i++) {
    const a = Math.floor(i * step);
    const b = Math.max(a + 1, Math.floor((i + 1) * step));
    let s = 0;
    for (let k = a; k < b; k++) s += arr[k];
    out.push(round(s / (b - a), 3));
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// LLM helpers
// ---------------------------------------------------------------------------------------------

/** Find the first balanced JSON object/array in `text` (ignores brackets inside strings). */
function sliceBalanced(text, from) {
  const stack = [];
  let inStr = false;
  let esc = false;
  for (let i = from; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{' || ch === '[') stack.push(ch === '{' ? '}' : ']');
    else if (ch === '}' || ch === ']') {
      if (stack.pop() !== ch) return null;
      if (!stack.length) return text.slice(from, i + 1);
    }
  }
  return null;
}

function tryParseJson(s) {
  if (!s) return undefined;
  try {
    return JSON.parse(s);
  } catch {
    /* try repairs */
  }
  const repaired = s
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/,\s*([}\]])/g, '$1');
  try {
    return JSON.parse(repaired);
  } catch {
    return undefined;
  }
}

/** Robustly extract a JSON value from an LLM answer (code fences, prose around it, trailing commas). */
function extractJson(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const candidates = [];
  const fence = raw.match(/```(?:json|JSON)?\s*([\s\S]*?)```/);
  if (fence) candidates.push(fence[1].trim());
  candidates.push(raw);
  for (const c of candidates) {
    const direct = tryParseJson(c);
    if (direct !== undefined && typeof direct === 'object') return direct;
    for (let i = 0; i < c.length; i++) {
      if (c[i] !== '{' && c[i] !== '[') continue;
      const chunk = sliceBalanced(c, i);
      const parsed = tryParseJson(chunk);
      if (parsed !== undefined && typeof parsed === 'object') return parsed;
    }
  }
  return null;
}

const LANG_NAMES = { vi: 'tiếng Việt', en: 'English', zh: '中文', ja: '日本語', ko: '한국어', th: 'ภาษาไทย', id: 'Bahasa Indonesia' };

/** Apply an LLM ranking ({clips:[{id,score,title,reason}]}) onto candidates. Returns how many matched. */
function mergeAiRanking(candidates, parsed) {
  const list = Array.isArray(parsed) ? parsed : parsed?.clips || parsed?.candidates || parsed?.results || [];
  if (!Array.isArray(list)) return 0;
  const byId = new Map(candidates.map((c) => [c.id, c]));
  let matched = 0;
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const c = byId.get(String(item.id || '').trim());
    if (!c) continue;
    const s = Number(item.score);
    if (Number.isFinite(s)) {
      c.aiScore = round(clamp(s <= 1 && s > 0 && !Number.isInteger(s) ? s * 100 : s, 0, 100), 1);
      c.score = round(0.45 * c.heuristicScore + 0.55 * c.aiScore, 1);
    }
    if (typeof item.title === 'string' && item.title.trim()) c.title = item.title.trim().replace(/^["'#\s]+|["'\s]+$/g, '').slice(0, 90);
    if (typeof item.reason === 'string') c.aiReason = item.reason.trim().slice(0, 300);
    matched++;
  }
  return matched;
}

async function aiRankCandidates(candidates, { language = 'vi', provider = 'auto', videoName = '' }) {
  const langName = LANG_NAMES[language] || language || 'tiếng Việt';
  const items = candidates.map((c) => ({
    id: c.id,
    start: round(c.start, 1),
    end: round(c.end, 1),
    heuristicScore: c.heuristicScore,
    transcript: c.transcript.slice(0, 700),
  }));
  const system = 'Bạn là biên tập viên video ngắn (TikTok / YouTube Shorts / Reels) giàu kinh nghiệm. Chỉ trả lời bằng JSON hợp lệ, không giải thích thêm.';
  const prompt = [
    `Video gốc: "${videoName}". Dưới đây là các đoạn ứng viên được cắt tự động, kèm lời thoại và điểm heuristic (0-100, dựa trên âm lượng, nhịp chuyển cảnh, mật độ lời thoại).`,
    'Hãy đánh giá tiềm năng viral của từng đoạn khi đăng thành video ngắn: hook mạnh ở 3 giây đầu, nội dung trọn ý, cảm xúc, thông tin bất ngờ, có thể hiểu khi đứng riêng.',
    `Với mỗi đoạn, viết một tiêu đề hook ngắn (tối đa 60 ký tự, bằng ${langName}) để chèn lên video, và một lý do ngắn (bằng ${langName}).`,
    'Trả về đúng định dạng JSON: {"clips":[{"id":"clip_01","score":0-100,"title":"...","reason":"..."}]} — giữ nguyên id, có đủ mọi đoạn.',
    '',
    JSON.stringify(items, null, 1),
  ].join('\n');
  const res = await generateText({ prompt, system, provider });
  const parsed = extractJson(res.text);
  if (!parsed) throw new Error('AI trả về dữ liệu không phải JSON.');
  const matched = mergeAiRanking(candidates, parsed);
  if (!matched) throw new Error('AI không trả về đoạn nào khớp id.');
  return { provider: res.provider, model: res.model, matched };
}

// ---------------------------------------------------------------------------------------------
// Transcript cache (shared with metadata.js)
// ---------------------------------------------------------------------------------------------

async function getOrCreateTranscript(filePath, { model = 'small', language = 'auto', mode = 'auto' } = {}) {
  ensureDir(TRANSCRIPT_DIR);
  const key = fileKey(filePath);
  const safe = (v) => String(v || 'auto').replace(/[^\w-]/g, '');
  const cachePath = path.join(TRANSCRIPT_DIR, `${key}_${safe(model)}_${safe(language)}.srt`);
  if (fs.existsSync(cachePath)) {
    return { srt: fs.readFileSync(cachePath, 'utf8'), srtPath: cachePath, provider: 'cache', cached: true };
  }
  const res = await transcribeMedia({ filePath, model, language, mode });
  if (!res || !String(res.srt || '').trim()) throw new Error('Không nhận được lời thoại nào.');
  fs.writeFileSync(cachePath, res.srt, 'utf8');
  return { srt: res.srt, srtPath: cachePath, provider: res.provider, cached: false };
}

/** Best transcript already on disk for a video: Shorts cache first, then a sibling .srt file. */
function findTranscriptForFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    if (fs.existsSync(TRANSCRIPT_DIR)) {
      const key = fileKey(filePath);
      const hits = fs
        .readdirSync(TRANSCRIPT_DIR)
        .filter((f) => f.startsWith(`${key}_`) && f.endsWith('.srt'))
        .map((f) => path.join(TRANSCRIPT_DIR, f))
        .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
      if (hits.length) return { srtPath: hits[0], srt: fs.readFileSync(hits[0], 'utf8'), source: 'shorts-cache' };
    }
    const dir = path.dirname(filePath);
    const base = path.parse(filePath).name.toLowerCase();
    const sib = fs
      .readdirSync(dir)
      .filter((f) => f.toLowerCase().endsWith('.srt') && f.toLowerCase().startsWith(base))
      .map((f) => path.join(dir, f));
    if (sib.length) return { srtPath: sib[0], srt: fs.readFileSync(sib[0], 'utf8'), source: 'sidecar' };
  } catch {
    /* ignore unreadable folders */
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// FFmpeg runner with progress + cancellation
// ---------------------------------------------------------------------------------------------

function runFfmpegStreaming(args, { onLine, onProgress, onSpawn } = {}) {
  const settings = loadSettings();
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(settings.ffmpegPath || 'ffmpeg', args, { windowsHide: true });
    } catch (e) {
      reject(friendlyFfmpegError(e));
      return;
    }
    if (onSpawn) onSpawn(child);
    const tail = [];
    const lineReader = (cb) => {
      let buf = '';
      return (chunk) => {
        buf += chunk.toString('utf8');
        const parts = buf.split(/\r?\n|\r/);
        buf = parts.pop();
        for (const p of parts) cb(p);
      };
    };
    child.stdout.on('data', lineReader((ln) => {
      const sec = parseProgressSeconds(ln);
      if (sec !== null && onProgress) onProgress(sec);
    }));
    child.stderr.on('data', lineReader((ln) => {
      if (onLine) onLine(ln);
      if (ln.trim()) {
        tail.push(ln);
        if (tail.length > 12) tail.shift();
      }
    }));
    let settled = false;
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(friendlyFfmpegError(err));
    });
    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      if (code === 0) resolve({ code });
      else {
        const e = new Error(`FFmpeg lỗi (mã ${code ?? signal}): ${tail.slice(-3).join(' | ') || 'không rõ nguyên nhân'}`);
        e.killed = Boolean(signal) || code === null;
        reject(e);
      }
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Persistent analysis jobs
// ---------------------------------------------------------------------------------------------

const jobs = new Map();
const store = createJobStore('shorts', {
  serialize: (job) => {
    const { proc: _p, runToken: _t, ...rest } = job;
    return { ...rest, logs: (job.logs || []).slice(-80) };
  },
  maxItems: 100,
});
onShutdown(() => {
  for (const job of jobs.values()) {
    if (job.proc) {
      try { job.proc.kill(); } catch { /* ignore */ }
    }
  }
});

function persist() {
  store.save(() => jobs.values());
}

function pushLog(job, msg) {
  const stamp = new Date().toLocaleTimeString('vi-VN', { hour12: false });
  job.logs.push(`[${stamp}] ${msg}`);
  if (job.logs.length > 120) job.logs = job.logs.slice(-120);
  persist();
}

function setStage(job, progress, stage) {
  job.progress = clamp(Math.round(progress), 0, 99);
  if (stage && stage !== job.stage) {
    job.stage = stage;
    pushLog(job, stage);
  } else persist();
}

class CancelledError extends Error {
  constructor() {
    super('Đã huỷ.');
    this.cancelled = true;
  }
}

function normalizeOptions(o = {}) {
  const minLen = clamp(Number(o.minLen) || 20, 5, 300);
  const maxLen = clamp(Number(o.maxLen) || 60, minLen + 1, 600);
  return {
    minLen,
    maxLen,
    maxClips: clamp(Number(o.maxClips) || 8, 1, 30),
    sceneThreshold: clamp(Number(o.sceneThreshold) || 0.3, 0.05, 0.9),
    silenceDb: clamp(Number(o.silenceDb) || -35, -80, -10),
    silenceMinSec: clamp(Number(o.silenceMinSec) || 0.35, 0.1, 5),
    transcribe: Boolean(o.transcribe),
    sttModel: ['tiny', 'base', 'small', 'medium', 'large-v3'].includes(o.sttModel) ? o.sttModel : 'small',
    sttLanguage: String(o.sttLanguage || 'auto').slice(0, 12),
    sttMode: ['auto', 'local', 'online'].includes(o.sttMode) ? o.sttMode : 'auto',
    useAi: o.useAi !== false,
    aiProvider: String(o.aiProvider || 'auto'),
    language: String(o.language || 'vi').slice(0, 12),
  };
}

async function runAnalysis(job, token) {
  const o = job.options;
  const alive = () => {
    if (job.runToken !== token || job.status !== 'running') throw new CancelledError();
  };
  setStage(job, 1, 'Đọc thông tin video...');
  let info;
  try {
    info = await probeMedia(job.filePath);
  } catch (e) {
    throw isMissingBinaryError(e) ? new Error(FFMPEG_MISSING_MSG) : new Error(`Không đọc được video: ${e.message}`);
  }
  alive();
  const duration = Number(info.duration) || 0;
  const hasVideo = Boolean(info.width && info.height);
  const hasAudio = Boolean(info.hasAudio);
  if (!duration) throw new Error('Không xác định được thời lượng video.');
  if (!hasVideo && !hasAudio) throw new Error('File không có luồng hình ảnh hay âm thanh nào.');
  if (duration < o.minLen) throw new Error(`Video chỉ dài ${Math.round(duration)}s, ngắn hơn độ dài clip tối thiểu (${o.minLen}s).`);
  pushLog(job, `Thời lượng ${secToTc(duration)} • ${hasVideo ? `${info.width}x${info.height}` : 'không có hình'} • ${hasAudio ? 'có âm thanh' : 'không có âm thanh'}.`);
  job.analysis = { duration: round(duration, 2), width: info.width || 0, height: info.height || 0, hasAudio, hasVideo };

  const wantTranscript = o.transcribe && hasAudio;
  const passEnd = wantTranscript ? 60 : 88;
  setStage(job, 2, 'Phân tích chuyển cảnh, âm lượng và khoảng lặng (FFmpeg)...');
  const collector = createAnalysisCollector();
  const args = buildAnalysisArgs({ inputPath: job.filePath, hasVideo, hasAudio, sceneThreshold: o.sceneThreshold, silenceDb: o.silenceDb, silenceMinSec: o.silenceMinSec });
  try {
    await runFfmpegStreaming(args, {
      onSpawn: (child) => { job.proc = child; },
      onLine: (ln) => collector.feed(ln),
      onProgress: (sec) => {
        const p = 2 + clamp(sec / duration, 0, 1) * (passEnd - 2);
        if (p - job.progress >= 1) {
          job.progress = Math.round(p);
          persist();
        }
      },
    });
  } catch (e) {
    alive();
    throw e;
  } finally {
    job.proc = null;
  }
  alive();
  const a = collector.result(duration);
  pushLog(job, `Tìm thấy ${a.sceneTimes.length} điểm chuyển cảnh, ${a.silences.length} khoảng lặng, ${a.loudness.length} mẫu loudness.`);
  if (hasAudio && !a.loudness.length) pushLog(job, 'Cảnh báo: không đọc được dữ liệu loudness (ebur128) — bỏ qua tiêu chí âm lượng.');

  let cues = [];
  if (o.transcribe && !hasAudio) pushLog(job, 'Video không có âm thanh — bỏ qua nhận dạng lời thoại.');
  if (wantTranscript) {
    setStage(job, passEnd + 1, `Nhận dạng lời thoại (Whisper ${o.sttModel})... bước này có thể mất vài phút.`);
    try {
      const t = await getOrCreateTranscript(job.filePath, { model: o.sttModel, language: o.sttLanguage, mode: o.sttMode });
      alive();
      cues = parseSrt(t.srt);
      job.srtPath = t.srtPath;
      job.outputPath = t.srtPath;
      pushLog(job, `Lời thoại: ${cues.length} câu (${t.cached ? 'dùng bản đã lưu' : t.provider}).`);
    } catch (e) {
      if (e instanceof CancelledError) throw e;
      alive();
      pushLog(job, `Không nhận dạng được lời thoại (${e.message}) — tiếp tục chấm điểm không có transcript.`);
    }
  }
  alive();

  setStage(job, 91, 'Chấm điểm và chọn các đoạn hay nhất...');
  const features = buildFeatures({ duration, sceneTimes: a.sceneTimes, loudness: a.loudness, silences: a.silences, cues, hasAudio });
  features.hasVideo = hasVideo;
  const candidates = generateCandidates(features, {
    cues,
    sceneTimes: a.sceneTimes,
    silences: a.silences,
    minLen: o.minLen,
    maxLen: o.maxLen,
    maxClips: o.maxClips,
  });
  if (!candidates.length) throw new Error('Không tìm được đoạn phù hợp — thử giảm độ dài tối thiểu.');
  pushLog(job, `Chọn được ${candidates.length} đoạn ứng viên (điểm cao nhất ${candidates[0].score}).`);

  job.analysis.aiUsed = false;
  if (o.useAi && cues.length) {
    setStage(job, 94, 'AI đang xếp hạng và đặt tiêu đề hook...');
    try {
      const r = await aiRankCandidates(candidates, { language: o.language, provider: o.aiProvider, videoName: path.basename(job.filePath) });
      alive();
      job.analysis.aiUsed = true;
      job.analysis.aiProvider = `${r.provider}${r.model ? ` / ${r.model}` : ''}`;
      pushLog(job, `AI (${job.analysis.aiProvider}) đã chấm ${r.matched}/${candidates.length} đoạn.`);
    } catch (e) {
      if (e instanceof CancelledError) throw e;
      alive();
      job.analysis.aiError = e.message;
      pushLog(job, `AI xếp hạng thất bại (${e.message}) — dùng điểm heuristic.`);
    }
  } else if (o.useAi) {
    pushLog(job, 'Chưa có lời thoại nên bỏ qua AI xếp hạng (chỉ dùng điểm heuristic).');
  }
  candidates.sort((x, y) => y.score - x.score);
  candidates.forEach((c, i) => { c.rank = i + 1; });

  job.candidates = candidates;
  job.sceneTimes = a.sceneTimes.slice(0, 3000);
  job.curve = downsample(features.energy, 300);
  Object.assign(job.analysis, {
    sceneCount: a.sceneTimes.length,
    silenceCount: a.silences.length,
    hasTranscript: cues.length > 0,
    cueCount: cues.length,
    hasLoudness: features.hasLoudness,
  });
}

function pump() {
  const all = Array.from(jobs.values());
  if (all.some((j) => j.status === 'running')) return;
  const next = all.filter((j) => j.status === 'queued').sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
  if (next) startJob(next);
}

async function startJob(job) {
  const token = crypto.randomBytes(6).toString('hex');
  job.runToken = token;
  job.status = 'running';
  job.progress = 0;
  job.error = null;
  job.stage = '';
  job.startedAt = new Date().toISOString();
  job.finishedAt = null;
  persist();
  try {
    if (!fs.existsSync(job.filePath)) throw new Error('File video không còn tồn tại.');
    await runAnalysis(job, token);
    if (job.runToken !== token || job.status !== 'running') return;
    job.status = 'done';
    job.progress = 100;
    job.stage = 'Hoàn tất';
    pushLog(job, 'Hoàn tất phân tích.');
  } catch (e) {
    if (job.runToken !== token || job.status !== 'running' || e instanceof CancelledError) return;
    job.status = 'error';
    job.error = e.message;
    pushLog(job, `Lỗi: ${e.message}`);
  } finally {
    if (job.runToken === token) {
      job.proc = null;
      if (!job.finishedAt) job.finishedAt = new Date().toISOString();
      persist();
    }
    setImmediate(pump);
  }
}

function startShortsAnalysis(payload = {}) {
  const filePath = String(payload.filePath || '').trim();
  if (!filePath || !fs.existsSync(filePath)) throw new Error('Chưa chọn video hoặc file không tồn tại.');
  const job = {
    id: crypto.randomBytes(6).toString('hex'),
    title: path.basename(filePath),
    filePath,
    options: normalizeOptions(payload),
    status: 'queued',
    stage: '',
    progress: 0,
    error: null,
    logs: [],
    createdAt: new Date().toISOString(),
    startedAt: null,
    finishedAt: null,
    outputPath: '',
    srtPath: '',
    analysis: null,
    candidates: [],
    sceneTimes: [],
    curve: [],
    exports: [],
    proc: null,
  };
  jobs.set(job.id, job);
  pushLog(job, 'Đã đưa vào hàng đợi phân tích.');
  pump();
  return getShortsJob(job.id);
}

function liveExports(job) {
  if (!job.exports || !job.exports.length) return [];
  const editor = new Map(listEditorJobs().map((j) => [j.id, j]));
  return job.exports.map((x) => {
    const ej = editor.get(x.editorJobId);
    return ej
      ? { ...x, status: ej.status, progress: Number(ej.progress) || 0, error: ej.error || null, outputPath: ej.outputPath || x.outputPath }
      : { ...x, status: x.status === 'done' ? 'done' : 'removed' };
  });
}

function summary(job) {
  return {
    id: job.id,
    title: job.title,
    filePath: job.filePath,
    status: job.status,
    stage: job.stage || '',
    progress: Number(job.progress) || 0,
    error: job.error || null,
    createdAt: job.createdAt,
    startedAt: job.startedAt || null,
    finishedAt: job.finishedAt || null,
    outputPath: job.outputPath || '',
    options: job.options,
    analysis: job.analysis,
    candidateCount: (job.candidates || []).length,
    exportCount: (job.exports || []).length,
    logs: (job.logs || []).slice(-8),
  };
}

function listShortsJobsDetailed() {
  return Array.from(jobs.values())
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(summary);
}

function getShortsJob(id) {
  const job = jobs.get(id);
  if (!job) return null;
  return {
    ...summary(job),
    logs: (job.logs || []).slice(-60),
    srtPath: job.srtPath || '',
    candidates: job.candidates || [],
    curve: job.curve || [],
    sceneTimes: job.sceneTimes || [],
    exports: liveExports(job),
  };
}

/** Normalised rows for the global task dashboard. */
function listShortsJobs() {
  return Array.from(jobs.values())
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((j) => ({
      id: j.id,
      title: `Auto Shorts — ${j.title}`,
      detail: [j.stage, j.candidates?.length ? `${j.candidates.length} đoạn` : ''].filter(Boolean).join(' • '),
      status: j.status,
      progress: Number(j.progress) || 0,
      error: j.error || null,
      createdAt: j.createdAt,
      finishedAt: j.finishedAt || null,
      outputPath: j.outputPath || '',
      logs: (j.logs || []).slice(-8),
    }));
}

function cancelJob(job) {
  if (job.status !== 'running' && job.status !== 'queued') return false;
  const proc = job.proc;
  job.status = 'cancelled';
  job.runToken = null;
  job.finishedAt = new Date().toISOString();
  job.proc = null;
  if (proc) {
    try { proc.kill(); } catch { /* ignore */ }
  }
  pushLog(job, 'Đã huỷ theo yêu cầu.');
  setImmediate(pump);
  return true;
}

/** cancel | retry | remove. Returns true when the action applied. */
function controlShortsJob(id, action) {
  const job = jobs.get(id);
  if (!job) return false;
  if (action === 'cancel') return cancelJob(job);
  if (action === 'retry') {
    if (job.status === 'running' || job.status === 'queued') return false;
    job.status = 'queued';
    job.error = null;
    job.progress = 0;
    job.finishedAt = null;
    job.candidates = [];
    pushLog(job, '[Thử lại] Đưa lại vào hàng đợi.');
    pump();
    return true;
  }
  if (action === 'remove') {
    cancelJob(job);
    jobs.delete(id);
    persist();
    return true;
  }
  return false;
}

function restoreShortsJobs() {
  for (const rec of store.load()) {
    if (!rec || !rec.id || jobs.has(rec.id)) continue;
    const job = { ...rec, logs: Array.isArray(rec.logs) ? rec.logs : [], proc: null, runToken: null };
    if (job.status === 'running' || job.status === 'queued') {
      if (job.status === 'running') job.logs.push(INTERRUPTED_NOTE);
      job.status = 'queued';
      job.progress = 0;
    }
    jobs.set(job.id, job);
  }
  setImmediate(pump);
}

// ---------------------------------------------------------------------------------------------
// Export selected clips via the editor render queue
// ---------------------------------------------------------------------------------------------

/** Break a hook title into ≤ maxLines lines of ~maxChars so drawtext (no auto-wrap) stays on screen. */
function wrapTitle(text, maxChars = 22, maxLines = 3) {
  const words = String(text || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const lines = [];
  let cur = '';
  for (const w of words) {
    if (!cur) cur = w;
    else if (`${cur} ${w}`.length <= maxChars) cur = `${cur} ${w}`;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = `${kept[maxLines - 1].replace(/[.,;:!?…]*$/, '')}…`;
    return kept.join('\n');
  }
  return lines.join('\n');
}

/**
 * The editor puts overlay text inside a quoted drawtext value with default %-expansion, where a
 * straight quote ends the string and a stray % aborts the filter: swap them for look-alike glyphs.
 */
function sanitizeOverlayText(text) {
  return String(text || '')
    .replace(/'/g, '’')
    .replace(/%/g, '％')
    .replace(/[\\]/g, '/')
    .replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ')
    .trim();
}

/** Build the startEdit options for one clip (exported so the arguments can be inspected in tests). */
function buildClipExportOptions({
  inputPath,
  start,
  end,
  aspectFill = 'blur_bg',
  subtitlePath = '',
  overlayText = '',
  hasAudio = true,
  cheSub = false,
  filterPreset = 'none',
  watermarkOn = false,
  watermarkText = '',
  antiReup = false,
  antiReupLevel = 'standard',
  antiReupAudio = true,
  antiReupCut = false,
}) {
  // startTime / endTime are absolute positions; the editor converts them to `-ss start -t (end-start)`.
  return {
    action: 'studio_export',
    inputPath,
    startTime: secToTc(start),
    endTime: secToTc(end),
    resolution: '1080x1920',
    aspectFill: aspectFill === 'fill' ? 'fill' : aspectFill === 'fit' ? 'fit' : 'blur_bg',
    cheSub: Boolean(cheSub),
    filterPreset: filterPreset || 'none',
    watermarkOn: Boolean(watermarkOn),
    watermarkText: String(watermarkText || ''),
    subtitlePath: subtitlePath || undefined,
    overlayText: overlayText ? wrapTitle(sanitizeOverlayText(overlayText)) : '',
    overlayFontSize: 58,
    overlayY: 8,
    overlayColor: '#ffffff',
    antiReup: Boolean(antiReup),
    antiReupLevel: ['light', 'standard', 'aggressive'].includes(antiReupLevel) ? antiReupLevel : 'standard',
    antiReupAudio: antiReupAudio !== false,
    antiReupCut: Boolean(antiReupCut),
    // Without this the editor maps [0:a], which does not exist on silent videos.
    muteOriginal: hasAudio === false,
  };
}

async function exportShorts(payload = {}) {
  const job = jobs.get(String(payload.jobId || ''));
  if (!job) throw new Error('Không tìm thấy phiên phân tích.');
  if (job.status !== 'done') throw new Error('Phân tích chưa hoàn tất.');
  if (!fs.existsSync(job.filePath)) throw new Error('File video gốc không còn tồn tại.');
  const duration = job.analysis?.duration || 0;
  const requested = Array.isArray(payload.clips) ? payload.clips : (payload.clipIds || []).map((id) => ({ id }));
  if (!requested.length) throw new Error('Chưa chọn đoạn nào để xuất.');

  const burn = payload.burnSubtitles !== false;
  const overlayTitle = Boolean(payload.overlayTitle);
  const aspectFill = payload.aspectFill === 'fill' ? 'fill' : payload.aspectFill === 'fit' ? 'fit' : 'blur_bg';
  let cues = [];
  if (burn && job.srtPath && fs.existsSync(job.srtPath)) cues = parseSrt(fs.readFileSync(job.srtPath, 'utf8'));

  const results = [];
  const byId = new Map((job.candidates || []).map((c) => [c.id, c]));
  for (const r of requested) {
    const cand = byId.get(String(r.id || ''));
    let start = r.start !== undefined ? Number(r.start) : cand?.start;
    let end = r.end !== undefined ? Number(r.end) : cand?.end;
    if (!Number.isFinite(start) || !Number.isFinite(end)) throw new Error(`Đoạn ${r.id || '?'} không hợp lệ.`);
    start = clamp(start, 0, duration || start);
    end = clamp(end, 0, duration || end);
    if (end - start < 1) throw new Error(`Đoạn ${r.id || '?'} quá ngắn (tối thiểu 1 giây).`);
    if (end - start > 600) throw new Error(`Đoạn ${r.id || '?'} dài quá 10 phút.`);
    const clipId = cand?.id || String(r.id || `custom_${results.length + 1}`);
    const title = typeof r.title === 'string' ? r.title.trim() : cand?.title || '';

    let subtitlePath = '';
    let clipSrtPath = '';
    if (cues.length) {
      const sliced = sliceCues(cues, start, end);
      if (sliced.length) {
        ensureDir(CLIP_SUBS_DIR);
        const stem = `${job.id}_${clipId}_${Date.now().toString(36)}`.replace(/[^\w-]/g, '_');
        clipSrtPath = path.join(CLIP_SUBS_DIR, `${stem}.srt`);
        fs.writeFileSync(clipSrtPath, buildSrt(sliced), 'utf8');
        subtitlePath = path.join(CLIP_SUBS_DIR, `${stem}.ass`);
        fs.writeFileSync(subtitlePath, buildVerticalAss(sliced), 'utf8');
      }
    }
    const opts = buildClipExportOptions({
      inputPath: job.filePath,
      start,
      end,
      aspectFill,
      subtitlePath,
      overlayText: overlayTitle ? title : '',
      hasAudio: job.analysis?.hasAudio !== false,
      cheSub: Boolean(payload.cheSub),
      filterPreset: String(payload.filterPreset || 'none'),
      watermarkOn: Boolean(payload.watermarkOn),
      watermarkText: String(payload.watermarkText || ''),
      antiReup: Boolean(payload.antiReup),
      antiReupLevel: String(payload.antiReupLevel || 'standard'),
      antiReupAudio: payload.antiReupAudio !== false,
      antiReupCut: Boolean(payload.antiReupCut),
    });
    await primeSourceInfo(job.filePath);
    const ej = startEdit(opts);
    results.push({
      clipId,
      editorJobId: ej.id,
      outputName: ej.outputName,
      outputPath: ej.outputPath,
      status: ej.status,
      progress: 0,
      start: round(start, 2),
      end: round(end, 2),
      title,
      srtPath: clipSrtPath,
      createdAt: new Date().toISOString(),
    });
    // The editor names outputs with a millisecond stamp; space the calls so names never collide.
    await sleep(4);
  }
  job.exports = [...results, ...(job.exports || [])].slice(0, 100);
  pushLog(job, `Đã gửi ${results.length} clip vào hàng đợi render${burn && !cues.length ? ' (không có lời thoại nên không chèn phụ đề)' : ''}.`);
  return { exports: results, subtitles: cues.length > 0 };
}

/** Scene-change times of the newest finished analysis of this file (used by thumbnail picking). */
function findSceneTimesForFile(filePath) {
  const target = path.resolve(String(filePath || ''));
  const hit = Array.from(jobs.values())
    .filter((j) => j.status === 'done' && path.resolve(j.filePath) === target && Array.isArray(j.sceneTimes))
    .sort((a, b) => String(b.finishedAt).localeCompare(String(a.finishedAt)))[0];
  return hit ? hit.sceneTimes : null;
}

async function waitForShortsJob(id, timeoutMs = 4 * 60 * 60 * 1000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const j = getShortsJob(id);
    if (!j) throw new Error('Phiên phân tích Shorts đã bị xóa.');
    if (j.status === 'done') return j;
    if (j.status === 'error') throw new Error(j.error || 'Phân tích Shorts thất bại.');
    if (j.status === 'cancelled') throw new Error('Phiên phân tích Shorts đã bị hủy.');
    if (Date.now() > deadline) throw new Error('Hết thời gian chờ phân tích Shorts.');
    await sleep(600);
  }
}

restoreShortsJobs();

module.exports = {
  // jobs / dashboard
  startShortsAnalysis,
  waitForShortsJob,
  listShortsJobs,
  listShortsJobsDetailed,
  getShortsJob,
  controlShortsJob,
  exportShorts,
  // shared with metadata.js
  findTranscriptForFile,
  getOrCreateTranscript,
  findSceneTimesForFile,
  extractJson,
  runFfmpegStreaming,
  friendlyFfmpegError,
  isMissingBinaryError,
  FFMPEG_MISSING_MSG,
  secToTc,
  parseSrt,
  // pure helpers (unit tests)
  parseShowinfoSceneTimes,
  parseEbur128,
  parseSilencedetect,
  parseProgressSeconds,
  createAnalysisCollector,
  buildAnalysisArgs,
  buildFeatures,
  buildCutPoints,
  scoreWindow,
  generateCandidates,
  mergeAiRanking,
  sliceCues,
  sliceSrt,
  buildSrt,
  buildVerticalAss,
  buildClipExportOptions,
  wrapTitle,
  sanitizeOverlayText,
  SCORE_WEIGHTS,
};
