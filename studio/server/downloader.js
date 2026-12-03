const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadSettings, ensureDir, DATA_DIR } = require('./config');
const { createJobStore, onShutdown, INTERRUPTED_NOTE } = require('./jobstore');

const jobs = new Map();
const binaryCache = new Map();
const MAX_CONCURRENT_DOWNLOADS = 3;
const MAX_AUTO_RETRIES = 2;
// yt-dlp download archive: every finished video id is appended, so re-queuing it is skipped.
const ARCHIVE_FILE = path.join(DATA_DIR, 'download-archive.txt');
const DEFAULT_SUB_LANGS = 'vi,en,zh-Hans,zh-Hant';
const MEDIA_EXT_RE = /^\.(mp4|mkv|webm|mov|flv|m4a|mp3|wav|opus|ogg)$/i;

const store = createJobStore('downloads', {
  serialize: (job) => ({
    id: job.id,
    url: job.url,
    mode: job.mode,
    quality: job.quality,
    formatId: job.formatId,
    subfolder: job.subfolder,
    prefix: job.prefix,
    writeSubs: Boolean(job.writeSubs),
    subLangs: job.subLangs || '',
    subsSkipped: Boolean(job.subsSkipped),
    force: Boolean(job.force),
    forceOverwriteDone: Boolean(job.forceOverwriteDone),
    note: job.note || '',
    status: job.status,
    progress: job.progress,
    speed: job.speed,
    eta: job.eta,
    filename: job.filename,
    outputPath: job.outputPath,
    logs: job.logs.slice(-100),
    error: job.error,
    attempts: job.attempts || 0,
    createdAt: job.createdAt,
    finishedAt: job.finishedAt || null,
  }),
});
const persist = () => store.save(() => jobs.values());

function restorePersistedJobs() {
  for (const rec of store.load()) {
    if (!rec || !rec.id || jobs.has(rec.id)) continue;
    const job = {
      ...rec,
      logs: Array.isArray(rec.logs) ? rec.logs : [],
      listeners: new Set(),
      process: null,
      retryAt: 0,
    };
    if (job.status === 'running' || job.status === 'queued') {
      if (job.status === 'running') job.logs.push(INTERRUPTED_NOTE);
      job.status = 'queued';
      job.speed = '';
      job.eta = '';
    }
    jobs.set(job.id, job);
  }
  setImmediate(pumpDownloadQueue);
}

onShutdown(() => {
  for (const job of jobs.values()) {
    if (job.status === 'running' && job.process) {
      try { job.process.kill(); } catch { /* ignore */ }
    }
  }
});

function sanitizeSubLangs(raw) {
  const clean = String(raw || '')
    .split(/[,;\s]+/)
    .map((l) => l.trim())
    .filter((l) => /^[\w.*-]{1,20}$/.test(l))
    .join(',');
  return clean || DEFAULT_SUB_LANGS;
}

function buildSubtitleArgs(job) {
  return ['--write-subs', '--write-auto-subs', '--sub-langs', sanitizeSubLangs(job.subLangs), '--convert-subs', 'srt'];
}

/** .srt files yt-dlp wrote next to a downloaded media file ("<base>.<lang>.srt"). */
function findSidecarSubtitles(mediaPath) {
  if (!mediaPath) return [];
  const dir = path.dirname(mediaPath);
  const base = path.basename(mediaPath).replace(/\.[^.]+$/, '');
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f.startsWith(`${base}.`) && /\.srt$/i.test(f))
      .map((f) => path.join(dir, f));
  } catch {
    return [];
  }
}

function subtitleNote(job) {
  if (!job.writeSubs) return '';
  if (job.subsSkipped) return 'Đã tải video nhưng không tải được phụ đề (nguồn báo lỗi) — video được tải không kèm phụ đề.';
  const subs = findSidecarSubtitles(job.outputPath);
  if (subs.length === 0) return `Video không có phụ đề cho ngôn ngữ đã chọn (${sanitizeSubLangs(job.subLangs)}).`;
  const langs = subs.map((f) => path.basename(f).replace(/\.srt$/i, '').split('.').pop());
  return `Đã lưu ${subs.length} phụ đề SRT cạnh video (${langs.join(', ')}).`;
}

function checkBinary(binPath, args = ['--version']) {
  const key = `${binPath}|${args.join(' ')}`;
  if (binaryCache.has(key)) {
    return Promise.resolve(binaryCache.get(key));
  }
  return new Promise((resolve) => {
    execFile(binPath, args, { timeout: 20000, windowsHide: true }, (err, stdout) => {
      if (err) {
        resolve({ available: false, version: null, error: err.message });
      } else {
        const firstLine = (stdout || '').split(/\r?\n/)[0].trim();
        const result = { available: true, version: firstLine || 'ok', error: null };
        binaryCache.set(key, result);
        resolve(result);
      }
    });
  });
}

function resolveNodeJsRuntime() {
  const bundled = path.join(__dirname, '..', '.tools', 'node-v22.14.0-win-x64', 'node.exe');
  if (fs.existsSync(bundled)) return bundled;
  if (process.execPath && /node(\.exe)?$/i.test(process.execPath)) return process.execPath;
  return '';
}

function buildCommonYtDlpArgs(settings) {
  const args = ['--no-warnings'];
  const nodeBin = resolveNodeJsRuntime();
  if (nodeBin) {
    args.push('--js-runtimes', `node:${nodeBin}`);
  }
  if (settings.proxyUrl && settings.proxyUrl.trim()) {
    args.push('--proxy', settings.proxyUrl.trim());
  }
  if (settings.cookiesFromBrowser && settings.cookiesFromBrowser.trim()) {
    args.push('--cookies-from-browser', settings.cookiesFromBrowser.trim());
  }
  return args;
}

function probeUrl(url) {
  const settings = loadSettings();
  return new Promise((resolve, reject) => {
    const args = [...buildCommonYtDlpArgs(settings), '--dump-single-json', '--no-playlist', url];
    execFile(settings.ytDlpPath, args, { maxBuffer: 15 * 1024 * 1024, timeout: 35000, windowsHide: true }, (err, stdout, stderr) => {
      if (err) return reject(new Error(stderr?.trim() || err.message));
      try {
        const info = JSON.parse(stdout);
        const formats = (info.formats || [])
          .filter((f) => f.vcodec !== 'none' || f.acodec !== 'none')
          .slice(-24)
          .map((f) => ({
            formatId: f.format_id,
            ext: f.ext,
            resolution: f.resolution || (f.height ? `${f.height}p` : 'audio'),
            filesize: f.filesize || f.filesize_approx || null,
            vcodec: f.vcodec,
            acodec: f.acodec,
          }));
        resolve({
          id: info.id,
          title: info.title || 'Untitled',
          uploader: info.uploader || info.channel || 'Unknown',
          duration: info.duration || 0,
          thumbnail: info.thumbnail || null,
          webpageUrl: info.webpage_url || url,
          formats,
        });
      } catch (parseErr) {
        reject(new Error(`Không parse được metadata: ${parseErr.message}`));
      }
    });
  });
}

function emitJob(job) {
  persist();
  const payload = serializeJob(job);
  for (const res of job.listeners) {
    try {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    } catch {
      // ignore
    }
  }
}

function closeListeners(job) {
  for (const res of job.listeners) {
    try {
      res.end();
    } catch {
      // ignore
    }
  }
  job.listeners.clear();
}

let retryTimer = null;
function pumpDownloadQueue() {
  const running = Array.from(jobs.values()).filter((j) => j.status === 'running').length;
  if (running >= MAX_CONCURRENT_DOWNLOADS) return;
  const now = Date.now();
  const waiting = Array.from(jobs.values()).filter((j) => j.status === 'queued');
  const ready = waiting
    .filter((j) => !j.retryAt || j.retryAt <= now)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  for (const job of ready.slice(0, MAX_CONCURRENT_DOWNLOADS - running)) {
    // Mark synchronously so a re-entrant pump (e.g. from emitJob callbacks) cannot start it twice.
    job.status = 'running';
    job.retryAt = 0;
    spawnDownloadJob(job);
  }

  // Wake up again when the earliest back-off expires.
  const nextRetry = waiting.filter((j) => j.retryAt && j.retryAt > now).map((j) => j.retryAt).sort((a, b) => a - b)[0];
  if (nextRetry && !retryTimer) {
    retryTimer = setTimeout(() => {
      retryTimer = null;
      pumpDownloadQueue();
    }, Math.max(200, nextRetry - now));
  }
}

/** Ends a job with an error, or re-queues it with back-off while auto-retries remain. */
function failJob(job, message) {
  job.process = null;
  if (job.status === 'cancelled') return;
  job.attempts = (job.attempts || 0) + 1;
  if (job.attempts <= MAX_AUTO_RETRIES) {
    const delaySec = 5 * job.attempts;
    job.status = 'queued';
    job.retryAt = Date.now() + delaySec * 1000;
    job.error = null;
    job.speed = '';
    job.eta = '';
    job.logs.push(`[Thử lại] Lỗi: ${message} — tự thử lại lần ${job.attempts}/${MAX_AUTO_RETRIES} sau ${delaySec}s.`);
    emitJob(job);
  } else {
    job.status = 'error';
    job.error = message;
    job.finishedAt = new Date().toISOString();
    emitJob(job);
    closeListeners(job);
  }
  pumpDownloadQueue();
}

async function runBilibiliDirectDownload(job, settings, targetDir, filePrefix) {
  const bvidMatch = String(job.url).match(/(BV[0-9A-Za-z]+)/);
  if (!bvidMatch) return false;
  const bvid = bvidMatch[1];
  const partMatch = String(job.url).match(/[?&]p=(\d+)/i);
  const partNum = partMatch ? Math.max(1, parseInt(partMatch[1], 10)) : 1;
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Referer: `https://www.bilibili.com/video/${bvid}`,
  };

  job.status = 'running';
  job.error = null;
  job.logs.push(`[BiliBili-Direct] Đang lấy luồng MP4 HD cho ${bvid} (p=${partNum})...`);
  emitJob(job);

  const [viewRes, pageRes] = await Promise.all([
    fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`, { headers }).then((r) => r.json()).catch(() => null),
    fetch(`https://api.bilibili.com/x/player/pagelist?bvid=${bvid}`, { headers }).then((r) => r.json()).catch(() => null),
  ]);
  const pages = pageRes?.data || [];
  const pageObj = pages.find((p) => Number(p.page) === partNum) || pages[0];
  const cid = pageObj?.cid || viewRes?.data?.cid;
  if (!cid) return false;

  const qn = job.quality === '720p' ? 64 : 80;
  const playRes = await fetch(
    `https://api.bilibili.com/x/player/playurl?bvid=${bvid}&cid=${cid}&qn=${qn}&fnval=1&platform=html5&high_quality=1`,
    { headers }
  ).then((r) => r.json());
  const durl = playRes?.data?.durl?.[0];
  const candidates = [durl?.url, ...(Array.isArray(durl?.backup_url) ? durl.backup_url : [])].filter(Boolean);
  if (candidates.length === 0) return false;

  const rawTitle = (pages.length > 1 && pageObj?.part ? `${viewRes?.data?.title || bvid}_${pageObj.part}` : viewRes?.data?.title || bvid)
    .replace(/[<>:"/\\|?*]+/g, '')
    .trim()
    .slice(0, 90);
  const mp4Path = path.join(targetDir, `${filePrefix}${rawTitle} [${bvid}${pages.length > 1 ? `_p${partNum}` : ''}].mp4`);
  const tmpPath = `${mp4Path}.part`;
  job.outputPath = mp4Path;
  job.filename = path.basename(mp4Path);
  emitJob(job);

  // No duplicates: the finished file is already on disk (and the operator did not force a re-download).
  const finalExisting = job.mode === 'audio' ? mp4Path.replace(/\.mp4$/i, '.mp3') : mp4Path;
  if (!job.force && fs.existsSync(finalExisting) && fs.statSync(finalExisting).size > 0) {
    job.outputPath = finalExisting;
    job.filename = path.basename(finalExisting);
    if (job.writeSubs && findSidecarSubtitles(finalExisting).length === 0) {
      await runSubtitlePass(job, settings, finalExisting);
    }
    finishJobDone(job, 'Tệp đã có sẵn trong thư mục tải — bỏ qua, không tải lại. Bật "Tải lại dù đã có" để buộc tải.');
    return true;
  }

  const ac = new AbortController();
  job.process = { kill: () => ac.abort() };

  let downloaded = false;
  let lastErr = '';
  for (const streamUrl of candidates) {
    let ws = null;
    try {
      // Resume a partial file left by a previous attempt / app restart (HTTP Range).
      const existing = fs.existsSync(tmpPath) ? fs.statSync(tmpPath).size : 0;
      const reqHeaders = existing > 0 ? { ...headers, Range: `bytes=${existing}-` } : headers;
      const resp = await fetch(streamUrl, { headers: reqHeaders, signal: ac.signal });
      if (resp.status === 416 && existing > 0) {
        // Range not satisfiable: the partial file is already complete.
        fs.renameSync(tmpPath, mp4Path);
        downloaded = true;
        break;
      }
      if (!resp.ok || !resp.body) {
        lastErr = `HTTP ${resp.status}`;
        continue;
      }
      const resumed = resp.status === 206 && existing > 0;
      if (resumed) job.logs.push(`[BiliBili-Direct] Tải tiếp từ ${(existing / 1048576).toFixed(1)} MB đã có.`);
      const contentLen = Number(resp.headers.get('content-length') || 0);
      const total = resumed ? existing + contentLen : Number(contentLen || durl?.size || 0);
      ws = fs.createWriteStream(tmpPath, { flags: resumed ? 'a' : 'w' });
      const reader = resp.body.getReader();
      let received = resumed ? existing : 0;
      const t0 = Date.now();
      let lastEmit = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!ws.write(Buffer.from(value))) {
          await new Promise((r) => ws.once('drain', r));
        }
        received += value.byteLength;
        const now = Date.now();
        if (now - lastEmit > 250) {
          lastEmit = now;
          const elapsed = Math.max(0.2, (now - t0) / 1000);
          const bps = (received - (resumed ? existing : 0)) / elapsed;
          job.speed = `${(bps / 1048576).toFixed(2)} MiB/s`;
          if (total > 0) {
            job.progress = Math.min(99, Number(((received / total) * 100).toFixed(1)));
            const rem = Math.max(0, Math.round((total - received) / Math.max(1, bps)));
            job.eta = `${String(Math.floor(rem / 60)).padStart(2, '0')}:${String(rem % 60).padStart(2, '0')}`;
          }
          emitJob(job);
        }
      }
      await new Promise((resolve, reject) => {
        ws.on('error', reject);
        ws.end(() => resolve());
      });
      ws = null;
      if (fs.existsSync(mp4Path)) fs.unlinkSync(mp4Path);
      fs.renameSync(tmpPath, mp4Path);
      downloaded = true;
      break;
    } catch (e) {
      if (ws) {
        await new Promise((r) => ws.end(r)).catch(() => {});
        ws = null;
      }
      // Keep the .part file on network errors so the next attempt resumes; drop it on cancel.
      if (job.status === 'cancelled') {
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
        return true;
      }
      lastErr = e.message;
    }
  }

  if (!downloaded) {
    throw new Error(`Không tải được luồng BiliBili (${lastErr || 'mirror lỗi'}).`);
  }

  if (job.mode === 'audio') {
    const mp3Path = mp4Path.replace(/\.mp4$/i, '.mp3');
    await new Promise((resolve, reject) => {
      execFile(
        settings.ffmpegPath,
        ['-y', '-i', mp4Path, '-vn', '-c:a', 'libmp3lame', '-q:a', '2', mp3Path],
        { timeout: 120000, windowsHide: true },
        (err, _o, stderr) => (err ? reject(new Error(stderr?.trim() || err.message)) : resolve())
      );
    });
    try { fs.unlinkSync(mp4Path); } catch { /* ignore */ }
    job.outputPath = mp3Path;
    job.filename = path.basename(mp3Path);
  }

  job.logs.push(`[BiliBili-Direct] Đã tải xong: ${job.filename}`);
  if (job.writeSubs) {
    // The direct MP4 stream has no subtitles: fetch them with a yt-dlp "--skip-download" pass.
    job.process = null;
    await runSubtitlePass(job, settings, job.outputPath);
  }
  finishJobDone(job, subtitleNote(job));
  return true;
}

function finishJobDone(job, note = '') {
  job.status = 'done';
  job.progress = 100;
  job.eta = '00:00';
  job.speed = '';
  job.error = null;
  job.note = note || '';
  job.finishedAt = new Date().toISOString();
  job.process = null;
  if (note) job.logs.push(`[Ghi chú] ${note}`);
  emitJob(job);
  closeListeners(job);
  pumpDownloadQueue();
}

/** Subtitle-only yt-dlp run that names the .srt files after an already downloaded media file. Never throws. */
function runSubtitlePass(job, settings, mediaPath) {
  return new Promise((resolve) => {
    const base = mediaPath.replace(/\.[^.\\/]+$/, '');
    const args = [...buildCommonYtDlpArgs(settings), '--skip-download', ...buildSubtitleArgs(job), '-o', `${base}.%(ext)s`];
    if (settings.ffmpegPath && settings.ffmpegPath !== 'ffmpeg') args.push('--ffmpeg-location', settings.ffmpegPath);
    if (job.url.includes('bilibili.com') || job.url.includes('b23.tv')) {
      args.push('--add-header', 'Referer:https://www.bilibili.com/');
    }
    args.push(job.url);
    job.logs.push('[Phụ đề] Đang tải phụ đề bằng yt-dlp...');
    emitJob(job);
    let handle = null;
    const child = execFile(settings.ytDlpPath, args, { timeout: 120000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, _stdout, stderr) => {
      if (job.process === handle) job.process = null;
      if (err) {
        job.subsSkipped = true;
        job.logs.push(`[Phụ đề] Không tải được phụ đề: ${String(stderr || err.message).trim().split(/\r?\n/).pop()}`);
      }
      resolve();
    });
    handle = { kill: () => child.kill() };
    job.process = handle;
  });
}

/** Best-effort lookup of a file already downloaded for a yt-dlp "[id]" (used when the archive skips a video). */
function findFileByVideoId(id) {
  if (!id) return null;
  const needle = `[${id}]`;
  return listDownloadedFiles().find((f) => f.name.includes(needle) && MEDIA_EXT_RE.test(f.ext)) || null;
}

function spawnDownloadJob(job) {
  const settings = loadSettings();
  const safeSub = job.subfolder ? job.subfolder.replace(/[<>:"/\\|?*]+/g, '').trim().slice(0, 60) : '';
  const targetDir = safeSub ? path.join(settings.downloadDir, safeSub) : settings.downloadDir;
  ensureDir(targetDir);

  const filePrefix = job.prefix ? `${job.prefix}_` : '';

  // Use native BiliBili HTML5 MP4 stream first (avoids BiliBili DASH 403 Forbidden without cookies!)
  if (/bilibili\.com\/video\/BV[0-9A-Za-z]+/i.test(job.url) && !job.formatId) {
    runBilibiliDirectDownload(job, settings, targetDir, filePrefix)
      .then((handled) => {
        if (!handled && job.status !== 'cancelled') {
          spawnYtDlpProcess(job, settings, targetDir, filePrefix);
        }
      })
      .catch((err) => {
        if (job.status === 'cancelled') return;
        job.logs.push(`[BiliBili-Direct] Fallback sang yt-dlp (${err.message})`);
        spawnYtDlpProcess(job, settings, targetDir, filePrefix);
      });
    return;
  }

  spawnYtDlpProcess(job, settings, targetDir, filePrefix);
}

/** Full yt-dlp argument list for a download job (pure: exported for tests). */
function buildYtDlpDownloadArgs(job, settings, targetDir, filePrefix) {
  const outputTemplate = path.join(targetDir, `${filePrefix}%(title).100s [%(id)s].%(ext)s`);

  const args = [
    ...buildCommonYtDlpArgs(settings),
    '--newline',
    '--no-colors',
    '--progress',
    // Resume explicitly: keep .part files between attempts / app restarts and continue them.
    '--continue',
    '--part',
    '-o',
    outputTemplate,
  ];

  if (job.force) {
    // Operator asked to re-download: ignore the archive; only the first attempt overwrites,
    // automatic retries resume the .part file again.
    if (!job.attempts && !job.forceOverwriteDone) args.push('--force-overwrites');
  } else {
    args.push('--download-archive', ARCHIVE_FILE);
  }

  if (job.writeSubs && !job.subsSkipped) {
    args.push(...buildSubtitleArgs(job));
  }

  if (settings.ffmpegPath && settings.ffmpegPath !== 'ffmpeg') {
    args.push('--ffmpeg-location', settings.ffmpegPath);
  }

  if (job.mode === 'audio') {
    args.push('-x', '--audio-format', 'mp3', '--audio-quality', '0');
  } else if (job.formatId) {
    args.push('-f', `${job.formatId}+bestaudio/best`, '--merge-output-format', 'mp4');
  } else if (job.quality === '1080p') {
    args.push('-f', 'bestvideo[height<=1080]+bestaudio/best[height<=1080]', '--merge-output-format', 'mp4');
  } else if (job.quality === '720p') {
    args.push('-f', 'bestvideo[height<=720]+bestaudio/best[height<=720]', '--merge-output-format', 'mp4');
  } else {
    args.push('-f', 'bestvideo+bestaudio/best', '--merge-output-format', 'mp4');
  }

  if (job.url.includes('bilibili.com') || job.url.includes('b23.tv')) {
    args.push(
      '--add-header',
      'Referer:https://www.bilibili.com/',
      '--user-agent',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    );
  }

  args.push(job.url);
  return args;
}

function spawnYtDlpProcess(job, settings, targetDir, filePrefix) {
  if (!job.force) ensureDir(path.dirname(ARCHIVE_FILE));
  const args = buildYtDlpDownloadArgs(job, settings, targetDir, filePrefix);
  // Overwrite only once: a later manual retry of a forced job resumes its .part file.
  if (job.force) job.forceOverwriteDone = true;

  job.status = 'running';
  job.error = null;
  emitJob(job);

  const child = spawn(settings.ytDlpPath, args, { windowsHide: true });
  job.process = child;
  let archivedSkip = false;
  let archivedId = '';
  const errorLines = [];

  const handleLine = (line) => {
    const clean = line.trim();
    if (!clean) return;
    job.logs.push(clean);
    if (job.logs.length > 100) job.logs.shift();
    if (/^ERROR:/i.test(clean)) errorLines.push(clean);

    const archived = parseArchiveSkipLine(clean);
    if (archived) {
      archivedSkip = true;
      if (archived.id) archivedId = archived.id;
    }
    const alreadyMatch = clean.match(/^\[download\]\s+(.+?) has already been downloaded/);
    if (alreadyMatch) {
      job.outputPath = alreadyMatch[1].trim();
      job.filename = path.basename(job.outputPath);
    }

    const pctMatch = clean.match(/\[download\]\s+(\d+(?:\.\d+)?)%(?:\s+of\s+\S+)?(?:\s+at\s+(\S+))?(?:\s+ETA\s+(\S+))?/);
    if (pctMatch) {
      job.progress = Math.min(100, parseFloat(pctMatch[1]));
      if (pctMatch[2]) job.speed = pctMatch[2];
      if (pctMatch[3]) job.eta = pctMatch[3];
    }

    const destMatch = clean.match(/Destination:\s+(.+)$/) || clean.match(/Merging formats into "(.+)"/) || clean.match(/\[ExtractAudio\] Destination:\s+(.+)$/);
    if (destMatch) {
      job.outputPath = destMatch[1].trim();
      job.filename = path.basename(job.outputPath);
    }

    emitJob(job);
  };

  let stdoutBuf = '';
  child.stdout.on('data', (chunk) => {
    stdoutBuf += chunk.toString('utf8');
    const lines = stdoutBuf.split(/\r?\n/);
    stdoutBuf = lines.pop() || '';
    lines.forEach(handleLine);
  });

  let stderrBuf = '';
  child.stderr.on('data', (chunk) => {
    stderrBuf += chunk.toString('utf8');
    const lines = stderrBuf.split(/\r?\n/);
    stderrBuf = lines.pop() || '';
    lines.forEach(handleLine);
  });

  let settled = false;
  child.on('error', (err) => {
    if (settled) return;
    settled = true;
    failJob(job, err.message);
  });

  child.on('close', (code) => {
    if (settled) return;
    settled = true;
    if (job.status === 'cancelled') {
      job.process = null;
      return;
    }
    if (code === 0) {
      if (archivedSkip) {
        const kept = job.outputPath && fs.existsSync(job.outputPath) ? { path: job.outputPath } : null;
        const existing = kept || findFileByVideoId(archivedId) || findFileByVideoId(videoKeyFromUrl(job.url)?.id);
        if (existing) {
          job.outputPath = existing.path;
          job.filename = path.basename(existing.path);
        }
        finishJobDone(
          job,
          `Video đã có trong lịch sử tải (download archive) nên được bỏ qua${existing ? '' : ' — tệp cũ có thể đã bị xoá/di chuyển'}. Bật "Tải lại dù đã có" để buộc tải lại.`
        );
        return;
      }
      finishJobDone(job, subtitleNote(job));
    } else if (job.writeSubs && !job.subsSkipped && errorLines.length > 0 && errorLines.every((l) => /subtitle/i.test(l))) {
      // Subtitles are optional: re-run the same job without them instead of failing the download.
      job.process = null;
      job.subsSkipped = true;
      job.status = 'queued';
      job.retryAt = 0;
      job.logs.push(`[Phụ đề] ${errorLines[errorLines.length - 1]} — tải lại video không kèm phụ đề.`);
      emitJob(job);
      pumpDownloadQueue();
    } else {
      failJob(job, errorLines[errorLines.length - 1] || job.logs[job.logs.length - 1] || `yt-dlp exited with code ${code}`);
    }
  });
}

function startDownload({ url, mode = 'video', quality = 'best', formatId = '', subfolder = '', prefix = '', writeSubs = false, subLangs = '', force = false }) {
  // Auto-fix misrouted BiliBili BV IDs if ever wrapped in a YouTube URL
  let cleanUrl = String(url || '').trim();
  const badBili = cleanUrl.match(/youtube\.com\/watch\?v=(BV[0-9A-Za-z]+)/i);
  if (badBili) cleanUrl = `https://www.bilibili.com/video/${badBili[1]}`;

  const jobId = crypto.randomBytes(6).toString('hex');
  const job = {
    id: jobId,
    url: cleanUrl,
    mode,
    quality,
    formatId,
    subfolder,
    prefix,
    writeSubs: Boolean(writeSubs),
    subLangs: String(subLangs || ''),
    subsSkipped: false,
    force: Boolean(force),
    note: '',
    status: 'queued',
    attempts: 0,
    retryAt: 0,
    finishedAt: null,
    progress: 0,
    speed: '',
    eta: '',
    filename: '',
    outputPath: '',
    logs: [],
    error: null,
    createdAt: new Date().toISOString(),
    listeners: new Set(),
    process: null,
  };
  jobs.set(jobId, job);
  persist();
  pumpDownloadQueue();
  return serializeJob(job);
}

/** Manually re-run a failed / cancelled download (keeps partial files so it resumes). */
function retryJob(jobId) {
  const job = jobs.get(jobId);
  if (!job) return null;
  if (job.status === 'running' || job.status === 'queued') return serializeJob(job);
  job.status = 'queued';
  job.attempts = 0;
  job.retryAt = 0;
  job.error = null;
  job.finishedAt = null;
  job.progress = 0;
  job.note = '';
  job.logs.push('[Thử lại] Operator yêu cầu chạy lại.');
  emitJob(job);
  pumpDownloadQueue();
  return serializeJob(job);
}

/** Remove a finished job from the queue history (does not delete the downloaded file). */
function removeJob(jobId) {
  const job = jobs.get(jobId);
  if (!job) return false;
  if (job.status === 'running' || job.status === 'queued') cancelJob(jobId);
  jobs.delete(jobId);
  persist();
  return true;
}

function waitForDownloadJob(jobId, timeoutMs = 600000) {
  return new Promise((resolve, reject) => {
    const job = jobs.get(jobId);
    if (!job) return reject(new Error('Job không tồn tại.'));
    const start = Date.now();
    const timer = setInterval(() => {
      if (job.status === 'done') {
        clearInterval(timer);
        resolve(serializeJob(job));
      } else if (job.status === 'error' || job.status === 'cancelled') {
        clearInterval(timer);
        reject(new Error(job.error || `Download ${job.status}`));
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error('Hết thời gian chờ tải video.'));
      }
    }, 500);
  });
}

function cancelJob(jobId) {
  const job = jobs.get(jobId);
  if (!job) return false;
  job.status = 'cancelled';
  job.finishedAt = new Date().toISOString();
  if (job.process) {
    try { job.process.kill(); } catch { /* ignore */ }
    job.process = null;
  }
  emitJob(job);
  closeListeners(job);
  pumpDownloadQueue();
  return true;
}

function serializeJob(job) {
  return {
    id: job.id,
    url: job.url,
    mode: job.mode,
    quality: job.quality,
    status: job.status,
    progress: job.progress,
    speed: job.speed,
    eta: job.eta,
    filename: job.filename,
    outputPath: job.outputPath,
    error: job.error,
    attempts: job.attempts || 0,
    maxAttempts: MAX_AUTO_RETRIES,
    retryAt: job.status === 'queued' && job.retryAt ? new Date(job.retryAt).toISOString() : null,
    writeSubs: Boolean(job.writeSubs),
    subLangs: job.subLangs || '',
    force: Boolean(job.force),
    note: job.note || '',
    subfolder: job.subfolder || '',
    createdAt: job.createdAt,
    finishedAt: job.finishedAt || null,
    logs: job.logs.slice(-20),
  };
}

function listJobs() {
  return Array.from(jobs.values())
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(serializeJob);
}

function getJob(jobId) {
  return jobs.get(jobId) || null;
}

function listDownloadedFiles() {
  const settings = loadSettings();
  ensureDir(settings.downloadDir);
  const results = [];
  const walk = (dir, prefix = '') => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === 'exports' || e.name === 'manga' || e.name === 'manga_exports') continue;
      const fullPath = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(fullPath, prefix ? `${prefix}/${e.name}` : e.name);
      } else if (e.isFile()) {
        const ext = path.extname(e.name).toLowerCase();
        if (['.part', '.ytdl', '.tmp', '.crdownload', '.f140', '.f251'].includes(ext) || /\.part$/i.test(e.name)) continue;
        const stat = fs.statSync(fullPath);
        results.push({
          name: prefix ? `${prefix}/${e.name}` : e.name,
          path: fullPath,
          size: stat.size,
          modifiedAt: stat.mtime.toISOString(),
          ext,
        });
      }
    }
  };
  walk(settings.downloadDir);
  return results.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}

function deleteDownloadedFile(relName) {
  const settings = loadSettings();
  const resolvedRoot = path.resolve(settings.downloadDir);
  const normalized = String(relName || '').replace(/^[/\\]+/, '');
  const candidate = path.resolve(resolvedRoot, normalized);
  if (!candidate.startsWith(resolvedRoot)) return false;
  if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
    fs.unlinkSync(candidate);
    return true;
  }
  const fallback = path.join(resolvedRoot, path.basename(normalized));
  if (fs.existsSync(fallback) && fs.statSync(fallback).isFile()) {
    fs.unlinkSync(fallback);
    return true;
  }
  return false;
}

// ---------- REAL MULTI-PLATFORM CATALOG ADAPTERS ----------

function stripHtml(s) {
  return String(s || '').replace(/<[^>]+>/g, '').trim();
}

function proxiedImg(url) {
  if (!url) return null;
  const clean = url.startsWith('//') ? `https:${url}` : url;
  return `/api/image-proxy?url=${encodeURIComponent(clean)}`;
}

async function searchBilibili(query, page = 1, limit = 16) {
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
    Referer: 'https://www.bilibili.com/',
    Accept: 'application/json',
  };

  // If browsing default/popular without specific keyword, hit popular API
  if (!query || query === '__popular__') {
    const r = await fetch(`https://api.bilibili.com/x/web-interface/popular?pn=${page}&ps=${limit}`, { headers });
    const data = await r.json();
    const list = data?.data?.list || [];
    if (list.length > 0) {
      return {
        source: 'bilibili-api',
        page,
        items: list.map((v) => ({
          id: v.bvid || String(v.aid),
          title: v.title || 'BiliBili Video',
          url: `https://www.bilibili.com/video/${v.bvid}`,
          thumbnail: proxiedImg(v.pic),
          duration: v.duration || 0,
          uploader: v.owner?.name || '',
          platform: 'bilibili',
          isSeries: (v.videos || 1) > 1,
          episodes: (v.videos || 1) > 1 ? `${v.videos} tập` : `${Math.max(1, Math.round((v.duration || 60) / 60))} phút`,
        })),
      };
    }
  }

  // Try BiliBili public search (requires buvid3 cookie from homepage)
  try {
    const homeRes = await fetch('https://www.bilibili.com/', { headers });
    const setCookie = homeRes.headers.get('set-cookie') || '';
    const buvidMatch = setCookie.match(/buvid3=[^;]+/);
    const searchHeaders = {
      ...headers,
      Cookie: buvidMatch ? buvidMatch[0] : 'buvid3=infoc',
    };
    const url = `https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(query)}&page=${page}&page_size=${limit}`;
    const r = await fetch(url, { headers: searchHeaders });
    const data = await r.json();
    const list = data?.data?.result || [];
    if (list.length > 0) {
      return {
        source: 'bilibili-search',
        page,
        items: list.map((v) => ({
          id: v.bvid || String(v.aid),
          title: stripHtml(v.title),
          url: `https://www.bilibili.com/video/${v.bvid}`,
          thumbnail: proxiedImg(v.pic),
          duration: 0,
          uploader: v.author || '',
          platform: 'bilibili',
          isSeries: true,
          episodes: v.duration || 'BiliBili',
        })),
      };
    }
  } catch {
    // fall through to popular or yt-dlp
  }

  // Fallback to BiliBili popular so tab always shows REAL BiliBili videos
  const pop = await fetch(`https://api.bilibili.com/x/web-interface/popular?pn=${page}&ps=${limit}`, { headers });
  const popData = await pop.json();
  const popList = popData?.data?.list || [];
  return {
    source: 'bilibili-popular',
    page,
    items: popList.map((v) => ({
      id: v.bvid || String(v.aid),
      title: v.title || 'BiliBili Video',
      url: `https://www.bilibili.com/video/${v.bvid}`,
      thumbnail: proxiedImg(v.pic),
      duration: v.duration || 0,
      uploader: v.owner?.name || '',
      platform: 'bilibili',
      isSeries: (v.videos || 1) > 1,
      episodes: (v.videos || 1) > 1 ? `${v.videos} tập` : `${Math.max(1, Math.round((v.duration || 60) / 60))} phút`,
    })),
  };
}

async function searchDailymotion(query, page = 1, limit = 16) {
  const fields = 'id,title,thumbnail_480_url,duration,owner.screenname,url';
  const q = query ? `&search=${encodeURIComponent(query)}` : '&sort=trending';
  const url = `https://api.dailymotion.com/videos?fields=${fields}&limit=${limit}&page=${page}${q}`;
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  const data = await r.json();
  const list = data?.list || [];
  return {
    source: 'dailymotion-api',
    page,
    items: list.map((v) => ({
      id: v.id,
      title: v.title || 'Untitled',
      url: v.url || `https://www.dailymotion.com/video/${v.id}`,
      thumbnail: v.thumbnail_480_url || null,
      duration: v.duration || 0,
      uploader: v['owner.screenname'] || '',
      platform: 'dailymotion',
      isSeries: false,
      episodes: v.duration ? `${Math.max(1, Math.round(v.duration / 60))} phút` : 'HD',
    })),
  };
}

function searchYoutubeYtDlp(query, limit = 16, seriesOnly = true, page = 1, platform = 'youtube') {
  const settings = loadSettings();
  const maxItems = Math.min(24, Math.max(4, Number(limit) || 16));
  const startIdx = (Math.max(1, Number(page) || 1) - 1) * maxItems + 1;
  const endIdx = startIdx + maxItems - 1;

  return new Promise((resolve, reject) => {
    const target = seriesOnly
      ? `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&sp=EgIQAw%253D%253D`
      : `ytsearch${endIdx}:${query}`;
    const args = seriesOnly
      ? [...buildCommonYtDlpArgs(settings), '--flat-playlist', '--playlist-start', String(startIdx), '--playlist-end', String(endIdx), '--dump-single-json', target]
      : [...buildCommonYtDlpArgs(settings), '--flat-playlist', '--playlist-start', String(startIdx), '--playlist-end', String(endIdx), '--dump-single-json', target];

    execFile(settings.ytDlpPath, args, { maxBuffer: 20 * 1024 * 1024, timeout: 60000, windowsHide: true }, (err, stdout, stderr) => {
      if (err) return reject(new Error(stderr?.trim() || err.message));
      try {
        const data = JSON.parse(stdout);
        const items = (data.entries || []).map((e) => ({
          id: e.id,
          title: e.title || 'Untitled',
          url: e.url || (seriesOnly ? `https://www.youtube.com/playlist?list=${e.id}` : `https://www.youtube.com/watch?v=${e.id}`),
          thumbnail:
            e.thumbnails?.[e.thumbnails.length - 1]?.url ||
            (e.id && !seriesOnly ? `https://i.ytimg.com/vi/${e.id}/hqdefault.jpg` : null),
          duration: e.duration || 0,
          uploader: e.uploader || e.channel || '',
          platform,
          isSeries: Boolean(seriesOnly || String(e.url || '').includes('list=')),
          episodes: e.playlist_count
            ? `${e.playlist_count} tập`
            : seriesOnly
              ? 'Bộ phim • Chọn tập'
              : e.duration
                ? `${Math.max(1, Math.round(e.duration / 60))} phút`
                : 'HD',
        }));
        resolve({ source: `yt-dlp:${platform}`, page, items });
      } catch (parseErr) {
        reject(new Error(`Không parse được kết quả tìm kiếm: ${parseErr.message}`));
      }
    });
  });
}

async function searchVideos(query, limit = 16, seriesOnly = true, platform = 'hongguo', page = 1) {
  const cleanPage = Math.max(1, Number(page) || 1);
  if (platform === 'bilibili') {
    try {
      const res = await searchBilibili(query, cleanPage, limit);
      if (res.items.length > 0) return res;
    } catch {
      // fall back below
    }
  }
  if (platform === 'more' || platform === 'dailymotion') {
    try {
      const res = await searchDailymotion(query, cleanPage, limit);
      if (res.items.length > 0) return res;
    } catch {
      // fall back below
    }
  }
  // For Douyin / Xiaohongshu / Hongguo / Huolong: try BiliBili for CN drama terms if query contains Chinese, or YouTube series playlists
  if ((platform === 'douyin' || platform === 'xhs') && /[\u4e00-\u9fff]/.test(query)) {
    try {
      const bili = await searchBilibili(query, cleanPage, limit);
      if (bili.items.length > 0) return { ...bili, source: `${bili.source} (CN mirror)` };
    } catch {
      // fall back to yt-dlp
    }
  }
  return searchYoutubeYtDlp(query, limit, seriesOnly, cleanPage, platform);
}

async function getPlaylistEpisodes(url) {
  // Real BiliBili multi-part episode lookup via official pagelist API
  const bvidMatch = String(url).match(/(BV[0-9A-Za-z]+)/);
  if (bvidMatch && url.includes('bilibili.com')) {
    const bvid = bvidMatch[1];
    try {
      const headers = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Referer: 'https://www.bilibili.com/',
      };
      const [viewRes, pageRes] = await Promise.all([
        fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`, { headers }).then((r) => r.json()),
        fetch(`https://api.bilibili.com/x/player/pagelist?bvid=${bvid}`, { headers }).then((r) => r.json()),
      ]);
      const pages = pageRes?.data || [];
      const title = viewRes?.data?.title || bvid;
      const thumb = proxiedImg(viewRes?.data?.pic);
      if (pages.length > 0) {
        const episodes = pages.map((p, idx) => ({
          index: p.page || idx + 1,
          id: `${bvid}_p${p.page || idx + 1}`,
          title: p.part || `Tập ${p.page || idx + 1}`,
          url: `https://www.bilibili.com/video/${bvid}?p=${p.page || idx + 1}`,
          duration: p.duration || 0,
          thumbnail: thumb,
        }));
        return { title, total: episodes.length, episodes };
      }
    } catch {
      // fall through to yt-dlp
    }
  }

  const settings = loadSettings();
  return new Promise((resolve, reject) => {
    const args = [...buildCommonYtDlpArgs(settings), '--flat-playlist', '--dump-single-json', url];
    execFile(settings.ytDlpPath, args, { maxBuffer: 25 * 1024 * 1024, timeout: 60000, windowsHide: true }, (err, stdout, stderr) => {
      if (err) return reject(new Error(stderr?.trim() || err.message));
      try {
        const data = JSON.parse(stdout);
        const entries = Array.isArray(data.entries) ? data.entries : [data];
        const episodes = entries.map((e, idx) => {
          const directUrl = [e.webpage_url, e.original_url, e.url].find((u) => typeof u === 'string' && u.startsWith('http'));
          let resolvedUrl = directUrl || '';
          if (!resolvedUrl && entries.length === 1 && String(url).startsWith('http')) {
            resolvedUrl = url;
          } else if (!resolvedUrl && /^BV[0-9A-Za-z]+$/i.test(String(e.id || ''))) {
            resolvedUrl = `https://www.bilibili.com/video/${e.id}`;
          } else if (!resolvedUrl && String(url).includes('dailymotion.com') && e.id) {
            resolvedUrl = `https://www.dailymotion.com/video/${e.id}`;
          } else if (!resolvedUrl && e.id) {
            resolvedUrl = `https://www.youtube.com/watch?v=${e.id}`;
          }
          return {
            index: idx + 1,
            id: e.id || `ep_${idx + 1}`,
            title: e.title || `Tập ${idx + 1}`,
            url: resolvedUrl,
            duration: e.duration || 0,
            thumbnail: e.thumbnails?.[e.thumbnails.length - 1]?.url || null,
          };
        });
        resolve({
          title: data.title || 'Danh sách tập',
          total: episodes.length,
          episodes,
        });
      } catch (parseErr) {
        reject(new Error(`Không đọc được danh sách tập: ${parseErr.message}`));
      }
    });
  });
}

// ---------- DUPLICATE DETECTION (history + library + yt-dlp archive) ----------

/** "[youtube] abc: has already been recorded in the archive" / "[download] Title has already been recorded in the archive" */
function parseArchiveSkipLine(line) {
  const clean = String(line || '').trim();
  if (!/has already been recorded in (the )?archive/i.test(clean)) return null;
  const idMatch = clean.match(/^\[(?!download\])[\w:.-]+\]\s+([\w-]+):\s+has already been recorded/i);
  return { id: idMatch ? idMatch[1] : '' };
}

/** Extractor + id as yt-dlp would record them in the archive (best effort, common sites only). */
function videoKeyFromUrl(rawUrl) {
  const url = String(rawUrl || '').trim();
  let m = url.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([\w-]{11})/i);
  if (m) return { extractor: 'youtube', id: m[1] };
  m = url.match(/bilibili\.com\/video\/(BV[0-9A-Za-z]{10})/i);
  if (m) {
    const p = url.match(/[?&]p=(\d+)/i);
    return { extractor: 'bilibili', id: p && Number(p[1]) > 1 ? `${m[1]}_p${p[1]}` : m[1], altIds: [`${m[1]}_p${p ? p[1] : 1}`] };
  }
  m = url.match(/dailymotion\.com\/video\/([a-z0-9]+)/i) || url.match(/dai\.ly\/([a-z0-9]+)/i);
  if (m) return { extractor: 'dailymotion', id: m[1] };
  m = url.match(/tiktok\.com\/.*\/video\/(\d+)/i);
  if (m) return { extractor: 'tiktok', id: m[1] };
  m = url.match(/douyin\.com\/video\/(\d+)/i);
  if (m) return { extractor: 'douyin', id: m[1] };
  return null;
}

const TRACKING_PARAMS = /^(utm_\w+|si|feature|spm_id_from|vd_source|from|share_\w+|is_from_webapp|sender_device)$/i;
function normalizeUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    for (const key of Array.from(u.searchParams.keys())) {
      if (TRACKING_PARAMS.test(key)) u.searchParams.delete(key);
    }
    u.hash = '';
    return `${u.hostname.replace(/^(www|m)\./i, '').toLowerCase()}${u.pathname.replace(/\/+$/, '')}${u.search}`;
  } catch {
    return String(rawUrl || '').trim().toLowerCase();
  }
}

function readArchiveEntries() {
  try {
    return new Set(
      fs
        .readFileSync(ARCHIVE_FILE, 'utf8')
        .split(/\r?\n/)
        .map((l) => l.trim().toLowerCase())
        .filter(Boolean)
    );
  } catch {
    return new Set();
  }
}

/**
 * Has this URL already been downloaded? Looks at finished queue history, files in the download
 * folder named "...[id].ext" and the yt-dlp download archive.
 * Returns { exists, key, matches: [{ type: 'history'|'file'|'archive', label, path?, jobId? }] }.
 */
function findExistingDownloads(rawUrl) {
  const url = String(rawUrl || '').trim();
  const key = videoKeyFromUrl(url);
  const norm = normalizeUrl(url);
  const matches = [];

  for (const job of jobs.values()) {
    if (job.status !== 'done') continue;
    const jobKey = videoKeyFromUrl(job.url);
    const same = key && jobKey ? jobKey.extractor === key.extractor && jobKey.id === key.id : normalizeUrl(job.url) === norm;
    if (same) {
      matches.push({
        type: 'history',
        label: `Đã tải lúc ${new Date(job.finishedAt || job.createdAt).toLocaleString('vi-VN')}${job.filename ? ` — ${job.filename}` : ''}`,
        path: job.outputPath || '',
        jobId: job.id,
      });
    }
  }

  if (key) {
    const ids = [key.id, ...(key.altIds || [])];
    for (const f of listDownloadedFiles()) {
      if (MEDIA_EXT_RE.test(f.ext) && ids.some((id) => f.name.includes(`[${id}]`))) {
        matches.push({ type: 'file', label: `Có trong kho: ${f.name}`, path: f.path });
      }
    }
    const archive = readArchiveEntries();
    if (ids.some((id) => archive.has(`${key.extractor} ${id}`.toLowerCase()))) {
      matches.push({ type: 'archive', label: 'yt-dlp đã ghi nhận video này trong download archive (sẽ tự bỏ qua nếu không bật "Tải lại").' });
    }
  }
  return { exists: matches.length > 0, key, matches };
}

// ---------- yt-dlp VERSION / SELF-UPDATE ----------

function runCapture(bin, args, timeout = 30000) {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout: String(stdout || ''), stderr: String(stderr || ''), error: err ? err.message : null });
    });
  });
}

async function resolveBinaryPath(bin) {
  if (path.isAbsolute(bin)) return fs.existsSync(bin) ? bin : '';
  const finder = process.platform === 'win32' ? 'where' : 'which';
  const r = await runCapture(finder, [bin], 10000);
  return r.ok ? r.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0] || '' : '';
}

/** standalone (self-updating exe/zipapp) | pip | package-manager | unknown */
function classifyYtDlpInstall(resolvedPath) {
  const p = String(resolvedPath || '').toLowerCase().replace(/\//g, '\\');
  if (!p) return 'unknown';
  if (/\\(winget|scoop|chocolatey)\\/.test(p) || /^\\usr\\(local\\)?bin\\|^\\opt\\homebrew\\/.test(p)) return 'package-manager';
  if (/\\scripts\\yt-dlp(\.exe)?$/.test(p) || p.includes('site-packages') || /\\python\d*\\/.test(p) || /\.local\\bin\\/.test(p)) return 'pip';
  return 'standalone';
}

async function getYtDlpInfo() {
  const settings = loadSettings();
  const resolved = await resolveBinaryPath(settings.ytDlpPath);
  const r = await runCapture(settings.ytDlpPath, ['--version'], 20000);
  return {
    available: r.ok,
    version: r.ok ? r.stdout.split(/\r?\n/)[0].trim() : null,
    path: resolved || settings.ytDlpPath,
    kind: classifyYtDlpInstall(resolved),
    error: r.ok ? null : r.error,
  };
}

function updateHint(kind, text) {
  if (/pip|pypi/i.test(text) || kind === 'pip') {
    return 'yt-dlp được cài bằng pip — hãy cập nhật bằng lệnh: python -m pip install -U "yt-dlp[default]"';
  }
  if (/package manager/i.test(text) || kind === 'package-manager') {
    return 'yt-dlp được cài qua trình quản lý gói — cập nhật bằng: winget upgrade yt-dlp.yt-dlp (hoặc scoop update yt-dlp / choco upgrade yt-dlp).';
  }
  if (/permission|access is denied|administrator|unable to write/i.test(text)) {
    return 'Không có quyền ghi đè tệp yt-dlp. Chạy app với quyền Administrator hoặc chép yt-dlp.exe vào thư mục .tools của app.';
  }
  return '';
}

let ytDlpUpdating = false;
/** Runs "yt-dlp -U" (works for the standalone exe); explains how to update pip / package-manager installs. */
async function updateYtDlp() {
  const busy = (msg) => Object.assign(new Error(msg), { statusCode: 409 });
  if (ytDlpUpdating) throw busy('Đang cập nhật yt-dlp, vui lòng đợi.');
  const running = Array.from(jobs.values()).filter((j) => j.status === 'running').length;
  if (running > 0) throw busy(`Đang có ${running} tác vụ tải chạy — đợi tải xong (hoặc huỷ) rồi cập nhật yt-dlp để tránh lỗi ghi đè tệp đang dùng.`);
  ytDlpUpdating = true;
  try {
    const settings = loadSettings();
    const before = await getYtDlpInfo();
    if (!before.available) throw new Error(`Không chạy được yt-dlp (${before.error || settings.ytDlpPath}).`);
    const r = await runCapture(settings.ytDlpPath, ['-U'], 180000);
    const log = `${r.stdout}\n${r.stderr}`.trim();
    for (const key of Array.from(binaryCache.keys())) {
      if (key.startsWith(`${settings.ytDlpPath}|`)) binaryCache.delete(key);
    }
    const after = await getYtDlpInfo();
    const updated = /Updated yt-dlp to/i.test(log) || (after.version && before.version && after.version !== before.version);
    const upToDate = !updated && /is up to date/i.test(log);
    const hint = updated || upToDate ? '' : updateHint(before.kind, log);
    let message;
    if (updated) message = `Đã cập nhật yt-dlp ${before.version} → ${after.version}.`;
    else if (upToDate) message = `yt-dlp đã là bản mới nhất (${after.version}).`;
    else message = hint || `Không cập nhật được yt-dlp (mã thoát ${r.code}).`;
    return {
      ok: Boolean(updated || upToDate),
      updated: Boolean(updated),
      upToDate,
      kind: before.kind,
      path: before.path,
      oldVersion: before.version,
      newVersion: after.version,
      message,
      hint,
      log: log.split(/\r?\n/).slice(-40).join('\n'),
    };
  } finally {
    ytDlpUpdating = false;
  }
}

restorePersistedJobs();

module.exports = {
  buildYtDlpDownloadArgs,
  parseArchiveSkipLine,
  videoKeyFromUrl,
  normalizeUrl,
  findExistingDownloads,
  getYtDlpInfo,
  updateYtDlp,
  classifyYtDlpInstall,
  ARCHIVE_FILE,
  checkBinary,
  probeUrl,
  searchVideos,
  getPlaylistEpisodes,
  startDownload,
  waitForDownloadJob,
  cancelJob,
  retryJob,
  removeJob,
  listJobs,
  getJob,
  serializeJob,
  listDownloadedFiles,
  deleteDownloadedFile,
};
