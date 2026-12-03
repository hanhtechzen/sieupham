// Small FFmpeg helpers shared by audio separation, speaker detection and karaoke export.
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const { loadSettings } = require('./config');

const FFMPEG_MISSING_MSG =
  'Không tìm thấy FFmpeg. Hãy cài FFmpeg hoặc chỉ đúng đường dẫn ffmpeg.exe trong Thiết lập chung rồi thử lại.';

function ffmpegBin() {
  return loadSettings().ffmpegPath || 'ffmpeg';
}

function ffprobeBin() {
  const ff = ffmpegBin();
  if (/ffmpeg(\.exe)?$/i.test(ff)) {
    const cand = ff.replace(/ffmpeg(\.exe)?$/i, (_m, ext) => `ffprobe${ext || ''}`);
    if (cand === 'ffprobe' || fs.existsSync(cand)) return cand;
  }
  return 'ffprobe';
}

let ffmpegCheck = { at: 0, bin: '', ok: false };
/** Resolves true when the configured FFmpeg binary runs (cached for 60s). */
function ffmpegAvailable() {
  const bin = ffmpegBin();
  if (ffmpegCheck.bin === bin && Date.now() - ffmpegCheck.at < 60000) return Promise.resolve(ffmpegCheck.ok);
  return new Promise((resolve) => {
    execFile(bin, ['-hide_banner', '-version'], { timeout: 8000, windowsHide: true }, (err) => {
      ffmpegCheck = { at: Date.now(), bin, ok: !err };
      resolve(!err);
    });
  });
}

function runFfmpeg(args, timeoutMs = 600000) {
  return new Promise((resolve, reject) => {
    execFile(ffmpegBin(), args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        if (err.code === 'ENOENT') return reject(new Error(FFMPEG_MISSING_MSG));
        const tail = String(stderr || '').trim().split(/\r?\n/).slice(-4).join(' | ');
        return reject(new Error(`FFmpeg lỗi: ${tail || err.message}`));
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

/** Number of channels of the first audio stream (0 = no audio stream, null = ffprobe unavailable). */
function probeAudioChannels(filePath) {
  return new Promise((resolve) => {
    execFile(
      ffprobeBin(),
      ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=channels', '-of', 'default=noprint_wrappers=1:nokey=1', filePath],
      { timeout: 15000, windowsHide: true },
      (err, stdout) => {
        if (err) return resolve(null);
        const n = parseInt(String(stdout || '').trim(), 10);
        resolve(Number.isFinite(n) ? n : 0);
      }
    );
  });
}

/** Decodes any media file to mono signed 16-bit PCM at `sampleRate`, returned as Int16Array. */
function decodeMonoPcm(filePath, sampleRate = 8000, timeoutMs = 600000) {
  return new Promise((resolve, reject) => {
    const args = ['-nostdin', '-v', 'error', '-i', filePath, '-vn', '-ac', '1', '-ar', String(sampleRate), '-f', 's16le', '-acodec', 'pcm_s16le', '-'];
    const child = spawn(ffmpegBin(), args, { windowsHide: true });
    const chunks = [];
    let errText = '';
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on('data', (c) => chunks.push(c));
    child.stderr.on('data', (c) => { errText += c.toString('utf8'); });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err.code === 'ENOENT' ? new Error(FFMPEG_MISSING_MSG) : err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const buf = Buffer.concat(chunks);
      if (code !== 0 || buf.length < 2) return reject(new Error(`FFmpeg giải mã âm thanh thất bại: ${errText.trim().slice(-300)}`));
      const even = buf.length - (buf.length % 2);
      const copy = Buffer.alloc(even);
      buf.copy(copy, 0, 0, even);
      resolve(new Int16Array(copy.buffer, copy.byteOffset, even / 2));
    });
  });
}

module.exports = { FFMPEG_MISSING_MSG, ffmpegBin, ffprobeBin, ffmpegAvailable, runFfmpeg, probeAudioChannels, decodeMonoPcm };
