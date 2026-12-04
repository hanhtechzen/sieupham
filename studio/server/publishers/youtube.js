// YouTube Data API v3: OAuth 2.0 installed-app flow (loopback redirect + PKCE) and resumable upload.
// Docs: https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol
//       https://developers.google.com/identity/protocols/oauth2/native-app
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getAccount, getSecret, patchAccount } = require('./accounts');
const { PublishError, isRetryableStatus, sleep, httpFetch, readBody, apiErrorMessage, fetchJson, readChunk, videoMime } = require('./http');

// Overridable for tests (mock server) — production values are the official Google endpoints.
const endpoints = {
  auth: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  api: 'https://www.googleapis.com/youtube/v3',
  upload: 'https://www.googleapis.com/upload/youtube/v3',
};
const tuning = {
  chunkSize: 8 * 1024 * 1024, // must be a multiple of 256 KiB
  maxChunkFailures: 6,
  backoffBaseMs: 1000,
};
const SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/youtube',
];

// ---------- OAuth ----------
const pendingAuth = new Map(); // state -> { accountId, verifier, redirectUri, createdAt }
const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function startOAuth(accountId, redirectUri) {
  const acc = getAccount(accountId);
  if (!acc || acc.platform !== 'youtube') throw new Error('Không tìm thấy tài khoản YouTube.');
  if (!acc.clientId) throw new Error('Tài khoản chưa có Client ID.');
  for (const [k, v] of pendingAuth) if (Date.now() - v.createdAt > 15 * 60 * 1000) pendingAuth.delete(k);
  const verifier = b64url(crypto.randomBytes(48));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const state = b64url(crypto.randomBytes(24));
  pendingAuth.set(state, { accountId, verifier, redirectUri, createdAt: Date.now() });
  const q = new URLSearchParams({
    client_id: acc.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  return { authUrl: `${endpoints.auth}?${q.toString()}`, state, redirectUri };
}

async function tokenRequest(params) {
  const { body } = await fetchJson(endpoints.token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  });
  return body;
}

async function finishOAuth({ state, code, error }) {
  const pending = state ? pendingAuth.get(state) : null;
  if (!pending) throw new Error('Phiên đăng nhập không hợp lệ hoặc đã hết hạn (state không khớp). Hãy bấm "Kết nối Google" lại.');
  pendingAuth.delete(state);
  if (error) throw new Error(`Google từ chối cấp quyền: ${error}`);
  if (!code) throw new Error('Thiếu mã xác thực (code) từ Google.');
  const acc = getAccount(pending.accountId);
  if (!acc) throw new Error('Tài khoản đã bị xóa.');
  const tok = await tokenRequest({
    code,
    client_id: acc.clientId,
    client_secret: getSecret(acc, 'clientSecret'),
    redirect_uri: pending.redirectUri,
    grant_type: 'authorization_code',
    code_verifier: pending.verifier,
  });
  if (!tok.refresh_token && !acc.refreshToken) {
    throw new Error('Google không trả về refresh_token. Hãy gỡ quyền ứng dụng tại myaccount.google.com/permissions rồi kết nối lại.');
  }
  patchAccount(acc.id, {
    accessToken: tok.access_token,
    accessTokenExpiresAt: new Date(Date.now() + (Number(tok.expires_in) || 3600) * 1000).toISOString(),
    ...(tok.refresh_token ? { refreshToken: tok.refresh_token } : {}),
    status: 'connected',
    statusMessage: 'Đã kết nối Google.',
  });
  try {
    await testConnection(acc.id);
  } catch {
    // channel lookup is best-effort here; the token itself is valid
  }
  return getAccount(acc.id);
}

async function getAccessToken(accountId, { force = false } = {}) {
  const acc = getAccount(accountId);
  if (!acc || acc.platform !== 'youtube') throw new PublishError('Không tìm thấy tài khoản YouTube.');
  const cached = getSecret(acc, 'accessToken');
  const exp = acc.accessTokenExpiresAt ? Date.parse(acc.accessTokenExpiresAt) : 0;
  if (!force && cached && exp - Date.now() > 60 * 1000) return cached;
  const refresh = getSecret(acc, 'refreshToken');
  if (!refresh) throw new PublishError('Tài khoản YouTube chưa đăng nhập Google (thiếu refresh token).');
  try {
    const tok = await tokenRequest({
      client_id: acc.clientId,
      client_secret: getSecret(acc, 'clientSecret'),
      refresh_token: refresh,
      grant_type: 'refresh_token',
    });
    patchAccount(acc.id, {
      accessToken: tok.access_token,
      accessTokenExpiresAt: new Date(Date.now() + (Number(tok.expires_in) || 3600) * 1000).toISOString(),
      ...(tok.refresh_token ? { refreshToken: tok.refresh_token } : {}),
    });
    return tok.access_token;
  } catch (err) {
    if (err.status === 400 || err.status === 401) {
      patchAccount(acc.id, { status: 'error', statusMessage: `Refresh token bị từ chối (${err.message}). Cần kết nối Google lại.` });
      throw new PublishError(`Không làm mới được token YouTube: ${err.message}`, { status: err.status, retryable: false });
    }
    throw err;
  }
}

async function testConnection(accountId) {
  const token = await getAccessToken(accountId);
  const { body } = await fetchJson(`${endpoints.api}/channels?part=snippet&mine=true`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const ch = body.items?.[0];
  if (!ch) {
    patchAccount(accountId, { status: 'error', statusMessage: 'Tài khoản Google này chưa có kênh YouTube.' });
    throw new Error('Tài khoản Google này chưa có kênh YouTube.');
  }
  patchAccount(accountId, {
    channelId: ch.id,
    channelTitle: ch.snippet?.title || '',
    status: 'connected',
    statusMessage: `Kênh: ${ch.snippet?.title || ch.id}`,
  });
  return { ok: true, channelId: ch.id, channelTitle: ch.snippet?.title || '' };
}

// ---------- Upload ----------
function cleanText(s, max) {
  return String(s || '').replace(/[<>]/g, '').slice(0, max);
}

function normalizeYtLang(code) {
  const c = String(code || '').trim();
  if (!c) return '';
  const low = c.toLowerCase();
  if (low === 'pt' || low === 'pt-br') return 'pt-BR';
  if (low === 'es' || low === 'es-419' || low === 'es-mx') return 'es-419';
  if (low === 'es-es') return 'es';
  if (/^[a-z]{2}(-[A-Za-z0-9]{2,4})?$/.test(c)) return c;
  return '';
}

function buildMetadata(job) {
  let tags = Array.isArray(job.tags) ? job.tags : String(job.tags || '').split(',');
  tags = tags.map((t) => String(t).trim().replace(/[<>]/g, '')).filter(Boolean);
  // YouTube limit: 500 characters for all tags combined.
  const kept = [];
  let total = 0;
  for (const t of tags) {
    const cost = t.length + (t.includes(' ') ? 2 : 0) + (kept.length ? 1 : 0);
    if (total + cost > 500) break;
    kept.push(t);
    total += cost;
  }
  const status = {
    privacyStatus: ['public', 'unlisted', 'private'].includes(job.privacy) ? job.privacy : 'private',
    selfDeclaredMadeForKids: Boolean(job.madeForKids),
  };
  if (job.publishAt) {
    // Scheduled publishing on YouTube requires the video to be private until publishAt.
    status.privacyStatus = 'private';
    status.publishAt = new Date(job.publishAt).toISOString();
  }
  const metaLang = normalizeYtLang(job.language);
  const audioLang = normalizeYtLang(job.audioLanguage || job.language);
  const snippet = {
    title: cleanText(job.title, 100) || cleanText(path.parse(job.filePath).name, 100) || 'Video',
    description: cleanText(job.description, 5000),
    tags: kept,
    categoryId: String(job.categoryId || '22'),
  };
  if (metaLang) snippet.defaultLanguage = metaLang;
  if (audioLang) snippet.defaultAudioLanguage = audioLang;
  return {
    snippet,
    status,
  };
}

async function createSession(token, job, size, mime, signal) {
  const res = await httpFetch(`${endpoints.upload}/videos?uploadType=resumable&part=snippet,status`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Length': String(size),
      'X-Upload-Content-Type': mime,
    },
    body: JSON.stringify(buildMetadata(job)),
    signal,
  });
  if (!res.ok) {
    const body = await readBody(res);
    throw new PublishError(`Tạo phiên upload YouTube thất bại: ${apiErrorMessage(body, `HTTP ${res.status}`)}`, {
      status: res.status,
      retryable: isRetryableStatus(res.status),
      body,
    });
  }
  const loc = res.headers.get('location');
  if (!loc) throw new PublishError('YouTube không trả về URL phiên upload (thiếu header Location).', { retryable: true });
  return loc;
}

const parseRangeEnd = (range) => {
  const m = /bytes=\d+-(\d+)/.exec(range || '');
  return m ? Number(m[1]) + 1 : 0;
};

/** Asks the upload session how many bytes it has. Returns { offset } or { video } when already complete. */
async function queryUploadStatus(uploadUrl, token, size, signal) {
  const res = await httpFetch(uploadUrl, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Range': `bytes */${size}`, 'Content-Length': '0' },
    body: Buffer.alloc(0),
    redirect: 'manual',
    signal,
  });
  if (res.status === 308) {
    await res.arrayBuffer().catch(() => null);
    return { offset: parseRangeEnd(res.headers.get('range')) };
  }
  if (res.status === 200 || res.status === 201) return { video: await readBody(res) };
  const body = await readBody(res);
  if (res.status === 404 || res.status === 410) {
    const e = new PublishError('Phiên upload YouTube đã hết hạn, sẽ tạo phiên mới.', { status: res.status, retryable: true });
    e.sessionExpired = true;
    throw e;
  }
  throw new PublishError(`Không truy vấn được trạng thái upload: ${apiErrorMessage(body, `HTTP ${res.status}`)}`, {
    status: res.status,
    retryable: isRetryableStatus(res.status),
  });
}

async function setThumbnail(token, videoId, thumbPath, signal) {
  const ext = path.extname(thumbPath).toLowerCase();
  const mime = ext === '.png' ? 'image/png' : 'image/jpeg';
  const data = fs.readFileSync(thumbPath);
  if (data.length > 2 * 1024 * 1024) throw new Error('Ảnh thumbnail vượt quá 2MB.');
  await fetchJson(`${endpoints.upload}/thumbnails/set?videoId=${encodeURIComponent(videoId)}&uploadType=media`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': mime },
    body: data,
    signal,
  });
}

async function addVideoToPlaylist(accessToken, playlistId, videoId, signal) {
  const pid = String(playlistId || '').trim();
  if (!pid || !videoId) return null;
  const { body } = await fetchJson(`${endpoints.api}/playlistItems?part=snippet`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      snippet: {
        playlistId: pid,
        resourceId: { kind: 'youtube#video', videoId },
      },
    }),
    signal,
  });
  return body;
}

/**
 * Uploads job.filePath. ctx = { signal, onProgress(sent, total), log(line), resume (persisted obj), saveResume(obj) }.
 * Resume state ({ uploadUrl, size, mtimeMs }) survives restarts so the upload continues where it stopped.
 */
async function upload(job, ctx) {
  const { signal, onProgress = () => {}, log = () => {}, saveResume = () => {} } = ctx;
  const st = fs.statSync(job.filePath);
  const size = st.size;
  const mime = videoMime(job.filePath);
  let token = await getAccessToken(job.accountId);
  let resume = ctx.resume && ctx.resume.uploadUrl && ctx.resume.size === size && ctx.resume.mtimeMs === st.mtimeMs ? ctx.resume : null;
  let uploadUrl = resume ? resume.uploadUrl : '';
  let offset = 0;
  let video = null;

  const newSession = async () => {
    uploadUrl = await createSession(token, job, size, mime, signal);
    saveResume({ uploadUrl, size, mtimeMs: st.mtimeMs });
    offset = 0;
    log('Đã tạo phiên upload YouTube (resumable).');
  };

  if (uploadUrl) {
    try {
      const s = await queryUploadStatus(uploadUrl, token, size, signal);
      if (s.video) video = s.video;
      else offset = s.offset;
      log(`Tiếp tục phiên upload cũ từ byte ${offset}.`);
    } catch (e) {
      if (!e.sessionExpired && !e.retryable) throw e;
      await newSession();
    }
  } else {
    await newSession();
  }
  onProgress(offset, size);

  let failures = 0;
  let authRetried = false;
  while (!video) {
    if (signal?.aborted) throw new PublishError('Đã hủy tác vụ đăng.');
    const len = Math.min(tuning.chunkSize, size - offset);
    let res;
    try {
      if (size === 0) throw new PublishError('Tệp video rỗng (0 byte).');
      const buf = readChunk(job.filePath, offset, len);
      res = await httpFetch(uploadUrl, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': mime,
          'Content-Range': `bytes ${offset}-${offset + buf.length - 1}/${size}`,
        },
        body: buf,
        redirect: 'manual',
        signal,
      });
    } catch (e) {
      if (!e.retryable) throw e;
      res = null;
      failures += 1;
      if (failures > tuning.maxChunkFailures) throw e;
      log(`Lỗi mạng khi gửi chunk (${e.message}), thử lại lần ${failures}...`);
    }

    if (res) {
      if (res.status === 308) {
        await res.arrayBuffer().catch(() => null);
        offset = parseRangeEnd(res.headers.get('range'));
        failures = 0;
        onProgress(offset, size);
        continue;
      }
      if (res.status === 200 || res.status === 201) {
        video = await readBody(res);
        break;
      }
      const body = await readBody(res);
      if (res.status === 401 && !authRetried) {
        authRetried = true;
        token = await getAccessToken(job.accountId, { force: true });
        continue;
      }
      if (res.status === 404 || res.status === 410) {
        log('Phiên upload đã hết hạn, tạo phiên mới và tải lại từ đầu.');
        await newSession();
        continue;
      }
      if (!isRetryableStatus(res.status)) {
        throw new PublishError(`YouTube từ chối upload: ${apiErrorMessage(body, `HTTP ${res.status}`)}`, { status: res.status, body });
      }
      failures += 1;
      if (failures > tuning.maxChunkFailures) {
        throw new PublishError(`YouTube lỗi máy chủ liên tục (HTTP ${res.status}).`, { status: res.status, retryable: true });
      }
      log(`YouTube trả HTTP ${res.status}, thử lại lần ${failures}...`);
    }

    // Exponential back-off with jitter, then ask the session where to resume.
    await sleep(tuning.backoffBaseMs * 2 ** (failures - 1) + Math.floor(Math.random() * 250), signal);
    const s = await queryUploadStatus(uploadUrl, token, size, signal).catch((e) => {
      if (e.sessionExpired) return { expired: true };
      if (e.retryable) return { offset };
      throw e;
    });
    if (s.expired) await newSession();
    else if (s.video) video = s.video;
    else offset = s.offset;
    onProgress(offset, size);
  }

  onProgress(size, size);
  saveResume(null);
  const videoId = video.id;
  if (!videoId) throw new PublishError('YouTube không trả về ID video.');
  log(`Upload xong. Video ID: ${videoId} (trạng thái: ${video.status?.uploadStatus || 'uploaded'}).`);

  if (job.thumbnailPath) {
    if (fs.existsSync(job.thumbnailPath)) {
      try {
        await setThumbnail(token, videoId, job.thumbnailPath, signal);
        log('Đã đặt thumbnail tùy chỉnh.');
      } catch (e) {
        log(`⚠ Không đặt được thumbnail (kênh cần xác minh để dùng thumbnail tùy chỉnh): ${e.message}`);
      }
    } else {
      log(`⚠ Không tìm thấy ảnh thumbnail: ${job.thumbnailPath}`);
    }
  }
  let playlistAdded = false;
  if (job.playlistId) {
    try {
      await addVideoToPlaylist(token, job.playlistId, videoId, signal);
      playlistAdded = true;
      log(`Đã tự động thêm vào Playlist YouTube (${job.playlistId}).`);
    } catch (e) {
      log(`⚠ Không thêm được vào Playlist ${job.playlistId} (nếu tài khoản kết nối cũ chưa cấp quyền Playlist, hãy bấm Kết nối lại Google): ${e.message}`);
    }
  }
  return { id: videoId, url: `https://www.youtube.com/watch?v=${videoId}`, playlistId: playlistAdded ? job.playlistId : '' };
}

module.exports = { startOAuth, finishOAuth, getAccessToken, testConnection, upload, buildMetadata, addVideoToPlaylist, endpoints, tuning, SCOPES };
