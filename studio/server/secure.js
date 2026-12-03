/**
 * Secrets at rest: AES-256-GCM for every secret settings field.
 *
 * - A random 32-byte master key lives in <DATA_DIR>/master.key. On Windows it is wrapped with
 *   DPAPI (CurrentUser scope) through a one-time PowerShell call; elsewhere it is a plain file
 *   with mode 0600 and `secureStatus().warning` set.
 * - The unwrapped master key is cached in memory: PowerShell runs at most once per process,
 *   and only when a secret actually needs to be encrypted or decrypted.
 * - Encrypted values look like `enc:v1:<iv>:<tag>:<ciphertext>` (base64). Any other string is
 *   treated as legacy plaintext, so old settings files migrate transparently.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const DATA_DIR = process.env.STUDIO_DATA_DIR || path.join(__dirname, '..', 'data');
const MASTER_KEY_FILE = path.join(DATA_DIR, 'master.key');
const ENC_PREFIX = 'enc:v1:';
const DPAPI_ENTROPY = 'N3ON-Studio/master-key/v1';
const SECRET_NAME_RE = /key|token|secret/i;

let cachedKey = null; // Buffer(32)
let cachedScheme = null; // 'dpapi' | 'plain'
let lastError = null;
let decryptFailures = 0;

function runPowerShellDpapi(op, inputB64) {
  const fn = op === 'protect' ? 'Protect' : 'Unprotect';
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Security',
    '$raw = [Console]::In.ReadToEnd().Trim()',
    '$bytes = [Convert]::FromBase64String($raw)',
    `$entropy = [Text.Encoding]::UTF8.GetBytes('${DPAPI_ENTROPY}')`,
    `$out = [System.Security.Cryptography.ProtectedData]::${fn}($bytes, $entropy, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)`,
    '[Console]::Out.Write([Convert]::ToBase64String($out))',
  ].join('; ');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const r = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    { input: inputB64, encoding: 'utf8', windowsHide: true, timeout: 30000 }
  );
  if (r.error) throw new Error(`DPAPI ${fn}: ${r.error.message}`);
  const out = String(r.stdout || '').trim();
  if (r.status !== 0 || !out) {
    throw new Error(`DPAPI ${fn} thất bại: ${String(r.stderr || '').trim().split(/\r?\n/)[0] || `exit ${r.status}`}`);
  }
  return Buffer.from(out, 'base64');
}

function writeKeyFile(record) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${MASTER_KEY_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, MASTER_KEY_FILE);
  try { fs.chmodSync(MASTER_KEY_FILE, 0o600); } catch { /* not supported on every FS */ }
}

function createMasterKey() {
  const key = crypto.randomBytes(32);
  if (process.platform === 'win32') {
    try {
      const wrapped = runPowerShellDpapi('protect', key.toString('base64'));
      // Sanity check: the wrapped blob must round-trip before we rely on it.
      const back = runPowerShellDpapi('unprotect', wrapped.toString('base64'));
      if (!back.equals(key)) throw new Error('DPAPI round-trip mismatch');
      writeKeyFile({ v: 1, scheme: 'dpapi', data: wrapped.toString('base64'), createdAt: new Date().toISOString() });
      return { key, scheme: 'dpapi' };
    } catch (err) {
      lastError = err.message;
      console.warn(`[secure] Không bảo vệ được master key bằng DPAPI, dùng file thường: ${err.message}`);
    }
  }
  writeKeyFile({ v: 1, scheme: 'plain', data: key.toString('base64'), createdAt: new Date().toISOString() });
  return { key, scheme: 'plain' };
}

function loadMasterKey() {
  if (!fs.existsSync(MASTER_KEY_FILE)) return createMasterKey();
  const rec = JSON.parse(fs.readFileSync(MASTER_KEY_FILE, 'utf8'));
  if (rec.scheme === 'dpapi') {
    const key = runPowerShellDpapi('unprotect', rec.data);
    if (key.length !== 32) throw new Error('Master key DPAPI không hợp lệ.');
    return { key, scheme: 'dpapi' };
  }
  const key = Buffer.from(String(rec.data || ''), 'base64');
  if (key.length !== 32) throw new Error('Master key không hợp lệ.');
  return { key, scheme: 'plain' };
}

// A failed unlock (DPAPI error / PowerShell hang, master.key from another Windows account) is
// remembered for a while: loadSettings decrypts on almost every request, and retrying the
// synchronous PowerShell call each time would freeze the server for up to 30s per secret.
const UNLOCK_RETRY_MS = 5 * 60 * 1000;
let failedUnlockAt = 0;

/** Returns the 32-byte master key (cached) or null when it cannot be obtained. */
function getMasterKey() {
  if (cachedKey) return cachedKey;
  if (failedUnlockAt && Date.now() - failedUnlockAt < UNLOCK_RETRY_MS) return null;
  try {
    const { key, scheme } = loadMasterKey();
    cachedKey = key;
    cachedScheme = scheme;
    failedUnlockAt = 0;
    return cachedKey;
  } catch (err) {
    lastError = err.message;
    failedUnlockAt = Date.now();
    console.error(`[secure] Không mở được master key (thử lại sau ${UNLOCK_RETRY_MS / 60000} phút): ${err.message}`);
    return null;
  }
}

function isEncrypted(value) {
  return typeof value === 'string' && value.startsWith(ENC_PREFIX);
}

function encryptValue(plain) {
  if (typeof plain !== 'string' || plain === '' || isEncrypted(plain)) return plain;
  const key = getMasterKey();
  if (!key) throw new Error('Không có master key để mã hoá khoá API.');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
}

/** Decrypts an `enc:v1:` value; plaintext passes through. Returns '' if it cannot be decrypted. */
function decryptValue(value) {
  if (!isEncrypted(value)) return value;
  const key = getMasterKey();
  if (!key) {
    decryptFailures++;
    return '';
  }
  try {
    const [ivB64, tagB64, ctB64] = value.slice(ENC_PREFIX.length).split(':');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    decryptFailures++;
    return '';
  }
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Lists the dotted paths of every secret string field: top-level / nested fields whose name
 * matches /key|token|secret/i, and every string inside an object whose name matches (aiKeys.*).
 */
function secretPaths(obj, prefix = '', inSecretContainer = false, out = []) {
  if (!isPlainObject(obj)) return out;
  for (const [name, value] of Object.entries(obj)) {
    const p = prefix ? `${prefix}.${name}` : name;
    if (typeof value === 'string') {
      if (inSecretContainer || SECRET_NAME_RE.test(name)) out.push(p);
    } else if (isPlainObject(value)) {
      secretPaths(value, p, inSecretContainer || SECRET_NAME_RE.test(name), out);
    }
  }
  return out;
}

function mapSecrets(obj, fn, inSecretContainer = false) {
  if (!isPlainObject(obj)) return obj;
  const out = {};
  for (const [name, value] of Object.entries(obj)) {
    if (typeof value === 'string' && (inSecretContainer || SECRET_NAME_RE.test(name))) {
      out[name] = fn(value);
    } else if (isPlainObject(value)) {
      out[name] = mapSecrets(value, fn, inSecretContainer || SECRET_NAME_RE.test(name));
    } else {
      out[name] = value;
    }
  }
  return out;
}

function encryptSecrets(obj) {
  return mapSecrets(obj, encryptValue);
}

function decryptSecrets(obj) {
  return mapSecrets(obj, decryptValue);
}

/** True when some secret field still holds a non-empty plaintext value (needs migration). */
function hasPlaintextSecrets(obj) {
  let found = false;
  mapSecrets(obj, (v) => {
    if (v && !isEncrypted(v)) found = true;
    return v;
  });
  return found;
}

function getPath(obj, dotted) {
  return dotted.split('.').reduce((cur, k) => (cur && typeof cur === 'object' ? cur[k] : undefined), obj);
}

function setPath(obj, dotted, value) {
  const parts = dotted.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!isPlainObject(cur[parts[i]])) cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
}

function secureStatus() {
  if (!cachedScheme && fs.existsSync(MASTER_KEY_FILE)) {
    try {
      cachedScheme = JSON.parse(fs.readFileSync(MASTER_KEY_FILE, 'utf8')).scheme || null;
    } catch { /* ignore */ }
  }
  return {
    scheme: cachedScheme || 'none',
    protected: cachedScheme === 'dpapi',
    warning: failedUnlockAt && !cachedKey
      ? 'Không mở được master key (DPAPI) — các khoá API đã lưu tạm thời không dùng được. Nếu bạn chuyển dữ liệu sang tài khoản/máy khác, hãy nhập lại khoá.'
      : cachedScheme === 'plain'
        ? 'Master key đang lưu dạng file thường (không có DPAPI) — chỉ được bảo vệ bằng quyền truy cập file.'
        : null,
    decryptFailures,
    lastError,
  };
}

/** Test helper: forget the cached key so the next call re-reads master.key. */
function _resetCache() {
  cachedKey = null;
  cachedScheme = null;
  lastError = null;
  decryptFailures = 0;
  failedUnlockAt = 0;
}

module.exports = {
  MASTER_KEY_FILE,
  SECRET_NAME_RE,
  isEncrypted,
  encryptValue,
  decryptValue,
  encryptSecrets,
  decryptSecrets,
  hasPlaintextSecrets,
  secretPaths,
  getPath,
  setPath,
  secureStatus,
  _resetCache,
};
