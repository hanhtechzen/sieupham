const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadSettings, ensureDir } = require('./config');

const jobs = new Map();
const binaryCache = new Map();
const MAX_CONCURRENT_DOWNLOADS = 3;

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

function pumpDownloadQueue() {
  const running = Array.from(jobs.values()).filter((j) => j.status === 'running').length;
  if (running >= MAX_CONCURRENT_DOWNLOADS) return;
  const queued = Array.from(jobs.values())
    .filter((j) => j.status === 'queued')
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  for (const job of queued.slice(0, MAX_CONCURRENT_DOWNLOADS - running)) {
    spawnDownloadJob(job);
  }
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

  const ac = new AbortController();
  job.process = { kill: () => ac.abort() };

  let downloaded = false;
  let lastErr = '';
  for (const streamUrl of candidates) {
    try {
      const resp = await fetch(streamUrl, { headers, signal: ac.signal });
      if (!resp.ok || !resp.body) {
        lastErr = `HTTP ${resp.status}`;
        continue;
      }
      const total = Number(resp.headers.get('content-length') || durl?.size || 0);
      const ws = fs.createWriteStream(tmpPath);
      const reader = resp.body.getReader();
      let received = 0;
      const t0 = Date.now();
      let lastEmit = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        ws.write(Buffer.from(value));
        received += value.byteLength;
        const now = Date.now();
        if (now - lastEmit > 250) {
          lastEmit = now;
          const elapsed = Math.max(0.2, (now - t0) / 1000);
          const bps = received / elapsed;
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
        ws.end(() => resolve());
        ws.on('error', reject);
      });
      if (fs.existsSync(mp4Path)) fs.unlinkSync(mp4Path);
      fs.renameSync(tmpPath, mp4Path);
      downloaded = true;
      break;
    } catch (e) {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
      if (job.status === 'cancelled') return true;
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

  job.status = 'done';
  job.progress = 100;
  job.eta = '00:00';
  job.logs.push(`[BiliBili-Direct] Đã tải xong: ${job.filename}`);
  job.process = null;
  emitJob(job);
  closeListeners(job);
  pumpDownloadQueue();
  return true;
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

function spawnYtDlpProcess(job, settings, targetDir, filePrefix) {
  const outputTemplate = path.join(targetDir, `${filePrefix}%(title).100s [%(id)s].%(ext)s`);

  const args = [
    ...buildCommonYtDlpArgs(settings),
    '--newline',
    '--no-colors',
    '--progress',
    '-o',
    outputTemplate,
  ];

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

  job.status = 'running';
  job.error = null;
  emitJob(job);

  const child = spawn(settings.ytDlpPath, args, { windowsHide: true });
  job.process = child;

  const handleLine = (line) => {
    const clean = line.trim();
    if (!clean) return;
    job.logs.push(clean);
    if (job.logs.length > 100) job.logs.shift();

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

  child.on('error', (err) => {
    job.status = 'error';
    job.error = err.message;
    job.process = null;
    emitJob(job);
    closeListeners(job);
    pumpDownloadQueue();
  });

  child.on('close', (code) => {
    if (code === 0) {
      job.status = 'done';
      job.progress = 100;
      job.eta = '00:00';
    } else if (job.status !== 'cancelled') {
      job.status = 'error';
      job.error = job.logs[job.logs.length - 1] || `yt-dlp exited with code ${code}`;
    }
    job.process = null;
    emitJob(job);
    closeListeners(job);
    pumpDownloadQueue();
  });
}

function startDownload({ url, mode = 'video', quality = 'best', formatId = '', subfolder = '', prefix = '' }) {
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
    status: 'queued',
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
  pumpDownloadQueue();
  return serializeJob(job);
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
    createdAt: job.createdAt,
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
      if (e.name === 'exports' || e.name === 'manga') continue;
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

module.exports = {
  checkBinary,
  probeUrl,
  searchVideos,
  getPlaylistEpisodes,
  startDownload,
  waitForDownloadJob,
  cancelJob,
  listJobs,
  getJob,
  serializeJob,
  listDownloadedFiles,
  deleteDownloadedFile,
};
