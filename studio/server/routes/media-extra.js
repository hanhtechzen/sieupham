// Downloader extras (subtitles / archive / retry / yt-dlp update), manga update checks + CBZ/PDF
// export, and comics background chapter jobs + webtoon splitter.
const {
  startDownload,
  retryJob,
  removeJob,
  findExistingDownloads,
  getYtDlpInfo,
  updateYtDlp,
} = require('../downloader');
const { checkFollowedUpdates, setFollowedOptions, markFollowedSeen, exportMangaChapters } = require('../manga');
const {
  startComicChapterJob,
  listComicJobs,
  controlComicJob,
  getComicJobResult,
  saveComicPageBubbles,
} = require('../comics');
const { splitWebtoonFolder } = require('../webtoon');

const wrap = (fn, status = 400) => async (req, res) => {
  try {
    res.json(await fn(req, res));
  } catch (err) {
    if (!res.headersSent) res.status(err.statusCode || status).json({ error: err.message });
  }
};

module.exports = (app) => {
  // ----- Downloader -----
  // Full-featured enqueue (the legacy /api/downloader/start route does not forward subtitle / force options).
  app.post('/api/downloader/enqueue', (req, res) => {
    const { url, mode, quality, formatId, subfolder, prefix, writeSubs, subLangs, force } = req.body || {};
    if (!url || typeof url !== 'string') return res.status(400).json({ error: 'Thiếu URL cần tải.' });
    res.status(201).json(startDownload({ url: url.trim(), mode, quality, formatId, subfolder, prefix, writeSubs, subLangs, force }));
  });

  app.post('/api/downloader/check-existing', wrap((req) => {
    const urls = Array.isArray(req.body?.urls) ? req.body.urls : [req.body?.url];
    const results = {};
    for (const u of urls.filter((x) => typeof x === 'string' && x.trim()).slice(0, 500)) {
      results[u] = findExistingDownloads(u);
    }
    if (!Array.isArray(req.body?.urls)) {
      const only = Object.values(results)[0];
      if (!only) throw new Error('Thiếu URL cần kiểm tra.');
      return only;
    }
    return { results };
  }));

  app.post('/api/downloader/jobs/:id/retry', (req, res) => {
    const job = retryJob(req.params.id);
    if (!job) return res.status(404).json({ error: 'Không tìm thấy job.' });
    res.json(job);
  });

  app.delete('/api/downloader/jobs/:id', (req, res) => {
    const ok = removeJob(req.params.id);
    if (!ok) return res.status(404).json({ error: 'Không tìm thấy job.' });
    res.json({ ok: true });
  });

  app.get('/api/downloader/ytdlp', wrap(() => getYtDlpInfo(), 500));
  app.post('/api/downloader/ytdlp/update', wrap(() => updateYtDlp(), 500));

  // ----- Manga -----
  app.post('/api/manga/check-updates', wrap((req) => checkFollowedUpdates({ id: String(req.body?.id || '') }), 500));
  app.post('/api/manga/followed/:id/options', wrap((req) => setFollowedOptions(req.params.id, req.body || {})));
  app.post('/api/manga/followed/:id/seen', wrap((req) => markFollowedSeen(req.params.id, req.body?.chapterIds || null)));
  app.post('/api/manga/export', wrap((req) => exportMangaChapters(req.body || {})));

  // ----- Comics -----
  app.get('/api/comics/jobs', (_req, res) => res.json({ jobs: listComicJobs() }));
  app.post('/api/comics/jobs', (req, res) => {
    try {
      res.status(201).json(startComicChapterJob(req.body || {}));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  app.get('/api/comics/jobs/:id', (req, res) => {
    const job = getComicJobResult(req.params.id);
    if (!job) return res.status(404).json({ error: 'Không tìm thấy tác vụ dịch.' });
    res.json(job);
  });
  app.put('/api/comics/jobs/:id/pages/:name', wrap((req) => saveComicPageBubbles(req.params.id, req.params.name, req.body?.bubbles)));
  app.post('/api/comics/jobs/:id/:action', (req, res) => {
    const { id, action } = req.params;
    if (!['cancel', 'retry', 'remove'].includes(action)) return res.status(400).json({ error: 'Hành động không hợp lệ.' });
    const job = controlComicJob(id, action);
    if (!job) return res.status(404).json({ error: 'Không tìm thấy tác vụ hoặc không áp dụng được hành động này.' });
    res.json(job);
  });
  app.post('/api/comics/webtoon-split', wrap((req) => {
    const { dirPath, targetHeight, threshold } = req.body || {};
    return splitWebtoonFolder(String(dirPath || '').trim(), {
      targetHeight: Number(targetHeight) || 0,
      threshold: threshold !== undefined && threshold !== '' ? Number(threshold) : undefined,
    });
  }));
};
