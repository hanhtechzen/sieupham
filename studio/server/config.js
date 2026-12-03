const fs = require('fs');
const path = require('path');
const os = require('os');
const secure = require('./secure');

const DATA_DIR = process.env.STUDIO_DATA_DIR || path.join(__dirname, '..', 'data');
const TOOLS_DIR = path.join(__dirname, '..', '.tools');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const DEFAULT_DOWNLOAD_DIR = path.join(os.homedir(), 'Downloads', 'N3ON-Studio');

const bundledYtDlp = path.join(TOOLS_DIR, 'yt-dlp.exe');
const bundledFfmpeg = path.join(TOOLS_DIR, 'ffmpeg.exe');

function firstExisting(candidates) {
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return '';
}

function detectLocalRuntimes() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');

  // Detect Python 3.12+ binary (prefer local 3.12 venv/runtime if present, fallback to system python)
  const pyCandidates = [
    path.join(TOOLS_DIR, 'python', 'python.exe'),
    path.join(localAppData, 'N3ON Studio', 'python', 'python.exe'),
  ];

  // Check bundled N3ON Studio py-ai packages first
  const localPyAiDir = path.join(TOOLS_DIR, 'py-ai');
  let detectedSitePackages = fs.existsSync(localPyAiDir) ? [localPyAiDir] : [];

  // Check installed Python 3.12 runtimes under LOCALAPPDATA\Programs
  const rinachiVersionsDir = path.join(localAppData, 'Programs', 'Rinachi', 'versions');
  if (fs.existsSync(rinachiVersionsDir)) {
    try {
      const vers = fs.readdirSync(rinachiVersionsDir);
      for (const v of vers) {
        const pyExe = path.join(rinachiVersionsDir, v, 'python', 'python.exe');
        if (fs.existsSync(pyExe)) pyCandidates.push(pyExe);
        const pkgDir = path.join(rinachiVersionsDir, v, '.packages');
        if (fs.existsSync(pkgDir)) detectedSitePackages.push(pkgDir);
      }
    } catch {
      // ignore
    }
  }

  pyCandidates.push(
    path.join(localAppData, 'Python', 'bin', 'python.exe'),
    path.join(localAppData, 'Programs', 'Python', 'Python312', 'python.exe'),
    path.join(localAppData, 'Programs', 'Python', 'Python311', 'python.exe')
  );

  const ocrRuntimeDir = firstExisting([
    path.join(localAppData, 'N3ON Studio', 'StoryTranslation', 'runtime', 'python312'),
    path.join(localAppData, 'Rinachi Studio', 'StoryTranslation', 'runtime', 'python312'),
  ]);
  if (ocrRuntimeDir) detectedSitePackages.push(ocrRuntimeDir);

  const sttModelsDir = firstExisting([
    path.join(localAppData, 'N3ON Studio', 'SpeechToText', 'models'),
    path.join(localAppData, 'Rinachi Studio', 'SpeechToText', 'models'),
  ]);

  const m2m100Dir = firstExisting([
    path.join(localAppData, 'N3ON Studio', 'SpeechToText', 'models', 'm2m100'),
    path.join(localAppData, 'Rinachi Studio', 'SpeechToText', 'models', 'm2m100'),
  ]);

  const vieneuDir = firstExisting([
    path.join(localAppData, 'N3ON Studio', 'TTS', 'models', 'vieneu'),
    path.join(localAppData, 'Rinachi Studio', 'TTS', 'models', 'vieneu'),
  ]);

  return {
    pythonPath: firstExisting(pyCandidates) || 'python',
    extraPythonPaths: Array.from(new Set(detectedSitePackages)),
    sttModelsDir,
    m2m100Dir,
    vieneuDir,
    ocrRuntimeDir,
  };
}

const DETECTED = detectLocalRuntimes();

const DEFAULT_SETTINGS = {
  ytDlpPath: fs.existsSync(bundledYtDlp) ? bundledYtDlp : 'yt-dlp',
  ffmpegPath: fs.existsSync(bundledFfmpeg) ? bundledFfmpeg : 'ffmpeg',
  downloadDir: DEFAULT_DOWNLOAD_DIR,
  // Legacy flat keys (synced with aiKeys)
  openaiApiKey: '',
  elevenLabsApiKey: '',
  geminiApiKey: '',
  // Multi-provider AI config
  activeAiProvider: 'auto',
  activeAiModel: '',
  aiKeys: {
    gemini: '',
    openai: '',
    anthropic: '',
    deepseek: '',
    groq: '',
    openrouter: '',
    elevenlabs: '',
    qwen: '',
    moonshot: '',
    xai: '',
    mistral: '',
    siliconflow: '',
    custom: '',
  },
  ollamaBaseUrl: 'http://127.0.0.1:11434',
  lmStudioBaseUrl: 'http://127.0.0.1:1234/v1',
  customBaseUrl: '',
  // Local AI runtimes & models
  pythonPath: DETECTED.pythonPath,
  extraPythonPaths: DETECTED.extraPythonPaths,
  sttModelsDir: DETECTED.sttModelsDir,
  m2m100Dir: DETECTED.m2m100Dir,
  vieneuDir: DETECTED.vieneuDir,
  ocrRuntimeDir: DETECTED.ocrRuntimeDir,
  // Network & Downloader options
  cookiesFromBrowser: '',
  proxyUrl: '',
  // UI preferences
  theme: 'dark',
  accentColor: '#7c3aed',
};

function ensureDir(dirPath) {
  if (dirPath && !fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function normalizeSettings(raw) {
  const currentYtDlp = fs.existsSync(bundledYtDlp) ? bundledYtDlp : 'yt-dlp';
  const currentFfmpeg = fs.existsSync(bundledFfmpeg) ? bundledFfmpeg : 'ffmpeg';
  const merged = {
    ...DEFAULT_SETTINGS,
    ...raw,
    aiKeys: {
      ...DEFAULT_SETTINGS.aiKeys,
      ...(raw?.aiKeys || {}),
    },
  };

  // Sync legacy keys <-> aiKeys bidirectionally
  if (raw?.openaiApiKey !== undefined && !raw?.aiKeys?.openai) {
    merged.aiKeys.openai = raw.openaiApiKey;
  } else if (merged.aiKeys.openai && !merged.openaiApiKey) {
    merged.openaiApiKey = merged.aiKeys.openai;
  }
  if (raw?.geminiApiKey !== undefined && !raw?.aiKeys?.gemini) {
    merged.aiKeys.gemini = raw.geminiApiKey;
  } else if (merged.aiKeys.gemini && !merged.geminiApiKey) {
    merged.geminiApiKey = merged.aiKeys.gemini;
  }
  if (raw?.elevenLabsApiKey !== undefined && !raw?.aiKeys?.elevenlabs) {
    merged.aiKeys.elevenlabs = raw.elevenLabsApiKey;
  } else if (merged.aiKeys.elevenlabs && !merged.elevenLabsApiKey) {
    merged.elevenLabsApiKey = merged.aiKeys.elevenlabs;
  }

  merged.openaiApiKey = merged.aiKeys.openai || merged.openaiApiKey || '';
  merged.geminiApiKey = merged.aiKeys.gemini || merged.geminiApiKey || '';
  merged.elevenLabsApiKey = merged.aiKeys.elevenlabs || merged.elevenLabsApiKey || '';

  if (merged.ytDlpPath === 'yt-dlp' && fs.existsSync(bundledYtDlp)) {
    merged.ytDlpPath = currentYtDlp;
  }
  if (merged.ffmpegPath === 'ffmpeg' && fs.existsSync(bundledFfmpeg)) {
    merged.ffmpegPath = currentFfmpeg;
  }
  const freshDetected = detectLocalRuntimes();
  if (!merged.pythonPath || (merged.pythonPath !== 'python' && !fs.existsSync(merged.pythonPath))) {
    merged.pythonPath = freshDetected.pythonPath;
  }
  const prevPaths = (Array.isArray(merged.extraPythonPaths) ? merged.extraPythonPaths : []).filter((p) => fs.existsSync(p));
  merged.extraPythonPaths = Array.from(new Set([...freshDetected.extraPythonPaths, ...prevPaths]));
  if (!merged.sttModelsDir || !fs.existsSync(merged.sttModelsDir)) merged.sttModelsDir = freshDetected.sttModelsDir;
  if (!merged.m2m100Dir || !fs.existsSync(merged.m2m100Dir)) merged.m2m100Dir = freshDetected.m2m100Dir;
  if (!merged.vieneuDir || !fs.existsSync(merged.vieneuDir)) merged.vieneuDir = freshDetected.vieneuDir;
  if (!merged.ocrRuntimeDir || !fs.existsSync(merged.ocrRuntimeDir)) merged.ocrRuntimeDir = freshDetected.ocrRuntimeDir;

  return merged;
}

function readRawSettingsFile() {
  if (!fs.existsSync(SETTINGS_FILE)) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

/**
 * Builds the on-disk form of `plain`: every secret encrypted. A secret that could not be
 * decrypted on read (prevPlain '' while the file still holds ciphertext) and was not changed
 * keeps its old ciphertext, so a transient DPAPI failure never wipes stored keys.
 */
function toDiskForm(plain, raw, prevPlain) {
  const disk = JSON.parse(JSON.stringify(plain));
  let warned = false;
  for (const p of secure.secretPaths(plain)) {
    const v = secure.getPath(plain, p);
    const rawV = secure.getPath(raw, p);
    if (v === '' && secure.isEncrypted(rawV) && secure.getPath(prevPlain, p) === '') {
      secure.setPath(disk, p, rawV);
      continue;
    }
    try {
      secure.setPath(disk, p, secure.encryptValue(v));
    } catch (err) {
      if (!warned) console.warn(`[config] Lưu khoá API chưa mã hoá: ${err.message}`);
      warned = true;
    }
  }
  return disk;
}

function writeSettingsFile(diskObj) {
  ensureDir(DATA_DIR);
  const tmp = `${SETTINGS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(diskObj, null, 2), 'utf8');
  fs.renameSync(tmp, SETTINGS_FILE);
}

/** Returns settings with secrets DECRYPTED (server-side use only — never send this to the UI). */
function loadSettings() {
  ensureDir(DATA_DIR);
  if (!fs.existsSync(SETTINGS_FILE)) {
    const initial = normalizeSettings({});
    saveSettings(initial);
    return initial;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    const plain = secure.decryptSecrets(raw);
    if (secure.hasPlaintextSecrets(raw)) {
      // One-time transparent migration of legacy plaintext keys.
      try {
        writeSettingsFile(toDiskForm(plain, raw, plain));
      } catch (err) {
        console.warn(`[config] Không mã hoá được khoá API cũ: ${err.message}`);
      }
    }
    return normalizeSettings(plain);
  } catch {
    return normalizeSettings({});
  }
}

function saveSettings(next) {
  ensureDir(DATA_DIR);
  const raw = readRawSettingsFile();
  const prev = secure.decryptSecrets(raw);
  const merged = normalizeSettings({
    ...prev,
    ...next,
    aiKeys: { ...(prev.aiKeys || {}), ...(next?.aiKeys || {}) },
  });
  ensureDir(merged.downloadDir);
  writeSettingsFile(toDiskForm(merged, raw, prev));
  return merged;
}

// ---------- Secrets exposed to / received from the UI ----------

// Legacy flat keys mirrored with aiKeys.<provider>.
const LEGACY_SECRET_PAIRS = [
  ['aiKeys.openai', 'openaiApiKey'],
  ['aiKeys.gemini', 'geminiApiKey'],
  ['aiKeys.elevenlabs', 'elevenLabsApiKey'],
];

function maskSecret(value) {
  const v = String(value || '');
  if (!v) return '';
  return v.length >= 12 ? `••••${v.slice(-4)}` : '••••';
}

function isMaskedSecret(value) {
  return typeof value === 'string' && value.includes('••••');
}

/**
 * Settings safe to send to the UI: every secret is replaced by '' and described in
 * `secretHints` (dotted path -> '••••abcd'); `secretStorage` says how the master key is protected.
 */
function publicSettings(settings) {
  const out = JSON.parse(JSON.stringify(settings || {}));
  const secretHints = {};
  for (const p of secure.secretPaths(settings || {})) {
    const v = secure.getPath(settings, p);
    if (v) secretHints[p] = maskSecret(v);
    secure.setPath(out, p, '');
  }
  const st = secure.secureStatus();
  out.secretHints = secretHints;
  out.secretStorage = { scheme: st.scheme, protected: st.protected, warning: st.warning };
  return out;
}

/** Dotted secret paths whose incoming value is null (= explicit deletion). */
function nullSecretPaths(obj, prefix = '', inContainer = false, out = []) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
  for (const [name, value] of Object.entries(obj)) {
    const p = prefix ? `${prefix}.${name}` : name;
    const secretName = inContainer || secure.SECRET_NAME_RE.test(name);
    if (value === null && secretName) out.push(p);
    else if (value && typeof value === 'object' && !Array.isArray(value)) nullSecretPaths(value, p, secretName, out);
  }
  return out;
}

/**
 * Merges a settings form coming from the UI into the current (decrypted) settings.
 * - Empty or masked ('••••abcd') secret values keep the stored key (saving the form never wipes keys).
 * - A secret set to null, or listed in `clearSecrets: ['aiKeys.openai', ...]`, is deleted.
 * - Any other non-empty string replaces the stored key.
 * - UI-only fields (secretHints, secretStorage, clearSecrets) are dropped.
 */
function mergeIncomingSettings(prev, incoming) {
  const body = { ...(incoming || {}) };
  const clear = new Set(Array.isArray(body.clearSecrets) ? body.clearSecrets.map(String) : []);
  delete body.secretHints;
  delete body.secretStorage;
  delete body.clearSecrets;
  for (const p of nullSecretPaths(body)) clear.add(p);

  const base = JSON.parse(JSON.stringify(prev || {}));
  const next = {
    ...base,
    ...body,
    aiKeys: { ...(base.aiKeys || {}), ...(body.aiKeys && typeof body.aiKeys === 'object' ? body.aiKeys : {}) },
  };

  const paths = new Set([...secure.secretPaths(base), ...secure.secretPaths(body), ...clear]);
  for (const p of paths) {
    const inc = secure.getPath(body, p);
    if (clear.has(p)) {
      secure.setPath(next, p, '');
    } else if (typeof inc === 'string' && inc.trim() && !isMaskedSecret(inc)) {
      secure.setPath(next, p, inc.trim());
    } else {
      const old = secure.getPath(base, p);
      secure.setPath(next, p, typeof old === 'string' ? old : '');
    }
  }

  // Keep aiKeys.<p> and the legacy flat field in sync, whichever side the user changed.
  for (const [a, b] of LEGACY_SECRET_PAIRS) {
    const va = secure.getPath(next, a) || '';
    const vb = secure.getPath(next, b) || '';
    const changedA = va !== (secure.getPath(base, a) || '');
    const changedB = vb !== (secure.getPath(base, b) || '');
    if (changedA) secure.setPath(next, b, va);
    else if (changedB) secure.setPath(next, a, vb);
  }
  return next;
}

module.exports = {
  DATA_DIR,
  TOOLS_DIR,
  ensureDir,
  loadSettings,
  saveSettings,
  publicSettings,
  mergeIncomingSettings,
  maskSecret,
  detectLocalRuntimes,
};
