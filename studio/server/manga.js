const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadSettings, DATA_DIR, ensureDir } = require('./config');

const MANGA_STATE_FILE = path.join(DATA_DIR, 'manga_state.json');
const mangaJobs = new Map();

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
    };
  } catch {
    return { followed: [], history: [] };
  }
}

function saveMangaState(state) {
  ensureDir(DATA_DIR);
  fs.writeFileSync(MANGA_STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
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

async function searchManga({ query = '', page = 1, limit = 16, source = 'mangadex', lang = 'all' }) {
  const offset = (Math.max(1, Number(page) || 1) - 1) * limit;

  if (source === 'comick') {
    try {
      const q = query ? `&q=${encodeURIComponent(query)}` : '';
      const r = await fetch(`https://api.comick.io/v1.0/search?limit=${limit}&page=${page}${q}`, {
        headers: { 'User-Agent': 'N3ONStudio/2.0' },
      });
      if (r.ok) {
        const list = await r.json();
        if (Array.isArray(list) && list.length > 0) {
          return {
            source: 'comick',
            page,
            items: list.map((m) => ({
              id: m.hid || m.slug,
              source: 'comick',
              title: m.title || 'Untitled',
              status: m.status === 1 ? 'ongoing' : 'completed',
              thumbnail: m.md_covers?.[0]?.b2key ? `https://meo.comick.pictures/${m.md_covers[0].b2key}` : null,
            })),
          };
        }
      }
    } catch {
      // fall back to MangaDex
    }
  }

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
  return { source: 'mangadex', page, total: data.total || items.length, items };
}

async function getMangaChapters(mangaId, lang = 'all') {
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

function startChapterDownload({ chapterId, mangaTitle, chapterNum }) {
  if (!chapterId) throw new Error('Thiếu chapterId.');
  const jobId = `mg_${crypto.randomBytes(4).toString('hex')}`;
  const job = {
    id: jobId,
    chapterId,
    mangaTitle: mangaTitle || 'Manga',
    chapterNum: chapterNum || '0',
    status: 'running',
    saved: 0,
    total: 0,
    outDir: '',
    error: null,
    createdAt: new Date().toISOString(),
  };
  mangaJobs.set(jobId, job);

  (async () => {
    try {
      const { pages } = await getChapterPages(chapterId);
      job.total = pages.length;

      const settings = loadSettings();
      const safeManga = String(mangaTitle || 'Manga').replace(/[<>:"/\\|?*]+/g, '').trim().slice(0, 60) || 'Manga';
      const safeCh = String(chapterNum || '0').replace(/[<>:"/\\|?*]+/g, '').trim();
      const outDir = path.join(settings.downloadDir, 'manga', safeManga, `Ch_${safeCh}`);
      ensureDir(outDir);
      job.outDir = outDir;

      for (let i = 0; i < pages.length; i++) {
        const imgRes = await fetch(pages[i].url, { headers: { 'User-Agent': 'N3ONStudio/2.0' } });
        if (!imgRes.ok) continue;
        const ext = path.extname(pages[i].filename) || '.jpg';
        const filePath = path.join(outDir, `${String(i + 1).padStart(3, '0')}${ext}`);
        fs.writeFileSync(filePath, Buffer.from(await imgRes.arrayBuffer()));
        job.saved++;
      }
      job.status = 'done';
    } catch (err) {
      job.status = 'error';
      job.error = err.message;
    }
  })();

  return job;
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

module.exports = {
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
