const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadSettings, DATA_DIR, ensureDir } = require('./config');
const { createJobStore } = require('./jobstore');

const MANGA_STATE_FILE = path.join(DATA_DIR, 'manga_state.json');
const mangaJobs = new Map();
const mangaStore = createJobStore('manga', { maxItems: 200 });

function readMangaState() {
  ensureDir(DATA_DIR);
  if (!fs.existsSync(MANGA_STATE_FILE)) {
    return { followed: [], history: [] };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(MANGA_STATE_FILE, 'utf8'));
    return {
      followed: Array.isArray(parsed.followed) ? parsed.followed : [],
      history: Array.isArray(parsed.history) ? parsed.history : [],
      lastUpdateCheckAt: parsed.lastUpdateCheckAt || null,
    };
  } catch {
    return { followed: [], history: [] };
  }
}

function saveMangaState(state) {
  ensureDir(DATA_DIR);
  const tmp = `${MANGA_STATE_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmp, MANGA_STATE_FILE);
}

function toggleFollowManga(item) {
  const state = readMangaState();
  const exists = state.followed.some((m) => m.id === item.id);
  if (exists) {
    state.followed = state.followed.filter((m) => m.id !== item.id);
  } else {
    state.followed.unshift({ ...item, followedAt: new Date().toISOString() });
  }
  saveMangaState(state);
  // Record the current latest chapter as baseline so only chapters released after following count as new.
  if (!exists && item.id) setImmediate(() => checkFollowedUpdates({ id: item.id }).catch(() => {}));
  return { followed: !exists, state };
}

function recordMangaHistory(entry) {
  const state = readMangaState();
  state.history = state.history.filter((h) => !(h.mangaId === entry.mangaId && h.chapter === entry.chapter));
  state.history.unshift({ ...entry, readAt: new Date().toISOString() });
  state.history = state.history.slice(0, 60);
  saveMangaState(state);
  return state;
}

const MANGADEX_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Chapters / pages only exist on MangaDex; reject other ids (e.g. old ComicK follows) with a clear message. */
function assertMangaDexId(id, what) {
  if (!MANGADEX_ID_RE.test(String(id || ''))) {
    throw new Error(`Mã ${what} không phải của MangaDex (có thể từ nguồn ComicK đã ngừng hoạt động) — hãy tìm lại bộ truyện trên MangaDex.`);
  }
}

async function searchManga({ query = '', page = 1, limit = 16, source = 'mangadex', lang = 'all' }) {
  const offset = (Math.max(1, Number(page) || 1) - 1) * limit;

  // ComicK closed its public API (api.comick.io no longer answers; the site moved to comick.dev),
  // so its chapters / pages can't be read. Serve MangaDex results with a clear notice instead of
  // returning ComicK ids that every chapter / download call would reject.
  const notice = source === 'comick'
    ? 'Nguồn ComicK đã ngừng API công khai (trang đã chuyển sang comick.dev) — đang hiển thị kết quả từ MangaDex.'
    : '';

  let url = `https://api.mangadex.org/manga?limit=${limit}&offset=${offset}&includes[]=cover_art&hasAvailableChapters=true&order[followedCount]=desc`;
  if (query && query.trim()) {
    url += `&title=${encodeURIComponent(query.trim())}`;
  }
  if (lang && lang !== 'all') {
    url += `&availableTranslatedLanguage[]=${encodeURIComponent(lang)}`;
  } else {
    url += '&availableTranslatedLanguage[]=vi&availableTranslatedLanguage[]=en';
  }

  const r = await fetch(url, { headers: { 'User-Agent': 'N3ONStudio/2.0' } });
  const data = await r.json();
  const items = (data.data || []).map((m) => {
    const titleObj = m.attributes?.title || {};
    const title = titleObj.vi || titleObj.en || Object.values(titleObj)[0] || 'Untitled';
    const coverRel = (m.relationships || []).find((rel) => rel.type === 'cover_art');
    const coverFile = coverRel?.attributes?.fileName;
    const rawCover = coverFile ? `https://uploads.mangadex.org/covers/${m.id}/${coverFile}.256.jpg` : null;
    return {
      id: m.id,
      source: 'mangadex',
      title,
      status: m.attributes?.status || '',
      year: m.attributes?.year || null,
      thumbnail: rawCover ? `/api/image-proxy?url=${encodeURIComponent(rawCover)}` : null,
    };
  });
  return { source: 'mangadex', page, total: data.total || items.length, items, ...(notice ? { notice } : {}) };
}

async function getMangaChapters(mangaId, lang = 'all') {
  assertMangaDexId(mangaId, 'truyện');
  const langs = lang === 'all' ? ['vi', 'en', 'ja', 'zh'] : [lang];
  const langQuery = langs.map((l) => `translatedLanguage[]=${encodeURIComponent(l)}`).join('&');
  // includeExternalUrl=0 skips MangaPlus/external-only stubs that have 0 pages on MangaDex at-home
  const url = `https://api.mangadex.org/manga/${encodeURIComponent(mangaId)}/feed?limit=100&${langQuery}&includeExternalUrl=0&order[chapter]=desc`;
  const r = await fetch(url, { headers: { 'User-Agent': 'N3ONStudio/2.0' } });
  const data = await r.json();
  const chapters = (data.data || [])
    .filter((c) => !c.attributes?.externalUrl && Number(c.attributes?.pages || 0) > 0)
    .map((c) => ({
      id: c.id,
      chapter: c.attributes?.chapter || '0',
      title: c.attributes?.title || `Chương ${c.attributes?.chapter || '?'}`,
      lang: c.attributes?.translatedLanguage || '',
      pages: c.attributes?.pages || 0,
    }));
  return { chapters };
}

async function getChapterPages(chapterId) {
  assertMangaDexId(chapterId, 'chương');
  const r = await fetch(`https://api.mangadex.org/at-home/server/${encodeURIComponent(chapterId)}`, {
    headers: { 'User-Agent': 'N3ONStudio/2.0' },
  });
  const data = await r.json();
  const baseUrl = data.baseUrl;
  const hash = data.chapter?.hash;
  const dataFiles = Array.isArray(data.chapter?.data) && data.chapter.data.length > 0 ? data.chapter.data : null;
  const saverFiles = Array.isArray(data.chapter?.dataSaver) && data.chapter.dataSaver.length > 0 ? data.chapter.dataSaver : null;
  const qualityPath = dataFiles ? 'data' : 'data-saver';
  const files = dataFiles || saverFiles || [];
  if (!baseUrl || !hash || !files.length) throw new Error('Chapter không có ảnh.');
  return {
    pages: files.map((f, i) => ({
      index: i + 1,
      filename: f,
      url: `${baseUrl}/${qualityPath}/${hash}/${f}`,
      proxyUrl: `/api/image-proxy?url=${encodeURIComponent(`${baseUrl}/${qualityPath}/${hash}/${f}`)}`,
    })),
  };
}

const MAX_CONCURRENT_CHAPTERS = 2;
const PAGE_RETRIES = 3;

function persistMangaJobs() {
  mangaStore.save(() => mangaJobs.values());
}

function chapterOutDir(mangaTitle, chapterNum) {
  const settings = loadSettings();
  const safeManga = String(mangaTitle || 'Manga').replace(/[<>:"/\\|?*]+/g, '').trim().slice(0, 60) || 'Manga';
  const safeCh = String(chapterNum || '0').replace(/[<>:"/\\|?*]+/g, '').trim();
  return path.join(settings.downloadDir, 'manga', safeManga, `Ch_${safeCh}`);
}

async function fetchPageWithRetry(url) {
  let lastErr = '';
  for (let attempt = 1; attempt <= PAGE_RETRIES; attempt++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'N3ONStudio/2.0' } });
      if (r.ok) return Buffer.from(await r.arrayBuffer());
      lastErr = `HTTP ${r.status}`;
    } catch (e) {
      lastErr = e.message;
    }
    await new Promise((res) => setTimeout(res, 800 * attempt));
  }
  throw new Error(lastErr || 'tải ảnh lỗi');
}

async function runChapterJob(job) {
  job.status = 'running';
  job.error = null;
  persistMangaJobs();
  try {
    const { pages } = await getChapterPages(job.chapterId);
    job.total = pages.length;
    const outDir = chapterOutDir(job.mangaTitle, job.chapterNum);
    ensureDir(outDir);
    job.outDir = outDir;
    job.saved = 0;
    job.failedPages = [];

    for (let i = 0; i < pages.length; i++) {
      if (job.status === 'cancelled') return;
      const ext = path.extname(pages[i].filename) || '.jpg';
      const filePath = path.join(outDir, `${String(i + 1).padStart(3, '0')}${ext}`);
      // Resume: pages already on disk from an earlier (interrupted) run are kept.
      if (fs.existsSync(filePath) && fs.statSync(filePath).size > 0) {
        job.saved++;
        continue;
      }
      try {
        const buf = await fetchPageWithRetry(pages[i].url);
        const tmp = `${filePath}.part`;
        fs.writeFileSync(tmp, buf);
        fs.renameSync(tmp, filePath);
        job.saved++;
      } catch (e) {
        job.failedPages.push(i + 1);
      }
      persistMangaJobs();
    }
    if (job.status === 'cancelled') return;
    if (job.failedPages.length > 0) {
      job.status = 'error';
      job.error = `Lỗi ${job.failedPages.length} trang (${job.failedPages.slice(0, 10).join(', ')}). Bấm thử lại để tải nốt.`;
    } else {
      job.status = 'done';
    }
  } catch (err) {
    if (job.status !== 'cancelled') {
      job.status = 'error';
      job.error = err.message;
    }
  } finally {
    job.finishedAt = new Date().toISOString();
    persistMangaJobs();
    pumpMangaQueue();
  }
}

function pumpMangaQueue() {
  const all = Array.from(mangaJobs.values());
  let running = all.filter((j) => j.status === 'running').length;
  const queued = all.filter((j) => j.status === 'queued').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const job of queued) {
    if (running >= MAX_CONCURRENT_CHAPTERS) break;
    running++;
    job.status = 'running';
    runChapterJob(job);
  }
}

function startChapterDownload({ chapterId, mangaTitle, chapterNum, mangaId = '', source = 'mangadex' }) {
  if (!chapterId) throw new Error('Thiếu chapterId.');
  const existing = Array.from(mangaJobs.values()).find(
    (j) => j.chapterId === chapterId && (j.status === 'queued' || j.status === 'running')
  );
  if (existing) return existing;
  const jobId = `mg_${crypto.randomBytes(4).toString('hex')}`;
  const job = {
    id: jobId,
    chapterId,
    mangaId,
    source,
    mangaTitle: mangaTitle || 'Manga',
    chapterNum: chapterNum || '0',
    status: 'queued',
    saved: 0,
    total: 0,
    failedPages: [],
    outDir: '',
    error: null,
    createdAt: new Date().toISOString(),
    finishedAt: null,
  };
  mangaJobs.set(jobId, job);
  persistMangaJobs();
  pumpMangaQueue();
  return job;
}

function controlMangaJob(id, action) {
  const job = mangaJobs.get(id);
  if (!job) return null;
  if (action === 'cancel' && (job.status === 'queued' || job.status === 'running')) {
    job.status = 'cancelled';
    job.finishedAt = new Date().toISOString();
  } else if (action === 'retry' && (job.status === 'error' || job.status === 'cancelled')) {
    job.status = 'queued';
    job.error = null;
    job.finishedAt = null;
  } else if (action === 'remove') {
    if (job.status === 'running' || job.status === 'queued') job.status = 'cancelled';
    mangaJobs.delete(id);
  }
  persistMangaJobs();
  pumpMangaQueue();
  return job;
}

function restoreMangaJobs() {
  for (const rec of mangaStore.load()) {
    if (!rec || !rec.id || mangaJobs.has(rec.id)) continue;
    if (rec.status === 'running') rec.status = 'queued';
    mangaJobs.set(rec.id, rec);
  }
  setImmediate(pumpMangaQueue);
}

function listMangaJobs() {
  return Array.from(mangaJobs.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 40);
}

function listLocalMangaLibrary() {
  const settings = loadSettings();
  const root = path.join(settings.downloadDir, 'manga');
  if (!fs.existsSync(root)) return [];

  const seriesList = [];
  const entries = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory());
  for (const sDir of entries) {
    const sPath = path.join(root, sDir.name);
    const chDirs = fs.readdirSync(sPath, { withFileTypes: true }).filter((e) => e.isDirectory());
    const chapters = chDirs
      .map((cDir) => {
        const cPath = path.join(sPath, cDir.name);
        const imgs = fs
          .readdirSync(cPath)
          .filter((f) => /\.(png|jpe?g|webp)$/i.test(f))
          .sort()
          .map((f) => path.join(cPath, f));
        return {
          name: cDir.name,
          dirPath: cPath,
          pageCount: imgs.length,
          pages: imgs,
        };
      })
      .filter((c) => c.pageCount > 0)
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    if (chapters.length > 0) {
      seriesList.push({
        title: sDir.name,
        dirPath: sPath,
        coverPath: chapters[0].pages[0],
        chapters,
      });
    }
  }
  return seriesList;
}

// ---------- NEW-CHAPTER CHECKS FOR FOLLOWED SERIES ----------

const UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LANG_PRIORITY = ['vi', 'en'];

function followedSource(item) {
  if (item.source) return item.source;
  return UUID_RE.test(String(item.id || '')) ? 'mangadex' : 'unknown';
}

function chapterNumber(ch) {
  const n = parseFloat(String(ch ?? '').replace(',', '.'));
  return Number.isFinite(n) ? n : -1;
}

/** One entry per chapter number (a chapter often exists in several languages): prefer vi, then en. */
function dedupeChapters(chapters) {
  const byNum = new Map();
  const rank = (c) => {
    const i = LANG_PRIORITY.indexOf(c.lang);
    return i < 0 ? LANG_PRIORITY.length : i;
  };
  for (const c of chapters) {
    const num = chapterNumber(c.chapter);
    if (num < 0) continue;
    const prev = byNum.get(num);
    if (!prev || rank(c) < rank(prev)) byNum.set(num, c);
  }
  return Array.from(byNum.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, c]) => c);
}

/**
 * Pure diff used by the checker: given the stored baseline and the fresh chapter feed, returns
 * { lastKnownChapter, fresh } where `fresh` are chapters strictly newer than the baseline.
 * Without a baseline (first check) nothing is reported as new.
 */
function diffNewChapters(lastKnownChapter, chapters) {
  const list = dedupeChapters(chapters);
  if (list.length === 0) return { lastKnownChapter: lastKnownChapter ?? null, fresh: [] };
  const latest = list[list.length - 1].chapter;
  if (lastKnownChapter === undefined || lastKnownChapter === null || lastKnownChapter === '') {
    return { lastKnownChapter: latest, fresh: [] };
  }
  const base = chapterNumber(lastKnownChapter);
  const fresh = list.filter((c) => chapterNumber(c.chapter) > base);
  const newest = Math.max(base, chapterNumber(latest));
  return { lastKnownChapter: newest === base ? lastKnownChapter : latest, fresh };
}

function updateFollowed(id, mutate) {
  const state = readMangaState();
  const item = state.followed.find((m) => m.id === id);
  if (!item) return null;
  mutate(item, state);
  saveMangaState(state);
  return item;
}

function enqueueNewChapters(item) {
  let queued = 0;
  for (const ch of item.newChapters || []) {
    if (ch.queued) continue;
    try {
      startChapterDownload({ chapterId: ch.id, mangaTitle: item.title, chapterNum: ch.chapter, mangaId: item.id, source: 'mangadex' });
      ch.queued = true;
      queued++;
    } catch {
      // keep it un-queued; the next check retries
    }
  }
  return queued;
}

async function checkOneFollowed(snapshot) {
  const now = new Date().toISOString();
  const source = followedSource(snapshot);
  if (source !== 'mangadex') {
    updateFollowed(snapshot.id, (m) => {
      m.lastCheckedAt = now;
      m.unsupported = true;
      m.checkError = null;
    });
    return {
      id: snapshot.id,
      title: snapshot.title,
      unsupported: true,
      newCount: 0,
      message: 'Nguồn ComicK chưa có API danh sách chương trong app — không kiểm tra tự động được.',
    };
  }
  try {
    const { chapters } = await getMangaChapters(snapshot.id, snapshot.lang || 'all');
    let result = null;
    updateFollowed(snapshot.id, (m) => {
      const { lastKnownChapter, fresh } = diffNewChapters(m.lastKnownChapter, chapters);
      const known = new Set((m.newChapters || []).map((c) => c.id));
      const added = fresh
        .filter((c) => !known.has(c.id))
        .map((c) => ({ id: c.id, chapter: c.chapter, title: c.title, lang: c.lang, pages: c.pages, foundAt: now, queued: false }));
      m.newChapters = [...(m.newChapters || []), ...added].slice(-50);
      m.lastKnownChapter = lastKnownChapter;
      m.lastCheckedAt = now;
      m.unsupported = false;
      m.checkError = null;
      const queued = m.autoDownload ? enqueueNewChapters(m) : 0;
      result = { id: m.id, title: m.title, newCount: m.newChapters.length, added: added.length, queued, lastKnownChapter };
    });
    return result || { id: snapshot.id, title: snapshot.title, newCount: 0, added: 0, queued: 0 };
  } catch (err) {
    updateFollowed(snapshot.id, (m) => {
      m.lastCheckedAt = now;
      m.checkError = err.message;
    });
    return { id: snapshot.id, title: snapshot.title, newCount: 0, error: err.message };
  }
}

let runningCheck = null;
/** Check every followed series (or just `id`) for chapters newer than the stored baseline. */
function checkFollowedUpdates({ id = '' } = {}) {
  if (runningCheck && !id) return runningCheck;
  const run = (async () => {
    const targets = readMangaState().followed.filter((m) => !id || m.id === id);
    const results = [];
    for (const item of targets) {
      results.push(await checkOneFollowed(item));
      await new Promise((r) => setTimeout(r, 300)); // stay well under MangaDex rate limits
    }
    if (!id) {
      const state = readMangaState();
      state.lastUpdateCheckAt = new Date().toISOString();
      saveMangaState(state);
    }
    return {
      checked: results.length,
      added: results.reduce((a, r) => a + (r.added || 0), 0),
      queued: results.reduce((a, r) => a + (r.queued || 0), 0),
      results,
      state: readMangaState(),
    };
  })();
  if (!id) {
    runningCheck = run;
    run.finally(() => {
      runningCheck = null;
    }).catch(() => {});
  }
  return run;
}

function setFollowedOptions(id, { autoDownload, lang } = {}) {
  let queued = 0;
  const item = updateFollowed(id, (m) => {
    if (autoDownload !== undefined) m.autoDownload = Boolean(autoDownload);
    if (lang !== undefined) m.lang = String(lang || 'all');
    if (m.autoDownload) queued = enqueueNewChapters(m);
  });
  if (!item) throw new Error('Bộ truyện chưa được theo dõi.');
  return { item, queued };
}

/** Clear the "new chapters" badge (all, or only the listed chapter ids). */
function markFollowedSeen(id, chapterIds = null) {
  const item = updateFollowed(id, (m) => {
    m.newChapters = Array.isArray(chapterIds) && chapterIds.length
      ? (m.newChapters || []).filter((c) => !chapterIds.includes(c.id))
      : [];
  });
  if (!item) throw new Error('Bộ truyện chưa được theo dõi.');
  return item;
}

let schedulerStarted = false;
function startMangaUpdateScheduler() {
  if (schedulerStarted) return;
  schedulerStarted = true;
  const tick = () => {
    const state = readMangaState();
    if (state.followed.length === 0) return;
    const last = state.lastUpdateCheckAt ? Date.parse(state.lastUpdateCheckAt) : 0;
    if (Date.now() - last >= UPDATE_INTERVAL_MS) checkFollowedUpdates().catch(() => {});
  };
  // First pass shortly after start-up (catches up when the app was closed for > 6h), then every 30 min
  // test whether 6 hours elapsed — survives sleep/hibernate better than one long interval.
  setTimeout(tick, 90 * 1000).unref?.();
  setInterval(tick, 30 * 60 * 1000).unref?.();
}

// ---------- EXPORT: CBZ / PDF ----------

const IMG_RE = /\.(png|jpe?g|webp)$/i;

function safeName(s, max = 80) {
  return String(s || '').replace(/[<>:"/\\|?*\x00-\x1f]+/g, '').replace(/\s+/g, ' ').trim().slice(0, max) || 'Manga';
}

function chapterImages(dir) {
  return fs
    .readdirSync(dir)
    .filter((f) => IMG_RE.test(f))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map((f) => path.join(dir, f));
}

function comicInfoXml({ title, series, pageCount }) {
  const esc = (v) => String(v || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<?xml version="1.0" encoding="utf-8"?>\n<ComicInfo xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">\n  <Title>${esc(title)}</Title>\n  <Series>${esc(series)}</Series>\n  <PageCount>${pageCount}</PageCount>\n  <Manga>Yes</Manga>\n</ComicInfo>\n`;
}

/** Returns JPEG page sources for the PDF writer; non-JPEG pages are converted with FFmpeg or skipped. */
async function jpegPagesFor(images, tmpDir, warnings, ffmpegState) {
  const { readImageInfo } = require('./imageinfo');
  const { runFfmpeg } = require('./webtoon');
  const out = [];
  for (const img of images) {
    let info = null;
    try {
      info = readImageInfo(img);
    } catch {
      info = null;
    }
    if (info?.format === 'jpeg' && info.bits === 8) {
      out.push({ path: img });
      continue;
    }
    if (ffmpegState.available === null) {
      try {
        await runFfmpeg(['-hide_banner', '-version'], { timeoutMs: 20000 });
        ffmpegState.available = true;
      } catch {
        ffmpegState.available = false;
      }
    }
    if (!ffmpegState.available) {
      warnings.push(`Bỏ qua ${path.basename(path.dirname(img))}/${path.basename(img)}: ảnh ${info?.format?.toUpperCase() || 'không rõ định dạng'} cần FFmpeg để chuyển sang JPEG.`);
      continue;
    }
    const jpg = path.join(tmpDir, `${crypto.randomBytes(6).toString('hex')}.jpg`);
    try {
      await runFfmpeg(['-hide_banner', '-v', 'error', '-y', '-i', img, '-frames:v', '1', '-q:v', '2', jpg]);
      out.push({ path: jpg });
    } catch (e) {
      warnings.push(`Bỏ qua ${path.basename(img)}: không chuyển được sang JPEG (${e.message}).`);
    }
  }
  return out;
}

/**
 * Export downloaded chapter folders to CBZ or PDF in <downloadDir>/manga_exports/.
 * { chapterDirs: string[], format: 'cbz'|'pdf', merge: boolean (one file for all), title? }
 * Returns { files: [{ path, pages, bytes }], warnings: string[] }.
 */
async function exportMangaChapters({ chapterDirs = [], format = 'cbz', merge = false, title = '' } = {}) {
  const { writeZip } = require('./zipwriter');
  const { writePdf } = require('./pdfwriter');
  const fmt = String(format).toLowerCase();
  if (fmt !== 'cbz' && fmt !== 'pdf') throw new Error('Định dạng xuất chỉ hỗ trợ CBZ hoặc PDF.');
  const dirs = (Array.isArray(chapterDirs) ? chapterDirs : [chapterDirs])
    .map((d) => String(d || '').trim())
    .filter(Boolean);
  if (dirs.length === 0) throw new Error('Chưa chọn chương nào để xuất.');
  const chapters = dirs.map((dir) => {
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`Không tìm thấy thư mục chương: ${dir}`);
    return { dir, name: path.basename(dir), series: path.basename(path.dirname(dir)), images: chapterImages(dir) };
  }).filter((c) => c.images.length > 0);
  if (chapters.length === 0) throw new Error('Các chương đã chọn không có ảnh nào.');
  chapters.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

  const settings = loadSettings();
  const outRoot = path.join(settings.downloadDir, 'manga_exports');
  ensureDir(outRoot);
  const ext = fmt === 'cbz' ? '.cbz' : '.pdf';
  const groups = merge
    ? [{
        label: chapters.length > 1
          ? `${safeName(title || chapters[0].series)} (${chapters[0].name} - ${chapters[chapters.length - 1].name})`
          : `${safeName(title || chapters[0].series)} - ${chapters[0].name}`,
        series: title || chapters[0].series,
        chapters,
      }]
    : chapters.map((c) => ({ label: `${safeName(title || c.series)} - ${c.name}`, series: title || c.series, chapters: [c] }));

  const warnings = [];
  const files = [];
  const tmpDir = path.join(DATA_DIR, 'temp', `manga_export_${crypto.randomBytes(4).toString('hex')}`);
  const ffmpegState = { available: null };
  try {
    for (const g of groups) {
      const outPath = path.join(outRoot, `${safeName(g.label, 150)}${ext}`);
      const pageCount = g.chapters.reduce((a, c) => a + c.images.length, 0);
      if (fmt === 'cbz') {
        const entries = [{ name: 'ComicInfo.xml', data: comicInfoXml({ title: g.label, series: g.series, pageCount }) }];
        for (const c of g.chapters) {
          c.images.forEach((img, i) => {
            const name = `${String(i + 1).padStart(3, '0')}${path.extname(img).toLowerCase()}`;
            entries.push({ name: g.chapters.length > 1 ? `${safeName(c.name)}/${name}` : name, path: img });
          });
        }
        const r = writeZip(outPath, entries);
        files.push({ path: r.path, pages: pageCount, bytes: r.bytes });
      } else {
        ensureDir(tmpDir);
        const pages = [];
        for (const c of g.chapters) pages.push(...(await jpegPagesFor(c.images, tmpDir, warnings, ffmpegState)));
        if (pages.length === 0) {
          warnings.push(`Không tạo được ${path.basename(outPath)}: không có trang JPEG hợp lệ.`);
          continue;
        }
        const r = writePdf(outPath, pages, { title: g.label });
        files.push({ path: r.path, pages: r.pages, bytes: r.bytes });
      }
    }
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  if (files.length === 0) throw new Error(warnings[0] || 'Không xuất được tệp nào.');
  return { outDir: outRoot, files, warnings };
}

restoreMangaJobs();
startMangaUpdateScheduler();

module.exports = {
  checkFollowedUpdates,
  setFollowedOptions,
  markFollowedSeen,
  diffNewChapters,
  exportMangaChapters,
  controlMangaJob,
  readMangaState,
  toggleFollowManga,
  recordMangaHistory,
  searchManga,
  getMangaChapters,
  getChapterPages,
  startChapterDownload,
  listMangaJobs,
  listLocalMangaLibrary,
};
