const express = require('express');
const cors = require('cors');
const { localOnlyGuard, corsOptions, validateExecutableSettings, isServableMediaPath } = require('./security');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { loadSettings, saveSettings, publicSettings, mergeIncomingSettings, DATA_DIR, ensureDir } = require('./config');
const { getSystemStats, getStorageSummary, runStorageCleanup } = require('./system');
const { listProviders, generateText, freeGoogleTranslate } = require('./ai');
const { execFile } = require('child_process');
const {
  checkBinary,
  probeUrl,
  searchVideos,
  getPlaylistEpisodes,
  startDownload,
  cancelJob,
  listJobs,
  getJob,
  serializeJob,
  listDownloadedFiles,
  deleteDownloadedFile,
} = require('./downloader');
const {
  readMangaState,
  toggleFollowManga,
  recordMangaHistory,
  searchManga,
  getMangaChapters,
  getChapterPages,
  startChapterDownload,
  listMangaJobs,
  listLocalMangaLibrary,
} = require('./manga');
const {
  probeMedia,
  getVideoThumbnail,
  getVideoFilmstrip,
  startEdit,
  saveAssSubtitle,
  saveProjectState,
  loadProjectState,
  listEditorJobs,
  listExports,
  listBuiltInSfx,
  listLibraryAssets,
  getExportsDir,
  primeSourceInfo,
} = require('./editor');
const {
  VOICE_CATALOG,
  readVoiceProfiles,
  saveVoiceProfiles,
  probeLocalAiCapabilities,
  generateVoiceover,
  enqueueTtsBatch,
  listTtsQueue,
  saveSrt,
  translateSrt,
  transcribeMedia,
  enqueueSttJob,
  listSttQueue,
  createMovieReview,
  createAiDubbing,
  remixDubSegments,
  startGpuCloneInstall,
  getGpuCloneInstallStatus,
} = require('./voiceover');
const { ocrAndTranslateComic, saveComicExport, listFolderImages } = require('./comics');
const {
  readSavedWorkflows,
  saveWorkflow,
  deleteWorkflow,
  validateWorkflow,
  startWorkflowRun,
  getWorkflowRun,
  listWorkflowRuns,
  controlWorkflowRun,
  runAssistantChat,
  runQuickPipeline,
} = require('./automation');

const app = express();
const PORT = Number(process.env.PORT || 3847);

// Only the studio UI may call this API (see server/security.js).
app.use(localOnlyGuard({ port: PORT }));
app.use(cors(corsOptions({ port: PORT })));
app.use(express.json({ limit: '40mb' }));

// Health, binaries & local AI capabilities
app.get('/api/health', async (_req, res) => {
  const settings = loadSettings();
  const [ytDlp, ffmpeg, localAi] = await Promise.all([
    checkBinary(settings.ytDlpPath, ['--version']),
    checkBinary(settings.ffmpegPath, ['-version']),
    probeLocalAiCapabilities(),
  ]);
  res.json({
    ok: true,
    version: '2.0.0',
    binaries: { ytDlp, ffmpeg },
    localAi,
    aiProviders: listProviders(),
  });
});

// Live system stats (Real CPU delta + NVIDIA GPU + RAM)
app.get('/api/system/stats', async (_req, res) => {
  try {
    res.json(await getSystemStats());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Real Storage & Cleanup
app.get('/api/system/storage', (_req, res) => {
  res.json(getStorageSummary());
});

app.post('/api/system/cleanup', (req, res) => {
  res.json(runStorageCleanup(req.body || {}));
});

// Safe image proxy (fixes BiliBili / MangaDex hotlink referer headers)
app.get('/api/image-proxy', async (req, res) => {
  const rawUrl = String(req.query.url || '');
  if (!/^https?:\/\//i.test(rawUrl)) return res.status(400).end();
  try {
    const referer = rawUrl.includes('hdslb.com') || rawUrl.includes('bilibili')
      ? 'https://www.bilibili.com/'
      : rawUrl.includes('mangadex')
        ? 'https://mangadex.org/'
        : undefined;
    // MangaDex rejects spoofed browser user-agents (302 -> 403) but serves honest client UAs.
    const ua = rawUrl.includes('mangadex') ? 'N3ONStudio/2.0' : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0';
    const headers = { 'User-Agent': ua };
    if (referer) headers.Referer = referer;
    const upstream = await fetch(rawUrl, { headers });
    if (!upstream.ok) return res.status(upstream.status).end();
    const ct = upstream.headers.get('content-type') || 'image/jpeg';
    res.setHeader('Content-Type', ct);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(Buffer.from(await upstream.arrayBuffer()));
  } catch {
    res.status(502).end();
  }
});

// AI Providers list & live connection tester
app.get('/api/ai/providers', (_req, res) => {
  res.json({ providers: listProviders() });
});

app.post('/api/ai/test-provider', async (req, res) => {
  const { provider = 'auto', model = '' } = req.body || {};
  const t0 = Date.now();
  try {
    if (provider === 'google-translate') {
      const sample = await freeGoogleTranslate('Hello world', 'vi');
      return res.json({ ok: true, provider, latencyMs: Date.now() - t0, reply: sample });
    }
    const out = await generateText({ prompt: 'Reply with OK in 2 words.', provider, model });
    res.json({ ok: true, provider: out.provider, model: out.model, latencyMs: Date.now() - t0, reply: out.text.slice(0, 80) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message, latencyMs: Date.now() - t0 });
  }
});

app.post('/api/system/open-folder', (req, res) => {
  const settings = loadSettings();
  const target = String(req.body?.path || settings.downloadDir || '').trim();
  const dir = target && fs.existsSync(target)
    ? (fs.statSync(target).isFile() ? path.dirname(target) : target)
    : settings.downloadDir;
  ensureDir(dir);
  execFile('explorer.exe', [dir], { windowsHide: true }, () => {});
  res.json({ ok: true, dir });
});

// Projects CRUD + Saved Editor Project State
const PROJECTS_FILE = path.join(DATA_DIR, 'projects.json');
function readProjects() {
  ensureDir(DATA_DIR);
  if (!fs.existsSync(PROJECTS_FILE)) {
    const defDir = path.join(os.homedir(), 'N3ON Studio Projects');
    ensureDir(defDir);
    const seed = [
      {
        id: 'proj_default',
        name: 'Dự án mới',
        path: defDir,
        createdAt: new Date().toISOString(),
      },
    ];
    fs.writeFileSync(PROJECTS_FILE, JSON.stringify(seed, null, 2), 'utf8');
    return seed;
  }
  try {
    return JSON.parse(fs.readFileSync(PROJECTS_FILE, 'utf8'));
  } catch {
    return [];
  }
}

app.get('/api/projects', (_req, res) => {
  res.json({ projects: readProjects() });
});

app.post('/api/projects', (req, res) => {
  const name = String(req.body?.name || 'Dự án mới').trim();
  const projects = readProjects();
  const dir = path.join(os.homedir(), 'N3ON Studio Projects', name.replace(/[^\w\-\s]/g, '_'));
  ensureDir(dir);
  const next = {
    id: `proj_${crypto.randomBytes(4).toString('hex')}`,
    name,
    path: dir,
    createdAt: new Date().toISOString(),
  };
  projects.unshift(next);
  fs.writeFileSync(PROJECTS_FILE, JSON.stringify(projects, null, 2), 'utf8');
  res.status(201).json(next);
});

app.delete('/api/projects/:id', (req, res) => {
  const projects = readProjects().filter((p) => p.id !== req.params.id);
  fs.writeFileSync(PROJECTS_FILE, JSON.stringify(projects, null, 2), 'utf8');
  res.json({ ok: true });
});

app.get('/api/projects/:id/state', (req, res) => {
  res.json({ state: loadProjectState(req.params.id) });
});

app.put('/api/projects/:id/state', (req, res) => {
  res.json(saveProjectState(req.params.id, req.body || {}));
});

// Voice Clone Profiles CRUD
const VOICES_DIR = path.join(DATA_DIR, 'voices');

app.get('/api/voices', (_req, res) => {
  res.json({ voices: readVoiceProfiles() });
});

app.post('/api/voices', (req, res) => {
  const { name, sampleBase64, filename, gender = 'female', pitchShift = 0, refText = '' } = req.body || {};
  if (!name || !name.trim()) return res.status(400).json({ error: 'Thiếu tên hồ sơ giọng.' });
  ensureDir(VOICES_DIR);
  const id = `voice_${crypto.randomBytes(4).toString('hex')}`;
  let samplePath = '';
  if (sampleBase64) {
    const ext = path.extname(filename || 'sample.wav') || '.wav';
    samplePath = path.join(VOICES_DIR, `${id}${ext}`);
    const clean = String(sampleBase64).replace(/^data:[^;]+;base64,/, '');
    fs.writeFileSync(samplePath, Buffer.from(clean, 'base64'));
  }
  const voices = readVoiceProfiles();
  const profile = {
    id,
    name: name.trim(),
    samplePath,
    filename: filename || 'sample.wav',
    gender,
    pitchShift: Number(pitchShift) || 0,
    refText: String(refText || '').trim(),
    createdAt: new Date().toISOString(),
  };
  voices.unshift(profile);
  saveVoiceProfiles(voices);
  res.status(201).json(profile);
});

app.delete('/api/voices/:id', (req, res) => {
  const voices = readVoiceProfiles();
  const target = voices.find((v) => v.id === req.params.id);
  if (target?.samplePath && fs.existsSync(target.samplePath)) {
    try { fs.unlinkSync(target.samplePath); } catch { /* ignore */ }
  }
  saveVoiceProfiles(voices.filter((v) => v.id !== req.params.id));
  res.json({ ok: true });
});

// Settings
// Secrets are encrypted at rest (server/secure.js) and only ever sent to the UI masked.
app.get('/api/settings', (_req, res) => {
  res.json(publicSettings(loadSettings()));
});

app.put('/api/settings', (req, res) => {
  try {
    validateExecutableSettings(req.body || {});
    res.json(publicSettings(saveSettings(mergeIncomingSettings(loadSettings(), req.body || {}))));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Content Downloader
app.post('/api/downloader/search', async (req, res) => {
  const { query = '', limit = 16, seriesOnly = true, platform = 'hongguo', page = 1 } = req.body || {};
  try {
    const result = await searchVideos(String(query).trim(), limit, Boolean(seriesOnly), platform, page);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/downloader/episodes', async (req, res) => {
  const { url } = req.body || {};
  if (!url || typeof url !== 'string') return res.status(400).json({ error: 'Thiếu URL bộ phim / playlist.' });
  try {
    res.json(await getPlaylistEpisodes(url.trim()));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/downloader/start', (req, res) => {
  const { url, mode, quality, formatId, subfolder, prefix, writeSubs, subLangs, force } = req.body || {};
  if (!url || typeof url !== 'string') return res.status(400).json({ error: 'Thiếu URL cần tải.' });
  const job = startDownload({ url: url.trim(), mode, quality, formatId, subfolder, prefix, writeSubs, subLangs, force });
  res.status(201).json(job);
});

app.post('/api/downloader/probe', async (req, res) => {
  const { url } = req.body || {};
  if (!url || typeof url !== 'string') return res.status(400).json({ error: 'Thiếu URL cần phân tích.' });
  try {
    res.json(await probeUrl(url.trim()));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/downloader/jobs', (_req, res) => {
  res.json({ jobs: listJobs() });
});

app.get('/api/downloader/jobs/:id/stream', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Không tìm thấy job.' });
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  res.write(`data: ${JSON.stringify(serializeJob(job))}\n\n`);
  if (job.status !== 'running' && job.status !== 'queued') return res.end();
  job.listeners.add(res);
  req.on('close', () => job.listeners.delete(res));
});

app.post('/api/downloader/jobs/:id/cancel', (req, res) => {
  res.json({ ok: cancelJob(req.params.id) });
});

app.get('/api/downloader/files', (_req, res) => {
  try {
    res.json({ files: listDownloadedFiles() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/downloader/files/:name(*)', (req, res) => {
  res.json({ ok: deleteDownloadedFile(req.params.name) });
});

// Manga Downloader & Local Manga Library
app.post('/api/manga/search', async (req, res) => {
  try {
    res.json(await searchManga(req.body || {}));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/manga/:id/chapters', async (req, res) => {
  try {
    res.json(await getMangaChapters(req.params.id, String(req.query.lang || 'all')));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/manga/chapters/:chapterId/pages', async (req, res) => {
  try {
    res.json(await getChapterPages(req.params.chapterId));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/manga/download-chapter', (req, res) => {
  try {
    const job = startChapterDownload(req.body || {});
    res.status(201).json(job);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/manga/jobs', (_req, res) => {
  res.json({ jobs: listMangaJobs() });
});

app.get('/api/manga/library', (_req, res) => {
  res.json({ series: listLocalMangaLibrary() });
});

app.get('/api/manga/state', (_req, res) => {
  res.json(readMangaState());
});

app.post('/api/manga/follow', (req, res) => {
  res.json(toggleFollowManga(req.body || {}));
});

app.post('/api/manga/history', (req, res) => {
  res.json(recordMangaHistory(req.body || {}));
});

// Video Editor (FFmpeg)
app.post('/api/editor/probe', async (req, res) => {
  try {
    res.json(await probeMedia(req.body?.filePath));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/editor/run', async (req, res) => {
  try {
    if (req.body?.inputPath) await primeSourceInfo(String(req.body.inputPath));
    res.status(201).json(startEdit(req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/editor/jobs', (_req, res) => {
  res.json({ jobs: listEditorJobs() });
});

app.get('/api/editor/exports', (_req, res) => {
  res.json({ files: listExports() });
});

app.post('/api/editor/import-local', (req, res) => {
  try {
    const rawName = decodeURIComponent(String(req.headers['x-filename'] || 'media.mp4'));
    const safeName = path.basename(rawName).replace(/[<>:"/\\|?*]/g, '_');
    const settings = loadSettings();
    const targetDir = /\.(mp3|wav|m4a|srt|ass)$/i.test(safeName) ? getExportsDir() : settings.downloadDir;
    ensureDir(targetDir);
    const outPath = path.join(targetDir, safeName);
    const ws = fs.createWriteStream(outPath);
    req.pipe(ws);
    ws.on('finish', () => {
      const stat = fs.statSync(outPath);
      res.status(201).json({
        name: safeName,
        path: outPath,
        size: stat.size,
        ext: path.extname(safeName).toLowerCase(),
        modifiedAt: stat.mtime.toISOString(),
      });
    });
    ws.on('error', (err) => res.status(500).json({ error: err.message }));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/editor/review', async (req, res) => {
  try {
    res.json(await createMovieReview(req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/editor/dubbing', async (req, res) => {
  try {
    res.json(await createAiDubbing(req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/editor/remix-dub', async (req, res) => {
  try {
    res.json(await remixDubSegments(req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/sfx', (_req, res) => {
  res.json({ sfx: listBuiltInSfx() });
});

app.get('/api/library/assets', (_req, res) => {
  try {
    res.json(listLibraryAssets());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/voiceover/gpu-install', (_req, res) => {
  try {
    res.status(202).json(startGpuCloneInstall());
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/voiceover/gpu-install', (_req, res) => {
  res.json(getGpuCloneInstallStatus());
});

app.get('/api/editor/thumb', async (req, res) => {
  try {
    const thumbPath = await getVideoThumbnail(String(req.query.path || ''));
    res.sendFile(thumbPath);
  } catch {
    res.status(404).end();
  }
});

app.get('/api/editor/filmstrip', async (req, res) => {
  try {
    const stripPath = await getVideoFilmstrip(String(req.query.path || ''));
    res.sendFile(stripPath);
  } catch {
    res.status(404).end();
  }
});

// Media streaming (Range support for <video>, <audio>, <img>)
app.get('/api/media', (req, res) => {
  const target = String(req.query.path || '');
  if (!isServableMediaPath(target)) return res.status(403).json({ error: 'Chỉ phát được tệp video / âm thanh / ảnh / phụ đề.' });
  if (!target || !fs.existsSync(target)) return res.status(404).end();
  const stat = fs.statSync(target);
  if (!stat.isFile()) return res.status(404).end();
  const ext = path.extname(target).toLowerCase();
  const mimeMap = {
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mkv': 'video/x-matroska',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.m4a': 'audio/mp4',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.srt': 'text/plain; charset=utf-8',
    '.ass': 'text/plain; charset=utf-8',
  };
  const contentType = mimeMap[ext] || 'application/octet-stream';
  const range = req.headers.range;

  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? Math.min(parseInt(parts[1], 10), stat.size - 1) : stat.size - 1;
    if (!Number.isFinite(start) || start < 0 || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      return res.end();
    }
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Content-Type': contentType,
    });
    fs.createReadStream(target, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': stat.size,
      'Content-Type': contentType,
    });
    fs.createReadStream(target).pipe(res);
  }
});

// AI Voiceover, TTS, STT & Subtitles
app.get('/api/voiceover/catalog', (_req, res) => {
  res.json({ catalog: VOICE_CATALOG, cloneProfiles: readVoiceProfiles() });
});

app.post('/api/voiceover/tts', async (req, res) => {
  try {
    res.json(await generateVoiceover(req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/voiceover/tts/queue', (_req, res) => {
  res.json({ queue: listTtsQueue() });
});

app.post('/api/voiceover/tts/queue', async (req, res) => {
  try {
    const items = Array.isArray(req.body?.items) ? req.body.items : [req.body];
    res.status(201).json({ added: await enqueueTtsBatch(items) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/voiceover/transcribe', async (req, res) => {
  try {
    res.json(await transcribeMedia(req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/voiceover/stt/queue', (_req, res) => {
  res.json({ queue: listSttQueue() });
});

app.post('/api/voiceover/stt/queue', (req, res) => {
  try {
    res.status(201).json(enqueueSttJob(req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/voiceover/srt/save', (req, res) => {
  try {
    res.json(saveSrt(req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/voiceover/ass/save', (req, res) => {
  try {
    res.json(saveAssSubtitle(req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/voiceover/srt/translate', async (req, res) => {
  try {
    res.json(await translateSrt(req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Comics / Manga Translator
app.post('/api/comics/ocr', async (req, res) => {
  try {
    res.json(await ocrAndTranslateComic(req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/comics/export', (req, res) => {
  try {
    res.json(saveComicExport(req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/comics/folder', (req, res) => {
  try {
    res.json(listFolderImages(req.body?.dirPath));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Automation DAG Engine & AI MCP Assistant
app.get('/api/automation/workflows', (_req, res) => {
  res.json({ workflows: readSavedWorkflows() });
});

app.post('/api/automation/workflows', (req, res) => {
  res.status(201).json(saveWorkflow(req.body || {}));
});

app.delete('/api/automation/workflows/:id', (req, res) => {
  res.json(deleteWorkflow(req.params.id));
});

app.post('/api/automation/validate', (req, res) => {
  const { nodes = [], edges = [] } = req.body || {};
  res.json(validateWorkflow(nodes, edges));
});

app.post('/api/automation/run', (req, res) => {
  try {
    res.status(201).json(startWorkflowRun(req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/automation/runs', (_req, res) => {
  res.json({ runs: listWorkflowRuns() });
});

app.get('/api/automation/runs/:id', (req, res) => {
  const run = getWorkflowRun(req.params.id);
  if (!run) return res.status(404).json({ error: 'Không tìm thấy lượt chạy.' });
  res.json(run);
});

app.post('/api/automation/runs/:id/:action', (req, res) => {
  const run = controlWorkflowRun(req.params.id, req.params.action);
  if (!run) return res.status(404).json({ error: 'Không tìm thấy lượt chạy.' });
  res.json(run);
});

app.post('/api/automation/chat', async (req, res) => {
  try {
    res.json(await runAssistantChat(req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/automation/pipeline', (req, res) => {
  try {
    res.json(runQuickPipeline(req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Feature route modules: every server/routes/*.js exports (app) => void and registers its own endpoints.
const routesDir = path.join(__dirname, 'routes');
if (fs.existsSync(routesDir)) {
  for (const file of fs.readdirSync(routesDir).filter((f) => f.endsWith('.js')).sort()) {
    try {
      require(path.join(routesDir, file))(app);
    } catch (err) {
      console.error(`[routes] Không nạp được ${file}: ${err.message}`);
    }
  }
}

// Ensure unknown /api/* routes always return JSON (never index.html)
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint không tồn tại trên bản server đang chạy.' });
});

// Serve built frontend in production
const distDir = path.join(__dirname, '..', 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

app.listen(PORT, '127.0.0.1', () => {
  console.log(`[N3ON Studio API v2.0] listening on http://127.0.0.1:${PORT}`);
});
