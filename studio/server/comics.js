const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA_DIR, ensureDir } = require('./config');
const { createJobStore, INTERRUPTED_NOTE } = require('./jobstore');
const { getExportsDir } = require('./editor');
const { generateText, translateBatchLines } = require('./ai');
const { runPythonWorker, probeLocalAiCapabilities } = require('./voiceover');

const TEMP_DIR = path.join(DATA_DIR, 'temp');

async function ocrAndTranslateComic({
  imageBase64,
  filePath = '',
  mimeType = 'image/png',
  targetLang = 'Vietnamese',
  engine = 'auto',
  translateProvider = 'auto',
}) {
  let cleanBase64 = '';
  let inputFile = filePath;
  let cleanupTmp = false;

  if (filePath && fs.existsSync(filePath)) {
    const ext = path.extname(filePath).toLowerCase();
    mimeType = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png';
    cleanBase64 = fs.readFileSync(filePath).toString('base64');
  } else if (imageBase64) {
    cleanBase64 = imageBase64.replace(/^data:image\/[\w+.-]+;base64,/, '');
    ensureDir(TEMP_DIR);
    const ext = mimeType.includes('jpeg') || mimeType.includes('jpg') ? '.jpg' : mimeType.includes('webp') ? '.webp' : '.png';
    inputFile = path.join(TEMP_DIR, `comic_${Date.now()}_${Math.random().toString(16).slice(2, 6)}${ext}`);
    fs.writeFileSync(inputFile, Buffer.from(cleanBase64, 'base64'));
    cleanupTmp = true;
  } else {
    throw new Error('Thiếu dữ liệu ảnh hoặc đường dẫn tệp.');
  }

  try {
    // Tier 1: Local offline RapidOCR + OpenCV Inpainting (works with ZERO API keys!)
    const caps = await probeLocalAiCapabilities();
    if ((engine === 'local' || engine === 'auto') && caps.rapidocr && caps.cv2) {
      try {
        const ocr = await runPythonWorker('comic_ocr', ['--input', inputFile], 120000);
        const bubbles = ocr.bubbles || [];
        let trProvider = 'none';
        if (bubbles.length > 0 && targetLang !== 'none') {
          const originals = bubbles.map((b) => b.original);
          const tr = await translateBatchLines(originals, targetLang, translateProvider, 'auto', { scope: 'comics' });
          trProvider = tr.provider;
          bubbles.forEach((b, idx) => {
            b.translated = tr.lines[idx] || b.original;
          });
        }
        return {
          bubbles,
          cleanedImageBase64: ocr.cleanedImageBase64,
          provider: `${ocr.provider} + ${trProvider}`,
        };
      } catch (localErr) {
        if (engine === 'local') throw localErr;
      }
    }

    // Tier 2: Vision LLM (Gemini / OpenAI / Claude / OpenRouter / Ollama)
    const prompt = `Extract all speech bubble text from this comic/manga page and translate each bubble to ${targetLang}.
Return ONLY a JSON array of objects with fields: "original", "translated", "x" (0-100 center percent from left), "y" (0-100 center percent from top), "w" (width percent 8-40), "h" (height percent 5-25). No markdown fences.`;

    const res = await generateText({
      prompt,
      imageBase64: cleanBase64,
      mimeType,
      provider: engine === 'vision' ? 'auto' : engine,
    });
    const raw = res.text.replace(/```json|```/g, '').trim();
    const parsed = JSON.parse(raw);
    return {
      bubbles: Array.isArray(parsed) ? parsed : [],
      cleanedImageBase64: null,
      provider: `vision:${res.provider}`,
    };
  } finally {
    if (cleanupTmp && inputFile) {
      try { fs.unlinkSync(inputFile); } catch { /* ignore */ }
    }
  }
}

function saveComicExport({ imageBase64, filename, subfolder = '' }) {
  if (!imageBase64) throw new Error('Thiếu dữ liệu ảnh xuất.');
  const exportsDir = getExportsDir();
  const targetDir = subfolder
    ? path.join(exportsDir, 'comics', subfolder.replace(/[<>:"/\\|?*]+/g, '').slice(0, 60))
    : exportsDir;
  ensureDir(targetDir);
  const safeBase = (filename || `comic_${Date.now().toString().slice(-5)}`).replace(/[^\w\-\.]/g, '_');
  const finalName = safeBase.endsWith('.png') ? safeBase : `${safeBase}.png`;
  const fullPath = path.join(targetDir, finalName);
  const cleanBase64 = imageBase64.replace(/^data:image\/[\w+.-]+;base64,/, '');
  fs.writeFileSync(fullPath, Buffer.from(cleanBase64, 'base64'));
  return { name: finalName, path: fullPath };
}

function listFolderImages(dirPath) {
  if (!dirPath || !fs.existsSync(dirPath)) throw new Error('Thư mục truyện không tồn tại.');
  const files = fs
    .readdirSync(dirPath)
    .filter((f) => /\.(png|jpe?g|webp)$/i.test(f))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map((f) => ({
      name: f,
      path: path.join(dirPath, f),
    }));
  return { dirPath, images: files };
}

// ---------- BACKGROUND WHOLE-CHAPTER TRANSLATION ----------
// Every page goes through ocrAndTranslateComic; per page we persist <name>.json (bubbles + options)
// and <name>.clean.png (inpainted background, local OCR only). Text is typeset client-side in
// ComicsView, so the UI reopens a finished job and renders/exports from these files.

const COMIC_JOBS_DIR = path.join(DATA_DIR, 'comic_jobs');
const PAGE_ATTEMPTS = 2;
const comicJobs = new Map();
const comicStore = createJobStore('comics', {
  maxItems: 100,
  serialize: (job) => ({
    id: job.id,
    title: job.title,
    dirPath: job.dirPath,
    options: job.options,
    pages: job.pages,
    status: job.status,
    progress: job.progress,
    error: job.error,
    createdAt: job.createdAt,
    finishedAt: job.finishedAt,
    outputPath: job.outputPath,
    logs: job.logs.slice(-60),
  }),
});
const persistComics = () => comicStore.save(() => comicJobs.values());

function pageBase(name) {
  return name.replace(/\.[^.]+$/, '');
}

function jobProgress(job) {
  const total = job.pages.length || 1;
  const finished = job.pages.filter((p) => p.status === 'done' || p.status === 'error').length;
  return Math.round((finished / total) * 100);
}

function logComic(job, line) {
  job.logs.push(`[${new Date().toLocaleTimeString('vi-VN')}] ${line}`);
  if (job.logs.length > 200) job.logs.splice(0, job.logs.length - 200);
}

function serializeComicJob(job, { withPages = false } = {}) {
  const done = job.pages.filter((p) => p.status === 'done').length;
  const failed = job.pages.filter((p) => p.status === 'error').length;
  return {
    id: job.id,
    title: job.title,
    dirPath: job.dirPath,
    options: job.options,
    status: job.status,
    progress: job.progress,
    error: job.error,
    createdAt: job.createdAt,
    finishedAt: job.finishedAt,
    outputPath: job.outputPath,
    logs: job.logs.slice(-20),
    totalPages: job.pages.length,
    donePages: done,
    failedPages: failed,
    currentPage: job.currentPage || null,
    ...(withPages ? { pages: job.pages } : {}),
  };
}

async function processComicPage(job, page) {
  const { targetLang, engine, translateProvider, font } = job.options;
  let lastErr = null;
  for (let attempt = 1; attempt <= PAGE_ATTEMPTS; attempt++) {
    try {
      const res = await ocrAndTranslateComic({ filePath: page.path, targetLang, engine, translateProvider });
      const base = pageBase(page.name);
      let cleanedFile = '';
      if (res.cleanedImageBase64) {
        cleanedFile = path.join(job.outputPath, `${base}.clean.png`);
        const b64 = String(res.cleanedImageBase64).replace(/^data:image\/[\w+.-]+;base64,/, '');
        fs.writeFileSync(cleanedFile, Buffer.from(b64, 'base64'));
      }
      const bubblesFile = path.join(job.outputPath, `${base}.json`);
      const payload = {
        page: page.name,
        source: page.path,
        cleanedImage: cleanedFile || null,
        bubbles: Array.isArray(res.bubbles) ? res.bubbles : [],
        provider: res.provider,
        targetLang,
        font: font || null,
        translatedAt: new Date().toISOString(),
      };
      fs.writeFileSync(`${bubblesFile}.tmp`, JSON.stringify(payload, null, 1), 'utf8');
      fs.renameSync(`${bubblesFile}.tmp`, bubblesFile);
      return { bubblesFile, cleanedFile, bubbleCount: payload.bubbles.length, provider: res.provider };
    } catch (err) {
      lastErr = err;
      if (job.status !== 'running') break;
      if (attempt < PAGE_ATTEMPTS) await new Promise((r) => setTimeout(r, 1500));
    }
  }
  throw lastErr || new Error('Lỗi không rõ khi xử lý trang.');
}

async function runComicJob(job) {
  job.status = 'running';
  job.error = null;
  job.finishedAt = null;
  // A cancelled run may still be awaiting its last page when the job is retried: the token makes
  // that stale run stop touching the job once its page returns.
  const token = (job.runToken = (job.runToken || 0) + 1);
  const alive = () => job.runToken === token && job.status === 'running';
  ensureDir(job.outputPath);
  persistComics();
  try {
    // Resume from the first unfinished page: pages marked done (with their JSON on disk) are skipped.
    for (const page of job.pages) {
      if (!alive()) return;
      if (page.status === 'done' && page.bubblesFile && fs.existsSync(page.bubblesFile)) continue;
      if (!fs.existsSync(page.path)) {
        page.status = 'error';
        page.error = 'Ảnh nguồn không còn tồn tại.';
        job.progress = jobProgress(job);
        persistComics();
        continue;
      }
      page.status = 'running';
      page.error = null;
      job.currentPage = page.name;
      persistComics();
      try {
        const r = await processComicPage(job, page);
        if (!alive()) {
          if (job.runToken === token) page.status = 'pending';
          return;
        }
        page.status = 'done';
        page.bubblesFile = r.bubblesFile;
        page.cleanedFile = r.cleanedFile;
        page.bubbleCount = r.bubbleCount;
        logComic(job, `${page.name}: ${r.bubbleCount} khung thoại (${r.provider}).`);
      } catch (err) {
        if (!alive()) {
          if (job.runToken === token) page.status = 'pending';
          return;
        }
        page.status = 'error';
        page.error = err.message;
        logComic(job, `${page.name}: LỖI — ${err.message}`);
      }
      job.progress = jobProgress(job);
      persistComics();
    }
    const failed = job.pages.filter((p) => p.status === 'error');
    job.currentPage = null;
    job.progress = jobProgress(job);
    if (failed.length > 0) {
      job.status = 'error';
      job.error = `Lỗi ${failed.length}/${job.pages.length} trang (${failed.slice(0, 5).map((p) => p.name).join(', ')}${failed.length > 5 ? '…' : ''}). Bấm Thử lại để chạy lại các trang lỗi.`;
    } else {
      job.status = 'done';
      logComic(job, `Hoàn tất ${job.pages.length} trang.`);
    }
    job.finishedAt = new Date().toISOString();
  } catch (err) {
    if (alive()) {
      job.status = 'error';
      job.error = err.message;
      job.finishedAt = new Date().toISOString();
    }
  } finally {
    persistComics();
    setImmediate(pumpComicQueue);
  }
}

// OCR/inpaint is CPU/GPU heavy: one chapter at a time.
function pumpComicQueue() {
  const all = Array.from(comicJobs.values());
  if (all.some((j) => j.status === 'running')) return;
  const next = all.filter((j) => j.status === 'queued').sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
  if (next) runComicJob(next);
}

/**
 * Queue a whole chapter folder for background OCR + inpaint + translation.
 * { dirPath, title?, targetLang, engine, translateProvider, font, pages?: string[] (subset of file names) }
 */
function startComicChapterJob({ dirPath, title = '', targetLang = 'Vietnamese', engine = 'auto', translateProvider = 'auto', font = null, pages = null } = {}) {
  const { images } = listFolderImages(dirPath);
  const selected = Array.isArray(pages) && pages.length ? images.filter((im) => pages.includes(im.name)) : images;
  if (selected.length === 0) throw new Error('Thư mục không có ảnh PNG/JPG/WEBP nào để dịch.');
  const id = `cm_${crypto.randomBytes(4).toString('hex')}`;
  const folderTitle = title || `${path.basename(path.dirname(dirPath))} / ${path.basename(dirPath)}`;
  const job = {
    id,
    title: folderTitle,
    dirPath,
    options: { targetLang, engine, translateProvider, font: font || null },
    pages: selected.map((im) => ({ name: im.name, path: im.path, status: 'pending', error: null, bubblesFile: '', cleanedFile: '', bubbleCount: 0 })),
    status: 'queued',
    progress: 0,
    error: null,
    createdAt: new Date().toISOString(),
    finishedAt: null,
    outputPath: path.join(COMIC_JOBS_DIR, id),
    logs: [],
    currentPage: null,
  };
  logComic(job, `Đã xếp hàng ${selected.length} trang (${targetLang}, engine ${engine}).`);
  comicJobs.set(id, job);
  persistComics();
  pumpComicQueue();
  return serializeComicJob(job);
}

function listComicJobs() {
  return Array.from(comicJobs.values())
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((j) => serializeComicJob(j));
}

/** Job with per-page results (bubbles loaded from disk) so the UI can reopen and render it. */
function getComicJobResult(id) {
  const job = comicJobs.get(id);
  if (!job) return null;
  return {
    ...serializeComicJob(job),
    pages: job.pages.map((p) => {
      let data = null;
      if (p.status === 'done' && p.bubblesFile && fs.existsSync(p.bubblesFile)) {
        try {
          data = JSON.parse(fs.readFileSync(p.bubblesFile, 'utf8'));
        } catch {
          data = null;
        }
      }
      return {
        name: p.name,
        path: p.path,
        status: p.status,
        error: p.error,
        cleanedPath: p.cleanedFile && fs.existsSync(p.cleanedFile) ? p.cleanedFile : null,
        bubbles: data?.bubbles || [],
        provider: data?.provider || null,
      };
    }),
  };
}

/** Save edited bubbles of one page back into the job output (after manual fixes in the UI). */
function saveComicPageBubbles(id, pageName, bubbles) {
  const job = comicJobs.get(id);
  if (!job) throw new Error('Không tìm thấy tác vụ dịch.');
  const page = job.pages.find((p) => p.name === pageName);
  if (!page || !page.bubblesFile || !fs.existsSync(page.bubblesFile)) throw new Error('Trang này chưa có kết quả dịch.');
  const data = JSON.parse(fs.readFileSync(page.bubblesFile, 'utf8'));
  data.bubbles = Array.isArray(bubbles) ? bubbles : [];
  data.editedAt = new Date().toISOString();
  fs.writeFileSync(page.bubblesFile, JSON.stringify(data, null, 1), 'utf8');
  page.bubbleCount = data.bubbles.length;
  persistComics();
  return { ok: true };
}

/** cancel | retry | remove. Returns the job (serialized) or null when not found / not applicable. */
function controlComicJob(id, action) {
  const job = comicJobs.get(id);
  if (!job) return null;
  if (action === 'cancel') {
    if (job.status !== 'queued' && job.status !== 'running') return null;
    job.status = 'cancelled';
    job.finishedAt = new Date().toISOString();
    logComic(job, 'Đã huỷ (trang đang xử lý sẽ chạy nốt rồi dừng).');
  } else if (action === 'retry') {
    if (job.status !== 'error' && job.status !== 'cancelled') return null;
    for (const p of job.pages) {
      if (p.status !== 'done') {
        p.status = 'pending';
        p.error = null;
      }
    }
    job.status = 'queued';
    job.error = null;
    job.finishedAt = null;
    logComic(job, 'Chạy lại các trang chưa xong / bị lỗi.');
  } else if (action === 'remove') {
    if (job.status === 'running' || job.status === 'queued') job.status = 'cancelled';
    comicJobs.delete(id);
    // Output lives in the app data folder (not user exports): drop it with the job.
    if (job.outputPath && path.resolve(job.outputPath).startsWith(path.resolve(COMIC_JOBS_DIR))) {
      try { fs.rmSync(job.outputPath, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  } else {
    return null;
  }
  persistComics();
  setImmediate(pumpComicQueue);
  return serializeComicJob(job);
}

function restoreComicJobs() {
  for (const rec of comicStore.load()) {
    if (!rec || !rec.id || comicJobs.has(rec.id)) continue;
    const job = { ...rec, logs: Array.isArray(rec.logs) ? rec.logs : [], pages: Array.isArray(rec.pages) ? rec.pages : [], currentPage: null };
    for (const p of job.pages) {
      // A page that was mid-flight, or whose JSON vanished, is redone.
      if (p.status === 'running' || (p.status === 'done' && !(p.bubblesFile && fs.existsSync(p.bubblesFile)))) p.status = 'pending';
    }
    if (job.status === 'running' || job.status === 'queued') {
      if (job.status === 'running') job.logs.push(INTERRUPTED_NOTE);
      job.status = 'queued';
    }
    job.progress = jobProgress(job);
    comicJobs.set(job.id, job);
  }
  setImmediate(pumpComicQueue);
}

restoreComicJobs();

module.exports = {
  ocrAndTranslateComic,
  saveComicExport,
  listFolderImages,
  startComicChapterJob,
  listComicJobs,
  controlComicJob,
  getComicJobResult,
  saveComicPageBubbles,
};
