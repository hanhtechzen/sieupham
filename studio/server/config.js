const fs = require('fs');
const path = require('path');
const os = require('os');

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

function loadSettings() {
  ensureDir(DATA_DIR);
  if (!fs.existsSync(SETTINGS_FILE)) {
    const initial = normalizeSettings({});
    saveSettings(initial);
    return initial;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    return normalizeSettings(raw);
  } catch {
    return normalizeSettings({});
  }
}

function saveSettings(next) {
  ensureDir(DATA_DIR);
  const prev = fs.existsSync(SETTINGS_FILE)
    ? (() => {
        try {
          return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
        } catch {
          return {};
        }
      })()
    : {};
  const merged = normalizeSettings({
    ...prev,
    ...next,
    aiKeys: { ...(prev.aiKeys || {}), ...(next?.aiKeys || {}) },
  });
  ensureDir(merged.downloadDir);
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(merged, null, 2), 'utf8');
  return merged;
}

module.exports = {
  DATA_DIR,
  TOOLS_DIR,
  ensureDir,
  loadSettings,
  saveSettings,
  detectLocalRuntimes,
};
