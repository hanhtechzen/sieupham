// Small HTTP helpers shared by the platform uploaders (Node 22 global fetch).
const fs = require('fs');

class PublishError extends Error {
  constructor(message, { status = 0, retryable = false, body = null } = {}) {
    super(message);
    this.name = 'PublishError';
    this.status = status;
    this.retryable = retryable;
    this.body = body;
  }
}

const isRetryableStatus = (s) => s === 408 || s === 429 || s >= 500;

function abortError() {
  const e = new PublishError('Đã hủy tác vụ đăng.', { retryable: false });
  e.cancelled = true;
  return e;
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const t = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(abortError());
    };
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

/** fetch() that converts network failures into retryable PublishErrors and honours abort. */
async function httpFetch(url, init = {}) {
  try {
    return await fetch(url, init);
  } catch (err) {
    if (init.signal?.aborted) throw abortError();
    throw new PublishError(`Lỗi mạng: ${err.cause?.code || err.message}`, { retryable: true });
  }
}

async function readBody(res) {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 500) };
  }
}

/** Extracts a readable error message from Google / Graph / TikTok style JSON errors. */
function apiErrorMessage(body, fallback) {
  if (!body) return fallback;
  const e = body.error;
  if (typeof e === 'string') return body.error_description ? `${e}: ${body.error_description}` : e;
  if (e && typeof e === 'object') {
    if (e.message) return e.code && typeof e.code === 'string' && e.code !== 'ok' ? `${e.code}: ${e.message}` : e.message;
    if (e.errors?.[0]?.message) return e.errors[0].message;
  }
  if (body.raw) return `${fallback}: ${body.raw}`;
  return fallback;
}

async function fetchJson(url, init = {}) {
  const res = await httpFetch(url, init);
  const body = await readBody(res);
  if (!res.ok) {
    throw new PublishError(apiErrorMessage(body, `HTTP ${res.status}`), {
      status: res.status,
      retryable: isRetryableStatus(res.status),
      body,
    });
  }
  return { res, body };
}

function readChunk(filePath, start, length) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(length);
    let off = 0;
    while (off < length) {
      const n = fs.readSync(fd, buf, off, length - off, start + off);
      if (n <= 0) break;
      off += n;
    }
    return off === length ? buf : buf.subarray(0, off);
  } finally {
    fs.closeSync(fd);
  }
}

function videoMime(filePath) {
  const ext = String(filePath).toLowerCase().split('.').pop();
  if (ext === 'mov') return 'video/quicktime';
  if (ext === 'webm') return 'video/webm';
  if (ext === 'mkv') return 'video/x-matroska';
  return 'video/mp4';
}

module.exports = { PublishError, isRetryableStatus, sleep, httpFetch, readBody, apiErrorMessage, fetchJson, readChunk, videoMime, abortError };
