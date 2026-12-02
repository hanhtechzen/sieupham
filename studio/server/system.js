const os = require('os');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { loadSettings, DATA_DIR } = require('./config');

let prevCpuInfo = null;
let lastCpuPct = 8;
let lastGpuInfo = { gpu: 0, gpuName: null, vramUsedMb: 0, vramTotalMb: 0, available: false };
let lastGpuPollAt = 0;

function sampleCpuPercent() {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    for (const type of Object.keys(cpu.times)) total += cpu.times[type];
    idle += cpu.times.idle;
  }
  if (prevCpuInfo) {
    const idleDiff = idle - prevCpuInfo.idle;
    const totalDiff = total - prevCpuInfo.total;
    if (totalDiff > 0) {
      lastCpuPct = Math.max(1, Math.min(100, Math.round(((totalDiff - idleDiff) / totalDiff) * 100)));
    }
  }
  prevCpuInfo = { idle, total };
  return lastCpuPct;
}

function pollGpu() {
  const now = Date.now();
  if (now - lastGpuPollAt < 2500) return Promise.resolve(lastGpuInfo);
  lastGpuPollAt = now;
  return new Promise((resolve) => {
    execFile(
      'nvidia-smi',
      ['--query-gpu=name,utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'],
      { timeout: 2500, windowsHide: true },
      (err, stdout) => {
        if (!err && stdout && stdout.trim()) {
          const line = stdout.trim().split(/\r?\n/)[0];
          const parts = line.split(',').map((s) => s.trim());
          if (parts.length >= 4) {
            lastGpuInfo = {
              gpuName: parts[0],
              gpu: Math.max(0, Math.min(100, parseInt(parts[1], 10) || 0)),
              vramUsedMb: parseInt(parts[2], 10) || 0,
              vramTotalMb: parseInt(parts[3], 10) || 0,
              available: true,
            };
          }
        }
        resolve(lastGpuInfo);
      }
    );
  });
}

async function getSystemStats() {
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const ramPct = Math.round(((totalMem - freeMem) / totalMem) * 100);
  const cpuPct = sampleCpuPercent();
  const gpuInfo = await pollGpu();
  return {
    cpu: cpuPct,
    gpu: gpuInfo.gpu,
    gpuAvailable: gpuInfo.available,
    gpuName: gpuInfo.gpuName,
    vramUsedMb: gpuInfo.vramUsedMb,
    vramTotalMb: gpuInfo.vramTotalMb,
    ram: ramPct,
    ramUsedGb: Number(((totalMem - freeMem) / (1024 ** 3)).toFixed(1)),
    ramTotalGb: Number((totalMem / (1024 ** 3)).toFixed(1)),
  };
}

function dirSize(dirPath) {
  let bytes = 0;
  let files = 0;
  if (!dirPath || !fs.existsSync(dirPath)) return { bytes: 0, files: 0 };
  const walk = (d) => {
    let entries = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) {
        walk(full);
      } else if (e.isFile()) {
        try {
          bytes += fs.statSync(full).size;
          files++;
        } catch {
          // ignore
        }
      }
    }
  };
  walk(dirPath);
  return { bytes, files };
}

function getStorageSummary() {
  const settings = loadSettings();
  const exportsDir = path.join(settings.downloadDir, 'exports');
  const mangaDir = path.join(settings.downloadDir, 'manga');
  const cacheDir = path.join(DATA_DIR, 'cache');
  const tempDir = path.join(DATA_DIR, 'temp');

  const downloadsStats = dirSize(settings.downloadDir);
  const exportsStats = dirSize(exportsDir);
  const mangaStats = dirSize(mangaDir);
  const cacheStats = dirSize(cacheDir);
  const tempStats = dirSize(tempDir);

  return {
    downloadDir: settings.downloadDir,
    downloads: {
      bytes: Math.max(0, downloadsStats.bytes - exportsStats.bytes - mangaStats.bytes),
      files: Math.max(0, downloadsStats.files - exportsStats.files - mangaStats.files),
    },
    exports: exportsStats,
    manga: mangaStats,
    cache: { bytes: cacheStats.bytes + tempStats.bytes, files: cacheStats.files + tempStats.files },
    totalBytes: downloadsStats.bytes + cacheStats.bytes + tempStats.bytes,
  };
}

function cleanDirFiles(dirPath, filterFn = () => true) {
  let removedFiles = 0;
  let freedBytes = 0;
  if (!dirPath || !fs.existsSync(dirPath)) return { removedFiles, freedBytes };
  const walk = (d) => {
    let entries = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) {
        walk(full);
      } else if (e.isFile() && filterFn(e.name, full)) {
        try {
          const sz = fs.statSync(full).size;
          fs.unlinkSync(full);
          removedFiles++;
          freedBytes += sz;
        } catch {
          // ignore
        }
      }
    }
  };
  walk(dirPath);
  return { removedFiles, freedBytes };
}

function runStorageCleanup({ cleanCache = true, cleanTemp = true, cleanExports = false, cleanPartial = true } = {}) {
  const settings = loadSettings();
  let removedFiles = 0;
  let freedBytes = 0;

  if (cleanCache) {
    const r = cleanDirFiles(path.join(DATA_DIR, 'cache'));
    removedFiles += r.removedFiles;
    freedBytes += r.freedBytes;
  }
  if (cleanTemp) {
    const r = cleanDirFiles(path.join(DATA_DIR, 'temp'));
    removedFiles += r.removedFiles;
    freedBytes += r.freedBytes;
  }
  if (cleanPartial) {
    const r = cleanDirFiles(settings.downloadDir, (name) => /\.(part|ytdl|tmp|temp|concat.*\.txt)$/i.test(name));
    removedFiles += r.removedFiles;
    freedBytes += r.freedBytes;
  }
  if (cleanExports) {
    const r = cleanDirFiles(path.join(settings.downloadDir, 'exports'));
    removedFiles += r.removedFiles;
    freedBytes += r.freedBytes;
  }

  return { ok: true, removedFiles, freedBytes, summary: getStorageSummary() };
}

module.exports = {
  getSystemStats,
  getStorageSummary,
  runStorageCleanup,
};
