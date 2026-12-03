// Unified task dashboard API: one list for downloads, renders, TTS, STT, manga chapters and
// workflow runs, with cancel / retry / remove actions routed to the owning module.
const path = require('path');
const { listJobs, cancelJob, retryJob, removeJob } = require('../downloader');
const { listEditorJobs, cancelEditorJob, retryEditorJob, removeEditorJob } = require('../editor');
const { listTtsQueue, listSttQueue, controlVoiceJob } = require('../voiceover');
const { listMangaJobs, controlMangaJob } = require('../manga');
const { listWorkflowRuns, controlWorkflowRun } = require('../automation');

// Optional job sources contributed by feature modules. Each exports list/control functions
// returning dashboard-shaped jobs; looked up lazily so a missing / broken module never breaks this API.
const EXTRA_SOURCES = [
  { kind: 'comics', module: '../comics', list: 'listComicJobs', control: 'controlComicJob' },
  { kind: 'shorts', module: '../shorts', list: 'listShortsJobs', control: 'controlShortsJob' },
  { kind: 'publish', module: '../publishers', list: 'listPublishJobs', control: 'controlPublishJob' },
];

function extraSource(kind) {
  const src = EXTRA_SOURCES.find((s) => s.kind === kind);
  if (!src) return null;
  try {
    const mod = require(src.module);
    if (typeof mod[src.list] !== 'function') return null;
    return { list: mod[src.list], control: typeof mod[src.control] === 'function' ? mod[src.control] : null };
  } catch {
    return null;
  }
}

// Normalised status: queued | running | done | error | cancelled | paused
function normStatus(s) {
  if (s === 'pending') return 'queued';
  return s || 'queued';
}

function collectTasks() {
  const tasks = [];
  for (const j of listJobs()) {
    tasks.push({
      kind: 'download',
      id: j.id,
      title: j.filename || j.url,
      detail: [j.mode === 'audio' ? 'Âm thanh' : 'Video', j.quality, j.speed, j.eta ? `ETA ${j.eta}` : ''].filter(Boolean).join(' • '),
      status: normStatus(j.status),
      progress: Number(j.progress) || 0,
      error: j.error,
      attempts: j.attempts || 0,
      outputPath: j.outputPath || '',
      createdAt: j.createdAt,
      finishedAt: j.finishedAt || null,
      logs: (j.logs || []).slice(-8),
    });
  }
  for (const j of listEditorJobs()) {
    tasks.push({
      kind: 'render',
      id: j.id,
      title: j.outputName,
      detail: [j.action, j.encoder, j.speed].filter(Boolean).join(' • '),
      status: normStatus(j.status),
      progress: Number(j.progress) || 0,
      error: j.error,
      outputPath: j.outputPath || '',
      createdAt: j.createdAt,
      finishedAt: j.finishedAt || null,
      logs: (j.logs || []).slice(-8),
    });
  }
  for (const j of listTtsQueue()) {
    const status = normStatus(j.status);
    tasks.push({
      kind: 'tts',
      id: j.id,
      title: String(j.text || '').slice(0, 80) || 'TTS',
      detail: [j.provider, j.voice, j.usedProvider].filter(Boolean).join(' • '),
      status,
      progress: status === 'done' ? 100 : 0,
      error: j.error,
      outputPath: j.outputPath || '',
      createdAt: j.createdAt,
      finishedAt: j.finishedAt || null,
      logs: [],
    });
  }
  for (const j of listSttQueue()) {
    const status = normStatus(j.status);
    tasks.push({
      kind: 'stt',
      id: j.id,
      title: j.filePath ? path.basename(j.filePath) : 'STT',
      detail: [`Whisper ${j.model}`, j.targetLang && j.targetLang !== 'none' ? `→ ${j.targetLang}` : '', j.usedProvider].filter(Boolean).join(' • '),
      status,
      progress: status === 'done' ? 100 : 0,
      error: j.error,
      outputPath: j.srtPath || '',
      createdAt: j.createdAt,
      finishedAt: j.finishedAt || null,
      logs: [],
    });
  }
  for (const j of listMangaJobs()) {
    tasks.push({
      kind: 'manga',
      id: j.id,
      title: `${j.mangaTitle} — Ch.${j.chapterNum}`,
      detail: `${j.saved}/${j.total || '?'} trang`,
      status: normStatus(j.status),
      progress: j.total ? Math.round((j.saved / j.total) * 100) : 0,
      error: j.error,
      outputPath: j.outDir || '',
      createdAt: j.createdAt,
      finishedAt: j.finishedAt || null,
      logs: [],
    });
  }
  for (const r of listWorkflowRuns()) {
    const total = Array.isArray(r.nodes) ? r.nodes.length : 0;
    const done = (r.completedNodes || []).length;
    tasks.push({
      kind: 'workflow',
      id: r.id,
      title: r.name,
      detail: [r.trigger && r.trigger !== 'manual' ? `Kích hoạt: ${r.trigger}` : 'Chạy tay', total ? `${done}/${total} bước` : ''].filter(Boolean).join(' • '),
      status: r.paused && r.status === 'running' ? 'paused' : normStatus(r.status),
      progress: total ? Math.round((done / total) * 100) : 0,
      error: r.status === 'error' ? (r.logs || []).slice(-1)[0] || 'Lỗi' : null,
      outputPath: (r.outputs || []).slice(-1)[0] || '',
      createdAt: r.createdAt,
      finishedAt: r.finishedAt || null,
      logs: (r.logs || []).slice(-8),
    });
  }
  for (const src of EXTRA_SOURCES) {
    const mod = extraSource(src.kind);
    if (!mod) continue;
    let list = [];
    try {
      list = mod.list() || [];
    } catch {
      list = [];
    }
    for (const j of list) {
      tasks.push({
        kind: src.kind,
        id: j.id,
        title: j.title || j.id,
        detail: j.detail || (j.totalPages ? `${j.donePages || 0}/${j.totalPages} trang${j.options?.targetLang ? ` • ${j.options.targetLang}` : ''}` : ''),
        status: normStatus(j.status),
        progress: Number(j.progress) || 0,
        error: j.error || null,
        attempts: j.attempts || 0,
        outputPath: j.outputPath || '',
        createdAt: j.createdAt,
        finishedAt: j.finishedAt || null,
        logs: (j.logs || []).slice(-8),
      });
    }
  }
  return tasks.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

function controlTask(kind, id, action) {
  switch (kind) {
    case 'download':
      if (action === 'cancel') return cancelJob(id);
      if (action === 'retry') return Boolean(retryJob(id));
      if (action === 'remove') return removeJob(id);
      break;
    case 'render':
      if (action === 'cancel') return Boolean(cancelEditorJob(id));
      if (action === 'retry') return Boolean(retryEditorJob(id));
      if (action === 'remove') return removeEditorJob(id);
      break;
    case 'tts':
    case 'stt':
      return Boolean(controlVoiceJob(kind, id, action));
    case 'manga':
      return Boolean(controlMangaJob(id, action));
    case 'workflow':
      if (action === 'pause' || action === 'resume' || action === 'cancel' || action === 'retry' || action === 'remove') {
        return Boolean(controlWorkflowRun(id, action));
      }
      break;
    default: {
      const mod = extraSource(kind);
      if (mod && mod.control) return Boolean(mod.control(id, action));
      break;
    }
  }
  return false;
}

module.exports = (app) => {
  app.get('/api/tasks', (_req, res) => {
    const tasks = collectTasks();
    const counts = tasks.reduce((acc, t) => {
      acc[t.status] = (acc[t.status] || 0) + 1;
      return acc;
    }, {});
    res.json({ tasks, counts });
  });

  app.post('/api/tasks/:kind/:id/:action', (req, res) => {
    const { kind, id, action } = req.params;
    if (!['cancel', 'retry', 'remove', 'pause', 'resume'].includes(action)) {
      return res.status(400).json({ error: 'Hành động không hợp lệ.' });
    }
    try {
      const ok = controlTask(kind, id, action);
      if (!ok) return res.status(404).json({ error: 'Không tìm thấy tác vụ hoặc không áp dụng được hành động này.' });
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/tasks/clear-finished', (_req, res) => {
    let removed = 0;
    for (const t of collectTasks()) {
      if (t.status === 'done' || t.status === 'cancelled') {
        if (controlTask(t.kind, t.id, 'remove')) removed++;
      }
    }
    res.json({ ok: true, removed });
  });
};
