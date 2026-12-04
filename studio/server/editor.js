const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadSettings, DATA_DIR, ensureDir } = require('./config');
const { createJobStore, onShutdown, INTERRUPTED_NOTE } = require('./jobstore');

const editorJobs = new Map();
const editorStore = createJobStore('editor', {
  serialize: (job) => {
    const { process: _p, ...rest } = job;
    return { ...rest, logs: (job.logs || []).slice(-60) };
  },
});
onShutdown(() => {
  for (const job of editorJobs.values()) {
    if (job.status === 'running' && job.process) {
      try { job.process.kill(); } catch { /* ignore */ }
    }
  }
});
const PROJECTS_STATE_DIR = path.join(DATA_DIR, 'projects_state');
const CACHE_THUMBS_DIR = path.join(DATA_DIR, 'cache', 'editor-thumbs');

function getVideoThumbnail(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return Promise.reject(new Error('File không tồn tại.'));
  ensureDir(CACHE_THUMBS_DIR);
  const hash = crypto.createHash('md5').update(filePath + fs.statSync(filePath).mtimeMs).digest('hex');
  const outPath = path.join(CACHE_THUMBS_DIR, `thumb_${hash}.jpg`);
  if (fs.existsSync(outPath)) return Promise.resolve(outPath);
  const settings = loadSettings();
  return new Promise((resolve, reject) => {
    execFile(
      settings.ffmpegPath,
      ['-y', '-ss', '00:00:01', '-i', filePath, '-vframes', '1', '-vf', 'scale=320:-1', '-q:v', '4', outPath],
      { timeout: 20000, windowsHide: true },
      (err) => {
        if (!err && fs.existsSync(outPath)) return resolve(outPath);
        // Retry at 0s for very short videos
        execFile(
          settings.ffmpegPath,
          ['-y', '-i', filePath, '-vframes', '1', '-vf', 'scale=320:-1', '-q:v', '4', outPath],
          { timeout: 20000, windowsHide: true },
          (err2) => {
            if (err2 || !fs.existsSync(outPath)) return reject(new Error('Không tạo được thumbnail.'));
            resolve(outPath);
          }
        );
      }
    );
  });
}

function getVideoFilmstrip(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return Promise.reject(new Error('File không tồn tại.'));
  ensureDir(CACHE_THUMBS_DIR);
  const hash = crypto.createHash('md5').update(filePath + fs.statSync(filePath).mtimeMs).digest('hex');
  const outPath = path.join(CACHE_THUMBS_DIR, `strip_${hash}.jpg`);
  if (fs.existsSync(outPath)) return Promise.resolve(outPath);
  const settings = loadSettings();
  return new Promise((resolve, reject) => {
    execFile(
      settings.ffmpegPath,
      ['-y', '-i', filePath, '-vf', 'fps=1/5,scale=120:68:force_original_aspect_ratio=increase,crop=120:68,tile=12x1', '-frames:v', '1', '-q:v', '5', outPath],
      { timeout: 30000, windowsHide: true },
      (err) => {
        if (!err && fs.existsSync(outPath)) return resolve(outPath);
        // Fallback for short videos: extract 8 frames using fps=2
        execFile(
          settings.ffmpegPath,
          ['-y', '-i', filePath, '-vf', 'fps=2,scale=120:68:force_original_aspect_ratio=increase,crop=120:68,tile=8x1', '-frames:v', '1', '-q:v', '5', outPath],
          { timeout: 30000, windowsHide: true },
          (err2) => {
            if (err2 || !fs.existsSync(outPath)) return getVideoThumbnail(filePath).then(resolve).catch(reject);
            resolve(outPath);
          }
        );
      }
    );
  });
}

function getExportsDir() {
  const settings = loadSettings();
  const dir = path.join(settings.downloadDir, 'exports');
  ensureDir(dir);
  return dir;
}

function getFfprobePath(ffmpegPath) {
  if (ffmpegPath && ffmpegPath.toLowerCase().endsWith('ffmpeg.exe')) {
    const candidate = ffmpegPath.replace(/ffmpeg\.exe$/i, 'ffprobe.exe');
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'ffprobe';
}

function probeMedia(filePath) {
  const settings = loadSettings();
  const ffprobe = getFfprobePath(settings.ffmpegPath);
  return new Promise((resolve, reject) => {
    execFile(
      ffprobe,
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { timeout: 15000, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(stderr?.trim() || err.message));
        try {
          const data = JSON.parse(stdout);
          const video = (data.streams || []).find((s) => s.codec_type === 'video');
          const audio = (data.streams || []).find((s) => s.codec_type === 'audio');
          resolve({
            duration: Number(data.format?.duration || 0),
            size: Number(data.format?.size || 0),
            width: video?.width || 0,
            height: video?.height || 0,
            videoCodec: video?.codec_name || null,
            audioCodec: audio?.codec_name || null,
            hasAudio: Boolean(audio),
          });
        } catch (e) {
          reject(new Error(`Không đọc được metadata media: ${e.message}`));
        }
      }
    );
  });
}

let nvencChecked = null;
function isNvencAvailable() {
  if (nvencChecked !== null) return nvencChecked;
  try {
    const settings = loadSettings();
    const { spawnSync } = require('child_process');
    const r = spawnSync(
      settings.ffmpegPath,
      ['-hide_banner', '-f', 'lavfi', '-i', 'testsrc=duration=0.2:size=640x360:rate=30', '-c:v', 'h264_nvenc', '-preset', 'p4', '-f', 'null', '-'],
      { timeout: 6000, windowsHide: true }
    );
    nvencChecked = r.status === 0;
  } catch {
    nvencChecked = false;
  }
  return nvencChecked;
}

function parseFfmpegTimeSec(str) {
  const m = String(str || '').match(/(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (!m) return 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

const MAX_CONCURRENT_RENDERS = 2;

function persistEditorJobs() {
  editorStore.save(() => editorJobs.values());
}

function finishEditorJob(job, status, error = null) {
  job.status = status;
  job.error = error;
  job.process = null;
  job.finishedAt = new Date().toISOString();
  if (status === 'done') job.progress = 100;
  persistEditorJobs();
  pumpRenderQueue();
}

function launchFfmpegJob(job) {
  const settings = loadSettings();
  ensureDir(path.dirname(job.outputPath));
  ensureTextInputs(job);
  job.status = 'running';
  job.error = null;
  job.progress = 0;
  job.startedAt = new Date().toISOString();
  persistEditorJobs();

  let totalSec = Number(job.targetDurationSec) || 0;

  const launch = (runArgs, encLabel, canFallback) => {
    job.encoder = encLabel;
    const fullArgs = ['-y', ...runArgs, job.outputPath];
    const child = spawn(settings.ffmpegPath, fullArgs, { windowsHide: true });
    job.process = child;
    let lastPersist = 0;

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      const lines = text.split(/[\r\n]+/).filter(Boolean);
      for (const ln of lines) {
        if (!totalSec) {
          const dm = ln.match(/Duration:\s*(\d+:\d+:\d+(?:\.\d+)?)/);
          if (dm) totalSec = parseFfmpegTimeSec(dm[1]);
        }
        const tm = ln.match(/time=(\d+:\d+:\d+(?:\.\d+)?)/);
        if (tm && totalSec > 0) {
          const cur = parseFfmpegTimeSec(tm[1]);
          job.progress = Math.min(99, Math.max(job.progress, Math.round((cur / totalSec) * 100)));
        }
        const sm = ln.match(/speed=\s*([\d.]+x)/i);
        if (sm) job.speed = sm[1];
      }
      job.logs.push(...lines);
      if (job.logs.length > 60) job.logs = job.logs.slice(-60);
      if (Date.now() - lastPersist > 2000) {
        lastPersist = Date.now();
        persistEditorJobs();
      }
    });

    let settled = false;
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      if (job.status === 'cancelled') return;
      finishEditorJob(job, 'error', err.message);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      if (job.status === 'cancelled') {
        job.process = null;
        return;
      }
      if (code === 0) {
        finishEditorJob(job, 'done');
      } else if (canFallback && job.fallbackCpuArgs) {
        job.logs.push('[NVENC] Chuyển sang CPU veryfast fallback...');
        launch(job.fallbackCpuArgs, 'CPU libx264 (veryfast)', false);
      } else {
        finishEditorJob(job, 'error', job.logs[job.logs.length - 1] || `ffmpeg exited with code ${code}`);
      }
    });
  };

  launch(job.args, job.encoder, Boolean(job.fallbackCpuArgs));
}

function pumpRenderQueue() {
  const all = Array.from(editorJobs.values());
  let running = all.filter((j) => j.status === 'running').length;
  const queued = all.filter((j) => j.status === 'queued').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const job of queued) {
    if (running >= MAX_CONCURRENT_RENDERS) break;
    running++;
    launchFfmpegJob(job);
  }
}

function runFfmpegJob({ action, inputPath, outputName, args, encoder = 'CPU x264', fallbackCpuArgs = null, targetDurationSec = 0, batchId = null }) {
  const exportsDir = getExportsDir();
  const jobId = crypto.randomBytes(6).toString('hex');
  const safeOut = path.basename(outputName);
  const outputPath = path.join(exportsDir, safeOut);

  // The full ffmpeg recipe is stored on the job so it can be re-run after an app restart.
  const job = {
    id: jobId,
    action,
    inputPath,
    outputPath,
    outputName: safeOut,
    status: 'queued',
    progress: 0,
    speed: '',
    encoder,
    args,
    fallbackCpuArgs,
    textInputs: collectTextInputs(args),
    targetDurationSec,
    batchId,
    error: null,
    logs: [],
    createdAt: new Date().toISOString(),
    finishedAt: null,
    process: null,
  };
  editorJobs.set(jobId, job);
  persistEditorJobs();
  pumpRenderQueue();
  // Return a JSON-safe snapshot (the live job holds the ChildProcess).
  return serializeEditorJob(job);
}

function cancelEditorJob(jobId) {
  const job = editorJobs.get(jobId);
  if (!job) return null;
  if (job.status !== 'running' && job.status !== 'queued') return job;
  const proc = job.process;
  job.status = 'cancelled';
  job.finishedAt = new Date().toISOString();
  job.process = null;
  if (proc) {
    try { proc.kill(); } catch { /* ignore */ }
  }
  persistEditorJobs();
  pumpRenderQueue();
  return job;
}

function retryEditorJob(jobId) {
  const job = editorJobs.get(jobId);
  if (!job) return null;
  if (job.status === 'running' || job.status === 'queued') return job;
  if (!Array.isArray(job.args)) throw new Error('Job này không còn công thức render để chạy lại.');
  job.status = 'queued';
  job.error = null;
  job.progress = 0;
  job.finishedAt = null;
  job.logs.push('[Thử lại] Operator yêu cầu render lại.');
  persistEditorJobs();
  pumpRenderQueue();
  return job;
}

function removeEditorJob(jobId) {
  const job = editorJobs.get(jobId);
  if (!job) return false;
  cancelEditorJob(jobId);
  editorJobs.delete(jobId);
  persistEditorJobs();
  return true;
}

function serializeEditorJob(job) {
  const { process: _p, args: _a, fallbackCpuArgs: _f, textInputs: _t, ...rest } = job;
  return rest;
}

function restoreEditorJobs() {
  for (const rec of editorStore.load()) {
    if (!rec || !rec.id || editorJobs.has(rec.id)) continue;
    const job = { ...rec, logs: Array.isArray(rec.logs) ? rec.logs : [], process: null };
    if (job.status === 'running' || job.status === 'queued') {
      if (Array.isArray(job.args)) {
        if (job.status === 'running') job.logs.push(INTERRUPTED_NOTE);
        job.status = 'queued';
        job.progress = 0;
      } else {
        job.status = 'error';
        job.error = 'Bị gián đoạn khi tắt app và không có công thức để chạy lại.';
      }
    }
    editorJobs.set(job.id, job);
  }
  setImmediate(pumpRenderQueue);
}

function waitForEditorJob(jobId, timeoutMs = 600000) {
  return new Promise((resolve, reject) => {
    const job = editorJobs.get(jobId);
    if (!job) return reject(new Error('Editor job không tồn tại.'));
    const start = Date.now();
    const timer = setInterval(() => {
      if (job.status === 'done') {
        clearInterval(timer);
        resolve(job);
      } else if (job.status === 'error' || job.status === 'cancelled') {
        clearInterval(timer);
        reject(new Error(job.error || (job.status === 'cancelled' ? 'Render đã bị huỷ.' : 'FFmpeg thất bại.')));
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error('Hết thời gian chờ FFmpeg render.'));
      }
    }, 400);
  });
}

/**
 * Source facts needed while building an export: whether the source has an audio stream (silent
 * clips must not map [0:a]) and its duration. Results are cached per path + size + mtime.
 * Callers on request paths should `await primeSourceInfo(path)` first so the build itself never
 * blocks the event loop; the synchronous probe is only a fallback. If ffprobe is unavailable we
 * assume audio exists, which keeps the previous behaviour.
 */
const SOURCE_INFO_FALLBACK = { hasAudio: true, duration: 0, probed: false };
const sourceInfoCache = new Map();
const FFPROBE_SOURCE_ARGS = ['-v', 'error', '-show_entries', 'stream=codec_type:format=duration', '-of', 'json'];

function sourceInfoKey(filePath) {
  try {
    const st = fs.statSync(filePath);
    return `${filePath}|${st.size}|${Math.round(st.mtimeMs)}`;
  } catch {
    return null;
  }
}

function parseSourceInfo(stdout) {
  const data = JSON.parse(stdout);
  const streams = Array.isArray(data.streams) ? data.streams : [];
  return {
    hasAudio: streams.some((st) => st.codec_type === 'audio'),
    duration: Number(data.format?.duration) || 0,
    probed: true,
  };
}

function rememberSourceInfo(key, info) {
  if (!key) return info;
  if (sourceInfoCache.size > 500) sourceInfoCache.delete(sourceInfoCache.keys().next().value);
  sourceInfoCache.set(key, info);
  return info;
}

/** Async probe that fills the cache (non-blocking). Never rejects. */
function primeSourceInfo(filePath) {
  const key = sourceInfoKey(filePath);
  if (!key) return Promise.resolve(SOURCE_INFO_FALLBACK);
  if (sourceInfoCache.has(key)) return Promise.resolve(sourceInfoCache.get(key));
  const settings = loadSettings();
  return new Promise((resolve) => {
    execFile(
      getFfprobePath(settings.ffmpegPath),
      [...FFPROBE_SOURCE_ARGS, filePath],
      { timeout: 15000, windowsHide: true },
      (err, stdout) => {
        if (err || !stdout) return resolve(SOURCE_INFO_FALLBACK);
        try {
          resolve(rememberSourceInfo(key, parseSourceInfo(stdout)));
        } catch {
          resolve(SOURCE_INFO_FALLBACK);
        }
      }
    );
  });
}

function probeSourceSync(filePath) {
  const key = sourceInfoKey(filePath);
  if (key && sourceInfoCache.has(key)) return sourceInfoCache.get(key);
  try {
    const { spawnSync } = require('child_process');
    const settings = loadSettings();
    const r = spawnSync(getFfprobePath(settings.ffmpegPath), [...FFPROBE_SOURCE_ARGS, filePath], {
      timeout: 5000,
      windowsHide: true,
      encoding: 'utf8',
    });
    if (r.status !== 0 || !r.stdout) return SOURCE_INFO_FALLBACK;
    return rememberSourceInfo(key, parseSourceInfo(r.stdout));
  } catch {
    return SOURCE_INFO_FALLBACK;
  }
}

/** "HH:MM:SS(.ms)", "MM:SS" or plain seconds -> seconds (NaN when empty / invalid). */
function timeToSec(v) {
  if (v === undefined || v === null || v === '') return NaN;
  if (typeof v === 'number') return v;
  const s = String(v).trim().replace(',', '.');
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  const parts = s.split(':').map(Number);
  if (parts.some((p) => Number.isNaN(p))) return NaN;
  return parts.reduce((acc, p) => acc * 60 + p, 0);
}

/**
 * Trim window with ABSOLUTE start / end times. `-ss` is an input option (fast seek), which
 * resets timestamps to 0, so an output `-to` would be read as a duration — use `-t end-start`.
 */
function buildTrimArgs(startTime, endTime) {
  const start = timeToSec(startTime);
  const end = timeToSec(endTime);
  const hasStart = Number.isFinite(start) && start > 0;
  const hasEnd = Number.isFinite(end) && end > 0 && (!hasStart || end > start);
  const before = hasStart ? ['-ss', start.toFixed(3)] : [];
  const after = [];
  let durationSec = 0;
  if (hasEnd) {
    durationSec = hasStart ? end - start : end;
    after.push('-t', durationSec.toFixed(3));
  }
  return { before, after, durationSec };
}

function escapeFfmpegText(str) {
  return String(str || '')
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/%/g, '\\%');
}

/**
 * drawtext text option that survives any characters (', %, :, \, newlines, emoji): the text is
 * written to a UTF-8 file and read with `textfile=` + `expansion=none`, so only the file path has
 * to be escaped for the filtergraph.
 */
// Render inputs live outside DATA_DIR/cache: "Dọn rác" wipes the cache, and queued / restored /
// retried renders still point at these files. Each job also keeps the texts so missing files are
// rewritten right before ffmpeg starts.
const RENDER_INPUTS_DIR = path.join(DATA_DIR, 'render-inputs');
const drawtextTexts = new Map(); // file path -> text (for jobs created in this process)

function drawtextTextOption(str) {
  ensureDir(RENDER_INPUTS_DIR);
  const text = String(str || '').replace(/\r\n?/g, '\n');
  const hash = crypto.createHash('md5').update(text).digest('hex').slice(0, 16);
  const fp = path.join(RENDER_INPUTS_DIR, `t_${hash}.txt`);
  if (!fs.existsSync(fp)) fs.writeFileSync(fp, text, 'utf8');
  drawtextTexts.set(escapeFilterPath(fp), { fp, text });
  return `textfile='${escapeFilterPath(fp)}':expansion=none`;
}

/** Text inputs referenced by an ffmpeg arg list ({ fp, text } entries). */
function collectTextInputs(args) {
  const joined = (Array.isArray(args) ? args : []).join('\n');
  const out = [];
  for (const [escaped, entry] of drawtextTexts) {
    if (joined.includes(`textfile='${escaped}'`)) out.push(entry);
  }
  return out;
}

/** Re-create drawtext files a job needs if they were deleted since it was queued. */
function ensureTextInputs(job) {
  for (const t of Array.isArray(job.textInputs) ? job.textInputs : []) {
    try {
      if (t && t.fp && !fs.existsSync(t.fp)) {
        ensureDir(path.dirname(t.fp));
        fs.writeFileSync(t.fp, String(t.text || ''), 'utf8');
      }
    } catch {
      // ffmpeg will report the missing file
    }
  }
}

function escapeFilterPath(filePath) {
  return String(filePath).replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

function getWindowsFontPath(fontName = 'Segoe UI', bold = true, italic = false) {
  const f = String(fontName || 'Segoe UI').toLowerCase();
  const map = {
    'segoe ui': bold ? 'C:/Windows/Fonts/segoeuib.ttf' : italic ? 'C:/Windows/Fonts/segoeuii.ttf' : 'C:/Windows/Fonts/segoeui.ttf',
    arial: bold ? 'C:/Windows/Fonts/arialbd.ttf' : italic ? 'C:/Windows/Fonts/ariali.ttf' : 'C:/Windows/Fonts/arial.ttf',
    tahoma: bold ? 'C:/Windows/Fonts/tahomabd.ttf' : 'C:/Windows/Fonts/tahoma.ttf',
    impact: 'C:/Windows/Fonts/impact.ttf',
    georgia: bold ? 'C:/Windows/Fonts/georgiab.ttf' : 'C:/Windows/Fonts/georgia.ttf',
    consolas: bold ? 'C:/Windows/Fonts/consolab.ttf' : 'C:/Windows/Fonts/consola.ttf',
  };
  const candidates = [
    map[f],
    'C:/Windows/Fonts/segoeuib.ttf',
    'C:/Windows/Fonts/arialbd.ttf',
    'C:/Windows/Fonts/arial.ttf',
    'C:/Windows/Fonts/segoeui.ttf',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return escapeFilterPath(c);
  }
  return '';
}

function buildWatermarkDrawtext(opts) {
  const cfg = opts.watermarkConfig || null;
  const enabled = cfg ? Boolean(cfg.enabled && String(cfg.text || '').trim()) : Boolean(opts.watermarkOn && String(opts.watermarkText || '').trim());
  if (!enabled) return '';
  const textOpt = drawtextTextOption((cfg?.text || opts.watermarkText || 'N3ON STUDIO').trim());
  const fontPath = getWindowsFontPath(cfg?.font || 'Segoe UI', cfg?.bold !== false, Boolean(cfg?.italic));
  const fontOpt = fontPath ? `fontfile='${fontPath}':` : '';
  const fsSz = Math.max(14, Math.min(120, Number(cfg?.fontSize) || 34));
  const alpha = Math.max(0.05, Math.min(1, Number(cfg?.opacity !== undefined ? cfg.opacity : 42) / 100));
  const colHex = (cfg?.color || '#ffffff').replace('#', '0x');
  const xFrac = Math.max(0.02, Math.min(0.98, Number(cfg?.x !== undefined ? cfg.x : 80) / 100));
  const yFrac = Math.max(0.02, Math.min(0.98, Number(cfg?.y !== undefined ? cfg.y : 12) / 100));
  const spd = Math.max(0.3, Math.min(3.5, Number(cfg?.speed) || 1));
  const motion = cfg?.motion || 'static';

  let xExpr = `max(12\\,min(w-tw-12\\,w*${xFrac.toFixed(3)}-tw/2))`;
  let yExpr = `max(12\\,min(h-th-12\\,h*${yFrac.toFixed(3)}-th/2))`;
  let alphaOpt = '';

  if (motion === 'marquee') {
    xExpr = `w-mod(t*${Math.round(spd * 130)}\\,w+tw)`;
  } else if (motion === 'bounce') {
    xExpr = `(w-tw)*(0.5+0.44*sin(t*${(spd * 0.85).toFixed(2)}))`;
    yExpr = `(h-th)*(0.5+0.40*cos(t*${(spd * 0.65).toFixed(2)}))`;
  } else if (motion === 'pulse') {
    alphaOpt = `:alpha='${alpha.toFixed(2)}*(0.55+0.45*sin(t*${(spd * 3.0).toFixed(2)}))'`;
  }

  let extra = '';
  if (cfg?.outlineOn !== false) {
    const ow = Math.max(0, Math.min(8, Number(cfg?.outlineWidth !== undefined ? cfg.outlineWidth : 2)));
    const ocol = (cfg?.outlineColor || '#000000').replace('#', '0x');
    if (ow > 0) extra += `:borderw=${ow}:bordercolor=${ocol}@${Math.min(1, alpha + 0.15).toFixed(2)}`;
  }
  if (cfg?.bgOn) {
    const bcol = (cfg?.bgColor || '#000000').replace('#', '0x');
    const bop = Math.max(0.05, Math.min(1, Number(cfg?.bgOpacity !== undefined ? cfg.bgOpacity : 45) / 100));
    extra += `:box=1:boxcolor=${bcol}@${bop.toFixed(2)}:boxborderw=10`;
  }

  return `drawtext=${fontOpt}${textOpt}:x=${xExpr}:y=${yExpr}:fontsize=${fsSz}:fontcolor=${colHex}@${alpha.toFixed(2)}${alphaOpt}${extra}`;
}

function buildFilterPreset(filterPreset) {
  switch (filterPreset) {
    case 'cinema':
      return 'eq=contrast=1.14:saturation=1.18:brightness=-0.03,colorbalance=rs=0.05:bs=-0.04';
    case 'vivid':
      return 'eq=contrast=1.12:saturation=1.38:brightness=0.02';
    case 'warm':
      return 'colorbalance=rs=0.10:gs=0.03:bs=-0.08,eq=saturation=1.12';
    case 'cold':
      return 'colorbalance=rs=-0.08:gs=0.02:bs=0.12,eq=contrast=1.06';
    case 'bw':
      return 'hue=s=0,eq=contrast=1.15';
    case 'vintage':
      return 'colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131,eq=contrast=0.95';
    case 'sharpen':
      return 'unsharp=5:5:1.1:5:5:0.0';
    default:
      return '';
  }
}

function buildEffectPreset(effectPreset) {
  switch (effectPreset) {
    case 'vignette':
      return 'vignette=PI/4';
    case 'mirror_h':
      return 'hflip';
    case 'mirror_v':
      return 'vflip';
    case 'soft_blur':
      return 'gblur=sigma=1.5';
    case 'sharpen':
      return 'unsharp=5:5:1.15:5:5:0.0';
    case 'neon_bloom':
      return 'eq=contrast=1.18:saturation=1.45,unsharp=3:3:0.8';
    case 'film_grain':
      return 'noise=alls=14:allf=t+u';
    case 'glitch_rgb':
      return 'rgbashift=rh=-4:bh=4';
    default:
      return '';
  }
}

function buildCropPreset(cropPreset) {
  switch (cropPreset) {
    case '9_16':
      return 'crop=min(iw\\,ih*9/16):min(ih\\,iw*16/9)';
    case '16_9':
      return 'crop=min(iw\\,ih*16/9):min(ih\\,iw*9/16)';
    case '1_1':
      return 'crop=min(iw\\,ih):min(iw\\,ih)';
    case '4_3':
      return 'crop=min(iw\\,ih*4/3):min(ih\\,iw*3/4)';
    default:
      return '';
  }
}

function sanitizeOutputSuffix(suffix) {
  const clean = String(suffix || '').replace(/[^\w\-. ]/g, '').trim().slice(0, 40);
  if (!clean) return '';
  return /^[_\-.]/.test(clean) ? clean : `_${clean}`;
}

/** Output file name for a studio export; with a suffix it is `<base><suffix>.mp4` unless already taken. */
function studioOutputName(base, stamp, suffix) {
  const sfx = sanitizeOutputSuffix(suffix);
  if (!sfx) return `${base}_studio_${stamp}.mp4`;
  const exportsDir = getExportsDir();
  const pending = new Set(
    Array.from(editorJobs.values())
      .filter((j) => j.status === 'queued' || j.status === 'running')
      .map((j) => path.basename(j.outputPath || ''))
  );
  const free = (name) => !pending.has(name) && !fs.existsSync(path.join(exportsDir, name));
  if (free(`${base}${sfx}.mp4`)) return `${base}${sfx}.mp4`;
  for (let i = 2; i < 1000; i++) {
    if (free(`${base}${sfx}_${i}.mp4`)) return `${base}${sfx}_${i}.mp4`;
  }
  return `${base}${sfx}_${stamp}.mp4`;
}

function randRange(lo, hi) {
  return lo + Math.random() * (hi - lo);
}

function randSigned(lo, hi) {
  const mag = randRange(lo, hi);
  return Math.random() < 0.5 ? -mag : mag;
}

function toEven(n) {
  return Math.max(2, Math.round(Number(n || 2) / 2) * 2);
}

function secToAssInputTc(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const ms = Math.round(s * 1000);
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const r = Math.floor((ms % 60000) / 1000);
  const rem = ms % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')},${String(rem).padStart(3, '0')}`;
}

function secToAssEventTc(sec) {
  const cs = Math.round(Math.max(0, Number(sec) || 0) * 100);
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
}

function warpMicroCutSec(sec, period, keep) {
  const t = Math.max(0, Number(sec) || 0);
  const cycles = Math.floor(t / period);
  const rem = t - cycles * period;
  return cycles * keep + Math.min(rem, keep);
}

/**
 * Builds randomized per-job spatio-temporal & spectral anti-duplicate parameters so every single
 * export (including each file in a batch export) produces a unique bitstream, container hash,
 * pixel trajectory, timeline cadence and audio constellation.
 */
function buildAntiReupPlan(opts, { hasVoice = false } = {}) {
  if (!opts.antiReup) return null;
  const level = ['light', 'standard', 'aggressive'].includes(opts.antiReupLevel) ? opts.antiReupLevel : 'standard';
  const presets = {
    light: {
      overscan: randRange(1.045, 1.065),
      panAmp: 0.32,
      rotJitter: randSigned(0.55, 0.90),
      speedJitter: randRange(1.020, 1.040),
      hueShift: randSigned(1.4, 2.8),
      satMult: 1.03,
      grain: 3,
      autoFlip: false,
      vignette: false,
    },
    standard: {
      overscan: randRange(1.075, 1.105),
      panAmp: 0.36,
      rotJitter: randSigned(0.85, 1.35),
      speedJitter: randRange(1.035, 1.065),
      hueShift: randSigned(2.2, 4.2),
      satMult: 1.05,
      grain: 5,
      autoFlip: true,
      vignette: false,
    },
    aggressive: {
      overscan: randRange(1.105, 1.135),
      panAmp: 0.40,
      rotJitter: randSigned(1.15, 1.65),
      speedJitter: randRange(1.050, 1.085),
      hueShift: randSigned(3.0, 5.4),
      satMult: 1.06,
      grain: 7,
      autoFlip: true,
      vignette: true,
    },
  };
  const cfg = presets[level];
  const rawSpd = Number(opts.speed || 1);
  const baseSpd = rawSpd >= 0.5 && rawSpd <= 2 ? rawSpd : 1;
  const effSpeed = Math.abs(baseSpd - 1) < 0.005
    ? Number(cfg.speedJitter.toFixed(4))
    : Number(Math.max(0.5, Math.min(2.0, baseSpd * randRange(0.988, 1.018))).toFixed(4));

  // Micro jump-cut drops ~110ms every ~3.9s to break temporal frame-sequence matching (disabled when a
  // pre-recorded voiceover track is attached so spoken TTS syllables are never clipped mid-word).
  const wantCut = opts.antiReupCut !== undefined ? Boolean(opts.antiReupCut) : level === 'aggressive';
  const useMicroCut = wantCut && !hasVoice;
  const cutPeriod = Number(randRange(3.65, 4.25).toFixed(2));
  const cutKeep = Number((cutPeriod - 0.11).toFixed(2));

  // Pitch shift ratio (±0.35..0.55 semitones) compensated by atempo so duration stays exact.
  const pitchRatio = Math.random() < 0.5 ? randRange(1.018, 1.032) : randRange(0.969, 0.982);
  const bitrates = ['184k', '192k', '196k', '200k'];

  return {
    level,
    effSpeed,
    overscan: Number(cfg.overscan.toFixed(4)),
    panAmp: cfg.panAmp,
    phi: Number(randRange(0.2, 6.08).toFixed(2)),
    rotJitter: Number(cfg.rotJitter.toFixed(2)),
    hueShift: Number(cfg.hueShift.toFixed(2)),
    satMult: cfg.satMult,
    grain: cfg.grain,
    autoFlip: cfg.autoFlip,
    vignette: cfg.vignette,
    useMicroCut,
    cutPeriod,
    cutKeep,
    audioShift: opts.antiReupAudio !== false,
    pitchRatio: Number(pitchRatio.toFixed(4)),
    gop: Math.floor(randRange(48, 73)),
    crf: Math.floor(randRange(21, 24)),
    audioBitrate: bitrates[Math.floor(Math.random() * bitrates.length)],
    nonce: crypto.randomBytes(5).toString('hex'),
  };
}

function buildStudioExportJob(opts) {
  const inputPath = opts.inputPath;
  const base = path.parse(inputPath).name.replace(/[^\w\-\s]/g, '').slice(0, 60) || 'video';
  const stamp = Date.now().toString().slice(-5);
  const hasVoice = Boolean(opts.voiceoverPath && fs.existsSync(opts.voiceoverPath));
  const hasBgm = Boolean(opts.bgmPath && fs.existsSync(opts.bgmPath));
  const antiPlan = buildAntiReupPlan(opts, { hasVoice });

  // Optional inline styled subtitle cues -> auto-generate .ass so styled text (yellow/cyan/font/outline) burns directly!
  let effectiveSubPath = opts.subtitlePath;
  if (antiPlan && effectiveSubPath && /\.srt$/i.test(effectiveSubPath) && fs.existsSync(effectiveSubPath)) {
    try {
      const rawSrt = fs.readFileSync(effectiveSubPath, 'utf8');
      const warpedSrt = rawSrt.replace(
        /^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})(.*)$/gm,
        (_m, h1, m1, s1, ms1, h2, m2, s2, ms2, rest) => {
          const st0 = Number(h1) * 3600 + Number(m1) * 60 + Number(s1) + Number(String(ms1).padEnd(3, '0')) / 1000;
          const et0 = Number(h2) * 3600 + Number(m2) * 60 + Number(s2) + Number(String(ms2).padEnd(3, '0')) / 1000;
          const st1 = antiPlan.useMicroCut ? warpMicroCutSec(st0, antiPlan.cutPeriod, antiPlan.cutKeep) : st0;
          const et1 = antiPlan.useMicroCut ? warpMicroCutSec(et0, antiPlan.cutPeriod, antiPlan.cutKeep) : et0;
          const ws = secToAssInputTc(st1 / antiPlan.effSpeed);
          const we = secToAssInputTc(Math.max(st1 / antiPlan.effSpeed + 0.3, et1 / antiPlan.effSpeed));
          return `${ws} --> ${we}${rest || ''}`;
        }
      );
      const outDir = getExportsDir();
      ensureDir(outDir);
      const warpedPath = path.join(outDir, `studio_sub_warp_${stamp}.srt`);
      fs.writeFileSync(warpedPath, warpedSrt, 'utf8');
      effectiveSubPath = warpedPath;
    } catch {
      // fallback to original subtitle file if read fails
    }
  } else if (antiPlan && effectiveSubPath && /\.ass$/i.test(effectiveSubPath) && fs.existsSync(effectiveSubPath)) {
    try {
      const rawAss = fs.readFileSync(effectiveSubPath, 'utf8');
      const warpedAss = rawAss.replace(
        /^(Dialogue:\s*\d+,)(\d+):(\d{2}):(\d{2})[.](\d{2}),(\d+):(\d{2}):(\d{2})[.](\d{2})(,.*)$/gm,
        (_m, prefix, h1, m1, s1, cs1, h2, m2, s2, cs2, tail) => {
          const st0 = Number(h1) * 3600 + Number(m1) * 60 + Number(s1) + Number(cs1) / 100;
          const et0 = Number(h2) * 3600 + Number(m2) * 60 + Number(s2) + Number(cs2) / 100;
          const st1 = antiPlan.useMicroCut ? warpMicroCutSec(st0, antiPlan.cutPeriod, antiPlan.cutKeep) : st0;
          const et1 = antiPlan.useMicroCut ? warpMicroCutSec(et0, antiPlan.cutPeriod, antiPlan.cutKeep) : et0;
          const ws = secToAssEventTc(st1 / antiPlan.effSpeed);
          const we = secToAssEventTc(Math.max(st1 / antiPlan.effSpeed + 0.25, et1 / antiPlan.effSpeed));
          return `${prefix}${ws},${we}${tail}`;
        }
      );
      const outDir = getExportsDir();
      ensureDir(outDir);
      const warpedPath = path.join(outDir, `studio_sub_warp_${stamp}.ass`);
      fs.writeFileSync(warpedPath, warpedAss, 'utf8');
      effectiveSubPath = warpedPath;
    } catch {
      // fallback to original ass file
    }
  } else if (!effectiveSubPath && Array.isArray(opts.subtitleCues) && opts.subtitleCues.length > 0) {
    const st = opts.subtitleStyle || {};
    const mappedCues = opts.subtitleCues.map((c) => {
      const rawStart = timeToSec(c.startSec !== undefined ? c.startSec : c.startTc || c.start);
      const rawEnd = timeToSec(c.endSec !== undefined ? c.endSec : c.endTc || c.end);
      if (antiPlan && Number.isFinite(rawStart) && Number.isFinite(rawEnd)) {
        const s1 = antiPlan.useMicroCut ? warpMicroCutSec(rawStart, antiPlan.cutPeriod, antiPlan.cutKeep) : rawStart;
        const e1 = antiPlan.useMicroCut ? warpMicroCutSec(rawEnd, antiPlan.cutPeriod, antiPlan.cutKeep) : rawEnd;
        return {
          start: secToAssInputTc(s1 / antiPlan.effSpeed),
          end: secToAssInputTc(Math.max(s1 / antiPlan.effSpeed + 0.35, e1 / antiPlan.effSpeed)),
          text: c.text,
        };
      }
      return {
        start: c.startTc || c.start || (Number.isFinite(rawStart) ? secToAssInputTc(rawStart) : '00:00:00,000'),
        end: c.endTc || c.end || (Number.isFinite(rawEnd) ? secToAssInputTc(rawEnd) : '00:00:01,000'),
        text: c.text,
      };
    });
    const savedAss = saveAssSubtitle({
      filename: `studio_sub_${stamp}.ass`,
      cues: mappedCues,
      fontSize: Number(st.fontSize || 24),
      fontColor: st.fontColor || '#ffffff',
      outlineColor: st.outlineColor || '#000000',
      fontName: st.fontName || 'Arial',
      marginV: Number(st.marginV || 42),
    });
    effectiveSubPath = savedAss.path;
  }

  const eqBright = Number(opts.brightness || 0);
  const eqContrast = Number(opts.contrast !== undefined ? opts.contrast : 1);
  const eqSat = Number(opts.saturation !== undefined ? opts.saturation : 1);
  const hasManualEq = Math.abs(eqBright) > 0.01 || Math.abs(eqContrast - 1) > 0.01 || Math.abs(eqSat - 1) > 0.01;
  const manualEqFilter = hasManualEq
    ? `eq=brightness=${eqBright.toFixed(2)}:contrast=${eqContrast.toFixed(2)}:saturation=${eqSat.toFixed(2)}`
    : '';

  const resolution = opts.resolution || '1920x1080';
  const [w, h] = resolution.split('x').map(Number);
  const outW = w || 1920;
  const outH = h || 1080;

  const args = [];
  const trimWindow = buildTrimArgs(opts.startTime, opts.endTime);
  args.push(...trimWindow.before, '-i', inputPath, ...trimWindow.after);
  const srcInfo = probeSourceSync(inputPath);

  if (hasVoice) args.push('-i', opts.voiceoverPath);
  if (hasBgm) args.push('-i', opts.bgmPath);

  const vf = [];

  // 1. Crop preset
  const cropExpr = buildCropPreset(opts.cropPreset);
  if (cropExpr) vf.push(cropExpr);

  // 2. Che Sub + Multi-region Watermark Remover (blur / mosaic / solid boxes on original video)
  const maskRegions = [];
  if (opts.cheSub) {
    const r = opts.cheSubRect || { x: 4, y: 82, w: 92, h: 14 };
    maskRegions.push({ x: r.x, y: r.y, w: r.w, h: r.h, mode: 'blur', strength: 12 });
  }
  if (opts.removeWatermarkOn && Array.isArray(opts.removeWatermarks)) {
    for (const rw of opts.removeWatermarks) {
      if (rw && Number(rw.w) >= 2 && Number(rw.h) >= 2) {
        maskRegions.push({
          x: Number(rw.x) || 4,
          y: Number(rw.y) || 4,
          w: Number(rw.w) || 18,
          h: Number(rw.h) || 10,
          mode: rw.mode || 'blur',
          strength: Math.max(4, Math.min(30, Number(rw.strength) || 14)),
        });
      }
    }
  }
  let cheSubFilter = '';
  if (maskRegions.length > 0) {
    const chain = [];
    let curIn = '[0:v]';
    maskRegions.forEach((r, idx) => {
      const rx = Math.max(0.5, Math.min(95, Number(r.x) || 4)) / 100;
      const ry = Math.max(0.5, Math.min(95, Number(r.y) || 80)) / 100;
      const rw = Math.max(3, Math.min(99 - rx * 100, Number(r.w) || 18)) / 100;
      const rh = Math.max(3, Math.min(99 - ry * 100, Number(r.h) || 10)) / 100;
      const outLbl = idx === maskRegions.length - 1 ? '[vche]' : `[vmask${idx}]`;
      let patchOp = `boxblur=${Math.round(r.strength || 12)}:2`;
      if (r.mode === 'mosaic') {
        patchOp = 'scale=max(4\\,iw/10):max(4\\,ih/10):flags=neighbor,scale=iw*10:ih*10:flags=neighbor';
      } else if (r.mode === 'solid') {
        patchOp = 'drawbox=x=0:y=0:w=iw:h=ih:color=black@1:t=fill';
      }
      chain.push(
        `${curIn}split=2[mb${idx}][ms${idx}];` +
          `[ms${idx}]crop=iw*${rw.toFixed(3)}:ih*${rh.toFixed(3)}:iw*${rx.toFixed(3)}:ih*${ry.toFixed(3)},${patchOp}[mp${idx}];` +
          `[mb${idx}][mp${idx}]overlay=W*${rx.toFixed(3)}:H*${ry.toFixed(3)}${outLbl}`
      );
      curIn = outLbl;
    });
    cheSubFilter = chain.join(';');
  }

  // 3. Transform: rotate + scale + aspect fill/fit/blur_bg (+ Anti-Reup spatio-temporal perturbation)
  const rawRot = Number(opts.rotate || 0);
  const rotDeg = antiPlan && Math.abs(rawRot) < 0.05 ? antiPlan.rotJitter : rawRot;
  if (rotDeg && Math.abs(rotDeg) > 0.4) {
    vf.push(`rotate=${((rotDeg * Math.PI) / 180).toFixed(4)}:fillcolor=black@1`);
  }
  if (antiPlan?.autoFlip && opts.effectPreset !== 'mirror_h' && opts.effectPreset !== 'mirror_v') {
    vf.push('hflip');
  }

  const zoomScale = Math.max(0.5, Math.min(2.0, Number(opts.scale || 1)));
  const posX = Math.max(0, Math.min(1, opts.posX !== undefined ? Number(opts.posX) : 0.5));
  const posY = Math.max(0, Math.min(1, opts.posY !== undefined ? Number(opts.posY) : 0.5));

  let useComplexVideo = Boolean(cheSubFilter);
  let videoFilterGraph = '';

  const plannedClips = Array.isArray(opts.videoClips)
    ? opts.videoClips
        .map((c) => ({ startSec: Math.max(0, Number(c.startSec) || 0), endSec: Math.max(0, Number(c.endSec) || 0) }))
        .filter((c) => c.endSec > c.startSec + 0.15)
    : [];
  const rawSpeedFactor = Number(opts.speed || 1) >= 0.5 && Number(opts.speed || 1) <= 2 ? Number(opts.speed || 1) : 1;
  const speedFactor = antiPlan ? antiPlan.effSpeed : rawSpeedFactor;
  const cutRatio = antiPlan?.useMicroCut ? antiPlan.cutKeep / antiPlan.cutPeriod : 1;
  const startSec = Math.max(0, timeToSec(opts.startTime) || 0);
  const sourceSpanSec = plannedClips.length
    ? plannedClips.reduce((sum, c) => sum + (c.endSec - c.startSec), 0)
    : trimWindow.durationSec || (srcInfo.duration ? Math.max(0, srcInfo.duration - startSec) : 0);
  const outDurationSec = (sourceSpanSec * cutRatio) / speedFactor;
  // fade_in_out: fade in at 0 and fade out over the last 0.6s (needs the output length).
  const fadeFilters = () => {
    if (opts.transitionPreset !== 'fade_in_out') return [];
    const out = ['fade=t=in:st=0:d=0.6'];
    if (outDurationSec > 1.5) out.push(`fade=t=out:st=${(outDurationSec - 0.6).toFixed(2)}:d=0.6`);
    return out;
  };
  const opacityVal = Number(opts.opacity !== undefined ? opts.opacity : 1);
  // Optional: show the overlay title only for the first N seconds (hook banner on long videos).
  const overlayDur = Number(opts.overlayDurationSec) || 0;
  const overlayEnable = overlayDur > 0 ? `:enable='lt(t,${overlayDur.toFixed(2)})'` : '';
  const opacityFilter = opacityVal < 0.99 && opacityVal >= 0.1
    ? `eq=brightness=${((opacityVal - 1) * 0.5).toFixed(2)}:contrast=${opacityVal.toFixed(2)}`
    : '';
  const antiVisualFilters = antiPlan
    ? [
        `hue=h=${antiPlan.hueShift}:s=${antiPlan.satMult}`,
        ...(opts.effectPreset !== 'film_grain' ? [`noise=alls=${antiPlan.grain}:allf=t`] : []),
        ...(antiPlan.vignette && opts.effectPreset !== 'vignette' ? ['vignette=PI/6'] : []),
      ]
    : [];
  const timeWarpFilters = () => {
    if (antiPlan?.useMicroCut) {
      return [
        'fps=30',
        `select=lt(mod(t\\,${antiPlan.cutPeriod.toFixed(2)})\\,${antiPlan.cutKeep.toFixed(2)})`,
        `setpts=N/(${(30 * speedFactor).toFixed(4)}*TB)`,
      ];
    }
    if (speedFactor && speedFactor !== 1 && speedFactor >= 0.5 && speedFactor <= 2) {
      return [`setpts=${(1 / speedFactor).toFixed(4)}*PTS`];
    }
    return [];
  };

  if (opts.aspectFill === 'blur_bg') {
    useComplexVideo = true;
    const preChain = vf.length ? `${vf.join(',')},` : '';
    const postFilters = [];
    const fp = buildFilterPreset(opts.filterPreset);
    if (fp) postFilters.push(fp);
    if (manualEqFilter) postFilters.push(manualEqFilter);
    const ep = buildEffectPreset(opts.effectPreset);
    if (ep) postFilters.push(ep);
    postFilters.push(...antiVisualFilters);
    postFilters.push(...timeWarpFilters());
    postFilters.push(...fadeFilters());
    const fontPath = getWindowsFontPath();
    const fontOpt = fontPath ? `fontfile='${fontPath}':` : '';
    const wmDraw = buildWatermarkDrawtext(opts);
    if (wmDraw) postFilters.push(wmDraw);
    if (opts.overlayText && opts.overlayText.trim()) {
      const txtOpt = drawtextTextOption(opts.overlayText.trim());
      const fsSz = Math.max(16, Math.min(96, Number(opts.overlayFontSize) || 40));
      const yPct = Math.max(5, Math.min(92, Number(opts.overlayY) || 15)) / 100;
      const col = (opts.overlayColor || '#ffffff').replace('#', '0x');
      postFilters.push(`drawtext=${fontOpt}${txtOpt}:x=(w-text_w)/2:y=h*${yPct.toFixed(2)}:fontsize=${fsSz}:fontcolor=${col}:borderw=3:bordercolor=black${overlayEnable}`);
    }
    if (effectiveSubPath && fs.existsSync(effectiveSubPath)) {
      const subEsc = escapeFilterPath(effectiveSubPath);
      const isAss = effectiveSubPath.toLowerCase().endsWith('.ass');
      postFilters.push(isAss ? `ass='${subEsc}'` : `subtitles='${subEsc}'`);
    }
    const postChain = postFilters.length ? `,${postFilters.join(',')}` : '';
    const chePrefix = cheSubFilter ? `${preChain ? `[0:v]${preChain.slice(0, -1)}[vpre];${cheSubFilter.replace('[0:v]', '[vpre]')}` : cheSubFilter};[vche]` : `[0:v]${preChain}`;
    const fgOrbitChain = antiPlan
      ? `,scale=trunc(iw*${antiPlan.overscan}/2)*2:trunc(ih*${antiPlan.overscan}/2)*2,crop=trunc(iw/${antiPlan.overscan}/2)*2:trunc(ih/${antiPlan.overscan}/2)*2:(iw-ow)*(0.5+${antiPlan.panAmp}*sin(t*0.57+${antiPlan.phi})):(ih-oh)*(0.5+${antiPlan.panAmp}*cos(t*0.43+${antiPlan.phi}))`
      : '';
    videoFilterGraph =
      `${chePrefix}split=2[bg][fg];` +
      `[bg]scale=${outW}:${outH}:force_original_aspect_ratio=increase,crop=${outW}:${outH},boxblur=22:4[bgb];` +
      `[fg]scale=${toEven(outW * zoomScale)}:${toEven(outH * zoomScale)}:force_original_aspect_ratio=decrease${fgOrbitChain}${opacityFilter ? `,${opacityFilter}` : ''}[fgs];` +
      `[bgb][fgs]overlay=(W-w)*${posX.toFixed(2)}:(H-h)*${posY.toFixed(2)}${postChain}[vout]`;
  } else {
    if (antiPlan) {
      const overW = toEven(outW * antiPlan.overscan * Math.max(1, zoomScale));
      const overH = toEven(outH * antiPlan.overscan * Math.max(1, zoomScale));
      vf.push(
        `scale=${overW}:${overH}:force_original_aspect_ratio=increase`,
        `crop=${overW}:${overH}`,
        `crop=${outW}:${outH}:(iw-ow)*(0.5+${antiPlan.panAmp}*sin(t*0.57+${antiPlan.phi})):(ih-oh)*(0.5+${antiPlan.panAmp}*cos(t*0.43+${antiPlan.phi}))`
      );
    } else if (opts.aspectFill === 'fill') {
      vf.push(`scale=${outW}:${outH}:force_original_aspect_ratio=increase,crop=${outW}:${outH}`);
    } else {
      const scaledW = Math.round(outW * zoomScale);
      const scaledH = Math.round(outH * zoomScale);
      if (zoomScale > 1.01) {
        vf.push(`scale=${scaledW}:${scaledH}:force_original_aspect_ratio=increase,crop=${outW}:${outH}:(iw-${outW})*${posX.toFixed(2)}:(ih-${outH})*${posY.toFixed(2)}`);
      } else {
        vf.push(`scale=${scaledW}:${scaledH}:force_original_aspect_ratio=decrease,pad=${outW}:${outH}:(${outW}-iw)*${posX.toFixed(2)}:(${outH}-ih)*${posY.toFixed(2)}:black`);
      }
    }

    if (opacityFilter) vf.push(opacityFilter);

    const fp = buildFilterPreset(opts.filterPreset);
    if (fp) vf.push(fp);
    if (manualEqFilter) vf.push(manualEqFilter);
    const ep = buildEffectPreset(opts.effectPreset);
    if (ep) vf.push(ep);
    vf.push(...antiVisualFilters);
    vf.push(...timeWarpFilters());
    vf.push(...fadeFilters());

    const fontPath = getWindowsFontPath();
    const fontOpt = fontPath ? `fontfile='${fontPath}':` : '';

    const wmDraw = buildWatermarkDrawtext(opts);
    if (wmDraw) vf.push(wmDraw);

    if (opts.overlayText && opts.overlayText.trim()) {
      const txtOpt = drawtextTextOption(opts.overlayText.trim());
      const fsSz = Math.max(16, Math.min(96, Number(opts.overlayFontSize) || 40));
      const yPct = Math.max(5, Math.min(92, Number(opts.overlayY) || 15)) / 100;
      const col = (opts.overlayColor || '#ffffff').replace('#', '0x');
      vf.push(`drawtext=${fontOpt}${txtOpt}:x=(w-text_w)/2:y=h*${yPct.toFixed(2)}:fontsize=${fsSz}:fontcolor=${col}:borderw=3:bordercolor=black${overlayEnable}`);
    }

    if (effectiveSubPath && fs.existsSync(effectiveSubPath)) {
      const subEsc = escapeFilterPath(effectiveSubPath);
      const isAss = effectiveSubPath.toLowerCase().endsWith('.ass');
      vf.push(isAss ? `ass='${subEsc}'` : `subtitles='${subEsc}'`);
    }

    if (cheSubFilter) {
      videoFilterGraph = `${cheSubFilter};[vche]${vf.join(',')}[vout]`;
    }
  }

  // Multi-clip video slicing & concat (when user splits & deletes middle segments on the timeline!)
  const validClips = Array.isArray(opts.videoClips)
    ? opts.videoClips
        .map((c) => ({ startSec: Math.max(0, Number(c.startSec) || 0), endSec: Math.max(0, Number(c.endSec) || 0) }))
        .filter((c) => c.endSec > c.startSec + 0.15)
    : [];
  const hasMultiClips = validClips.length > 0;

  // Audio mixing graph
  const spd = speedFactor;
  const origVol = opts.muteOriginal ? 0 : Number(opts.volume !== undefined ? opts.volume : 1);
  const voiceVol = Number(opts.voiceVolume !== undefined ? opts.voiceVolume : 1.0);
  const bgmVol = Number(opts.bgmVolume !== undefined ? opts.bgmVolume : 0.22);
  const useOrigAudio = srcInfo.hasAudio && !opts.muteOriginal && origVol > 0.01 && !opts.replaceOriginalAudio;

  const buildOrigAudioFilters = (includeIdentityVol = false) => {
    const af = [];
    if (antiPlan?.useMicroCut) {
      af.push(
        'aresample=44100',
        `aselect=lt(mod(t\\,${antiPlan.cutPeriod.toFixed(2)})\\,${antiPlan.cutKeep.toFixed(2)})`,
        'asetpts=N/SR/TB'
      );
    }
    if (antiPlan?.audioShift) {
      const r = antiPlan.pitchRatio;
      const compTempo = Math.max(0.5, Math.min(2.0, (spd || 1) / r));
      af.push(
        'highpass=f=55',
        'lowpass=f=14800',
        'equalizer=f=950:t=q:w=1.4:g=1.8',
        `asetrate=44100*${r.toFixed(4)}`,
        'aresample=44100',
        `atempo=${compTempo.toFixed(4)}`
      );
    } else if (spd && spd !== 1 && spd >= 0.5 && spd <= 2) {
      af.push(`atempo=${spd.toFixed(4)}`);
    }
    if (includeIdentityVol || origVol !== 1) {
      af.push(`volume=${origVol.toFixed(2)}`);
    }
    return af;
  };

  if (useComplexVideo || hasVoice || hasBgm || hasMultiClips) {
    const complexParts = [];
    let srcV = '[0:v]';
    let srcA = '[0:a]';

    if (hasMultiClips) {
      const wantOrigA = useOrigAudio;
      const concatInputs = [];
      for (let i = 0; i < validClips.length; i++) {
        const c = validClips[i];
        complexParts.push(`[0:v]trim=start=${c.startSec.toFixed(2)}:end=${c.endSec.toFixed(2)},setpts=PTS-STARTPTS[vc${i}]`);
        if (wantOrigA) {
          complexParts.push(`[0:a]atrim=start=${c.startSec.toFixed(2)}:end=${c.endSec.toFixed(2)},asetpts=PTS-STARTPTS[ac${i}]`);
          concatInputs.push(`[vc${i}][ac${i}]`);
        } else {
          concatInputs.push(`[vc${i}]`);
        }
      }
      if (wantOrigA) {
        complexParts.push(`${concatInputs.join('')}concat=n=${validClips.length}:v=1:a=1[vsrc][asrc]`);
        srcV = '[vsrc]';
        srcA = '[asrc]';
      } else {
        complexParts.push(`${concatInputs.join('')}concat=n=${validClips.length}:v=1:a=0[vsrc]`);
        srcV = '[vsrc]';
      }
    }

    let vLabel = hasMultiClips ? srcV : '0:v';
    if (useComplexVideo) {
      complexParts.push(videoFilterGraph.replace('[0:v]', srcV));
      vLabel = '[vout]';
    } else if (vf.length) {
      complexParts.push(`${srcV}${vf.join(',')}[vout]`);
      vLabel = '[vout]';
    }

    const audioInputs = [];
    let nextInputIdx = 1;
    let voiceIdx = -1;
    let bgmIdx = -1;
    if (hasVoice) voiceIdx = nextInputIdx++;
    if (hasBgm) bgmIdx = nextInputIdx++;

    if (useOrigAudio) {
      const af = buildOrigAudioFilters(true);
      complexParts.push(`${srcA}${af.join(',')}[aorig]`);
      audioInputs.push('[aorig]');
    }
    if (hasVoice) {
      const voiceTempo = antiPlan && spd !== 1 && spd >= 0.5 && spd <= 2 ? `atempo=${spd.toFixed(4)},` : '';
      complexParts.push(`[${voiceIdx}:a]${voiceTempo}volume=${voiceVol.toFixed(2)}[avoice]`);
      audioInputs.push('[avoice]');
    }
    if (hasBgm) {
      complexParts.push(`[${bgmIdx}:a]volume=${bgmVol.toFixed(2)}[abgm]`);
      audioInputs.push('[abgm]');
    }

    if (audioInputs.length > 1) {
      complexParts.push(`${audioInputs.join('')}amix=inputs=${audioInputs.length}:duration=first:dropout_transition=2:normalize=0[aout]`);
      args.push('-filter_complex', complexParts.join(';'), '-map', vLabel, '-map', '[aout]');
    } else if (audioInputs.length === 1) {
      args.push('-filter_complex', complexParts.join(';'), '-map', vLabel, '-map', audioInputs[0]);
    } else {
      args.push('-filter_complex', complexParts.join(';'), '-map', vLabel, '-an');
    }
  } else {
    if (vf.length) args.push('-vf', vf.join(','));
    if (opts.muteOriginal || origVol <= 0.01 || !srcInfo.hasAudio) {
      args.push('-an');
    } else {
      const af = buildOrigAudioFilters(false);
      if (af.length) args.push('-af', af.join(','));
    }
  }

  const useGpu = isNvencAvailable();
  const crfVal = String(antiPlan ? antiPlan.crf : 22);
  const cqVal = String(antiPlan ? antiPlan.crf + 1 : 23);
  const aBitrate = antiPlan ? antiPlan.audioBitrate : '192k';
  const gopArgs = antiPlan ? ['-g', String(antiPlan.gop)] : [];
  const metaArgs = [
    '-map_metadata',
    '-1',
    '-map_chapters',
    '-1',
    ...(antiPlan
      ? ['-metadata', `creation_time=${new Date().toISOString()}`, '-metadata', `comment=n3on_${antiPlan.nonce}`]
      : []),
  ];
  const cpuTail = [...metaArgs, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', crfVal, ...gopArgs, '-c:a', 'aac', '-b:a', aBitrate, '-pix_fmt', 'yuv420p', '-movflags', '+faststart'];
  const gpuTail = [...metaArgs, '-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', cqVal, '-b:v', '0', ...gopArgs, '-c:a', 'aac', '-b:a', aBitrate, '-pix_fmt', 'yuv420p', '-movflags', '+faststart'];
  const targetDurationSec = outDurationSec || (hasMultiClips
    ? validClips.reduce((s, c) => s + Math.max(0, c.endSec - c.startSec), 0)
    : trimWindow.durationSec);

  return runFfmpegJob({
    action: 'studio_export',
    inputPath,
    outputName: studioOutputName(base, stamp, opts.outputSuffix),
    args: [...args, ...(useGpu ? gpuTail : cpuTail)],
    encoder: useGpu ? 'RTX NVENC GPU (h264_nvenc)' : 'CPU libx264 (veryfast)',
    fallbackCpuArgs: useGpu ? [...args, ...cpuTail] : null,
    targetDurationSec,
    batchId: opts.batchId || null,
  });
}

// ---------- Editor document -> studio_export options (shared by single & batch export) ----------

/** Initial values of every editable EditorView field that affects an export (docState names). */
const EDITOR_DOC_DEFAULTS = Object.freeze({
  voiceoverFile: '',
  bgmFile: '',
  subtitleFile: '',
  subtitleCues: [],
  videoClips: [],
  trimStart: 0,
  trimEnd: 0,
  subFontName: 'Arial',
  subFontSize: 30,
  subLineHeight: 1.25,
  subColor: '#ffffff',
  subOutline: '#000000',
  subBg: 'transparent',
  subPresetId: 'clean_white',
  subMarginV: 44,
  resolution: '1920x1080',
  aspectFill: 'fit',
  cropPreset: 'none',
  filterPreset: 'none',
  brightness: 0,
  contrast: 1,
  saturation: 1,
  effectPreset: 'none',
  transitionPreset: 'none',
  watermarkOn: false,
  watermarkText: 'N3ON STUDIO',
  wmConfig: null,
  removeWmOn: false,
  removeWmBoxes: [],
  cheSubOn: false,
  cheSubY: 78,
  cheSubH: 15,
  overlayText: '',
  overlayFontSize: 40,
  overlayColor: '#ffffff',
  overlayY: 14,
  muteOriginal: false,
  replaceOrigAudio: false,
  voiceVolume: 1.25,
  bgmVolume: 0.22,
  speed: 1,
  volume: 1,
  opacity: 1,
  scale: 1,
  rotate: 0,
  posX: 0.5,
  posY: 0.5,
  antiReup: false,
  antiReupLevel: 'standard',
  antiReupCut: false,
  antiReupAudio: true,
});

function secToHMS(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

/**
 * Maps the editor document (EditorView `docState` field names, any subset) to `studio_export`
 * options — the single mapping used by both "Xuất video" and batch export.
 * ctx: { inputPath, voiceLayerOff (dub layer muted/hidden), subLayerHidden, durationSec, outputSuffix, batchId }
 */
function buildStudioExportOpts(docIn = {}, ctx = {}) {
  const doc = { ...EDITOR_DOC_DEFAULTS };
  for (const [k, v] of Object.entries(docIn || {})) {
    if (v !== undefined && v !== null && k in EDITOR_DOC_DEFAULTS) doc[k] = v;
  }
  const n = (v, d) => (v !== '' && v !== null && Number.isFinite(Number(v)) ? Number(v) : d);
  const wmConfig = doc.wmConfig && typeof doc.wmConfig === 'object' ? doc.wmConfig : null;
  const clips = Array.isArray(doc.videoClips) ? doc.videoClips : [];
  const cues = Array.isArray(doc.subtitleCues) ? doc.subtitleCues : [];
  const duration = n(ctx.durationSec, 0);
  const trimStart = n(doc.trimStart, 0);
  const trimEnd = n(doc.trimEnd, 0);
  const voiceOn = !ctx.voiceLayerOff && Boolean(doc.voiceoverFile);
  const subVisible = !ctx.subLayerHidden;
  const volume = n(doc.volume, 1);
  const clipsChanged =
    clips.length > 1 ||
    (clips.length === 1 && (n(clips[0].startSec, 0) > 0.2 || n(clips[0].endSec, 0) < duration - 0.5));

  return {
    action: 'studio_export',
    inputPath: ctx.inputPath,
    resolution: String(doc.resolution),
    aspectFill: doc.aspectFill,
    cropPreset: doc.cropPreset,
    filterPreset: doc.filterPreset,
    brightness: n(doc.brightness, 0),
    contrast: n(doc.contrast, 1),
    saturation: n(doc.saturation, 1),
    effectPreset: doc.effectPreset,
    transitionPreset: doc.transitionPreset,
    watermarkOn: Boolean(wmConfig?.enabled) || Boolean(doc.watermarkOn),
    watermarkText: (wmConfig && wmConfig.text) || (doc.watermarkOn ? doc.watermarkText : ''),
    watermarkConfig: wmConfig || undefined,
    removeWatermarkOn: Boolean(doc.removeWmOn),
    removeWatermarks: doc.removeWmOn && Array.isArray(doc.removeWmBoxes) ? doc.removeWmBoxes : [],
    cheSub: Boolean(doc.cheSubOn),
    cheSubRect: { x: 4, y: n(doc.cheSubY, 78), w: 92, h: n(doc.cheSubH, 15) },
    overlayText: String(doc.overlayText || ''),
    overlayFontSize: n(doc.overlayFontSize, 40),
    overlayColor: doc.overlayColor,
    overlayY: n(doc.overlayY, 14),
    startTime: clips.length > 1 ? undefined : trimStart > 0 ? secToHMS(trimStart) : undefined,
    endTime: clips.length > 1 ? undefined : trimEnd > trimStart ? secToHMS(trimEnd) : undefined,
    videoClips: clipsChanged ? clips.map((c) => ({ startSec: n(c.startSec, 0), endSec: n(c.endSec, 0) })) : undefined,
    speed: n(doc.speed, 1),
    // Original audio ducks under the dub unless the dub replaces it entirely.
    volume: voiceOn && !doc.replaceOrigAudio ? Math.min(volume, 0.28) : volume,
    opacity: n(doc.opacity, 1),
    scale: n(doc.scale, 1),
    rotate: n(doc.rotate, 0),
    posX: n(doc.posX, 0.5),
    posY: n(doc.posY, 0.5),
    antiReup: Boolean(doc.antiReup),
    antiReupLevel: ['light', 'standard', 'aggressive'].includes(doc.antiReupLevel) ? doc.antiReupLevel : 'standard',
    antiReupCut: Boolean(doc.antiReupCut),
    antiReupAudio: doc.antiReupAudio !== false,
    muteOriginal: Boolean(doc.muteOriginal),
    replaceOriginalAudio: Boolean(doc.replaceOrigAudio),
    voiceoverPath: voiceOn ? doc.voiceoverFile : undefined,
    bgmPath: doc.bgmFile || undefined,
    voiceVolume: n(doc.voiceVolume, 1.25),
    bgmVolume: n(doc.bgmVolume, 0.22),
    subtitlePath: subVisible && cues.length === 0 && doc.subtitleFile ? doc.subtitleFile : undefined,
    subtitleCues: subVisible && cues.length > 0 ? cues : undefined,
    subtitleStyle: {
      fontName: doc.subFontName,
      fontSize: n(doc.subFontSize, 30),
      fontColor: doc.subColor,
      outlineColor: doc.subOutline,
      marginV: n(doc.subMarginV, 44),
    },
    outputSuffix: ctx.outputSuffix || undefined,
    batchId: ctx.batchId || undefined,
  };
}

/** Export one video from an editor document (the "Xuất video" button). */
function startDocExport({ inputPath, doc, flags = {}, outputSuffix } = {}) {
  return startEdit(
    buildStudioExportOpts(doc, {
      inputPath,
      voiceLayerOff: Boolean(flags.voiceLayerOff),
      subLayerHidden: Boolean(flags.subLayerHidden),
      durationSec: Number(flags.durationSec) || 0,
      outputSuffix,
    })
  );
}

// Fields tied to one specific video: never carried over to the other files of a batch.
const MEDIA_SPECIFIC_FIELDS = ['selectedFile', 'voiceoverFile', 'bgmFile', 'subtitleFile', 'subtitleCues', 'videoClips', 'trimStart', 'trimEnd'];

/**
 * Queue one studio_export per video with the same look (`values` = export-related doc fields,
 * e.g. a preset). items: [{ inputPath, outputSuffix? }] or plain paths. A file that fails
 * validation is reported in `errors` and never blocks the rest of the batch.
 */
function startBatchExport({ items = [], values = {}, outputSuffix = '' } = {}) {
  if (!Array.isArray(items) || items.length === 0) throw new Error('Chưa chọn video nào để xuất hàng loạt.');
  if (items.length > 200) throw new Error('Tối đa 200 video mỗi lượt xuất hàng loạt.');
  const look = { ...(values || {}) };
  for (const k of MEDIA_SPECIFIC_FIELDS) delete look[k];
  const batchId = `batch_${crypto.randomBytes(4).toString('hex')}`;
  const jobs = [];
  const errors = [];
  const seen = new Set();
  for (const raw of items) {
    const item = typeof raw === 'string' ? { inputPath: raw } : raw || {};
    const inputPath = String(item.inputPath || '');
    if (!inputPath || seen.has(inputPath)) continue;
    seen.add(inputPath);
    try {
      const own = item.outputSuffix;
      const suffix = own !== undefined && own !== null && String(own).trim() !== '' ? own : outputSuffix;
      jobs.push(startEdit(buildStudioExportOpts(look, { inputPath, outputSuffix: suffix, batchId })));
    } catch (err) {
      errors.push({ inputPath, error: err.message });
    }
  }
  return { batchId, jobs, errors };
}

function startEdit(opts = {}) {
  const { action, inputPath, startTime, endTime, preset, subtitlePath, speed, volume } = opts;
  if (action !== 'merge' && (!inputPath || !fs.existsSync(inputPath))) {
    throw new Error('File nguồn không tồn tại.');
  }
  const base = inputPath ? path.parse(inputPath).name.replace(/[^\w\-\s]/g, '').slice(0, 60) || 'video' : 'video';
  const stamp = Date.now().toString().slice(-5);

  if (action === 'trim') {
    const win = buildTrimArgs(startTime, endTime);
    const args = [...win.before, '-i', inputPath, ...win.after];
    args.push('-c:v', 'libx264', '-c:a', 'aac', '-preset', 'fast');
    return runFfmpegJob({ action, inputPath, outputName: `${base}_trim_${stamp}.mp4`, args, targetDurationSec: win.durationSec });
  }

  if (action === 'extract_audio') {
    const args = ['-i', inputPath, '-vn', '-acodec', 'libmp3lame', '-q:a', '2'];
    return runFfmpegJob({ action, inputPath, outputName: `${base}_audio_${stamp}.mp3`, args });
  }

  if (action === 'preset') {
    const vf = [];
    if (preset === 'shorts_9_16') {
      vf.push('scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920');
    } else if (preset === '720p') {
      vf.push('scale=-2:720');
    } else {
      vf.push('scale=-2:1080');
    }
    const spd = Number(speed || 1);
    if (spd && spd !== 1 && spd >= 0.5 && spd <= 2) vf.push(`setpts=${(1 / spd).toFixed(3)}*PTS`);
    const af = [];
    if (spd && spd !== 1 && spd >= 0.5 && spd <= 2) af.push(`atempo=${spd}`);
    const vol = Number(volume || 1);
    if (vol && vol !== 1 && vol > 0 && vol <= 3) af.push(`volume=${vol}`);
    const args = ['-i', inputPath, '-vf', vf.join(',')];
    if (af.length) args.push('-af', af.join(','));
    args.push('-c:v', 'libx264', '-c:a', 'aac', '-preset', 'fast');
    return runFfmpegJob({ action, inputPath, outputName: `${base}_${preset || '1080p'}_${stamp}.mp4`, args });
  }

  if (action === 'burn_sub') {
    if (!subtitlePath || !fs.existsSync(subtitlePath)) {
      throw new Error('File phụ đề (.srt / .ass) không tồn tại.');
    }
    const escapedSub = escapeFilterPath(subtitlePath);
    const filter = subtitlePath.toLowerCase().endsWith('.ass') ? `ass='${escapedSub}'` : `subtitles='${escapedSub}'`;
    const args = ['-i', inputPath, '-vf', filter, '-c:v', 'libx264', '-c:a', 'aac', '-preset', 'fast'];
    return runFfmpegJob({ action, inputPath, outputName: `${base}_sub_${stamp}.mp4`, args });
  }

  if (action === 'dub_audio') {
    const audioPath = opts.audioPath;
    if (!audioPath || !fs.existsSync(audioPath)) throw new Error('File audio lồng tiếng không tồn tại.');
    const args = ['-i', inputPath, '-i', audioPath, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-shortest'];
    return runFfmpegJob({ action, inputPath, outputName: `${base}_dub_${stamp}.mp4`, args });
  }

  if (action === 'merge') {
    const inputPaths = opts.inputPaths;
    if (!Array.isArray(inputPaths) || inputPaths.length < 2) {
      throw new Error('Cần chọn ít nhất 2 video để ghép.');
    }
    const exportsDir = getExportsDir();
    const listFile = path.join(exportsDir, `concat_${stamp}.txt`);
    const listContent = inputPaths
      .map((p) => `file '${String(p).replace(/\\/g, '/').replace(/'/g, "'\\''")}'`)
      .join('\n');
    fs.writeFileSync(listFile, listContent, 'utf8');
    const args = ['-f', 'concat', '-safe', '0', '-i', listFile, '-c:v', 'libx264', '-c:a', 'aac', '-preset', 'fast'];
    return runFfmpegJob({ action, inputPath: inputPaths[0], outputName: `merged_${stamp}.mp4`, args });
  }

  if (action === 'studio_export') {
    return buildStudioExportJob(opts);
  }

  throw new Error(`Hành động không hỗ trợ: ${action}`);
}

function hexToAssColor(hex = '#ffffff') {
  const clean = String(hex).replace('#', '').padEnd(6, 'f');
  const r = clean.slice(0, 2);
  const g = clean.slice(2, 4);
  const b = clean.slice(4, 6);
  return `&H00${b}${g}${r}`.toUpperCase();
}

function tcToAssTime(tc) {
  const m = String(tc || '').match(/(\d+):(\d+):(\d+)(?:[.,](\d+))?/);
  if (!m) return '0:00:00.00';
  const h = Number(m[1]);
  const cs = String(Math.floor(Number(m[4] || 0) / 10)).padStart(2, '0');
  return `${h}:${m[2]}:${m[3]}.${cs}`;
}

function saveAssSubtitle({ filename, cues, fontSize = 26, fontColor = '#ffffff', outlineColor = '#000000', fontName = 'Arial', marginV = 42 }) {
  if (!Array.isArray(cues) || cues.length === 0) throw new Error('Danh sách phụ đề trống.');
  const exportsDir = getExportsDir();
  const safeBase = (filename || `styled_sub_${Date.now().toString().slice(-5)}`).replace(/[^\w\-\.]/g, '_');
  const finalName = safeBase.endsWith('.ass') ? safeBase : `${safeBase}.ass`;
  const fullPath = path.join(exportsDir, finalName);

  const primary = hexToAssColor(fontColor);
  const outline = hexToAssColor(outlineColor);
  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 0

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${fontName},${Math.round(fontSize * 1.8)},${primary},&H000000FF,${outline},&H80000000,-1,0,0,0,100,100,0,0,1,3,1,2,40,40,${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
  const events = cues
    .map((c) => `Dialogue: 0,${tcToAssTime(c.start)},${tcToAssTime(c.end)},Default,,0,0,0,,${String(c.text || '').replace(/\r?\n/g, '\\N')}`)
    .join('\n');
  fs.writeFileSync(fullPath, '\uFEFF' + header + events + '\n', 'utf8');
  return { name: finalName, path: fullPath };
}

function saveProjectState(projectId, state) {
  ensureDir(PROJECTS_STATE_DIR);
  const safe = String(projectId || 'default').replace(/[^\w\-]/g, '_');
  const fp = path.join(PROJECTS_STATE_DIR, `${safe}.json`);
  const payload = { ...state, savedAt: new Date().toISOString() };
  fs.writeFileSync(fp, JSON.stringify(payload, null, 2), 'utf8');
  return { ok: true, path: fp, savedAt: payload.savedAt };
}

function loadProjectState(projectId) {
  ensureDir(PROJECTS_STATE_DIR);
  const safe = String(projectId || 'default').replace(/[^\w\-]/g, '_');
  const fp = path.join(PROJECTS_STATE_DIR, `${safe}.json`);
  if (!fs.existsSync(fp)) return null;
  try {
    return JSON.parse(fs.readFileSync(fp, 'utf8'));
  } catch {
    return null;
  }
}

function listEditorJobs() {
  return Array.from(editorJobs.values())
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(serializeEditorJob);
}

function listExports() {
  const dir = getExportsDir();
  const out = [];
  const walk = (cur, depth) => {
    for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
      const fullPath = path.join(cur, e.name);
      if (e.isFile()) {
        const stat = fs.statSync(fullPath);
        out.push({
          name: depth > 0 ? `${path.basename(cur)}/${e.name}` : e.name,
          path: fullPath,
          size: stat.size,
          modifiedAt: stat.mtime.toISOString(),
          ext: path.extname(e.name).toLowerCase(),
        });
      } else if (e.isDirectory() && depth < 2 && !e.name.startsWith('segments_')) {
        walk(fullPath, depth + 1);
      }
    }
  };
  walk(dir, 0);
  return out.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}

function listBuiltInSfx() {
  const sfxDir = path.join(__dirname, '..', 'assets', 'sfx');
  if (!fs.existsSync(sfxDir)) return [];
  const LABELS = {
    'whoosh_transition.mp3': { label: 'Whoosh chuyển cảnh', category: 'SFX' },
    'pop_click.mp3': { label: 'Pop / Click hoạt hình', category: 'SFX' },
    'ding_highlight.mp3': { label: 'Ding nhấn mạnh', category: 'SFX' },
    'bass_drop.mp3': { label: 'Bass Drop kịch tính', category: 'SFX' },
    'suspense_pulse.mp3': { label: 'Nhịp hồi hộp (10s)', category: 'BGM' },
    'lofi_pad_bgm.mp3': { label: 'Nhạc nền Lo-Fi êm (15s)', category: 'BGM' },
  };
  return fs
    .readdirSync(sfxDir, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.(mp3|wav|m4a)$/i.test(e.name))
    .map((e) => {
      const fullPath = path.join(sfxDir, e.name);
      const stat = fs.statSync(fullPath);
      const meta = LABELS[e.name] || { label: e.name, category: 'SFX' };
      return {
        name: meta.label,
        filename: e.name,
        category: meta.category,
        path: fullPath,
        size: stat.size,
        ext: path.extname(e.name).toLowerCase(),
        modifiedAt: stat.mtime.toISOString(),
      };
    });
}

function listLibraryAssets() {
  const settings = loadSettings();
  const root = settings.downloadDir;
  ensureDir(root);
  const exportsDir = getExportsDir();
  const videos = [];
  const audios = [];
  const images = [];
  const subtitles = [];

  const scan = (dir, prefix, depth) => {
    if (!fs.existsSync(dir) || depth > 4) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const fullPath = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name.startsWith('segments_')) continue;
        scan(fullPath, prefix ? `${prefix}/${e.name}` : e.name, depth + 1);
      } else if (e.isFile()) {
        const ext = path.extname(e.name).toLowerCase();
        if (['.part', '.ytdl', '.tmp', '.crdownload'].includes(ext)) continue;
        const stat = fs.statSync(fullPath);
        const item = {
          name: prefix ? `${prefix}/${e.name}` : e.name,
          path: fullPath,
          size: stat.size,
          ext,
          modifiedAt: stat.mtime.toISOString(),
        };
        if (/\.(mp4|mkv|webm|mov)$/i.test(ext)) videos.push(item);
        else if (/\.(mp3|wav|m4a|ogg)$/i.test(ext)) audios.push(item);
        else if (/\.(png|jpg|jpeg|webp)$/i.test(ext)) images.push(item);
        else if (/\.(srt|ass|vtt)$/i.test(ext)) subtitles.push(item);
      }
    }
  };
  scan(root, '', 0);
  // Also include comics_exports if outside root
  const sortDesc = (a, b) => b.modifiedAt.localeCompare(a.modifiedAt);
  return {
    videos: videos.sort(sortDesc),
    audios: audios.sort(sortDesc),
    images: images.sort(sortDesc).slice(0, 120),
    subtitles: subtitles.sort(sortDesc),
    sfx: listBuiltInSfx(),
    exportsDir,
  };
}

restoreEditorJobs();

module.exports = {
  probeMedia,
  cancelEditorJob,
  retryEditorJob,
  removeEditorJob,
  serializeEditorJob,
  primeSourceInfo,
  getVideoThumbnail,
  getVideoFilmstrip,
  startEdit,
  waitForEditorJob,
  saveAssSubtitle,
  saveProjectState,
  loadProjectState,
  listEditorJobs,
  listExports,
  listBuiltInSfx,
  listLibraryAssets,
  getExportsDir,
  EDITOR_DOC_DEFAULTS,
  buildAntiReupPlan,
  buildStudioExportJob,
  buildStudioExportOpts,
  startDocExport,
  startBatchExport,
};
