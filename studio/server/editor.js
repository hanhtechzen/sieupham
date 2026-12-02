const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadSettings, DATA_DIR, ensureDir } = require('./config');

const editorJobs = new Map();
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

function runFfmpegJob({ action, inputPath, outputName, args, encoder = 'CPU x264', fallbackCpuArgs = null, targetDurationSec = 0 }) {
  const settings = loadSettings();
  const exportsDir = getExportsDir();
  const jobId = crypto.randomBytes(6).toString('hex');
  const safeOut = path.basename(outputName);
  const outputPath = path.join(exportsDir, safeOut);

  const job = {
    id: jobId,
    action,
    inputPath,
    outputPath,
    outputName: safeOut,
    status: 'running',
    progress: 0,
    speed: '',
    encoder,
    error: null,
    logs: [],
    createdAt: new Date().toISOString(),
  };
  editorJobs.set(jobId, job);

  let totalSec = Number(targetDurationSec) || 0;

  const launch = (runArgs, encLabel, canFallback) => {
    job.encoder = encLabel;
    const fullArgs = ['-y', ...runArgs, outputPath];
    const child = spawn(settings.ffmpegPath, fullArgs, { windowsHide: true });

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
    });

    child.on('error', (err) => {
      job.status = 'error';
      job.error = err.message;
    });

    child.on('close', (code) => {
      if (code === 0) {
        job.status = 'done';
        job.progress = 100;
      } else if (canFallback && fallbackCpuArgs) {
        job.logs.push('[NVENC] Chuyển sang CPU veryfast fallback...');
        launch(fallbackCpuArgs, 'CPU libx264 (veryfast)', false);
      } else {
        job.status = 'error';
        job.error = job.logs[job.logs.length - 1] || `ffmpeg exited with code ${code}`;
      }
    });
  };

  launch(args, encoder, Boolean(fallbackCpuArgs));
  return job;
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
      } else if (job.status === 'error') {
        clearInterval(timer);
        reject(new Error(job.error || 'FFmpeg thất bại.'));
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error('Hết thời gian chờ FFmpeg render.'));
      }
    }, 400);
  });
}

function escapeFfmpegText(str) {
  return String(str || '')
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/%/g, '\\%');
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
  const text = escapeFfmpegText((cfg?.text || opts.watermarkText || 'N3ON STUDIO').trim());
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

  return `drawtext=${fontOpt}text='${text}':x=${xExpr}:y=${yExpr}:fontsize=${fsSz}:fontcolor=${colHex}@${alpha.toFixed(2)}${alphaOpt}${extra}`;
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

function buildStudioExportJob(opts) {
  const inputPath = opts.inputPath;
  const base = path.parse(inputPath).name.replace(/[^\w\-\s]/g, '').slice(0, 60) || 'video';
  const stamp = Date.now().toString().slice(-5);

  // Optional inline styled subtitle cues -> auto-generate .ass so styled text (yellow/cyan/font/outline) burns directly!
  let effectiveSubPath = opts.subtitlePath;
  if (!effectiveSubPath && Array.isArray(opts.subtitleCues) && opts.subtitleCues.length > 0) {
    const st = opts.subtitleStyle || {};
    const savedAss = saveAssSubtitle({
      filename: `studio_sub_${stamp}.ass`,
      cues: opts.subtitleCues.map((c) => ({ start: c.startTc || c.start, end: c.endTc || c.end, text: c.text })),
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
  if (opts.startTime && opts.startTime !== '00:00:00' && opts.startTime !== '0') {
    args.push('-ss', String(opts.startTime));
  }
  args.push('-i', inputPath);
  if (opts.endTime && opts.endTime !== '00:00:00' && opts.endTime !== '0') {
    args.push('-to', String(opts.endTime));
  }

  const hasVoice = Boolean(opts.voiceoverPath && fs.existsSync(opts.voiceoverPath));
  const hasBgm = Boolean(opts.bgmPath && fs.existsSync(opts.bgmPath));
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

  // 3. Transform: rotate + scale + aspect fill/fit/blur_bg
  const rotDeg = Number(opts.rotate || 0);
  if (rotDeg && Math.abs(rotDeg) > 0.5) {
    vf.push(`rotate=${((rotDeg * Math.PI) / 180).toFixed(4)}:fillcolor=black@1`);
  }

  const zoomScale = Math.max(0.5, Math.min(2.0, Number(opts.scale || 1)));
  const posX = Math.max(0, Math.min(1, opts.posX !== undefined ? Number(opts.posX) : 0.5));
  const posY = Math.max(0, Math.min(1, opts.posY !== undefined ? Number(opts.posY) : 0.5));

  let useComplexVideo = Boolean(cheSubFilter);
  let videoFilterGraph = '';

  if (opts.aspectFill === 'blur_bg') {
    useComplexVideo = true;
    const preChain = vf.length ? `${vf.join(',')},` : '';
    const postFilters = [];
    const fp = buildFilterPreset(opts.filterPreset);
    if (fp) postFilters.push(fp);
    if (manualEqFilter) postFilters.push(manualEqFilter);
    const ep = buildEffectPreset(opts.effectPreset);
    if (ep) postFilters.push(ep);
    const spd = Number(opts.speed || 1);
    if (spd && spd !== 1 && spd >= 0.5 && spd <= 2) {
      postFilters.push(`setpts=${(1 / spd).toFixed(3)}*PTS`);
    }
    if (opts.transitionPreset === 'fade_in_out') {
      postFilters.push('fade=t=in:st=0:d=0.6');
    }
    const fontPath = getWindowsFontPath();
    const fontOpt = fontPath ? `fontfile='${fontPath}':` : '';
    const wmDraw = buildWatermarkDrawtext(opts);
    if (wmDraw) postFilters.push(wmDraw);
    if (opts.overlayText && opts.overlayText.trim()) {
      const txt = escapeFfmpegText(opts.overlayText.trim());
      const fsSz = Math.max(16, Math.min(96, Number(opts.overlayFontSize) || 40));
      const yPct = Math.max(5, Math.min(92, Number(opts.overlayY) || 15)) / 100;
      const col = (opts.overlayColor || '#ffffff').replace('#', '0x');
      postFilters.push(`drawtext=${fontOpt}text='${txt}':x=(w-text_w)/2:y=h*${yPct.toFixed(2)}:fontsize=${fsSz}:fontcolor=${col}:borderw=3:bordercolor=black`);
    }
    if (effectiveSubPath && fs.existsSync(effectiveSubPath)) {
      const subEsc = escapeFilterPath(effectiveSubPath);
      const isAss = effectiveSubPath.toLowerCase().endsWith('.ass');
      postFilters.push(isAss ? `ass='${subEsc}'` : `subtitles='${subEsc}'`);
    }
    const postChain = postFilters.length ? `,${postFilters.join(',')}` : '';
    const chePrefix = cheSubFilter ? `${preChain ? `[0:v]${preChain.slice(0, -1)}[vpre];${cheSubFilter.replace('[0:v]', '[vpre]')}` : cheSubFilter};[vche]` : `[0:v]${preChain}`;
    videoFilterGraph =
      `${chePrefix}split=2[bg][fg];` +
      `[bg]scale=${outW}:${outH}:force_original_aspect_ratio=increase,crop=${outW}:${outH},boxblur=22:4[bgb];` +
      `[fg]scale=${Math.round(outW * zoomScale)}:${Math.round(outH * zoomScale)}:force_original_aspect_ratio=decrease[fgs];` +
      `[bgb][fgs]overlay=(W-w)*${posX.toFixed(2)}:(H-h)*${posY.toFixed(2)}${postChain}[vout]`;
  } else {
    if (opts.aspectFill === 'fill') {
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

    const op = Number(opts.opacity !== undefined ? opts.opacity : 1);
    if (op < 0.99 && op >= 0.1) {
      vf.push(`eq=brightness=${((op - 1) * 0.5).toFixed(2)}:contrast=${op.toFixed(2)}`);
    }

    const fp = buildFilterPreset(opts.filterPreset);
    if (fp) vf.push(fp);
    if (manualEqFilter) vf.push(manualEqFilter);
    const ep = buildEffectPreset(opts.effectPreset);
    if (ep) vf.push(ep);

    const spd = Number(opts.speed || 1);
    if (spd && spd !== 1 && spd >= 0.5 && spd <= 2) {
      vf.push(`setpts=${(1 / spd).toFixed(3)}*PTS`);
    }
    if (opts.transitionPreset === 'fade_in_out') {
      vf.push('fade=t=in:st=0:d=0.6');
    }

    const fontPath = getWindowsFontPath();
    const fontOpt = fontPath ? `fontfile='${fontPath}':` : '';

    const wmDraw = buildWatermarkDrawtext(opts);
    if (wmDraw) vf.push(wmDraw);

    if (opts.overlayText && opts.overlayText.trim()) {
      const txt = escapeFfmpegText(opts.overlayText.trim());
      const fsSz = Math.max(16, Math.min(96, Number(opts.overlayFontSize) || 40));
      const yPct = Math.max(5, Math.min(92, Number(opts.overlayY) || 15)) / 100;
      const col = (opts.overlayColor || '#ffffff').replace('#', '0x');
      vf.push(`drawtext=${fontOpt}text='${txt}':x=(w-text_w)/2:y=h*${yPct.toFixed(2)}:fontsize=${fsSz}:fontcolor=${col}:borderw=3:bordercolor=black`);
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
  const spd = Number(opts.speed || 1);
  const origVol = opts.muteOriginal ? 0 : Number(opts.volume !== undefined ? opts.volume : 1);
  const voiceVol = Number(opts.voiceVolume !== undefined ? opts.voiceVolume : 1.0);
  const bgmVol = Number(opts.bgmVolume !== undefined ? opts.bgmVolume : 0.22);

  if (useComplexVideo || hasVoice || hasBgm || hasMultiClips) {
    const complexParts = [];
    let srcV = '[0:v]';
    let srcA = '[0:a]';

    if (hasMultiClips) {
      const wantOrigA = !opts.muteOriginal && origVol > 0.01 && !opts.replaceOriginalAudio;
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

    if (!opts.muteOriginal && origVol > 0.01 && !opts.replaceOriginalAudio) {
      const af = [];
      if (spd && spd !== 1 && spd >= 0.5 && spd <= 2) af.push(`atempo=${spd}`);
      af.push(`volume=${origVol.toFixed(2)}`);
      complexParts.push(`${srcA}${af.join(',')}[aorig]`);
      audioInputs.push('[aorig]');
    }
    if (hasVoice) {
      complexParts.push(`[${voiceIdx}:a]volume=${voiceVol.toFixed(2)}[avoice]`);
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
    if (opts.muteOriginal || origVol <= 0.01) {
      args.push('-an');
    } else {
      const af = [];
      if (spd && spd !== 1 && spd >= 0.5 && spd <= 2) af.push(`atempo=${spd}`);
      if (origVol !== 1) af.push(`volume=${origVol.toFixed(2)}`);
      if (af.length) args.push('-af', af.join(','));
    }
  }

  const useGpu = isNvencAvailable();
  const cpuTail = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-c:a', 'aac', '-b:a', '192k', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'];
  const gpuTail = ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '23', '-b:v', '0', '-c:a', 'aac', '-b:a', '192k', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'];
  const targetDurationSec = hasMultiClips
    ? validClips.reduce((s, c) => s + Math.max(0, c.endSec - c.startSec), 0)
    : 0;

  return runFfmpegJob({
    action: 'studio_export',
    inputPath,
    outputName: `${base}_studio_${stamp}.mp4`,
    args: [...args, ...(useGpu ? gpuTail : cpuTail)],
    encoder: useGpu ? 'RTX NVENC GPU (h264_nvenc)' : 'CPU libx264 (veryfast)',
    fallbackCpuArgs: useGpu ? [...args, ...cpuTail] : null,
    targetDurationSec,
  });
}

function startEdit(opts = {}) {
  const { action, inputPath, startTime, endTime, preset, subtitlePath, speed, volume } = opts;
  if (action !== 'merge' && (!inputPath || !fs.existsSync(inputPath))) {
    throw new Error('File nguồn không tồn tại.');
  }
  const base = inputPath ? path.parse(inputPath).name.replace(/[^\w\-\s]/g, '').slice(0, 60) || 'video' : 'video';
  const stamp = Date.now().toString().slice(-5);

  if (action === 'trim') {
    const args = [];
    if (startTime) args.push('-ss', String(startTime));
    args.push('-i', inputPath);
    if (endTime) args.push('-to', String(endTime));
    args.push('-c:v', 'libx264', '-c:a', 'aac', '-preset', 'fast');
    return runFfmpegJob({ action, inputPath, outputName: `${base}_trim_${stamp}.mp4`, args });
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
  return Array.from(editorJobs.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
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

module.exports = {
  probeMedia,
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
};
