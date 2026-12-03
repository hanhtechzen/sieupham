// Facebook Page video upload via Graph API (/{page-id}/videos) with a user-supplied Page access token.
// Small files: single multipart POST (source=...). Large files: resumable upload_phase=start/transfer/finish.
// Docs: https://developers.facebook.com/docs/video-api/guides/publishing
const fs = require('fs');
const path = require('path');
const { getAccount, getSecret, patchAccount } = require('./accounts');
const { PublishError, isRetryableStatus, sleep, httpFetch, readBody, apiErrorMessage, readChunk, videoMime } = require('./http');

const endpoints = {
  graph: 'https://graph.facebook.com',
  graphVideo: 'https://graph-video.facebook.com',
};
const DEFAULT_GRAPH_VERSION = 'v23.0';
const tuning = {
  simpleUploadMaxBytes: 50 * 1024 * 1024,
  maxChunkFailures: 6,
  backoffBaseMs: 1000,
};
const MIN_SCHEDULE_MS = 10 * 60 * 1000;
const MAX_SCHEDULE_MS = 30 * 24 * 60 * 60 * 1000;

function accountInfo(accountId) {
  const acc = getAccount(accountId);
  if (!acc || acc.platform !== 'facebook') throw new PublishError('Không tìm thấy tài khoản Facebook Page.');
  const token = getSecret(acc, 'pageToken');
  if (!token) throw new PublishError('Tài khoản Facebook chưa có Page Access Token.');
  return { acc, token, version: acc.graphVersion || DEFAULT_GRAPH_VERSION };
}

async function graphPost(url, form, signal) {
  const res = await httpFetch(url, { method: 'POST', body: form, signal });
  const body = await readBody(res);
  if (!res.ok || body.error) {
    const err = new PublishError(`Facebook: ${apiErrorMessage(body, `HTTP ${res.status}`)}`, {
      status: res.status,
      // Graph marks transient errors with is_transient / code 1, 2 (temporary) or 5xx.
      retryable: isRetryableStatus(res.status) || Boolean(body.error?.is_transient) || [1, 2].includes(body.error?.code),
      body,
    });
    throw err;
  }
  return body;
}

async function testConnection(accountId) {
  const { acc, token, version } = accountInfo(accountId);
  const url = `${endpoints.graph}/${version}/${encodeURIComponent(acc.pageId)}?fields=id,name&access_token=${encodeURIComponent(token)}`;
  const res = await httpFetch(url);
  const body = await readBody(res);
  if (!res.ok || body.error) {
    const msg = apiErrorMessage(body, `HTTP ${res.status}`);
    patchAccount(acc.id, { status: 'error', statusMessage: msg });
    throw new Error(`Facebook: ${msg}`);
  }
  patchAccount(acc.id, { pageName: body.name || '', status: 'connected', statusMessage: `Trang: ${body.name || body.id}` });
  return { ok: true, pageId: body.id, pageName: body.name || '' };
}

function scheduleFields(job) {
  if (!job.publishAt) return { published: 'true' };
  const ts = Date.parse(job.publishAt);
  if (!Number.isFinite(ts)) throw new PublishError('Thời gian hẹn đăng Facebook không hợp lệ.');
  const delta = ts - Date.now();
  if (delta < MIN_SCHEDULE_MS || delta > MAX_SCHEDULE_MS) {
    throw new PublishError('Facebook chỉ cho hẹn giờ đăng từ 10 phút đến 30 ngày kể từ bây giờ.');
  }
  return { published: 'false', scheduled_publish_time: String(Math.floor(ts / 1000)) };
}

function metaFields(job) {
  return {
    title: String(job.title || path.parse(job.filePath).name).slice(0, 255),
    description: String(job.description || ''),
    ...scheduleFields(job),
  };
}

function makeForm(fields) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== '') form.append(k, v);
  return form;
}

async function upload(job, ctx) {
  const { signal, onProgress = () => {}, log = () => {}, saveResume = () => {} } = ctx;
  const { acc, token, version } = accountInfo(job.accountId);
  const st = fs.statSync(job.filePath);
  const size = st.size;
  if (size === 0) throw new PublishError('Tệp video rỗng (0 byte).');
  const meta = metaFields(job); // validates schedule before any bytes are sent
  const videosUrl = `${endpoints.graphVideo}/${version}/${encodeURIComponent(acc.pageId)}/videos`;
  const mime = videoMime(job.filePath);
  const fileName = path.basename(job.filePath);
  const done = (videoId) => {
    onProgress(size, size);
    saveResume(null);
    return { id: String(videoId), url: `https://www.facebook.com/${acc.pageId}/videos/${videoId}` };
  };

  if (size <= tuning.simpleUploadMaxBytes) {
    log(`Upload Facebook một lần (${(size / 1048576).toFixed(1)} MB).`);
    const form = makeForm({ access_token: token, ...meta });
    form.append('source', new Blob([fs.readFileSync(job.filePath)], { type: mime }), fileName);
    onProgress(0, size);
    const body = await graphPost(videosUrl, form, signal);
    if (!body.id) throw new PublishError('Facebook không trả về ID video.');
    log(`Upload xong. Video ID: ${body.id}`);
    return done(body.id);
  }

  // ----- Resumable flow -----
  let session = ctx.resume && ctx.resume.sessionId && ctx.resume.size === size && ctx.resume.mtimeMs === st.mtimeMs ? { ...ctx.resume } : null;
  if (!session) {
    const start = await graphPost(videosUrl, makeForm({ access_token: token, upload_phase: 'start', file_size: String(size) }), signal);
    session = {
      sessionId: start.upload_session_id,
      videoId: start.video_id,
      start: Number(start.start_offset),
      end: Number(start.end_offset),
      size,
      mtimeMs: st.mtimeMs,
    };
    if (!session.sessionId) throw new PublishError('Facebook không trả về upload_session_id.');
    saveResume(session);
    log(`Đã mở phiên upload Facebook (video ${session.videoId}).`);
  } else {
    log(`Tiếp tục phiên upload Facebook từ byte ${session.start}.`);
  }
  onProgress(session.start, size);

  let failures = 0;
  while (session.start < session.end) {
    const len = session.end - session.start;
    const chunk = readChunk(job.filePath, session.start, len);
    const form = makeForm({
      access_token: token,
      upload_phase: 'transfer',
      upload_session_id: session.sessionId,
      start_offset: String(session.start),
    });
    form.append('video_file_chunk', new Blob([chunk], { type: 'application/octet-stream' }), fileName);
    try {
      const r = await graphPost(videosUrl, form, signal);
      session.start = Number(r.start_offset);
      session.end = Number(r.end_offset);
      failures = 0;
      saveResume(session);
      onProgress(session.start, size);
    } catch (e) {
      // Offset mismatch: Graph returns the expected offsets in error_data.
      const ed = e.body?.error?.error_data;
      const parsed = typeof ed === 'string' ? (() => { try { return JSON.parse(ed); } catch { return null; } })() : ed;
      if (parsed && parsed.start_offset !== undefined && parsed.end_offset !== undefined) {
        session.start = Number(parsed.start_offset);
        session.end = Number(parsed.end_offset);
        log(`Facebook yêu cầu gửi lại từ byte ${session.start}.`);
        continue;
      }
      if (!e.retryable) throw e;
      failures += 1;
      if (failures > tuning.maxChunkFailures) throw e;
      log(`Lỗi khi gửi chunk Facebook (${e.message}), thử lại lần ${failures}...`);
      await sleep(tuning.backoffBaseMs * 2 ** (failures - 1), signal);
    }
  }

  const fin = await graphPost(videosUrl, makeForm({ access_token: token, upload_phase: 'finish', upload_session_id: session.sessionId, ...meta }), signal);
  if (fin.success === false) throw new PublishError('Facebook từ chối bước finish.');
  log(`Upload xong. Video ID: ${session.videoId}${meta.published === 'false' ? ' (đã hẹn giờ đăng)' : ''}`);
  return done(session.videoId);
}

module.exports = { testConnection, upload, endpoints, tuning, DEFAULT_GRAPH_VERSION };
