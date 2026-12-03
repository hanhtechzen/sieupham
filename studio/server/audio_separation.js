// Vocal / background separation for dubbing.
// Tier 1: Demucs (python worker, --two-stems=vocals) when importable.
// Tier 2: FFmpeg centre-channel cancellation (stereo only, approximate).
const fs = require('fs');
const path = require('path');
const { loadSettings, DATA_DIR, ensureDir } = require('./config');
const { getExportsDir } = require('./editor');
const { ffmpegAvailable, runFfmpeg, probeAudioChannels, FFMPEG_MISSING_MSG } = require('./audio_utils');

const TEMP_DIR = path.join(DATA_DIR, 'temp');
// Lazy to avoid a require cycle (voiceover.js uses this module).
const voiceover = () => require('./voiceover');

const BASS_CUTOFF_HZ = 120;

/**
 * Filtergraph for the no-ML fallback. Vocals are usually mixed dead-centre (equal in L and R), so
 * L-R removes them together with everything else panned centre (often kick, bass, snare). The low
 * band is therefore taken from the untouched mix so the track keeps its bass. The side signal is
 * written identically to both channels (not the classic anti-phase c0-c1 / c1-c0 pair) so the stem
 * does not vanish when a phone speaker or a later step folds it down to mono.
 */
function buildCenterCancelFilter({ bassCutoff = BASS_CUTOFF_HZ } = {}) {
  return [
    '[0:a]aformat=channel_layouts=stereo,asplit=2[full][hi]',
    `[full]lowpass=f=${bassCutoff},lowpass=f=${bassCutoff}[bass]`,
    `[hi]highpass=f=${bassCutoff},highpass=f=${bassCutoff},pan=stereo|c0=0.7*c0-0.7*c1|c1=0.7*c0-0.7*c1[side]`,
    '[bass][side]amix=inputs=2:duration=longest:normalize=0,equalizer=f=2800:t=q:w=1.2:g=-2,alimiter=limit=0.95[bg]',
  ].join(';');
}

function buildCenterCancelArgs(inputPath, outputPath, opts = {}) {
  return [
    '-y', '-nostdin', '-i', inputPath, '-vn',
    '-filter_complex', buildCenterCancelFilter(opts),
    '-map', '[bg]', '-ar', '44100', '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '192k',
    outputPath,
  ];
}

/** Mean level (dBFS) of L-R. Very low => the "stereo" file is really dual mono and cancellation would leave only bass. */
async function measureSideLevelDb(inputPath) {
  const { stderr } = await runFfmpeg(
    ['-nostdin', '-i', inputPath, '-vn', '-t', '600', '-af', 'aformat=channel_layouts=stereo,pan=mono|c0=c0-c1,volumedetect', '-f', 'null', '-'],
    300000
  );
  const m = stderr.match(/mean_volume:\s*(-?[\d.]+|-inf) dB/);
  if (!m) return null;
  return m[1] === '-inf' ? -Infinity : Number(m[1]);
}

async function runDemucs(filePath, outDir) {
  const { runPythonWorker } = voiceover();
  ensureDir(TEMP_DIR);
  ensureDir(outDir);
  let src = filePath;
  let tmpWav = '';
  // Demucs reads through FFmpeg anyway; pre-extract a plain WAV so video containers never trip it up.
  if (await ffmpegAvailable()) {
    tmpWav = path.join(TEMP_DIR, `demucs_src_${Date.now()}.wav`);
    await runFfmpeg(['-y', '-nostdin', '-i', filePath, '-vn', '-ac', '2', '-ar', '44100', '-c:a', 'pcm_s16le', tmpWav], 600000);
    src = tmpWav;
  }
  const payloadFile = path.join(TEMP_DIR, `demucs_${Date.now()}.json`);
  fs.writeFileSync(payloadFile, JSON.stringify({ input: src, out_dir: outDir, model: 'htdemucs' }), 'utf8');
  try {
    return await runPythonWorker('demucs', ['--input', payloadFile], 45 * 60 * 1000);
  } finally {
    try { fs.unlinkSync(payloadFile); } catch { /* ignore */ }
    if (tmpWav) {
      try { fs.unlinkSync(tmpWav); } catch { /* ignore */ }
    }
  }
}

/**
 * Splits a media file into a background (music + SFX) stem and, with Demucs, a vocals stem.
 * Never fakes success: when no tier can run, `backgroundPath` is empty and `message` says why.
 * @returns {Promise<{backgroundPath: string, vocalsPath?: string, provider: string, approximate: boolean, message?: string, notes: string[]}>}
 */
async function separateAudio({ filePath, outputDir = '', useDemucs = true } = {}) {
  if (!filePath || !fs.existsSync(filePath)) throw new Error('Tệp media cần tách giọng không tồn tại.');
  const targetDir = outputDir && String(outputDir).trim() ? String(outputDir).trim() : getExportsDir();
  ensureDir(targetDir);
  const base = path.parse(filePath).name.replace(/[^\w\-]+/g, '_').slice(0, 60) || 'media';
  const stamp = Date.now().toString().slice(-6);
  const notes = [];

  // Tier 1: Demucs
  if (useDemucs) {
    const { probeLocalAiCapabilities } = voiceover();
    let caps = await probeLocalAiCapabilities();
    if (!caps.demucs) caps = await probeLocalAiCapabilities(true);
    if (caps.demucs) {
      const outDir = path.join(targetDir, `stems_${base}_${stamp}`);
      try {
        const res = await runDemucs(filePath, outDir);
        return {
          backgroundPath: res.backgroundPath,
          vocalsPath: res.vocalsPath || undefined,
          provider: res.provider || 'demucs',
          approximate: false,
          notes,
        };
      } catch (e) {
        notes.push(`Demucs lỗi, chuyển sang FFmpeg: ${String(e.message || e).slice(0, 200)}`);
      }
    } else {
      notes.push('Chưa cài Demucs (pip install demucs) — dùng phương pháp khử kênh giữa bằng FFmpeg (gần đúng).');
    }
  }

  // Tier 2: FFmpeg centre-channel cancellation
  if (!(await ffmpegAvailable())) {
    return { backgroundPath: '', provider: 'none', approximate: true, message: FFMPEG_MISSING_MSG, notes };
  }
  const channels = await probeAudioChannels(filePath);
  if (channels === 0) {
    return { backgroundPath: '', provider: 'none', approximate: true, message: 'Tệp này không có luồng âm thanh để tách.', notes };
  }
  if (channels === 1) {
    return {
      backgroundPath: '',
      provider: 'none',
      approximate: true,
      message:
        'Âm thanh nguồn là mono nên không thể tách nhạc nền bằng FFmpeg (cần stereo). Cài Demucs (pip install demucs) để tách bằng AI.',
      notes,
    };
  }
  try {
    const sideDb = await measureSideLevelDb(filePath);
    if (sideDb !== null && sideDb < -55) {
      return {
        backgroundPath: '',
        provider: 'none',
        approximate: true,
        message:
          'Hai kênh trái/phải gần như giống hệt nhau (thực chất là mono) nên khử kênh giữa sẽ xóa luôn nhạc nền. Cài Demucs (pip install demucs) để tách bằng AI.',
        notes,
      };
    }
  } catch (e) {
    notes.push(`Không đo được độ rộng stereo: ${String(e.message || e).slice(0, 120)}`);
  }
  const outPath = path.join(targetDir, `${base}_nhacnen_${stamp}.mp3`);
  await runFfmpeg(buildCenterCancelArgs(filePath, outPath), 20 * 60 * 1000);
  notes.push(
    'Nhạc nền được tách gần đúng bằng cách khử phần âm thanh ở giữa (lời thoại thường nằm giữa). Có thể còn sót tiếng nói hoặc mất một phần nhạc/tiếng động đặt ở giữa.'
  );
  return { backgroundPath: outPath, provider: 'ffmpeg-center-cancel', approximate: true, notes };
}

/** Mix the dub master over the background stem at full level (no ducking). */
async function mixDubOverBackground(dubPath, backgroundPath, outputPath, { backgroundVolume = 1, dubVolume = 1 } = {}) {
  const filter = [
    `[0:a]aresample=44100,aformat=channel_layouts=stereo,volume=${Number(backgroundVolume).toFixed(2)}[bg]`,
    `[1:a]aresample=44100,aformat=channel_layouts=stereo,volume=${Number(dubVolume).toFixed(2)}[dub]`,
    '[bg][dub]amix=inputs=2:duration=longest:normalize=0,alimiter=limit=0.97[out]',
  ].join(';');
  await runFfmpeg(
    ['-y', '-nostdin', '-i', backgroundPath, '-i', dubPath, '-filter_complex', filter, '-map', '[out]', '-ar', '44100', '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '192k', outputPath],
    20 * 60 * 1000
  );
  return outputPath;
}

/** What separation tier would run right now (for UI hints). */
async function separationCapabilities() {
  const { probeLocalAiCapabilities } = voiceover();
  const caps = await probeLocalAiCapabilities();
  const ffmpeg = await ffmpegAvailable();
  return {
    ffmpeg,
    demucs: Boolean(caps.demucs),
    tier: caps.demucs ? 'demucs' : ffmpeg ? 'ffmpeg-center-cancel' : 'none',
    pythonPath: loadSettings().pythonPath || 'python',
  };
}

module.exports = {
  separateAudio,
  mixDubOverBackground,
  buildCenterCancelFilter,
  buildCenterCancelArgs,
  separationCapabilities,
};
