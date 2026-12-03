// Publish accounts (YouTube / Facebook Page / TikTok) persisted in <DATA_DIR>/publish-accounts.json.
// Secret fields are stored through protectSecret() and never returned to the UI.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA_DIR, ensureDir } = require('../config');
const { protectSecret, revealSecret } = require('./secrets');

const ACCOUNTS_FILE = path.join(DATA_DIR, 'publish-accounts.json');
const PLATFORMS = ['youtube', 'facebook', 'tiktok'];
const SECRET_FIELDS = ['clientSecret', 'refreshToken', 'accessToken', 'pageToken'];
const PLAIN_FIELDS = {
  youtube: ['clientId', 'channelId', 'channelTitle'],
  facebook: ['pageId', 'pageName', 'graphVersion'],
  tiktok: ['clientKey', 'openId', 'displayName'],
};

function readAll() {
  try {
    if (!fs.existsSync(ACCOUNTS_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeAll(list) {
  ensureDir(DATA_DIR);
  const tmp = `${ACCOUNTS_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf8');
  fs.renameSync(tmp, ACCOUNTS_FILE);
}

function publicView(a) {
  if (!a) return null;
  return {
    id: a.id,
    platform: a.platform,
    name: a.name,
    status: a.status || 'pending',
    statusMessage: a.statusMessage || '',
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    clientId: a.clientId || '',
    clientKey: a.clientKey || '',
    channelId: a.channelId || '',
    channelTitle: a.channelTitle || '',
    pageId: a.pageId || '',
    pageName: a.pageName || '',
    graphVersion: a.graphVersion || '',
    displayName: a.displayName || '',
    accessTokenExpiresAt: a.accessTokenExpiresAt || null,
    hasClientSecret: Boolean(a.clientSecret),
    hasRefreshToken: Boolean(a.refreshToken),
    hasAccessToken: Boolean(a.accessToken),
    hasPageToken: Boolean(a.pageToken),
  };
}

function listAccounts() {
  return readAll().map(publicView);
}

function getAccount(id) {
  return readAll().find((a) => a.id === id) || null;
}

function getSecret(account, field) {
  return account && account[field] ? revealSecret(account[field]) : '';
}

/** Creates or updates an account. Empty secret fields on update keep the stored value. */
function upsertAccount(payload = {}) {
  const all = readAll();
  const existing = payload.id ? all.find((a) => a.id === payload.id) : null;
  const platform = existing ? existing.platform : String(payload.platform || '');
  if (!PLATFORMS.includes(platform)) throw new Error('Nền tảng không hợp lệ (youtube | facebook | tiktok).');
  const now = new Date().toISOString();
  const acc = existing ? { ...existing } : {
    id: `acc_${crypto.randomBytes(4).toString('hex')}`,
    platform,
    createdAt: now,
    status: 'pending',
  };
  if (payload.name !== undefined) acc.name = String(payload.name || '').trim();
  for (const f of PLAIN_FIELDS[platform]) {
    if (payload[f] !== undefined) acc[f] = String(payload[f] || '').trim();
  }
  let secretsChanged = false;
  for (const f of SECRET_FIELDS) {
    const v = payload[f];
    if (typeof v === 'string' && v.trim()) {
      acc[f] = protectSecret(v.trim());
      secretsChanged = true;
    }
  }
  if (platform === 'youtube') {
    if (!acc.clientId) throw new Error('YouTube: cần nhập OAuth Client ID.');
    if (!acc.clientSecret) throw new Error('YouTube: cần nhập OAuth Client Secret.');
    if (existing && payload.clientId !== undefined && payload.clientId.trim() !== existing.clientId) {
      // New OAuth client → old tokens belong to another client and must be re-authorised.
      delete acc.refreshToken;
      delete acc.accessToken;
      acc.status = 'pending';
      acc.statusMessage = 'Cần đăng nhập lại Google.';
    }
    if (!acc.refreshToken) {
      acc.status = 'pending';
      acc.statusMessage = acc.statusMessage || 'Chưa đăng nhập Google (bấm "Kết nối Google").';
    }
  } else if (platform === 'facebook') {
    if (!acc.pageId) throw new Error('Facebook: cần nhập Page ID.');
    if (!acc.pageToken) throw new Error('Facebook: cần dán Page Access Token.');
    if (secretsChanged || !existing) {
      acc.status = 'pending';
      acc.statusMessage = 'Chưa kiểm tra kết nối.';
    }
  } else if (platform === 'tiktok') {
    if (!acc.accessToken) throw new Error('TikTok: cần dán Access Token (scope video.upload).');
    if (payload.accessTokenExpiresAt !== undefined) acc.accessTokenExpiresAt = payload.accessTokenExpiresAt || null;
    if (secretsChanged || !existing) {
      acc.status = 'pending';
      acc.statusMessage = 'Chưa kiểm tra kết nối.';
    }
  }
  if (!acc.name) acc.name = `${platform} ${acc.id.slice(-4)}`;
  acc.updatedAt = now;
  const idx = all.findIndex((a) => a.id === acc.id);
  if (idx >= 0) all[idx] = acc;
  else all.push(acc);
  writeAll(all);
  return publicView(acc);
}

/** Internal update used by OAuth/refresh code. Secret fields in `patch` are plain text. */
function patchAccount(id, patch) {
  const all = readAll();
  const idx = all.findIndex((a) => a.id === id);
  if (idx < 0) return null;
  const acc = { ...all[idx] };
  for (const [k, v] of Object.entries(patch)) {
    if (SECRET_FIELDS.includes(k)) {
      if (v) acc[k] = protectSecret(v);
      else delete acc[k];
    } else {
      acc[k] = v;
    }
  }
  acc.updatedAt = new Date().toISOString();
  all[idx] = acc;
  writeAll(all);
  return acc;
}

function deleteAccount(id) {
  const all = readAll();
  const next = all.filter((a) => a.id !== id);
  writeAll(next);
  return { ok: next.length !== all.length };
}

module.exports = { listAccounts, getAccount, getSecret, upsertAccount, patchAccount, deleteAccount, publicView, PLATFORMS, ACCOUNTS_FILE };
