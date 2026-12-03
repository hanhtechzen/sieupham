// Local-API hardening. The studio API listens on 127.0.0.1, but any web page open in a browser on
// this machine can still send requests to it. Without these checks a malicious site could read
// files through /api/media, change the yt-dlp / ffmpeg path in settings and get its own program
// executed, or start downloads / renders.
const path = require('path');

const LOCAL_HOST_RE = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

// Browser-initiated cross-site requests allowed on purpose (they carry their own CSRF protection).
const CROSS_SITE_ALLOWED_PATHS = [
  // Google redirects the user's browser here after consent; the handler verifies state + PKCE.
  /^\/api\/publish\/youtube\/callback(\?|$)/,
];

function allowedOrigins(port) {
  const ports = new Set([String(port), '5173']);
  const out = new Set();
  for (const p of ports) {
    out.add(`http://127.0.0.1:${p}`);
    out.add(`http://localhost:${p}`);
    out.add(`http://[::1]:${p}`);
  }
  return out;
}

/**
 * Rejects requests that did not come from the studio UI itself:
 *  - Host header must be a loopback name (blocks DNS-rebinding attacks);
 *  - an Origin header, when present, must be the studio UI (Electron / production page or the Vite dev server);
 *  - Sec-Fetch-Site "cross-site" is refused (covers <img>/<video>/<form> requests from other sites
 *    that carry no Origin header).
 * Requests without Origin / Sec-Fetch-* headers (curl, scripts on this machine, Electron main) pass.
 */
function localOnlyGuard({ port }) {
  const origins = allowedOrigins(port);
  return (req, res, next) => {
    const host = String(req.headers.host || '');
    if (host && !LOCAL_HOST_RE.test(host)) {
      return res.status(403).json({ error: 'Host không hợp lệ cho API cục bộ.' });
    }
    if (CROSS_SITE_ALLOWED_PATHS.some((re) => re.test(req.originalUrl || req.url))) return next();
    const origin = req.headers.origin;
    if (origin && !origins.has(String(origin).toLowerCase())) {
      return res.status(403).json({ error: 'Yêu cầu từ trang web ngoài bị chặn.' });
    }
    const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (site === 'cross-site') {
      return res.status(403).json({ error: 'Yêu cầu chéo trang bị chặn.' });
    }
    next();
  };
}

/** CORS options: only the studio's own origins get CORS headers (no wildcard). */
function corsOptions({ port }) {
  const origins = allowedOrigins(port);
  return {
    origin: (origin, cb) => cb(null, !origin || origins.has(String(origin).toLowerCase())),
  };
}

// Executables the settings may point to. A path is accepted only when its file name is one of
// these, so the settings form cannot be abused to run an arbitrary program.
const EXECUTABLE_RULES = {
  ytDlpPath: { label: 'yt-dlp', re: /^yt-dlp([_-][\w.-]+)?(\.exe)?$/i },
  ffmpegPath: { label: 'ffmpeg', re: /^ffmpeg(\.exe)?$/i },
  pythonPath: { label: 'Python', re: /^pythonw?(\d+(\.\d+)?)?(\.exe)?$/i },
};

/** Throws a Vietnamese error when an incoming settings object points an executable field at something else. */
function validateExecutableSettings(incoming = {}) {
  for (const [field, rule] of Object.entries(EXECUTABLE_RULES)) {
    const v = incoming[field];
    if (v === undefined || v === null || v === '') continue;
    const base = path.basename(String(v).trim().replace(/^"+|"+$/g, ''));
    if (!rule.re.test(base)) {
      throw new Error(`Đường dẫn ${rule.label} không hợp lệ: tên tệp phải là ${rule.label} (vd: ${field === 'pythonPath' ? 'python.exe' : `${rule.label}.exe`}).`);
    }
  }
}

// /api/media streams files to the UI players; only media / subtitle / image types are served.
const MEDIA_EXTENSIONS = new Set([
  '.mp4', '.webm', '.mkv', '.mov', '.m4v',
  '.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac', '.opus',
  '.png', '.jpg', '.jpeg', '.webp', '.gif',
  '.srt', '.ass', '.vtt',
]);

function isServableMediaPath(filePath) {
  return MEDIA_EXTENSIONS.has(path.extname(String(filePath || '')).toLowerCase());
}

module.exports = {
  localOnlyGuard,
  corsOptions,
  validateExecutableSettings,
  isServableMediaPath,
  MEDIA_EXTENSIONS,
};
