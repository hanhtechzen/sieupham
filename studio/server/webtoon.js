// Webtoon long-strip splitter: cut very tall images into page-sized chunks at blank / uniform
// rows (gutters between panels) so they can be translated / read page by page.
// Pixels are decoded with FFmpeg to raw 8-bit grayscale; the row scan is plain Node.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { loadSettings, ensureDir } = require('./config');
const { readImageInfo } = require('./imageinfo');

/** Per-row standard deviation of an 8-bit grayscale raster (row-major, width*height bytes). */
function rowDeviation(gray, width, height) {
  if (gray.length < width * height) throw new Error('Dữ liệu ảnh xám không đủ kích thước.');
  const out = new Float32Array(height);
  for (let y = 0; y < height; y++) {
    let sum = 0;
    let sumSq = 0;
    const base = y * width;
    for (let x = 0; x < width; x++) {
      const v = gray[base + x];
      sum += v;
      sumSq += v * v;
    }
    const mean = sum / width;
    out[y] = Math.sqrt(Math.max(0, sumSq / width - mean * mean));
  }
  return out;
}

/** Runs of consecutive uniform rows: [{ start, end }] with `end` exclusive. */
function uniformRuns(rowStd, threshold) {
  const runs = [];
  let start = -1;
  for (let y = 0; y < rowStd.length; y++) {
    if (rowStd[y] <= threshold) {
      if (start < 0) start = y;
    } else if (start >= 0) {
      runs.push({ start, end: y });
      start = -1;
    }
  }
  if (start >= 0) runs.push({ start, end: rowStd.length });
  return runs;
}

/**
 * Choose cut rows so every chunk is between minHeight and maxHeight (except the last one, which is
 * whatever is left), preferring the middle of a uniform gutter close to targetHeight.
 * Returns { cuts: number[], forced: number[], segments: [{ y, h }] }.
 * `forced` lists cuts where no uniform gutter existed (cut at the quietest row instead).
 */
function findCutRows(rowStd, height, opts = {}) {
  const targetHeight = Math.max(64, Math.round(opts.targetHeight || 1600));
  const minHeight = Math.max(32, Math.round(opts.minHeight || targetHeight * 0.6));
  const maxHeight = Math.max(minHeight + 1, Math.round(opts.maxHeight || targetHeight * 1.4));
  const threshold = opts.threshold ?? 3.5;
  const minRun = opts.minRun ?? 3;
  const runs = uniformRuns(rowStd, threshold).filter((r) => r.end - r.start >= minRun);

  const cuts = [];
  const forced = [];
  let segStart = 0;
  while (height - segStart > maxHeight) {
    const lo = segStart + minHeight;
    const hi = Math.min(segStart + maxHeight, height - 1);
    const ideal = segStart + targetHeight;
    let best = null;
    for (const run of runs) {
      if (run.end <= lo || run.start > hi) continue;
      const a = Math.max(run.start, lo);
      const b = Math.min(run.end - 1, hi);
      if (b < a) continue;
      const len = run.end - run.start;
      const mid = Math.round((run.start + run.end - 1) / 2);
      const cut = Math.min(b, Math.max(a, mid));
      // Closer to the ideal height is better; a wider gutter earns a bonus (capped).
      const score = Math.abs(cut - ideal) - Math.min(len, 120) * 2;
      if (!best || score < best.score) best = { cut, score };
    }
    let cut;
    if (best) {
      cut = best.cut;
    } else {
      // No clean gutter in range: cut at the least busy row, nudged towards the ideal height.
      let bestRow = lo;
      let bestVal = Infinity;
      for (let y = lo; y <= hi; y++) {
        const v = rowStd[y] + Math.abs(y - ideal) * 0.002;
        if (v < bestVal) {
          bestVal = v;
          bestRow = y;
        }
      }
      cut = bestRow;
      forced.push(cut);
    }
    cuts.push(cut);
    segStart = cut;
  }

  const segments = [];
  let y = 0;
  for (const c of cuts) {
    segments.push({ y, h: c - y });
    y = c;
  }
  segments.push({ y, h: height - y });
  return { cuts, forced, segments };
}

function runFfmpeg(args, { collectStdout = false, timeoutMs = 180000 } = {}) {
  const settings = loadSettings();
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(settings.ffmpegPath, args, { windowsHide: true });
    } catch (e) {
      reject(e);
      return;
    }
    const chunks = [];
    let stderr = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      reject(new Error('FFmpeg chạy quá thời gian cho phép.'));
    }, timeoutMs);
    if (collectStdout) child.stdout.on('data', (c) => chunks.push(c));
    else child.stdout.resume();
    child.stderr.on('data', (c) => {
      stderr += c.toString('utf8');
      if (stderr.length > 20000) stderr = stderr.slice(-20000);
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err.code === 'ENOENT' ? new Error('Không tìm thấy FFmpeg. Cài FFmpeg hoặc chỉnh đường dẫn trong Thiết lập chung.') : err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout: Buffer.concat(chunks), stderr });
      else reject(new Error(stderr.trim().split(/\r?\n/).slice(-3).join(' ') || `FFmpeg thoát với mã ${code}`));
    });
  });
}

async function ensureFfmpeg() {
  const settings = loadSettings();
  try {
    await runFfmpeg(['-hide_banner', '-version'], { timeoutMs: 20000 });
  } catch (e) {
    throw new Error(`Cần FFmpeg để tách ảnh webtoon nhưng không chạy được "${settings.ffmpegPath}" (${e.message}).`);
  }
}

async function decodeGray(imagePath) {
  let info = null;
  try {
    info = readImageInfo(imagePath);
  } catch {
    info = null;
  }
  const { stdout, stderr } = await runFfmpeg(
    ['-hide_banner', '-i', imagePath, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1'],
    { collectStdout: true }
  );
  let width = info?.width || 0;
  let height = info?.height || 0;
  if (!width || !height || width * height !== stdout.length) {
    const m = stderr.match(/Stream #0:0[^\n]*?,\s*(\d{2,6})x(\d{2,6})/);
    if (m) {
      width = Number(m[1]);
      height = Number(m[2]);
    }
  }
  if (!width || !height || width * height !== stdout.length) {
    throw new Error(`Không xác định được kích thước ảnh ${path.basename(imagePath)}.`);
  }
  return { gray: stdout, width, height };
}

const IMG_RE = /\.(png|jpe?g|webp)$/i;

/**
 * Split every tall image of a folder into page-sized chunks. Writes a complete, renumbered chapter
 * (short pages are copied unchanged) to `<dir>_tach_trang` and returns a report.
 * opts: { targetHeight (0 = auto ≈ 1.5 × width), threshold, outDir }
 */
async function splitWebtoonFolder(dirPath, opts = {}) {
  if (!dirPath || !fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) {
    throw new Error('Thư mục ảnh không tồn tại.');
  }
  await ensureFfmpeg();
  const files = fs
    .readdirSync(dirPath)
    .filter((f) => IMG_RE.test(f))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (files.length === 0) throw new Error('Thư mục không có ảnh PNG/JPG/WEBP nào.');

  const outDir = opts.outDir || `${dirPath.replace(/[\\/]+$/, '')}_tach_trang`;
  if (path.resolve(outDir) === path.resolve(dirPath)) throw new Error('Thư mục đích trùng thư mục nguồn.');
  ensureDir(outDir);
  // Clear pages produced by a previous run (only our own numbered output files).
  for (const f of fs.readdirSync(outDir)) {
    if (/^\d{3,5}\.(png|jpg)$/i.test(f)) {
      try { fs.unlinkSync(path.join(outDir, f)); } catch { /* ignore */ }
    }
  }

  const report = { outDir, sourceImages: files.length, outputPages: 0, splitImages: 0, forcedCuts: 0, items: [] };
  let counter = 0;
  const nextName = (ext) => `${String(++counter).padStart(3, '0')}${ext}`;

  for (const file of files) {
    const src = path.join(dirPath, file);
    let info = null;
    try {
      info = readImageInfo(src);
    } catch {
      info = null;
    }
    const srcExt = path.extname(file).toLowerCase();
    const outExt = srcExt === '.jpg' || srcExt === '.jpeg' ? '.jpg' : '.png';

    let gray = null;
    let width = info?.width || 0;
    let height = info?.height || 0;
    const target = Number(opts.targetHeight) > 0 ? Number(opts.targetHeight) : Math.max(600, Math.round((width || 800) * 1.5));
    const isTall = !info || (height > target * 1.4 && height > width * 2);

    if (isTall) {
      const decoded = await decodeGray(src);
      gray = decoded.gray;
      width = decoded.width;
      height = decoded.height;
    }
    const realTarget = Number(opts.targetHeight) > 0 ? Number(opts.targetHeight) : Math.max(600, Math.round(width * 1.5));
    if (!gray || height <= realTarget * 1.4) {
      // Normal page: copy unchanged (keeps original format/quality).
      const name = nextName(srcExt === '.jpeg' ? '.jpg' : srcExt);
      fs.copyFileSync(src, path.join(outDir, name));
      report.items.push({ source: file, pages: [name], split: false });
      report.outputPages++;
      continue;
    }

    const rowStd = rowDeviation(gray, width, height);
    gray = null;
    const { segments, forced } = findCutRows(rowStd, height, { targetHeight: realTarget, threshold: opts.threshold });
    const produced = [];
    for (const seg of segments) {
      const name = nextName(outExt);
      const args = ['-hide_banner', '-v', 'error', '-y', '-i', src, '-vf', `crop=${width}:${seg.h}:0:${seg.y}`, '-frames:v', '1'];
      if (outExt === '.jpg') args.push('-q:v', '2');
      args.push(path.join(outDir, name));
      await runFfmpeg(args);
      produced.push(name);
    }
    report.items.push({ source: file, pages: produced, split: true, forcedCuts: forced.length, height, width });
    report.outputPages += produced.length;
    report.splitImages++;
    report.forcedCuts += forced.length;
  }
  return report;
}

module.exports = { rowDeviation, uniformRuns, findCutRows, splitWebtoonFolder, runFfmpeg, ensureFfmpeg };
