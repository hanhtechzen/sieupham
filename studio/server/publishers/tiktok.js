// TikTok Content Posting API — "upload to inbox" (draft) flow with FILE_UPLOAD.
// Requires the user's own approved TikTok developer app and a user access token with scope video.upload.
// Docs: https://developers.tiktok.com/doc/content-posting-api-reference-upload-video
//       https://developers.tiktok.com/doc/content-posting-api-media-transfer-guide
const fs = require('fs');
const { getAccount, getSecret, patchAccount } = require('./accounts');
const { PublishError, isRetryableStatus, sleep, httpFetch, readBody, readChunk, videoMime } = require('./http');

const endpoints = { api: 'https://open.tiktokapis.com' };
const tuning = {
  chunkSize: 10 * 1024 * 1024, // TikTok: 5–64 MB per chunk, final chunk may be larger (≤128 MB)
  singleUploadMaxBytes: 64 * 1024 * 1024,
  maxChunkFailures: 6,
  backoffBaseMs: 1000,
  pollIntervalMs: 5000,
  pollTimeoutMs: 20 * 60 * 1000,
};

function tiktokError(body, status) {
  const e = body?.error || {};
  const code = e.code || `HTTP ${status}`;
  const msg = e.message ? `${code}: ${e.message}` : code;
  return new PublishError(`TikTok: ${msg}`, {
    status,
    retryable: isRetryableStatus(status) || code === 'rate_limit_exceeded' || code === 'internal_error',
    body,
  });
}

async function api(pathname, { token, method = 'POST', json, signal }) {
  const res = await httpFetch(`${endpoints.api}${pathname}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(json ? { 'Content-Type': 'application/json; charset=UTF-8' } : {}),
    },
    body: json ? JSON.stringify(json) : undefined,
    signal,
  });
  const body = await readBody(res);
  if (!res.ok || (body.error && body.error.code && body.error.code !== 'ok')) throw tiktokError(body, res.status);
  return body;
}

async function refreshToken(acc) {
  const refresh = getSecret(acc, 'refreshToken');
  const clientSecret = getSecret(acc, 'clientSecret');
  if (!refresh || !acc.clientKey || !clientSecret) return null;
  const res = await httpFetch(`${endpoints.api}/v2/oauth/token/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_key: acc.clientKey,
      client_secret: clientSecret,
      grant_type: 'refresh_token',
      refresh_token: refresh,
    }).toString(),
  });
  const body = await readBody(res);
  if (!res.ok || !body.access_token) {
    patchAccount(acc.id, { status: 'error', statusMessage: `Không làm mới được token TikTok: ${body.error_description || body.error || res.status}` });
    throw new PublishError(`Không làm mới được token TikTok: ${body.error_description || body.error || `HTTP ${res.status}`}`);
  }
  patchAccount(acc.id, {
    accessToken: body.access_token,
    ...(body.refresh_token ? { refreshToken: body.refresh_token } : {}),
    accessTokenExpiresAt: new Date(Date.now() + (Number(body.expires_in) || 86400) * 1000).toISOString(),
  });
  return body.access_token;
}

async function getToken(accountId, { force = false } = {}) {
  const acc = getAccount(accountId);
  if (!acc || acc.platform !== 'tiktok') throw new PublishError('Không tìm thấy tài khoản TikTok.');
  const exp = acc.accessTokenExpiresAt ? Date.parse(acc.accessTokenExpiresAt) : 0;
  if (force || (exp && exp - Date.now() < 60 * 1000)) {
    const fresh = await refreshToken(acc);
    if (fresh) return fresh;
  }
  const token = getSecret(acc, 'accessToken');
  if (!token) throw new PublishError('Tài khoản TikTok chưa có Access Token.');
  return token;
}

async function testConnection(accountId) {
  const token = await getToken(accountId);
  try {
    const body = await api('/v2/user/info/?fields=open_id,display_name', { token, method: 'GET' });
    const u = body.data?.user || {};
    patchAccount(accountId, { openId: u.open_id || '', displayName: u.display_name || '', status: 'connected', statusMessage: `Tài khoản: ${u.display_name || u.open_id || 'OK'}` });
    return { ok: true, displayName: u.display_name || '' };
  } catch (e) {
    const code = e.body?.error?.code;
    if (code === 'scope_not_authorized') {
      // Token is valid, it just lacks user.info.basic — uploads only need video.upload.
      patchAccount(accountId, { status: 'connected', statusMessage: 'Token hợp lệ (thiếu scope user.info.basic nên không đọc được tên).' });
      return { ok: true, displayName: '' };
    }
    patchAccount(accountId, { status: 'error', statusMessage: e.message });
    throw e;
  }
}

function chunkPlan(size) {
  if (size <= tuning.singleUploadMaxBytes || size < tuning.chunkSize) return { chunkSize: size, count: 1 };
  const count = Math.floor(size / tuning.chunkSize); // the last chunk absorbs the remainder
  return { chunkSize: tuning.chunkSize, count };
}

async function pollStatus(token, publishId, { signal, log, accountId }) {
  const deadline = Date.now() + tuning.pollTimeoutMs;
  let lastStatus = '';
  let tok = token;
  while (Date.now() < deadline) {
    let body;
    try {
      body = await api('/v2/post/publish/status/fetch/', { token: tok, json: { publish_id: publishId }, signal });
    } catch (e) {
      if (e.body?.error?.code === 'access_token_invalid') {
        tok = await getToken(accountId, { force: true });
        continue;
      }
      if (!e.retryable) throw e;
      await sleep(tuning.pollIntervalMs, signal);
      continue;
    }
    const st = body.data?.status || '';
    if (st !== lastStatus) {
      log(`Trạng thái TikTok: ${st}`);
      lastStatus = st;
    }
    if (st === 'SEND_TO_USER_INBOX' || st === 'PUBLISH_COMPLETE') return st;
    if (st === 'FAILED') throw new PublishError(`TikTok xử lý thất bại: ${body.data?.fail_reason || 'không rõ lý do'}`);
    await sleep(tuning.pollIntervalMs, signal);
  }
  throw new PublishError('Hết thời gian chờ TikTok xử lý video.', { retryable: false });
}

async function upload(job, ctx) {
  const { signal, onProgress = () => {}, log = () => {}, saveResume = () => {} } = ctx;
  const st = fs.statSync(job.filePath);
  const size = st.size;
  if (size === 0) throw new PublishError('Tệp video rỗng (0 byte).');
  let token = await getToken(job.accountId);

  // Upload already finished before a restart → only poll.
  if (ctx.resume && ctx.resume.publishId && ctx.resume.uploaded) {
    log(`Tiếp tục theo dõi publish_id ${ctx.resume.publishId}.`);
    onProgress(size, size);
    const status = await pollStatus(token, ctx.resume.publishId, { signal, log, accountId: job.accountId });
    saveResume(null);
    return { id: ctx.resume.publishId, url: '', note: status };
  }

  const plan = chunkPlan(size);
  let init;
  try {
    init = await api('/v2/post/publish/inbox/video/init/', {
      token,
      json: { source_info: { source: 'FILE_UPLOAD', video_size: size, chunk_size: plan.chunkSize, total_chunk_count: plan.count } },
      signal,
    });
  } catch (e) {
    if (e.body?.error?.code !== 'access_token_invalid') throw e;
    token = await getToken(job.accountId, { force: true });
    init = await api('/v2/post/publish/inbox/video/init/', {
      token,
      json: { source_info: { source: 'FILE_UPLOAD', video_size: size, chunk_size: plan.chunkSize, total_chunk_count: plan.count } },
      signal,
    });
  }
  const publishId = init.data?.publish_id;
  const uploadUrl = init.data?.upload_url;
  if (!publishId || !uploadUrl) throw new PublishError('TikTok không trả về publish_id / upload_url.');
  saveResume({ publishId, uploaded: false });
  log(`Đã khởi tạo upload TikTok (publish_id ${publishId}, ${plan.count} chunk).`);

  const mime = videoMime(job.filePath);
  let sent = 0;
  onProgress(0, size);
  for (let i = 0; i < plan.count; i += 1) {
    const first = i * plan.chunkSize;
    const last = i === plan.count - 1 ? size - 1 : first + plan.chunkSize - 1;
    const buf = readChunk(job.filePath, first, last - first + 1);
    let failures = 0;
    for (;;) {
      let res = null;
      try {
        res = await httpFetch(uploadUrl, {
          method: 'PUT',
          headers: { 'Content-Type': mime, 'Content-Range': `bytes ${first}-${last}/${size}` },
          body: buf,
          signal,
        });
      } catch (e) {
        if (!e.retryable) throw e;
      }
      if (res && (res.status === 201 || res.status === 206 || res.status === 200)) {
        await res.arrayBuffer().catch(() => null);
        break;
      }
      if (res && !isRetryableStatus(res.status)) {
        const body = await readBody(res);
        throw new PublishError(`TikTok từ chối chunk ${i + 1}/${plan.count}: HTTP ${res.status} ${body.raw || body.error?.message || ''}`.trim(), { status: res.status });
      }
      failures += 1;
      if (failures > tuning.maxChunkFailures) throw new PublishError(`Gửi chunk TikTok thất bại nhiều lần (chunk ${i + 1}).`, { retryable: true });
      log(`Lỗi khi gửi chunk TikTok ${i + 1}/${plan.count}, thử lại lần ${failures}...`);
      await sleep(tuning.backoffBaseMs * 2 ** (failures - 1), signal);
    }
    sent = last + 1;
    onProgress(sent, size);
  }
  saveResume({ publishId, uploaded: true });
  log('Đã gửi xong video lên TikTok, đang chờ xử lý...');
  const status = await pollStatus(token, publishId, { signal, log, accountId: job.accountId });
  saveResume(null);
  log(status === 'SEND_TO_USER_INBOX'
    ? 'Video đã vào hộp thư nháp TikTok — mở app TikTok để hoàn tất đăng.'
    : 'TikTok báo đã đăng xong.');
  return { id: publishId, url: '', note: status };
}

module.exports = { testConnection, upload, chunkPlan, endpoints, tuning };
