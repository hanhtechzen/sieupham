// Workflow scheduler: runs saved workflows every N minutes, daily / weekly at HH:MM (local time),
// or whenever a new video lands in a watched folder. Persisted in <DATA_DIR>/schedules.json.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA_DIR, ensureDir } = require('./config');

const SCHEDULES_FILE = path.join(DATA_DIR, 'schedules.json');
const VIDEO_EXT = new Set(['.mp4', '.mkv', '.webm', '.mov']);
const KINDS = ['interval', 'daily', 'weekly', 'watch'];
const TICK_MS = 30 * 1000;
const STABLE_MS = 10 * 1000;
const WATCH_DEBOUNCE_MS = 1500;
const MAX_PROCESSED = 5000;
const CATCH_UP_WINDOW_MS = 24 * 60 * 60 * 1000;

// automation.js is required lazily so the pure helpers below can be unit-tested without the engine.
let automationMod = null;
const automation = () => {
  if (!automationMod) automationMod = require('./automation'); // eslint-disable-line global-require
  return automationMod;
};

// ---------------------------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------------------------

function parseTime(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return { h, min };
}

/**
 * Next firing time (ms) strictly after `fromMs`, or null when the schedule has no time rule.
 * Calendar math uses local Date components (never +24h arithmetic), so DST changes keep HH:MM.
 * A wall time that does not exist (spring-forward gap) fires at the shifted time JS normalises to;
 * a repeated wall time (fall-back) fires once, because we always require a result > fromMs.
 */
function computeNextRun(s, fromMs) {
  if (!s) return null;
  if (s.kind === 'interval') {
    const n = Math.max(1, Number(s.intervalMinutes) || 0);
    return fromMs + n * 60 * 1000;
  }
  if (s.kind !== 'daily' && s.kind !== 'weekly') return null;
  const t = parseTime(s.time);
  if (!t) return null;
  const days = s.kind === 'weekly'
    ? new Set((Array.isArray(s.weekdays) ? s.weekdays : []).map(Number).filter((d) => d >= 0 && d <= 6))
    : null;
  if (days && days.size === 0) return null;
  const from = new Date(fromMs);
  for (let off = 0; off <= 8; off += 1) {
    const cand = new Date(from.getFullYear(), from.getMonth(), from.getDate() + off, t.h, t.min, 0, 0);
    if (cand.getTime() <= fromMs) continue;
    if (days) {
      // Check the weekday of the intended calendar day (a DST gap never moves us to another day).
      const dayOnly = new Date(from.getFullYear(), from.getMonth(), from.getDate() + off, 12, 0, 0, 0);
      if (!days.has(dayOnly.getDay())) continue;
    }
    return cand.getTime();
  }
  return null;
}

const fileKey = (f) => `${path.resolve(f.path).toLowerCase()}|${f.size}|${Math.round(f.mtimeMs)}`;

/**
 * Size-stability check for watched files.
 * entries: [{ path, size, mtimeMs, busy? }], processedKeys: Set(fileKey), obs: Map(path -> {size, mtimeMs, since})
 * Mutates obs and returns entries that are new, non-empty and unchanged for >= stableMs, oldest first.
 */
function evaluateWatchEntries(entries, processedKeys, obs, now, stableMs = STABLE_MS) {
  const ready = [];
  const present = new Set();
  for (const f of entries) {
    present.add(f.path);
    if (processedKeys.has(fileKey(f))) {
      obs.delete(f.path);
      continue;
    }
    const o = obs.get(f.path);
    if (!o || o.size !== f.size || o.mtimeMs !== f.mtimeMs || f.busy) {
      obs.set(f.path, { size: f.size, mtimeMs: f.mtimeMs, since: now });
      continue;
    }
    if (f.size > 0 && now - o.since >= stableMs) ready.push(f);
  }
  for (const p of Array.from(obs.keys())) if (!present.has(p)) obs.delete(p);
  return ready.sort((a, b) => a.mtimeMs - b.mtimeMs);
}

/**
 * Returns new { nodes, edges } with filePath set on the first source/video_input node (in execution
 * order), or with a new source node prepended (wired into the start node) if the workflow has none.
 */
function injectVideoInput(nodes, edges, filePath, orderFn = (n) => n) {
  const nextNodes = JSON.parse(JSON.stringify(nodes || []));
  const nextEdges = JSON.parse(JSON.stringify(edges || []));
  const ordered = orderFn(nextNodes, nextEdges);
  const target = ordered.find((n) => n.type === 'source' || n.type === 'video_input');
  if (target) {
    const real = nextNodes.find((n) => n.id === target.id);
    real.config = { ...(real.config || {}), filePath };
    return { nodes: nextNodes, edges: nextEdges, injectedNodeId: real.id };
  }
  let id = 'n_watch_input';
  while (nextNodes.some((n) => n.id === id)) id += '_';
  const src = {
    id,
    type: 'source',
    title: 'Video từ thư mục theo dõi',
    subtitle: path.basename(filePath),
    x: 10,
    y: 10,
    headerColor: '#1e3a8a',
    inputs: [],
    outputs: ['Video'],
    config: { filePath },
  };
  const start = nextNodes.find((n) => n.type === 'start');
  nextNodes.unshift(src);
  if (start) nextEdges.push([id, start.id]);
  return { nodes: nextNodes, edges: nextEdges, injectedNodeId: id };
}

// ---------------------------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------------------------

let schedules = [];
const observations = new Map(); // scheduleId -> Map(path -> obs)
const watchers = new Map(); // scheduleId -> { folder, watcher, debounce, recheck }

function loadSchedules() {
  try {
    if (!fs.existsSync(SCHEDULES_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(SCHEDULES_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    try { fs.copyFileSync(SCHEDULES_FILE, `${SCHEDULES_FILE}.corrupt-${Date.now()}`); } catch { /* ignore */ }
    console.warn(`[scheduler] Không đọc được schedules.json (${e.message}).`);
    return [];
  }
}

function saveSchedules() {
  ensureDir(DATA_DIR);
  const tmp = `${SCHEDULES_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(schedules, null, 2), 'utf8');
  fs.renameSync(tmp, SCHEDULES_FILE);
}

// ---------------------------------------------------------------------------------------------
// Runtime
// ---------------------------------------------------------------------------------------------

const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
const fmtTime = (ms) => new Date(ms).toLocaleString('vi-VN', { hour12: false });

function lastRunStatus(s) {
  if (!s.lastRunId) return null;
  try {
    const run = automation().getWorkflowRun(s.lastRunId);
    return run ? run.status : null;
  } catch {
    return null;
  }
}

function listVideoFiles(folder) {
  const out = [];
  for (const name of fs.readdirSync(folder)) {
    if (!VIDEO_EXT.has(path.extname(name).toLowerCase())) continue;
    const full = path.join(folder, name);
    let st;
    try {
      st = fs.statSync(full);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    out.push({ path: full, size: st.size, mtimeMs: Math.round(st.mtimeMs) });
  }
  return out;
}

/** On Windows a file still being written is usually opened without write-sharing → EBUSY. */
function isBusy(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r+');
    fs.closeSync(fd);
    return false;
  } catch (e) {
    return e.code === 'EBUSY';
  }
}

function markBaseline(s) {
  s.processed = [];
  try {
    for (const f of listVideoFiles(s.folder)) {
      s.processed.push({ key: fileKey(f), path: f.path, size: f.size, mtimeMs: f.mtimeMs, at: new Date().toISOString(), baseline: true });
    }
  } catch {
    // folder unreadable — nothing to baseline
  }
  s.baselineFolder = s.folder;
  observations.delete(s.id);
}

/** Starts the schedule's workflow. Returns { run } or { skipped, reason }. */
function fire(s, { trigger, filePath = '', force = false } = {}) {
  const { readSavedWorkflows, startWorkflowRun, topologicalSort } = automation();
  const wf = readSavedWorkflows().find((w) => w.id === s.workflowId);
  if (!wf) {
    s.lastError = 'Không tìm thấy quy trình đã lưu (có thể đã bị xóa).';
    return { skipped: true, reason: s.lastError };
  }
  if (!force && !s.allowOverlap && lastRunStatus(s) === 'running') {
    s.lastError = `Bỏ qua lần chạy lúc ${fmtTime(Date.now())}: lượt trước vẫn đang chạy.`;
    s.skippedCount = (s.skippedCount || 0) + 1;
    return { skipped: true, reason: s.lastError };
  }
  let nodes = wf.nodes;
  let edges = wf.edges;
  if (filePath) {
    ({ nodes, edges } = injectVideoInput(wf.nodes, wf.edges, filePath, topologicalSort));
  }
  const run = startWorkflowRun({ nodes, edges, name: wf.name, trigger, workflowId: wf.id });
  s.lastRunAt = new Date().toISOString();
  s.lastRunId = run.id;
  s.lastError = '';
  s.runCount = (s.runCount || 0) + 1;
  return { run };
}

function processWatch(s, now = Date.now()) {
  if (!s.enabled || s.kind !== 'watch') return { started: 0 };
  if (!s.folder || !fs.existsSync(s.folder)) {
    s.lastError = `Thư mục theo dõi không tồn tại: ${s.folder || '(trống)'}`;
    return { started: 0 };
  }
  let entries;
  try {
    entries = listVideoFiles(s.folder);
  } catch (e) {
    s.lastError = `Không đọc được thư mục: ${e.message}`;
    return { started: 0 };
  }
  const processedKeys = new Set((s.processed || []).map((p) => p.key));
  const obs = observations.get(s.id) || new Map();
  observations.set(s.id, obs);
  // Only probe for locks on files that are otherwise ready (cheap: few files at a time).
  for (const f of entries) {
    const o = obs.get(f.path);
    if (o && o.size === f.size && o.mtimeMs === f.mtimeMs && now - o.since >= STABLE_MS && !processedKeys.has(fileKey(f))) {
      f.busy = isBusy(f.path);
    }
  }
  const ready = evaluateWatchEntries(entries, processedKeys, obs, now, STABLE_MS);
  let started = 0;
  let changed = false;
  for (const f of ready) {
    if (!s.allowOverlap && lastRunStatus(s) === 'running') break; // keep pending, retry next scan
    const res = fire(s, { trigger: `watch:${path.basename(f.path)}`, filePath: f.path });
    changed = true;
    if (res.skipped) break;
    s.processed = s.processed || [];
    s.processed.push({ key: fileKey(f), path: f.path, size: f.size, mtimeMs: f.mtimeMs, at: new Date().toISOString(), runId: res.run.id });
    if (s.processed.length > MAX_PROCESSED) s.processed.splice(0, s.processed.length - MAX_PROCESSED);
    obs.delete(f.path);
    started += 1;
  }
  if (changed) saveSchedules();
  scheduleRecheck(s, obs);
  return { started };
}

/** If files are still settling, re-scan right after they become stable instead of waiting 30s. */
function scheduleRecheck(s, obs) {
  const w = watchers.get(s.id);
  if (!w || w.recheck || obs.size === 0) return;
  const earliest = Math.min(...Array.from(obs.values()).map((o) => o.since));
  const delay = Math.max(1000, earliest + STABLE_MS + 500 - Date.now());
  w.recheck = setTimeout(() => {
    w.recheck = null;
    const cur = schedules.find((x) => x.id === s.id);
    if (cur) processWatch(cur);
  }, delay);
  if (w.recheck.unref) w.recheck.unref();
}

function closeWatcher(id) {
  const w = watchers.get(id);
  if (!w) return;
  try { w.watcher.close(); } catch { /* ignore */ }
  clearTimeout(w.debounce);
  clearTimeout(w.recheck);
  watchers.delete(id);
}

function syncWatchers() {
  const wanted = new Map(schedules.filter((s) => s.enabled && s.kind === 'watch' && s.folder && fs.existsSync(s.folder)).map((s) => [s.id, s]));
  for (const [id, w] of watchers) {
    if (!wanted.has(id) || wanted.get(id).folder !== w.folder) closeWatcher(id);
  }
  for (const [id, s] of wanted) {
    if (watchers.has(id)) continue;
    try {
      const entry = { folder: s.folder, watcher: null, debounce: null, recheck: null };
      entry.watcher = fs.watch(s.folder, { persistent: false }, () => {
        clearTimeout(entry.debounce);
        entry.debounce = setTimeout(() => {
          const cur = schedules.find((x) => x.id === id);
          if (cur) processWatch(cur);
        }, WATCH_DEBOUNCE_MS);
      });
      entry.watcher.on('error', () => closeWatcher(id));
      watchers.set(id, entry);
    } catch {
      // fs.watch unavailable (network drive...) — the 30s tick still polls the folder
    }
  }
}

function tick() {
  const now = Date.now();
  let dirty = false;
  for (const s of schedules) {
    if (!s.enabled) continue;
    if (s.kind === 'watch') {
      processWatch(s, now);
      continue;
    }
    const next = s.nextRunAt ? Date.parse(s.nextRunAt) : null;
    if (!next) {
      s.nextRunAt = iso(computeNextRun(s, now));
      dirty = true;
      continue;
    }
    if (next <= now) {
      fire(s, { trigger: `schedule:${s.name}` });
      s.nextRunAt = iso(computeNextRun(s, now));
      dirty = true;
    }
  }
  if (dirty) saveSchedules();
  syncWatchers();
}

// ---------------------------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------------------------

function publicView(s) {
  const { processed = [], ...rest } = s;
  const status = lastRunStatus(s);
  return {
    ...rest,
    lastRunStatus: status,
    running: status === 'running',
    processedCount: processed.filter((p) => !p.baseline).length,
    recentFiles: processed.filter((p) => !p.baseline).slice(-8).reverse().map((p) => ({ path: p.path, at: p.at, runId: p.runId || '' })),
    pendingFiles: Array.from((observations.get(s.id) || new Map()).keys()).map((p) => path.basename(p)),
  };
}

function listSchedules() {
  return schedules.map(publicView);
}

function normalize(input, existing) {
  const { readSavedWorkflows } = automation();
  const s = existing ? { ...existing } : {
    id: `sch_${crypto.randomBytes(4).toString('hex')}`,
    createdAt: new Date().toISOString(),
    enabled: true,
    processed: [],
    runCount: 0,
  };
  const pick = (k, def) => (input[k] !== undefined ? input[k] : (s[k] !== undefined ? s[k] : def));
  s.workflowId = String(pick('workflowId', ''));
  const wf = readSavedWorkflows().find((w) => w.id === s.workflowId);
  if (!wf) throw new Error('Hãy chọn một quy trình đã lưu.');
  s.kind = String(pick('kind', 'daily'));
  if (!KINDS.includes(s.kind)) throw new Error('Loại lịch không hợp lệ.');
  s.name = String(pick('name', '') || '').trim() || wf.name;
  s.intervalMinutes = Math.round(Number(pick('intervalMinutes', 60)) || 60);
  s.time = String(pick('time', '08:00'));
  const wd = pick('weekdays', [1, 2, 3, 4, 5]);
  s.weekdays = Array.from(new Set((Array.isArray(wd) ? wd : []).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))).sort();
  s.folder = String(pick('folder', '') || '').trim();
  s.includeExisting = Boolean(pick('includeExisting', false));
  s.allowOverlap = Boolean(pick('allowOverlap', false));
  if (input.enabled !== undefined) s.enabled = Boolean(input.enabled);

  if (s.kind === 'interval' && (s.intervalMinutes < 1 || s.intervalMinutes > 7 * 24 * 60)) throw new Error('Chu kỳ phải từ 1 phút đến 7 ngày.');
  if ((s.kind === 'daily' || s.kind === 'weekly') && !parseTime(s.time)) throw new Error('Giờ chạy phải theo dạng HH:MM (00:00–23:59).');
  if (s.kind === 'weekly' && s.weekdays.length === 0) throw new Error('Chọn ít nhất một ngày trong tuần.');
  if (s.kind === 'watch') {
    if (!s.folder || !fs.existsSync(s.folder) || !fs.statSync(s.folder).isDirectory()) throw new Error('Thư mục theo dõi không tồn tại.');
  }
  s.updatedAt = new Date().toISOString();
  return s;
}

function afterChange(s, { ruleChanged }) {
  if (s.kind === 'watch') {
    s.nextRunAt = null;
    if (s.baselineFolder !== s.folder) {
      if (s.includeExisting) {
        s.processed = [];
        s.baselineFolder = s.folder;
        observations.delete(s.id);
      } else {
        markBaseline(s);
      }
    }
  } else if (ruleChanged || !s.nextRunAt) {
    s.nextRunAt = iso(computeNextRun(s, Date.now()));
  }
}

function createSchedule(input = {}) {
  const s = normalize(input, null);
  afterChange(s, { ruleChanged: true });
  schedules.push(s);
  saveSchedules();
  syncWatchers();
  return publicView(s);
}

function updateSchedule(id, input = {}) {
  const idx = schedules.findIndex((x) => x.id === id);
  if (idx < 0) return null;
  const prev = schedules[idx];
  const s = normalize(input, prev);
  const ruleChanged = ['kind', 'intervalMinutes', 'time', 'weekdays'].some((k) => JSON.stringify(prev[k]) !== JSON.stringify(s[k]))
    || (s.enabled && !prev.enabled);
  afterChange(s, { ruleChanged });
  schedules[idx] = s;
  saveSchedules();
  syncWatchers();
  return publicView(s);
}

function deleteSchedule(id) {
  const before = schedules.length;
  schedules = schedules.filter((s) => s.id !== id);
  closeWatcher(id);
  observations.delete(id);
  saveSchedules();
  return { ok: schedules.length !== before };
}

function toggleSchedule(id, enabled) {
  const s = schedules.find((x) => x.id === id);
  if (!s) return null;
  s.enabled = enabled === undefined ? !s.enabled : Boolean(enabled);
  if (s.enabled && s.kind !== 'watch') s.nextRunAt = iso(computeNextRun(s, Date.now()));
  if (!s.enabled) observations.delete(s.id);
  s.updatedAt = new Date().toISOString();
  saveSchedules();
  syncWatchers();
  return publicView(s);
}

function runScheduleNow(id) {
  const s = schedules.find((x) => x.id === id);
  if (!s) return null;
  if (s.kind === 'watch') {
    if (!s.enabled) throw new Error('Lịch theo dõi thư mục đang tắt.');
    const { started } = processWatch(s);
    saveSchedules();
    return { ...publicView(s), message: started ? `Đã khởi chạy ${started} tệp mới.` : 'Đã quét thư mục: chưa có tệp mới ổn định (cần đứng yên ~10 giây).' };
  }
  const res = fire(s, { trigger: `schedule:${s.name} (chạy ngay)` });
  saveSchedules();
  if (res.skipped) throw new Error(res.reason);
  return { ...publicView(s), message: `Đã khởi chạy lượt ${res.run.id}.` };
}

let tickTimer = null;
function startScheduler() {
  if (tickTimer) return;
  schedules = loadSchedules();
  const now = Date.now();
  for (const s of schedules) {
    if (!s.enabled || s.kind === 'watch') continue;
    const next = s.nextRunAt ? Date.parse(s.nextRunAt) : null;
    // Missed while the app was closed: catch up once if recent, otherwise move on to the next slot.
    if (next && next < now - CATCH_UP_WINDOW_MS) {
      s.lastError = `Đã bỏ lỡ lịch lúc ${fmtTime(next)} do ứng dụng tắt.`;
      s.nextRunAt = iso(computeNextRun(s, now));
    }
  }
  saveSchedules();
  tickTimer = setInterval(tick, TICK_MS);
  if (tickTimer.unref) tickTimer.unref();
  const first = setTimeout(tick, 3000);
  if (first.unref) first.unref();
}

function stopScheduler() {
  clearInterval(tickTimer);
  tickTimer = null;
  for (const id of Array.from(watchers.keys())) closeWatcher(id);
}

if (!process.env.STUDIO_SCHEDULER_NO_AUTOSTART) startScheduler();

module.exports = {
  listSchedules,
  createSchedule,
  updateSchedule,
  deleteSchedule,
  toggleSchedule,
  runScheduleNow,
  startScheduler,
  stopScheduler,
  tick,
  // pure helpers
  computeNextRun,
  evaluateWatchEntries,
  injectVideoInput,
  fileKey,
  parseTime,
  SCHEDULES_FILE,
};
