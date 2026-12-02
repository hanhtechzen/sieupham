const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadSettings, DATA_DIR, ensureDir } = require('./config');
const { listDownloadedFiles, startDownload, waitForDownloadJob } = require('./downloader');
const { listExports, startEdit, waitForEditorJob, getExportsDir } = require('./editor');
const { generateVoiceover, transcribeMedia, translateSrt, saveSrt, createMovieReview } = require('./voiceover');
const { generateText, freeGoogleTranslate } = require('./ai');
const { getSystemStats, runStorageCleanup } = require('./system');

const WORKFLOWS_FILE = path.join(DATA_DIR, 'workflows.json');
const workflowRuns = new Map();

function readSavedWorkflows() {
  ensureDir(DATA_DIR);
  if (!fs.existsSync(WORKFLOWS_FILE)) return [];
  try {
    return JSON.parse(fs.readFileSync(WORKFLOWS_FILE, 'utf8'));
  } catch {
    return [];
  }
}

function saveWorkflow({ id, name, nodes, edges }) {
  ensureDir(DATA_DIR);
  const all = readSavedWorkflows();
  const wfId = id || `wf_${crypto.randomBytes(4).toString('hex')}`;
  const entry = {
    id: wfId,
    name: String(name || 'Quy trình mới').trim(),
    nodes: Array.isArray(nodes) ? nodes : [],
    edges: Array.isArray(edges) ? edges : [],
    updatedAt: new Date().toISOString(),
  };
  const idx = all.findIndex((w) => w.id === wfId);
  if (idx >= 0) all[idx] = entry;
  else all.unshift(entry);
  fs.writeFileSync(WORKFLOWS_FILE, JSON.stringify(all, null, 2), 'utf8');
  return entry;
}

function deleteWorkflow(id) {
  const next = readSavedWorkflows().filter((w) => w.id !== id);
  fs.writeFileSync(WORKFLOWS_FILE, JSON.stringify(next, null, 2), 'utf8');
  return { ok: true };
}

function topologicalSort(nodes, edges) {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const inDeg = new Map(nodes.map((n) => [n.id, 0]));
  const adj = new Map(nodes.map((n) => [n.id, []]));

  for (const e of edges) {
    const from = Array.isArray(e) ? e[0] : e.from;
    const to = Array.isArray(e) ? e[1] : e.to;
    if (!nodeMap.has(from) || !nodeMap.has(to)) continue;
    adj.get(from).push(to);
    inDeg.set(to, (inDeg.get(to) || 0) + 1);
  }

  const queue = [];
  for (const [id, deg] of inDeg.entries()) {
    if (deg === 0) queue.push(id);
  }

  const order = [];
  while (queue.length > 0) {
    const curr = queue.shift();
    order.push(nodeMap.get(curr));
    for (const nxt of adj.get(curr) || []) {
      inDeg.set(nxt, inDeg.get(nxt) - 1);
      if (inDeg.get(nxt) === 0) queue.push(nxt);
    }
  }

  // Append any disconnected/cyclic nodes in canvas X-order if not visited
  if (order.length < nodes.length) {
    const seen = new Set(order.map((n) => n.id));
    const rest = nodes.filter((n) => !seen.has(n.id)).sort((a, b) => (a.x || 0) - (b.x || 0));
    order.push(...rest);
  }
  return order;
}

function validateWorkflow(nodes, edges) {
  const errors = [];
  if (!Array.isArray(nodes) || nodes.length === 0) {
    errors.push('Sơ đồ chưa có node nào.');
  }
  const nodeIds = new Set((nodes || []).map((n) => n.id));
  for (const e of edges || []) {
    const from = Array.isArray(e) ? e[0] : e.from;
    const to = Array.isArray(e) ? e[1] : e.to;
    if (!nodeIds.has(from) || !nodeIds.has(to)) {
      errors.push(`Kết nối không hợp lệ: ${from} -> ${to}`);
    }
  }
  return { valid: errors.length === 0, errors, order: topologicalSort(nodes || [], edges || []).map((n) => n.id) };
}

function startWorkflowRun({ nodes = [], edges = [], name = 'Workflow' }) {
  const runId = `run_${crypto.randomBytes(4).toString('hex')}`;
  const ordered = topologicalSort(nodes, edges);

  const run = {
    id: runId,
    name,
    status: 'running',
    paused: false,
    cancelled: false,
    currentNodeId: null,
    completedNodes: [],
    failedNodeId: null,
    logs: [`[Bắt đầu] Khởi chạy luồng "${name}" (${ordered.length} bước).`],
    outputs: [],
    context: {
      videoPath: '',
      audioPath: '',
      srtPath: '',
      srtContent: '',
      text: '',
    },
    createdAt: new Date().toISOString(),
    finishedAt: null,
  };
  workflowRuns.set(runId, run);

  (async () => {
    const ctx = run.context;
    const log = (line) => {
      run.logs.push(line);
      if (run.logs.length > 200) run.logs.shift();
    };

    try {
      for (const node of ordered) {
        while (run.paused && !run.cancelled) {
          await new Promise((r) => setTimeout(r, 300));
        }
        if (run.cancelled) {
          run.status = 'cancelled';
          log('[Hủy] Luồng đã bị dừng bởi Operator.');
          break;
        }

        run.currentNodeId = node.id;
        const cfg = node.config || {};
        log(`→ [${node.title}] (${node.type}) đang chạy...`);

        if (node.type === 'start') {
          log('  ✓ Trigger kích hoạt.');
        } else if (node.type === 'source' || node.type === 'video_input') {
          const fp = String(cfg.filePath || '').trim();
          if (!fp || !fs.existsSync(fp)) {
            throw new Error(`Node "${node.title}": chưa chọn tệp video nguồn hợp lệ.`);
          }
          ctx.videoPath = fp;
          log(`  ✓ Nạp video: ${path.basename(fp)}`);
        } else if (node.type === 'audio_input') {
          const fp = String(cfg.filePath || '').trim();
          if (!fp || !fs.existsSync(fp)) throw new Error(`Node "${node.title}": tệp audio không tồn tại.`);
          ctx.audioPath = fp;
          log(`  ✓ Nạp audio: ${path.basename(fp)}`);
        } else if (node.type === 'srt_input') {
          if (cfg.filePath && fs.existsSync(cfg.filePath)) {
            ctx.srtPath = cfg.filePath;
            ctx.srtContent = fs.readFileSync(cfg.filePath, 'utf8');
            log(`  ✓ Nạp SRT từ file: ${path.basename(cfg.filePath)}`);
          } else if (cfg.text) {
            ctx.text = String(cfg.text);
            ctx.srtContent = String(cfg.text);
            log(`  ✓ Nạp văn bản đầu vào (${ctx.text.length} ký tự).`);
          }
        } else if (node.type === 'download') {
          const url = String(cfg.url || '').trim();
          if (!url) throw new Error(`Node "${node.title}": chưa nhập URL cần tải.`);
          const dlJob = startDownload({ url, mode: cfg.mode || 'video', quality: cfg.quality || 'best' });
          log(`  ⏳ Đang tải từ ${url} (Job ${dlJob.id})...`);
          const done = await waitForDownloadJob(dlJob.id);
          if (done.outputPath) ctx.videoPath = done.outputPath;
          else {
            const latest = listDownloadedFiles()[0];
            if (latest) ctx.videoPath = latest.path;
          }
          log(`  ✓ Tải xong: ${path.basename(ctx.videoPath || done.filename)}`);
        } else if (node.type === 'stt') {
          const target = String(cfg.filePath || ctx.videoPath || ctx.audioPath || '');
          if (!target) throw new Error(`Node "${node.title}": không có video/audio đầu vào.`);
          const stt = await transcribeMedia({
            filePath: target,
            model: cfg.model || 'small',
            language: cfg.language || 'auto',
            mode: cfg.mode || 'auto',
          });
          const saved = saveSrt({ filename: `auto_stt_${Date.now().toString().slice(-5)}.srt`, content: stt.srt });
          ctx.srtPath = saved.path;
          ctx.srtContent = stt.srt;
          ctx.text = stt.srt;
          run.outputs.push(saved.path);
          log(`  ✓ STT hoàn tất (${stt.provider}) → ${saved.name}`);
        } else if (node.type === 'translate_srt') {
          const raw = ctx.srtContent || ctx.text || String(cfg.text || '');
          if (!raw.trim()) throw new Error(`Node "${node.title}": không có phụ đề/văn bản để dịch.`);
          const tr = await translateSrt({
            content: raw,
            targetLang: cfg.targetLang || 'Vietnamese',
            mode: cfg.mode || 'online',
            provider: cfg.provider || 'auto',
          });
          const saved = saveSrt({ filename: `auto_trans_${Date.now().toString().slice(-5)}.srt`, content: tr.translated });
          ctx.srtPath = saved.path;
          ctx.srtContent = tr.translated;
          ctx.text = tr.translated;
          run.outputs.push(saved.path);
          log(`  ✓ Dịch xong (${tr.provider}) → ${saved.name}`);
        } else if (node.type === 'review') {
          const rev = await createMovieReview({
            videoPath: ctx.videoPath,
            sourceText: ctx.text || ctx.srtContent,
            characterName: cfg.characterName || '',
            storyContext: cfg.storyContext || '',
            language: cfg.language || 'Tiếng Việt',
            voice: cfg.voice || 'capcut-hoatngon',
            provider: cfg.provider || 'capcut',
            voiceProfileId: cfg.voiceProfileId || '',
          });
          ctx.text = rev.script;
          ctx.audioPath = rev.audioPath;
          ctx.srtPath = rev.srtPath;
          ctx.srtContent = rev.srtContent;
          run.outputs.push(rev.audioPath, rev.srtPath);
          log(`  ✓ Tạo Review phim xong (${rev.ttsProvider}) → ${path.basename(rev.audioPath)}`);
        } else if (node.type === 'tts') {
          const rawText = String(cfg.text || ctx.text || ctx.srtContent || '').trim();
          const clean = rawText
            .split(/\r?\n/)
            .filter((l) => !/^\d+$/.test(l.trim()) && !l.includes('-->'))
            .join(' ')
            .trim();
          if (!clean) throw new Error(`Node "${node.title}": không có văn bản cho TTS.`);
          const tts = await generateVoiceover({
            text: clean,
            provider: cfg.provider || 'edge',
            voice: cfg.voice || 'vi-VN-HoaiMyNeural',
            rate: Number(cfg.rate || 0),
            voiceProfileId: cfg.voiceProfileId || '',
          });
          ctx.audioPath = tts.path;
          run.outputs.push(tts.path);
          log(`  ✓ TTS xong (${tts.provider}) → ${path.basename(tts.path)}`);
        } else if (node.type === 'transcode' || node.type === 'edit') {
          const target = String(cfg.filePath || ctx.videoPath || '');
          if (!target) throw new Error(`Node "${node.title}": chưa có video đầu vào để chuyển mã.`);
          const quality = String(cfg.quality || '1080p');
          const isShorts = quality.includes('9:16') || quality === 'shorts_9_16';
          const resolution = isShorts ? '1080x1920' : quality.includes('720') ? '1280x720' : '1920x1080';
          const editJob = startEdit({
            action: 'studio_export',
            inputPath: target,
            resolution,
            aspectFill: isShorts ? (cfg.blurBg ? 'blur_bg' : 'fill') : 'fit',
            cheSub: Boolean(cfg.cheSub),
            watermarkOn: Boolean(cfg.watermarkOn),
            watermarkText: cfg.watermarkText || '',
            filterPreset: cfg.filterPreset || 'none',
            subtitlePath: cfg.burnSrt && ctx.srtPath ? ctx.srtPath : undefined,
            voiceoverPath: cfg.useExternalAudio && ctx.audioPath ? ctx.audioPath : undefined,
            replaceOriginalAudio: Boolean(cfg.useExternalAudio && ctx.audioPath),
          });
          log(`  ⏳ FFmpeg đang render ${editJob.outputName}...`);
          const finished = await waitForEditorJob(editJob.id);
          ctx.videoPath = finished.outputPath;
          run.outputs.push(finished.outputPath);
          log(`  ✓ Render xong → ${finished.outputName}`);
        } else if (node.type === 'publish' || node.type === 'save_output') {
          const outFile = ctx.videoPath || ctx.audioPath || ctx.srtPath;
          if (cfg.webhookUrl && String(cfg.webhookUrl).startsWith('http')) {
            await fetch(String(cfg.webhookUrl), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                workflow: name,
                runId,
                videoPath: ctx.videoPath,
                audioPath: ctx.audioPath,
                srtPath: ctx.srtPath,
                title: cfg.title || path.basename(outFile || ''),
              }),
            });
            log(`  ✓ Đã gửi webhook xuất bản tới ${cfg.webhookUrl}`);
          } else if (outFile && fs.existsSync(outFile)) {
            const pubDir = path.join(getExportsDir(), 'published');
            ensureDir(pubDir);
            const dest = path.join(pubDir, path.basename(outFile));
            if (path.resolve(outFile) !== path.resolve(dest)) {
              fs.copyFileSync(outFile, dest);
            }
            run.outputs.push(dest);
            log(`  ✓ Đã đóng gói sẵn đăng tại: ${dest}`);
          } else {
            log('  ✓ Bỏ qua xuất bản (không có tệp đầu ra).');
          }
        } else if (node.type === 'end') {
          log(`✓ [Hoàn tất] Tổng cộng ${run.outputs.length} tệp đầu ra.`);
        } else {
          log(`  ✓ Đã chạy bước tuỳ chỉnh: ${node.title}`);
        }

        run.completedNodes.push(node.id);
      }

      if (!run.cancelled) {
        run.status = 'done';
      }
    } catch (err) {
      run.status = 'error';
      run.failedNodeId = run.currentNodeId;
      log(`✗ [LỖI] ${err.message}`);
    } finally {
      run.currentNodeId = null;
      run.finishedAt = new Date().toISOString();
    }
  })();

  return run;
}

function getWorkflowRun(id) {
  return workflowRuns.get(id) || null;
}

function listWorkflowRuns() {
  return Array.from(workflowRuns.values())
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 30);
}

function controlWorkflowRun(id, action) {
  const run = workflowRuns.get(id);
  if (!run) return null;
  if (action === 'pause') run.paused = true;
  if (action === 'resume') run.paused = false;
  if (action === 'cancel') run.cancelled = true;
  return run;
}

async function runAssistantChat({ message, provider = 'auto' }) {
  if (!message || !message.trim()) throw new Error('Vui lòng nhập lệnh hoặc câu hỏi.');
  const text = message.trim();
  const downloads = listDownloadedFiles();
  const exportsList = listExports();

  if (/^\/list/i.test(text)) {
    return {
      reply: `Hiện có ${downloads.length} file tải về và ${exportsList.length} file exports.\n${downloads
        .slice(0, 8)
        .map((f) => `• ${f.name} (${(f.size / 1048576).toFixed(1)} MB)`)
        .join('\n')}`,
      provider: 'mcp-local',
    };
  }

  if (/^\/stats/i.test(text)) {
    const st = await getSystemStats();
    return {
      reply: `CPU: ${st.cpu}% | GPU: ${st.gpu}%${st.gpuName ? ` (${st.gpuName}, VRAM ${st.vramUsedMb}/${st.vramTotalMb} MB)` : ''} | RAM: ${st.ram}% (${st.ramUsedGb}/${st.ramTotalGb} GB)`,
      provider: 'mcp-local',
    };
  }

  if (/^\/clean/i.test(text)) {
    const c = runStorageCleanup({ cleanCache: true, cleanTemp: true, cleanPartial: true });
    return {
      reply: `Đã dọn ${c.removedFiles} tệp rác/cache, giải phóng ${(c.freedBytes / 1048576).toFixed(2)} MB.`,
      provider: 'mcp-local',
    };
  }

  const dlMatch = text.match(/^\/download\s+(https?:\/\/\S+)/i);
  if (dlMatch) {
    const job = startDownload({ url: dlMatch[1], mode: 'video', quality: 'best' });
    return {
      reply: `Đã đẩy link vào hàng đợi Downloader (Job ID: ${job.id}).`,
      provider: 'mcp-local',
    };
  }

  const ttsMatch = text.match(/^\/tts\s+(.+)/i);
  if (ttsMatch) {
    const out = await generateVoiceover({ text: ttsMatch[1], provider: 'edge', voice: 'vi-VN-HoaiMyNeural' });
    return {
      reply: `Đã tạo giọng đọc neural (${out.provider}) tại: ${out.path}`,
      provider: 'mcp-local',
    };
  }

  const trMatch = text.match(/^\/translate\s+(.+)/i);
  if (trMatch) {
    const translated = await freeGoogleTranslate(trMatch[1], 'vi');
    return { reply: translated, provider: 'google-translate' };
  }

  const systemContext = `Bạn là N3ON Studio AI Assistant / MCP. Máy local hiện có ${downloads.length} video đã tải (${downloads
    .slice(0, 5)
    .map((f) => f.name)
    .join(', ')}) và ${exportsList.length} file đã xuất. Trả lời ngắn gọn, trực diện bằng tiếng Việt.`;

  try {
    const res = await generateText({ prompt: text, system: systemContext, provider });
    return { reply: res.text, provider: `${res.provider} (${res.model})` };
  } catch {
    return {
      reply:
        'Chưa cấu hình AI Provider key. Bạn có thể dùng ngay các lệnh MCP local không cần key:\n' +
        '• `/list` — liệt kê file đã tải & exports\n' +
        '• `/stats` — xem CPU / GPU RTX / RAM thời gian thực\n' +
        '• `/download <url>` — tải video trực tiếp\n' +
        '• `/tts <nội dung>` — tạo giọng đọc Edge Neural ngay\n' +
        '• `/translate <văn bản>` — dịch nhanh sang Tiếng Việt\n' +
        '• `/clean` — dọn tệp rác/cache',
      provider: 'mcp-local',
    };
  }
}

function runQuickPipeline({ inputPath, makeShorts = true, extractAudio = false }) {
  const jobs = [];
  if (makeShorts) jobs.push(startEdit({ action: 'preset', inputPath, preset: 'shorts_9_16' }));
  if (extractAudio) jobs.push(startEdit({ action: 'extract_audio', inputPath }));
  return { jobs };
}

module.exports = {
  readSavedWorkflows,
  saveWorkflow,
  deleteWorkflow,
  validateWorkflow,
  startWorkflowRun,
  getWorkflowRun,
  listWorkflowRuns,
  controlWorkflowRun,
  runAssistantChat,
  runQuickPipeline,
};
