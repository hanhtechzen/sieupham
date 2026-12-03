// Persistent job queues: every queue (downloads, editor renders, TTS, STT, manga, workflow runs...)
// is mirrored to data/queues/<name>.json so jobs survive an app restart and can be resumed.
const fs = require('fs');
const path = require('path');
const { DATA_DIR, ensureDir } = require('./config');

const QUEUE_DIR = path.join(DATA_DIR, 'queues');
const stores = new Map();
// Statuses (across all queues) that mean "not finished yet".
const ACTIVE_STATUSES = new Set(['queued', 'pending', 'running', 'paused']);

function writeAtomic(file, data) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, 'utf8');
  fs.renameSync(tmp, file);
}

/**
 * createJobStore(name, { serialize, maxItems, debounceMs })
 *  - serialize(job) -> plain JSON object to persist (drop processes, listeners, timers)
 *  - load() -> persisted records (oldest first is not guaranteed; caller sorts)
 *  - save(getRecords) -> debounced write; getRecords() returns the live job list
 *  - flush() -> synchronous write of the latest snapshot (called on shutdown)
 */
function createJobStore(name, { serialize = (j) => j, maxItems = 300, debounceMs = 400 } = {}) {
  const file = path.join(QUEUE_DIR, `${name}.json`);
  let timer = null;
  let getter = null;

  const snapshot = () => {
    if (!getter) return null;
    const list = Array.from(getter())
      .map((j) => {
        try {
          return serialize(j);
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    // The cap only trims history: unfinished jobs are always kept so they resume after a restart.
    let finishedKept = 0;
    const capped = list.filter((j) => {
      if (ACTIVE_STATUSES.has(j.status)) return true;
      finishedKept++;
      return finishedKept <= maxItems;
    });
    return JSON.stringify({ version: 1, savedAt: new Date().toISOString(), jobs: capped }, null, 1);
  };

  const store = {
    name,
    file,
    load() {
      try {
        if (!fs.existsSync(file)) return [];
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        return Array.isArray(parsed?.jobs) ? parsed.jobs : [];
      } catch (e) {
        // Corrupt file: keep a copy for debugging and start clean instead of crashing the server.
        try { fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`); } catch { /* ignore */ }
        console.warn(`[jobstore] ${name}: không đọc được hàng đợi đã lưu (${e.message}).`);
        return [];
      }
    },
    save(getRecords) {
      if (getRecords) getter = getRecords;
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        store.flush();
      }, debounceMs);
    },
    flush() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      const data = snapshot();
      if (data === null) return;
      try {
        writeAtomic(file, data);
      } catch (e) {
        console.warn(`[jobstore] ${name}: lỗi ghi hàng đợi (${e.message}).`);
      }
    },
  };
  stores.set(name, store);
  return store;
}

function flushAllStores() {
  for (const s of stores.values()) s.flush();
}

// Modules register cleanup (e.g. kill running yt-dlp / ffmpeg children) so a graceful
// shutdown does not leave orphan processes writing the same files a resumed job will use.
const shutdownTasks = [];
function onShutdown(fn) {
  shutdownTasks.push(fn);
}

let shuttingDown = false;
function gracefulShutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  // Snapshot first: running jobs are persisted as "running" and get re-queued on next start.
  flushAllStores();
  for (const fn of shutdownTasks) {
    try { fn(); } catch { /* ignore */ }
  }
  process.exit(code);
}

let hooksInstalled = false;
function installShutdownHooks() {
  if (hooksInstalled) return;
  hooksInstalled = true;
  process.on('exit', () => {
    if (!shuttingDown) flushAllStores();
  });
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
    try {
      process.on(sig, () => gracefulShutdown(0));
    } catch {
      // signal not supported on this platform
    }
  }
  // Electron spawns the server with an IPC channel and sends 'shutdown' before closing
  // (Windows has no SIGTERM for child processes, kill() would terminate without flushing).
  process.on('message', (msg) => {
    if (msg === 'shutdown' || msg?.type === 'shutdown') gracefulShutdown(0);
  });
}
installShutdownHooks();

/** Status a job should get back after a restart interrupted it. */
const INTERRUPTED_NOTE = '[Khôi phục] App đã tắt khi tác vụ đang chạy — đưa lại vào hàng đợi.';

module.exports = { createJobStore, flushAllStores, onShutdown, gracefulShutdown, INTERRUPTED_NOTE, QUEUE_DIR };
