// One-Click Reup Factory: drop 1 video -> Auto-Shorts cut (or Full Video) -> AI Dubbing (ES / PT-BR / EN / VI)
// -> Multi-layer FFmpeg Edit + Che Sub + Hook Banner + Anti-Reup Pro -> 15-Step YouTube A-Z Kit + SEO Rename
// + Rendered CTR Thumbnail -> Optional 1-click YouTube/Social Publish.
const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { loadSettings, DATA_DIR, ensureDir } = require('./config');
const { createJobStore, INTERRUPTED_NOTE } = require('./jobstore');
const { probeMedia, startEdit, waitForEditorJob, cancelEditorJob, primeSourceInfo } = require('./editor');
const {
  startShortsAnalysis,
  waitForShortsJob,
  controlShortsJob,
  parseSrt,
  sliceCues,
  buildSrt,
  secToTc,
  wrapTitle,
  sanitizeOverlayText,
} = require('./shorts');
const { transcribeMedia, translateSrt, createAiDubbing, VOICE_CATALOG } = require('./voiceover');
const { findLanguage, resolveVoiceForLanguage } = require('./languages');
const { suggestMetadata, renameSeoMediaFile, extractThumbnailCandidates, renderThumbnail } = require('./metadata');
const { enqueuePublish } = require('./publishers');

const FACTORY_TEMP_DIR = path.join(DATA_DIR, 'factory-temp');
const STEP_TIMEOUT_MS = 6 * 60 * 60 * 1000;

const factoryStore = createJobStore('factory-runs', { maxItems: 50 });
const factoryRuns = new Map();
const persistRuns = () => factoryStore.save(() => factoryRuns.values());

function metaLangFromTarget(targetLang) {
  if (!targetLang || targetLang === 'keep') return 'es';
  const k = findLanguage(targetLang).key;
  if (k.startsWith('es')) return 'es';
  if (k.startsWith('pt')) return 'pt';
  if (k === 'en') return 'en';
  if (k === 'ja') return 'ja';
  if (k === 'ko') return 'ko';
  if (k === 'zh') return 'zh';
  return 'vi';
}

function defaultVoiceForTarget(targetLang, requestedVoice = '') {
  if (!targetLang || targetLang === 'keep') return '';
  const v = String(requestedVoice || '').trim();
  const k = findLanguage(targetLang).key;
  if (!v) {
    if (k === 'es-MX') return 'capcut-es-recap';
    if (k === 'es') return 'es-ES-AlvaroNeural';
    if (k === 'pt-BR') return 'capcut-pt-recap';
    if (k === 'en') return 'capcut-en-recap';
    if (k === 'vi') return 'capcut-hoatngon';
    return findLanguage(targetLang).voices.male;
  }
  const resolved = resolveVoiceForLanguage({
    targetLang,
    voice: v,
    provider: v.startsWith('capcut-') ? 'capcut' : 'edge',
    catalog: VOICE_CATALOG,
  });
  return resolved.voice;
}

function normalizeFactoryOptions(raw = {}) {
  const cutMode = raw.cutMode === 'full_video' ? 'full_video' : 'top_shorts';
  const topCount = Math.max(1, Math.min(10, Number(raw.topCount) || 1));
  const minLen = Math.max(10, Math.min(180, Number(raw.minLen) || 25));
  const maxLen = Math.max(minLen + 5, Math.min(300, Number(raw.maxLen) || 58));
  const resolution = raw.resolution === '1920x1080' || raw.resolution === '1080x1920'
    ? raw.resolution
    : cutMode === 'full_video' ? '1920x1080' : '1080x1920';
  const aspectFill = ['blur_bg', 'fill', 'fit'].includes(raw.aspectFill) ? raw.aspectFill : 'blur_bg';
  const targetLang = raw.targetLang === 'keep' ? 'keep' : String(raw.targetLang || 'Spanish (Latin America)');
  const voice = defaultVoiceForTarget(targetLang, raw.voice);
  const metaLang = raw.metaLang ? String(raw.metaLang) : metaLangFromTarget(targetLang);

  return {
    cutMode,
    topCount: cutMode === 'full_video' ? 1 : topCount,
    minLen,
    maxLen,
    resolution,
    aspectFill,
    targetLang,
    voice,
    metaLang,
    // For full-episode series, default to 1 consistent narrator voice across episodes unless explicitly enabled.
    multiSpeaker: raw.multiSpeaker !== undefined ? Boolean(raw.multiSpeaker) : cutMode !== 'full_video',
    keepBackground: raw.keepBackground !== false,
    burnSubtitles: raw.burnSubtitles !== false,
    cheSub: raw.cheSub !== false,
    overlayHookTitle: raw.overlayHookTitle !== false,
    watermarkText: String(raw.watermarkText || '').trim().slice(0, 60),
    filterPreset: String(raw.filterPreset || 'cinema'),
    antiReup: raw.antiReup !== false,
    // Whole episodes give Content ID far more frames to match than a 40s clip: default to the strong level.
    antiReupLevel: ['light', 'standard', 'aggressive'].includes(raw.antiReupLevel)
      ? raw.antiReupLevel
      : cutMode === 'full_video' ? 'aggressive' : 'standard',
    antiReupAudio: raw.antiReupAudio !== false,
    antiReupCut: raw.antiReupCut !== undefined
      ? Boolean(raw.antiReupCut)
      : cutMode === 'full_video' && raw.antiReupLevel !== 'light' && raw.antiReupLevel !== 'standard',
    // Full videos: hook banner only during the first seconds instead of covering the whole episode.
    overlayDurationSec: cutMode === 'full_video' ? 6 : 0,
    // Series episode controls (1 episode per run): strip copyrighted Opening/Ending + consistent episode branding.
    seriesName: String(raw.seriesName || '').trim().slice(0, 80),
    episodeNumber: Math.max(0, Math.min(9999, Math.floor(Number(raw.episodeNumber) || 0))),
    trimIntroSec: Math.max(0, Math.min(600, Number(raw.trimIntroSec) || 0)),
    trimOutroSec: Math.max(0, Math.min(600, Number(raw.trimOutroSec) || 0)),
    extraContext: String(raw.extraContext || '').trim().slice(0, 1200),
    autoRenameSeo: raw.autoRenameSeo !== false,
    autoThumbnail: raw.autoThumbnail !== false,
    publishAccountId: String(raw.publishAccountId || '').trim(),
    publishPlatform: String(raw.publishPlatform || 'youtube').trim(),
    publishPrivacy: ['public', 'unlisted', 'private'].includes(raw.publishPrivacy) ? raw.publishPrivacy : 'unlisted',
    publishAfterMinutes: Math.max(0, Number(raw.publishAfterMinutes) || 0),
    playlistId: String(raw.playlistId || '').trim().slice(0, 120),
  };
}

/** Extract a lightweight WAV slice [start, end] so Demucs + speaker detection only process the chosen clip window. */
function extractAudioSlice(inputPath, startSec, endSec, outWavPath) {
  const settings = loadSettings();
  ensureDir(path.dirname(outWavPath));
  const dur = Math.max(1, endSec - startSec);
  const args = [
    '-y',
    ...(startSec > 0.05 ? ['-ss', startSec.toFixed(3)] : []),
    '-i',
    inputPath,
    '-t',
    dur.toFixed(3),
    '-vn',
    '-ac',
    '2',
    '-ar',
    '44100',
    '-c:a',
    'pcm_s16le',
    outWavPath,
  ];
  return new Promise((resolve, reject) => {
    execFile(settings.ffmpegPath || 'ffmpeg', args, { timeout: 120000, windowsHide: true }, (err, _out, stderr) => {
      if (err) return reject(new Error(stderr?.trim() || err.message));
      resolve(outWavPath);
    });
  });
}

function buildFactoryPlan(payload = {}) {
  const filePath = String(payload.filePath || '').trim();
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error('Vui lòng chọn video đầu vào hợp lệ.');
  }
  const options = normalizeFactoryOptions(payload);
  return { filePath, options };
}

function serializeRun(run) {
  return {
    id: run.id,
    title: run.title,
    filePath: run.filePath,
    status: run.status,
    stage: run.stage,
    stepIndex: run.stepIndex || 1,
    progress: Number(run.progress) || 0,
    error: run.error || null,
    options: run.options,
    outputs: run.outputs || [],
    logs: (run.logs || []).slice(-80),
    createdAt: run.createdAt,
    finishedAt: run.finishedAt || null,
  };
}

function startFactoryRun(payload = {}) {
  const { filePath, options } = buildFactoryPlan(payload);
  const id = `fac_${crypto.randomBytes(4).toString('hex')}`;
  const run = {
    id,
    title: path.basename(filePath),
    filePath,
    status: 'running',
    stage: 'Khởi tạo dây chuyền 1-Click...',
    stepIndex: 1,
    progress: 2,
    error: null,
    cancelled: false,
    activeShortsJobId: null,
    activeEditorJobId: null,
    options,
    outputs: [],
    logs: [`[Bắt đầu] Xưởng 1-Click: "${path.basename(filePath)}" (${options.cutMode === 'top_shorts' ? `Top ${options.topCount} Shorts` : 'Full Video'} • ${options.targetLang === 'keep' ? 'Giữ tiếng gốc' : options.targetLang} • Anti-Reup ${options.antiReup ? options.antiReupLevel.toUpperCase() : 'OFF'}).`],
    createdAt: new Date().toISOString(),
    finishedAt: null,
  };
  factoryRuns.set(id, run);
  persistRuns();
  executeFactoryRun(run);
  return serializeRun(run);
}

async function executeFactoryRun(run) {
  const o = run.options;
  const log = (msg) => {
    run.logs.push(msg);
    if (run.logs.length > 200) run.logs.shift();
    persistRuns();
  };
  const setProgress = (stepIndex, pct, stage) => {
    run.stepIndex = stepIndex;
    run.progress = Math.max(run.progress, Math.min(99, Math.round(pct)));
    run.stage = stage;
    persistRuns();
  };
  const checkAlive = () => {
    if (run.cancelled) throw new Error('CANCELLED_BY_OPERATOR');
  };

  let preSlicedFullWav = '';
  try {
    // ---------------- STEP 1: Probe & Auto-Shorts Selection / Transcript ----------------
    setProgress(1, 6, 'Bước 1/5 • Đang đo thời lượng & phân tích cao trào video...');
    let mediaInfo = { duration: 60, width: 1920, height: 1080, hasAudio: true };
    try {
      mediaInfo = await probeMedia(run.filePath);
    } catch (e) {
      log(`  ⚠ Không đọc được ffprobe (${e.message}) — tiếp tục với cấu hình mặc định.`);
    }
    checkAlive();

    const totalDur = Math.max(2, Number(mediaInfo.duration) || 60);
    let selectedClips = [];
    let fullCues = [];
    let cuesAlreadyRebased = false;

    const isAlreadyShort = totalDur <= o.maxLen + 8;
    if (o.cutMode === 'full_video' || isAlreadyShort) {
      const trimIn = o.cutMode === 'full_video' ? Math.min(o.trimIntroSec || 0, Math.max(0, totalDur - 5)) : 0;
      const trimOut = o.cutMode === 'full_video' ? Math.max(0, o.trimOutroSec || 0) : 0;
      const effEnd = Math.max(trimIn + 2, totalDur - trimOut);
      const hasTrim = trimIn > 0.25 || effEnd < totalDur - 0.5;
      selectedClips = [{ id: 'clip_01', rank: 1, start: trimIn, end: effEnd, score: 100, title: '', transcript: '' }];
      log(
        `  ✓ ${o.cutMode === 'full_video' ? 'Chế độ Phim Bộ / Full Video' : `Video gốc dài ${totalDur.toFixed(1)}s (đã chuẩn thời lượng ngắn)`}` +
          `${hasTrim ? ` • Đã cắt bỏ Opening ${trimIn.toFixed(0)}s / Ending ${trimOut.toFixed(0)}s` : ''} → khung [${trimIn.toFixed(1)}s → ${effEnd.toFixed(1)}s].`
      );
      if (mediaInfo.hasAudio !== false && (o.targetLang !== 'keep' || o.burnSubtitles)) {
        setProgress(1, 16, 'Bước 1/5 • Đang bóc lời thoại gốc (Whisper STT)...');
        let sttInput = run.filePath;
        if (hasTrim) {
          try {
            ensureDir(FACTORY_TEMP_DIR);
            preSlicedFullWav = path.join(FACTORY_TEMP_DIR, `trim_${run.id}.wav`);
            await extractAudioSlice(run.filePath, trimIn, effEnd, preSlicedFullWav);
            sttInput = preSlicedFullWav;
            cuesAlreadyRebased = true;
          } catch (sliceErr) {
            log(`  ⚠ Không cắt trước đoạn âm thanh Intro/Outro (${sliceErr.message}) — chạy STT trên video gốc.`);
            preSlicedFullWav = '';
            cuesAlreadyRebased = false;
          }
        }
        try {
          const stt = await transcribeMedia({ filePath: sttInput, model: 'small', language: 'auto', mode: 'auto' });
          fullCues = parseSrt(stt.srt);
          log(`  ✓ Đã bóc ${fullCues.length} câu thoại gốc (${stt.provider}).`);
        } catch (sttErr) {
          log(`  ⚠ Bỏ qua STT tự động (${sttErr.message}). Vẫn tiếp tục dựng Anti-Reup + Bộ Kit 15 Bước.`);
        }
      }
    } else {
      setProgress(1, 12, `Bước 1/5 • Đang dò chuyển cảnh, âm lượng & chọn Top ${o.topCount} đoạn cao trào...`);
      const sj = startShortsAnalysis({
        filePath: run.filePath,
        minLen: o.minLen,
        maxLen: o.maxLen,
        maxClips: Math.max(o.topCount + 2, 5),
        transcribe: true,
        sttModel: 'small',
        useAi: true,
        language: o.metaLang === 'en' ? 'en' : 'vi',
      });
      run.activeShortsJobId = sj.id;
      persistRuns();
      const doneShorts = await waitForShortsJob(sj.id, STEP_TIMEOUT_MS);
      run.activeShortsJobId = null;
      checkAlive();
      if (doneShorts.srtPath && fs.existsSync(doneShorts.srtPath)) {
        fullCues = parseSrt(fs.readFileSync(doneShorts.srtPath, 'utf8'));
      }
      selectedClips = (doneShorts.candidates || []).slice(0, o.topCount);
      if (!selectedClips.length) {
        selectedClips = [{ id: 'clip_01', rank: 1, start: 0, end: Math.min(totalDur, o.maxLen), score: 80, title: '', transcript: '' }];
      }
      log(`  ✓ Đã chốt ${selectedClips.length} đoạn cao trào điểm cao nhất (${selectedClips.map((c) => `#${c.rank} [${c.start.toFixed(1)}s-${c.end.toFixed(1)}s]`).join(', ')}).`);
    }

    const isPortrait = o.resolution === '1080x1920';
    const totalClips = selectedClips.length;

    for (let idx = 0; idx < totalClips; idx++) {
      checkAlive();
      const clip = selectedClips[idx];
      const clipTag = totalClips > 1 ? ` (Clip ${idx + 1}/${totalClips})` : '';
      const basePct = 25 + Math.round((idx / totalClips) * 70);
      const spanPct = 70 / totalClips;

      const clipStart = Math.max(0, Number(clip.start) || 0);
      const clipEnd = Math.max(clipStart + 1.5, Number(clip.end) || totalDur);
      const isSliced = clipStart > 0.25 || clipEnd < totalDur - 0.5;
      const clipCues = fullCues.length ? (cuesAlreadyRebased ? fullCues : sliceCues(fullCues, clipStart, clipEnd)) : [];
      const clipTranscriptText = clipCues.map((c) => c.text).join(' ').trim() || String(clip.transcript || '');

      // ---------------- STEP 2: AI Dubbing / Subtitle Translation ----------------
      let dubAudioPath = '';
      let dubHasBg = false;
      let dubProviderLabel = '';
      let renderCues = clipCues.map((c) => ({ startSec: c.start, endSec: c.end, text: c.text }));
      let tempSliceWav = '';
      let audioReport = null;
      let dubAttempted = false;

      if (o.targetLang !== 'keep' && mediaInfo.hasAudio !== false && (clipCues.length > 0 || !isSliced || Boolean(preSlicedFullWav))) {
        dubAttempted = true;
        setProgress(2, basePct + spanPct * 0.12, `Bước 2/5 • Đang dịch & lồng tiếng AI sang ${o.targetLang}${clipTag}...`);
        try {
          let mediaForDub = run.filePath;
          if (preSlicedFullWav && fs.existsSync(preSlicedFullWav)) {
            mediaForDub = preSlicedFullWav;
          } else if (isSliced) {
            ensureDir(FACTORY_TEMP_DIR);
            tempSliceWav = path.join(FACTORY_TEMP_DIR, `slice_${run.id}_${idx + 1}.wav`);
            await extractAudioSlice(run.filePath, clipStart, clipEnd, tempSliceWav);
            mediaForDub = tempSliceWav;
          }
          const dub = await createAiDubbing({
            videoPath: mediaForDub,
            sourceSrt: clipCues.length ? buildSrt(clipCues) : '',
            sourceLang: 'auto',
            targetLang: o.targetLang,
            voice: o.voice,
            provider: o.voice.startsWith('capcut-') ? 'capcut' : 'edge',
            multiSpeaker: o.multiSpeaker,
            keepBackground: o.keepBackground,
            addDubSub: true,
          });
          dubAudioPath = dub.mixedAudioPath || dub.audioPath || '';
          dubHasBg = Boolean(dub.mixedAudioPath);
          dubProviderLabel = dub.ttsProvider || o.voice;
          if (Array.isArray(dub.cues) && dub.cues.length > 0) {
            renderCues = dub.cues.map((c) => ({ startSec: c.startSec, endSec: c.endSec, text: c.text }));
          } else if (dub.dubbedSrt) {
            renderCues = parseSrt(dub.dubbedSrt).map((c) => ({ startSec: c.start, endSec: c.end, text: c.text }));
          }
          log(`  ✓ Lồng tiếng ${findLanguage(o.targetLang).label} hoàn tất${clipTag} (${renderCues.length} câu • ${dubProviderLabel}).`);
          if (dub.syncReport) {
            audioReport = dub.syncReport;
            log(`  ${audioReport.needsReview ? '⚠' : '✓'} Kiểm tra tiếng${clipTag}: ${audioReport.summary}`);
          }
          for (const w of (dub.warnings || []).slice(0, 6)) log(`    • ${w}`);
        } catch (dubErr) {
          audioReport = {
            totalLines: clipCues.length,
            timed: false,
            missingLines: clipCues.length,
            overlapLines: 0,
            googleFallbackLines: 0,
            fastLines: 0,
            shortenedLines: 0,
            backgroundSeparated: null,
            needsReview: true,
            summary: `CẦN KIỂM TRA: Lồng tiếng thất bại (${String(dubErr.message || dubErr).slice(0, 140)}) — video giữ tiếng gốc.`,
            issues: [],
          };
          log(`  ⚠ Lồng tiếng AI gặp lỗi (${dubErr.message}) — chuyển sang dịch phụ đề / giữ âm thanh gốc.`);
          if (clipCues.length > 0) {
            try {
              const tr = await translateSrt({
                content: buildSrt(clipCues),
                targetLang: findLanguage(o.targetLang).llmName,
                mode: 'online',
                provider: 'auto',
              });
              renderCues = parseSrt(tr.translated).map((c) => ({ startSec: c.start, endSec: c.end, text: c.text }));
            } catch {
              // keep original cues
            }
          }
        } finally {
          if (tempSliceWav && fs.existsSync(tempSliceWav)) {
            try { fs.unlinkSync(tempSliceWav); } catch { /* ignore */ }
          }
        }
      }

      checkAlive();

      if (!dubAttempted && o.targetLang !== 'keep') {
        audioReport = {
          totalLines: 0,
          timed: false,
          missingLines: 0,
          overlapLines: 0,
          googleFallbackLines: 0,
          fastLines: 0,
          shortenedLines: 0,
          backgroundSeparated: null,
          needsReview: true,
          summary: mediaInfo.hasAudio === false
            ? 'CẦN KIỂM TRA: Video không có âm thanh — không lồng tiếng được.'
            : 'CẦN KIỂM TRA: Không bóc được lời thoại trong đoạn này — video giữ tiếng gốc.',
          issues: [],
        };
        log(`  ⚠ ${audioReport.summary}`);
      }

      // ---------------- STEP 3: 15-Step YouTube A-Z Kit (feeds Hook Title + SEO Slug + Thumbnail!) ----------------
      setProgress(3, basePct + spanPct * 0.42, `Bước 3/5 • Đang dựng Bộ Kit Xuất Bản 15 Bước YouTube A–Z (${o.metaLang.toUpperCase()})${clipTag}...`);
      const combinedContext = [
        o.extraContext,
        renderCues.length ? renderCues.map((c) => c.text).join(' ').slice(0, 2400) : clipTranscriptText,
      ]
        .filter(Boolean)
        .join('\n');

      const kit = await suggestMetadata({
        filePath: run.filePath,
        platform: ['youtube', 'tiktok', 'facebook'].includes(o.publishPlatform) ? o.publishPlatform : 'youtube',
        language: o.metaLang,
        seriesName: o.seriesName || '',
        episodeNumber: o.episodeNumber || 0,
        extraContext: combinedContext,
        transcribe: false,
      });
      const hookTitle = kit.titles?.[0] || clip.title || path.parse(run.filePath).name;
      log(`  ✓ Bộ Kit 15 Bước xong${clipTag}: Tiêu đề #1 "${hookTitle}" • Từ khóa "${kit.primaryKeyword || ''}".`);

      checkAlive();

      // ---------------- STEP 4: Multi-Layer FFmpeg Render + Anti-Reup Pro + SEO Rename + Thumbnail ----------------
      setProgress(4, basePct + spanPct * 0.58, `Bước 4/5 • Đang render FFmpeg (${o.resolution} • Che Sub • Anti-Reup Pro)${clipTag}...`);
      await primeSourceInfo(run.filePath);
      const editJob = startEdit({
        action: 'studio_export',
        inputPath: run.filePath,
        startTime: isSliced ? secToTc(clipStart) : undefined,
        endTime: isSliced ? secToTc(clipEnd) : undefined,
        resolution: o.resolution,
        aspectFill: isPortrait ? o.aspectFill : 'fit',
        cheSub: o.cheSub,
        filterPreset: o.filterPreset,
        watermarkOn: Boolean(o.watermarkText),
        watermarkText: o.watermarkText,
        overlayText: o.overlayHookTitle ? wrapTitle(sanitizeOverlayText(hookTitle), isPortrait ? 20 : 34, 2) : '',
        overlayFontSize: isPortrait ? 52 : 42,
        overlayY: 8,
        overlayColor: '#fde047',
        overlayDurationSec: o.overlayDurationSec || undefined,
        voiceoverPath: dubAudioPath || undefined,
        replaceOriginalAudio: Boolean(dubAudioPath) && dubHasBg,
        volume: dubAudioPath && !dubHasBg ? 0.22 : mediaInfo.hasAudio === false ? 0 : 1.0,
        muteOriginal: mediaInfo.hasAudio === false,
        subtitleCues: o.burnSubtitles && renderCues.length ? renderCues : undefined,
        subtitleStyle: {
          fontName: 'Arial',
          fontSize: isPortrait ? 34 : 26,
          fontColor: '#fde047',
          outlineColor: '#000000',
          marginV: isPortrait ? 108 : 44,
        },
        antiReup: o.antiReup,
        antiReupLevel: o.antiReupLevel,
        antiReupAudio: o.antiReupAudio,
        antiReupCut: o.antiReupCut,
        outputSuffix: totalClips > 1 ? `_part${idx + 1}` : '_reup',
      });
      run.activeEditorJobId = editJob.id;
      persistRuns();

      const rendered = await waitForEditorJob(editJob.id, STEP_TIMEOUT_MS);
      run.activeEditorJobId = null;
      checkAlive();

      let finalVideoPath = rendered.outputPath;
      if (o.autoRenameSeo && kit.seoFilename && fs.existsSync(finalVideoPath)) {
        try {
          const desiredSlug = totalClips > 1
            ? kit.seoFilename.replace(/\.mp4$/i, `-parte-${idx + 1}.mp4`)
            : kit.seoFilename;
          const renamed = renameSeoMediaFile({ filePath: finalVideoPath, newName: desiredSlug });
          finalVideoPath = renamed.path;
          kit.seoFilename = renamed.name;
          log(`  ✓ Bước 13 SEO Thô: Đã đổi tên file thật → ${renamed.name}`);
        } catch (renErr) {
          log(`  ⚠ Không đổi tên SEO được (${renErr.message}) — giữ tên ${path.basename(finalVideoPath)}.`);
        }
      }

      let thumbnailPath = '';
      if (o.autoThumbnail && fs.existsSync(finalVideoPath)) {
        setProgress(4, basePct + spanPct * 0.85, `Bước 4/5 • Đang trích cảnh đẹp nhất & đóng chữ Thumbnail${clipTag}...`);
        try {
          const candRes = await extractThumbnailCandidates({ filePath: finalVideoPath, count: 4 });
          const pickFrame = candRes.frames?.[Math.min(1, (candRes.frames?.length || 1) - 1)] || candRes.frames?.[0];
          if (pickFrame?.path && fs.existsSync(pickFrame.path)) {
            const thumb = await renderThumbnail({
              framePath: pickFrame.path,
              title: hookTitle,
              subtitle: kit.seriesBadge || (kit.primaryKeyword ? `🔥 ${kit.primaryKeyword.toUpperCase()}` : ''),
              style: 'gradient',
              size: isPortrait ? '1080x1920' : '1280x720',
              textColor: '#fde047',
              strokeColor: '#000000',
              subtitleColor: '#ffffff',
              position: 'bottom',
            });
            thumbnailPath = thumb.path;
            log(`  ✓ Bước 2 Thumbnail: Đã xuất ảnh bìa → ${thumb.name}`);
          }
        } catch (thErr) {
          log(`  ⚠ Bỏ qua vẽ Thumbnail tự động (${thErr.message}).`);
        }
      }

      // ---------------- STEP 5: Optional Auto-Publish ----------------
      let publishInfo = null;
      if (o.publishAccountId && audioReport && audioReport.needsReview) {
        log(`  ⚠ Không tự đăng${clipTag}: video CẦN KIỂM TRA tiếng — nghe lại rồi đăng tay.`);
      } else if (o.publishAccountId && fs.existsSync(finalVideoPath)) {
        setProgress(5, basePct + spanPct * 0.94, `Bước 5/5 • Đang đẩy lên kênh xuất bản${clipTag}...`);
        try {
          const spacingMin = o.publishAfterMinutes > 0 ? o.publishAfterMinutes + idx * 120 : 0;
          const publishAt = spacingMin > 0 ? new Date(Date.now() + spacingMin * 60 * 1000).toISOString() : '';
          const pubLang = kit.publishGuide?.audioLanguage || o.metaLang;
          const pubJob = enqueuePublish({
            platform: o.publishPlatform,
            accountId: o.publishAccountId,
            filePath: finalVideoPath,
            title: hookTitle,
            description: kit.description,
            tags: kit.tags,
            privacy: o.publishPrivacy,
            categoryId: '24',
            language: pubLang,
            audioLanguage: pubLang,
            playlistId: o.playlistId || '',
            thumbnailPath: thumbnailPath || '',
            publishAt,
            source: { kind: 'factory', runId: run.id, clipIndex: idx + 1 },
          });
          publishInfo = { jobId: pubJob.id, status: pubJob.status, scheduledFor: pubJob.holdUntil || null };
          log(`  ✓ Bước 14–15 Xuất bản: Đã đưa vào hàng đợi đăng (${pubJob.id} • ngôn ngữ ${pubLang}).`);
        } catch (pubErr) {
          log(`  ⚠ Không xếp hàng đăng tự động được: ${pubErr.message}`);
        }
      }

      run.outputs.push({
        clipIndex: idx + 1,
        start: Number(clipStart.toFixed(2)),
        end: Number(clipEnd.toFixed(2)),
        videoPath: finalVideoPath,
        videoName: path.basename(finalVideoPath),
        thumbnailPath,
        dubProvider: dubProviderLabel || null,
        antiReupLevel: o.antiReup ? o.antiReupLevel : null,
        audioReport,
        needsReview: Boolean(audioReport && audioReport.needsReview),
        kit,
        publish: publishInfo,
      });
      persistRuns();
    }

    if (preSlicedFullWav && fs.existsSync(preSlicedFullWav)) {
      try { fs.unlinkSync(preSlicedFullWav); } catch { /* ignore */ }
    }

    run.status = 'done';
    run.stepIndex = 5;
    run.progress = 100;
    const reviewCount = run.outputs.filter((x) => x.needsReview).length;
    run.stage = reviewCount
      ? `Hoàn tất — ${reviewCount}/${run.outputs.length} video CẦN KIỂM TRA tiếng trước khi đăng`
      : `Hoàn tất trọn gói (${run.outputs.length} video thành phẩm + Bộ Kit 15 Bước)`;
    run.finishedAt = new Date().toISOString();
    log(reviewCount
      ? `[Hoàn tất] ${run.outputs.length} video — ${reviewCount} video cần nghe kiểm tra (xem báo cáo tiếng từng video).`
      : `[Hoàn tất] Đã xuất xưởng ${run.outputs.length} video hoàn chỉnh sẵn sàng lên kênh!`);
    persistRuns();
  } catch (err) {
    if (run.cancelled || String(err?.message || '').includes('CANCELLED_BY_OPERATOR')) {
      run.status = 'cancelled';
      run.stage = 'Đã hủy bởi Operator';
      run.finishedAt = new Date().toISOString();
      log('[Hủy] Đã dừng dây chuyền 1-Click.');
    } else {
      run.status = 'error';
      run.error = err?.message || String(err);
      run.stage = 'Gặp lỗi';
      run.finishedAt = new Date().toISOString();
      log(`[Lỗi] ${run.error}`);
    }
    persistRuns();
  } finally {
    if (preSlicedFullWav && fs.existsSync(preSlicedFullWav)) {
      try { fs.unlinkSync(preSlicedFullWav); } catch { /* ignore */ }
    }
  }
}

function listFactoryRuns() {
  return Array.from(factoryRuns.values())
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(serializeRun);
}

function getFactoryRun(id) {
  const run = factoryRuns.get(String(id || ''));
  return run ? serializeRun(run) : null;
}

function controlFactoryRun(id, action) {
  const run = factoryRuns.get(String(id || ''));
  if (!run) return null;
  if (action === 'cancel') {
    run.cancelled = true;
    if (run.activeShortsJobId) {
      try { controlShortsJob(run.activeShortsJobId, 'cancel'); } catch { /* ignore */ }
    }
    if (run.activeEditorJobId) {
      try { cancelEditorJob(run.activeEditorJobId); } catch { /* ignore */ }
    }
    if (run.status === 'running' || run.status === 'queued') {
      run.status = 'cancelled';
      run.stage = 'Đã hủy';
      run.finishedAt = new Date().toISOString();
      run.logs.push('[Hủy] Đã dừng theo lệnh Operator.');
      persistRuns();
    }
    return serializeRun(run);
  }
  if (action === 'remove') {
    if (run.status === 'running') controlFactoryRun(id, 'cancel');
    factoryRuns.delete(run.id);
    persistRuns();
    return { ok: true };
  }
  return null;
}

function restoreFactoryRuns() {
  for (const saved of factoryStore.load()) {
    if (!saved || !saved.id || factoryRuns.has(saved.id)) continue;
    if (saved.status === 'running' || saved.status === 'queued') {
      saved.status = 'error';
      saved.error = INTERRUPTED_NOTE;
      saved.stage = 'Gián đoạn do khởi động lại';
      saved.logs = [...(saved.logs || []), INTERRUPTED_NOTE];
    }
    factoryRuns.set(saved.id, saved);
  }
}

restoreFactoryRuns();

module.exports = {
  normalizeFactoryOptions,
  buildFactoryPlan,
  startFactoryRun,
  listFactoryRuns,
  getFactoryRun,
  controlFactoryRun,
};
