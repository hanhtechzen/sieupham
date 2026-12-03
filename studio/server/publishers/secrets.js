// Token protection for publish accounts.
//
// Primary: server/secure.js (AES-256-GCM with a DPAPI-wrapped master key on Windows) through its
// encryptValue/decryptValue → stored as `enc:v1:...`.
// Fallback (secure.js missing or its master key unavailable): AES-256-GCM with a random per-install
// key in data/.publish-key → stored as `enc1:...`. That fallback keeps tokens out of plain-text JSON
// but does not protect against someone who can read the whole data folder.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA_DIR, ensureDir } = require('../config');

const KEY_FILE = path.join(DATA_DIR, '.publish-key');
const LOCAL_PREFIX = 'enc1:';
const SECURE_PREFIX = 'enc:v1:';

let secure = null;
try {
  // eslint-disable-next-line global-require
  const mod = require('../secure');
  if (typeof mod.encryptValue === 'function' && typeof mod.decryptValue === 'function') secure = mod;
} catch {
  secure = null;
}

let cachedKey = null;
function localKey() {
  if (cachedKey) return cachedKey;
  ensureDir(DATA_DIR);
  if (fs.existsSync(KEY_FILE)) {
    const raw = Buffer.from(fs.readFileSync(KEY_FILE, 'utf8').trim(), 'base64');
    if (raw.length === 32) {
      cachedKey = raw;
      return cachedKey;
    }
  }
  cachedKey = crypto.randomBytes(32);
  fs.writeFileSync(KEY_FILE, cachedKey.toString('base64'), { encoding: 'utf8', mode: 0o600 });
  return cachedKey;
}

function localEncrypt(text) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', localKey(), iv);
  const enc = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return LOCAL_PREFIX + Buffer.concat([iv, cipher.getAuthTag(), enc]).toString('base64');
}

function localDecrypt(text) {
  const raw = Buffer.from(text.slice(LOCAL_PREFIX.length), 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', localKey(), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
}

/** Encrypts a secret string for storage. Empty values stay empty. */
function protectSecret(plain) {
  const text = String(plain || '');
  if (!text) return '';
  if (secure) {
    try {
      const out = secure.encryptValue(text);
      if (typeof out === 'string' && out.startsWith(SECURE_PREFIX)) return out;
    } catch {
      // master key unavailable → local fallback below
    }
  }
  return localEncrypt(text);
}

/** Reverses protectSecret. Values that were never protected are returned as-is. */
function revealSecret(stored) {
  const text = String(stored || '');
  if (!text) return '';
  if (text.startsWith(SECURE_PREFIX)) {
    const out = secure ? secure.decryptValue(text) : '';
    if (!out) throw new Error('Không giải mã được token đã lưu (master key thay đổi?). Hãy nhập lại token cho tài khoản này.');
    return out;
  }
  if (text.startsWith(LOCAL_PREFIX)) return localDecrypt(text);
  return text;
}

module.exports = { protectSecret, revealSecret, usingSecureModule: () => Boolean(secure) };
