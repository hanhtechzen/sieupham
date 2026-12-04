// Persistent publish queue (jobstore 'publish'): uploads files to YouTube / Facebook Page / TikTok with
// byte progress, retries with back-off, local hold-until-time scheduling, cancel / retry / remove.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createJobStore, INTERRUPTED_NOTE } = require('../jobstore');
const accounts = require('./accounts');
const youtube = require('./youtube');
const facebook = require('./facebook');
const tiktok = require('./tiktok');

const UPLOADERS = { youtube, facebook, tiktok };
const PLATFORM_LABEL = { youtube: 'YouTube', facebook: 'Facebook', tiktok: 'TikTok' };
const MAX_CONCURRENT = 2;
const MAX_ATTEMPTS = 4;
const TICK_MS = 2000;

const jobs = new Map();
const controllers = new Map(); // id -> AbortController for running jobs
const waiters = new Map(); // id -> [{ resolve, reject }]
const store = createJobStore('publish', { maxItems: 300 });
const persist = () => store.save(() => jobs.values());

function pad(n) {
  return String(n).padStart(2, '0');
}

/** Replaces {{filename}}, {{date}}, {{time}}, {{workflow}} placeholders. */
function renderTemplate(str, vars = {}) {
  const d = new Date();
  const all = {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
    ...vars,
  };
  return String(str || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (m, key) => (all[key] !== undefined ? String(all[key]) : m));
}

function log(job, line) {
  const stamp = new Date().toLocaleTimeString('vi-VN', { hour12: false });
  job.logs.push(`[${stamp}] ${line}`);
  if (job.logs.length > 80) job.logs.splice(0, job.logs.length - 80);
  persist();
}

function settle(job) {
  const list = waiters.get(job.id);
  if (!list) return;
  waiters.delete(job.id);
  for (const w of list) {
    if (job.status === 'done') w.resolve(job);
    else w.reject(new Error(job.status === 'cancelled' ? 'Tác vụ đăng đã bị hủy.' : job.error || 'Đăng thất bại.'));
  }
}

function view(job) {
  if (!job) return null;
  const { resume, ...rest } = job;
  return {
    ...rest,
    kind: 'publish',
    platformLabel: PLATFORM_LABEL[job.platform] || job.platform,
    outputPath: job.filePath,
    url: job.result?.url || '',
    detail: [
      PLATFORM_LABEL[job.platform],
      job.accountName,
      job.status === 'queued' && job.holdUntil && Date.parse(job.holdUntil) > Date.now() ? `giữ tới ${new Date(job.holdUntil).toLocaleString('vi-VN')}` : '',
      job.status === 'queued' && job.nextAttemptAt && Date.parse(job.nextAttemptAt) > Date.now() ? `thử lại lúc ${new Date(job.nextAttemptAt).toLocaleTimeString('vi-VN')}` : '',
      job.publishAt && job.platform !== 'tiktok' ? `hẹn đăng ${new Date(job.publishAt).toLocaleString('vi-VN')}` : '',
    ].filter(Boolean).join(' • '),
  };
}

function enqueuePublish(payload = {}) {
  const platform = String(payload.platform || '');
  if (!UPLOADERS[platform]) throw new Error('Nền tảng đăng không hợp lệ (youtube | facebook | tiktok).');
  const acc = accounts.getAccount(String(payload.accountId || ''));
  if (!acc || acc.platform !== platform) throw new Error(`Chưa chọn tài khoản ${PLATFORM_LABEL[platform]} hợp lệ.`);
  const filePath = String(payload.filePath || '').trim();
  if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) throw new Error(`Không tìm thấy tệp cần đăng: ${filePath || '(trống)'}`);

  const vars = { filename: path.parse(filePath).name, ...(payload.vars || {}) };
  let publishAt = null;
  if (payload.publishAt) {
    const ts = Date.parse(payload.publishAt);
    if (!Number.isFinite(ts)) throw new Error('Thời gian hẹn đăng không hợp lệ.');
    if (ts <= Date.now() + 60 * 1000) throw new Error('Thời gian hẹn đăng phải ở tương lai.');
    if (platform === 'facebook' && (ts - Date.now() < 10 * 60 * 1000 || ts - Date.now() > 30 * 24 * 3600 * 1000)) {
      throw new Error('Facebook chỉ cho hẹn giờ đăng từ 10 phút đến 30 ngày kể từ bây giờ.');
    }
    publishAt = new Date(ts).toISOString();
  }
  let holdUntil = payload.holdUntil ? new Date(payload.holdUntil).toISOString() : null;
  // TikTok has no server-side scheduling for inbox uploads: hold the job locally until the time.
  if (platform === 'tiktok' && publishAt) holdUntil = publishAt;

  const tags = Array.isArray(payload.tags) ? payload.tags : String(payload.tags || '').split(',');
  const job = {
    id: `pub_${crypto.randomBytes(5).toString('hex')}`,
    platform,
    accountId: acc.id,
    accountName: acc.channelTitle || acc.pageName || acc.displayName || acc.name,
    filePath,
    title: renderTemplate(payload.title || '{{filename}}', vars).trim(),
    description: renderTemplate(payload.description || '', vars),
    tags: tags.map((t) => renderTemplate(String(t), vars).trim()).filter(Boolean),
    privacy: ['public', 'unlisted', 'private'].includes(payload.privacy) ? payload.privacy : 'private',
    categoryId: String(payload.categoryId || '22'),
    language: String(payload.language || '').trim(),
    audioLanguage: String(payload.audioLanguage || payload.language || '').trim(),
    playlistId: String(payload.playlistId || '').trim(),
    madeForKids: Boolean(payload.madeForKids),
    thumbnailPath: String(payload.thumbnailPath || '').trim(),
    publishAt,
    holdUntil,
    source: payload.source || null,
    status: 'queued',
    progress: 0,
    bytesSent: 0,
    bytesTotal: fs.statSync(filePath).size,
    attempts: 0,
    maxAttempts: MAX_ATTEMPTS,
    nextAttemptAt: null,
    error: '',
    result: null,
    resume: null,
    logs: [],
    createdAt: new Date().toISOString(),
    startedAt: null,
    finishedAt: null,
  };
  jobs.set(job.id, job);
  log(job, `Đã xếp hàng đăng lên ${PLATFORM_LABEL[platform]} (${acc.name}).${holdUntil ? ` Giữ tới ${new Date(holdUntil).toLocaleString('vi-VN')}.` : ''}`);
  setImmediate(tick);
  return view(job);
}

async function runJob(job) {
  const controller = new AbortController();
  controllers.set(job.id, controller);
  job.status = 'running';
  job.attempts += 1;
  job.startedAt = new Date().toISOString();
  job.error = '';
  job.nextAttemptAt = null;
  log(job, `Bắt đầu upload (lần ${job.attempts}/${job.maxAttempts}).`);
  let lastPersist = 0;
  try {
    if (!fs.existsSync(job.filePath)) throw Object.assign(new Error(`Tệp không còn tồn tại: ${job.filePath}`), { retryable: false });
    const result = await UPLOADERS[job.platform].upload(job, {
      signal: controller.signal,
      resume: job.resume,
      saveResume: (r) => {
        job.resume = r;
        persist();
      },
      onProgress: (sent, total) => {
        job.bytesSent = sent;
        job.bytesTotal = total;
        job.progress = total ? Math.min(100, Math.round((sent / total) * 1000) / 10) : 0;
        if (Date.now() - lastPersist > 1000) {
          lastPersist = Date.now();
          persist();
        }
      },
      log: (line) => log(job, line),
    });
    if (job.cancelRequested) throw Object.assign(new Error('Đã hủy.'), { cancelled: true });
    job.status = 'done';
    job.progress = 100;
    job.result = result;
    job.resume = null;
    job.finishedAt = new Date().toISOString();
    log(job, `✓ Hoàn tất${result.url ? `: ${result.url}` : result.note ? ` (${result.note})` : ''}`);
  } catch (err) {
    if (job.cancelRequested || err.cancelled) {
      job.status = 'cancelled';
      job.finishedAt = new Date().toISOString();
      log(job, 'Đã hủy tác vụ đăng.');
    } else if (err.retryable && job.attempts < job.maxAttempts) {
      const delay = Math.min(30000 * 2 ** (job.attempts - 1), 15 * 60 * 1000);
      job.status = 'queued';
      job.error = err.message;
      job.nextAttemptAt = new Date(Date.now() + delay).toISOString();
      log(job, `✗ ${err.message} — sẽ thử lại sau ${Math.round(delay / 1000)} giây.`);
    } else {
      job.status = 'error';
      job.error = err.message;
      job.finishedAt = new Date().toISOString();
      if (!err.retryable) job.resume = null; // a rejected session must not be reused on manual retry
      log(job, `✗ Lỗi: ${err.message}`);
    }
  } finally {
    controllers.delete(job.id);
    delete job.cancelRequested;
    persist();
    if (job.status !== 'queued') settle(job);
    setImmediate(tick);
  }
}

function tick() {
  const now = Date.now();
  let running = Array.from(jobs.values()).filter((j) => j.status === 'running').length;
  const due = Array.from(jobs.values())
    .filter((j) => j.status === 'queued'
      && (!j.holdUntil || Date.parse(j.holdUntil) <= now)
      && (!j.nextAttemptAt || Date.parse(j.nextAttemptAt) <= now))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const job of due) {
    if (running >= MAX_CONCURRENT) break;
    running += 1;
    runJob(job);
  }
}

function listPublishJobs() {
  return Array.from(jobs.values())
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(view);
}

function getPublishJob(id) {
  return view(jobs.get(id));
}

function controlPublishJob(id, action) {
  const job = jobs.get(id);
  if (!job) return null;
  if (action === 'cancel') {
    if (job.status === 'running') {
      job.cancelRequested = true;
      controllers.get(id)?.abort();
    } else if (job.status === 'queued') {
      job.status = 'cancelled';
      job.finishedAt = new Date().toISOString();
      log(job, 'Đã hủy tác vụ đăng.');
      settle(job);
    }
  } else if (action === 'retry') {
    if (job.status === 'error' || job.status === 'cancelled') {
      job.status = 'queued';
      job.attempts = 0;
      job.error = '';
      job.nextAttemptAt = null;
      job.finishedAt = null;
      log(job, 'Thử lại theo yêu cầu.');
      setImmediate(tick);
    }
  } else if (action === 'remove') {
    if (job.status === 'running') {
      job.cancelRequested = true;
      controllers.get(id)?.abort();
    }
    if (job.status === 'queued') {
      job.status = 'cancelled';
      settle(job);
    }
    jobs.delete(id);
  } else {
    return null;
  }
  persist();
  return view(job);
}

/** Resolves with the finished job, rejects on final error / cancel / timeout. */
function waitForPublishJob(id, timeoutMs = 6 * 60 * 60 * 1000) {
  const job = jobs.get(id);
  if (!job) return Promise.reject(new Error('Không tìm thấy tác vụ đăng.'));
  if (job.status === 'done') return Promise.resolve(view(job));
  if (job.status === 'error' || job.status === 'cancelled') return Promise.reject(new Error(job.error || 'Tác vụ đăng đã dừng.'));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Hết thời gian chờ tác vụ đăng.')), timeoutMs);
    const list = waiters.get(id) || [];
    list.push({
      resolve: (j) => { clearTimeout(timer); resolve(view(j)); },
      reject: (e) => { clearTimeout(timer); reject(e); },
    });
    waiters.set(id, list);
  });
}

function restore() {
  for (const rec of store.load()) {
    if (!rec || !rec.id || jobs.has(rec.id)) continue;
    const job = { ...rec, logs: Array.isArray(rec.logs) ? rec.logs : [] };
    if (job.status === 'running') {
      job.status = 'queued';
      job.logs.push(INTERRUPTED_NOTE);
    }
    jobs.set(job.id, job);
  }
  persist();
}

async function testAccount(id) {
  const acc = accounts.getAccount(id);
  if (!acc) throw new Error('Không tìm thấy tài khoản.');
  return UPLOADERS[acc.platform].testConnection(id);
}

restore();
const timer = setInterval(tick, TICK_MS);
if (timer.unref) timer.unref();
setImmediate(tick);

module.exports = {
  enqueuePublish,
  listPublishJobs,
  getPublishJob,
  controlPublishJob,
  waitForPublishJob,
  renderTemplate,
  testAccount,
  accounts,
  youtube,
  facebook,
  tiktok,
};
