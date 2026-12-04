const { execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');
const { loadSettings, DATA_DIR, ensureDir } = require('./config');
const { getExportsDir, probeMedia } = require('./editor');
const { generateText, translateBatchLines, resolveKey, mapLangCode, listProviders } = require('./ai');
const { createJobStore } = require('./jobstore');
const { protectTerms, enforceTargets } = require('./glossary');
const { recordUsage } = require('./usage');
const { resolveVoiceForLanguage, findLanguage } = require('./languages');
const { separateAudio, mixDubOverBackground } = require('./audio_separation');
const { detectSpeakers, assignSpeakerVoices } = require('./diarize');

const WORKER_SCRIPT = path.join(__dirname, 'workers', 'ai_worker.py');
const VOICES_FILE = path.join(DATA_DIR, 'voices.json');
const VOICES_DIR = path.join(DATA_DIR, 'voices');
const TEMP_DIR = path.join(DATA_DIR, 'temp');
// Cue-by-cue timed dubbing (and per-speaker voices) for up to this many dialogue lines (~3h film).
const MAX_TIMED_DUB_CUES = 3000;
const EDGE_BATCH_SIZE = 80;

// Real Neural Voices catalog
const VOICE_CATALOG = {
  edge: [
    { id: 'vi-VN-HoaiMyNeural', label: 'Hoài My (Nữ • Tự nhiên) - vi-VN', lang: 'vi' },
    { id: 'vi-VN-NamMinhNeural', label: 'Nam Minh (Nam • Trầm ấm) - vi-VN', lang: 'vi' },
    { id: 'en-US-JennyNeural', label: 'Jenny (Female • Conversational) - en-US', lang: 'en' },
    { id: 'en-US-GuyNeural', label: 'Guy (Male • Narration) - en-US', lang: 'en' },
    { id: 'en-US-AriaNeural', label: 'Aria (Female • Expressive) - en-US', lang: 'en' },
    { id: 'zh-CN-XiaoxiaoNeural', label: 'Xiaoxiao 晓晓 (Nữ) - zh-CN', lang: 'zh' },
    { id: 'zh-CN-YunxiNeural', label: 'Yunxi 云希 (Nam Review) - zh-CN', lang: 'zh' },
    { id: 'ja-JP-NanamiNeural', label: 'Nanami (Female) - ja-JP', lang: 'ja' },
    { id: 'ko-KR-SunHiNeural', label: 'SunHi (Female) - ko-KR', lang: 'ko' },
    { id: 'ja-JP-KeitaNeural', label: 'Keita (Male) - ja-JP', lang: 'ja' },
    { id: 'ko-KR-InJoonNeural', label: 'InJoon (Male) - ko-KR', lang: 'ko' },
    { id: 'es-MX-DaliaNeural', label: 'Dalia (Mujer) - es-MX', lang: 'es-MX' },
    { id: 'es-MX-JorgeNeural', label: 'Jorge (Hombre) - es-MX', lang: 'es-MX' },
    { id: 'es-ES-ElviraNeural', label: 'Elvira (Mujer) - es-ES', lang: 'es' },
    { id: 'es-ES-AlvaroNeural', label: 'Álvaro (Hombre) - es-ES', lang: 'es' },
    { id: 'pt-BR-FranciscaNeural', label: 'Francisca (Mulher) - pt-BR', lang: 'pt-BR' },
    { id: 'pt-BR-AntonioNeural', label: 'Antônio (Homem) - pt-BR', lang: 'pt-BR' },
  ],
  capcut: [
    { id: 'capcut-hoatngon', label: 'Cô Gái Hoạt Ngôn (Review nhanh) - vi-VN', baseVoice: 'vi-VN-HoaiMyNeural', rate: '+14%', pitch: '+0Hz' },
    { id: 'capcut-namreview', label: 'Nam Review Phim (Cuốn hút) - vi-VN', baseVoice: 'vi-VN-NamMinhNeural', rate: '+10%', pitch: '+0Hz' },
    { id: 'capcut-kechuyen', label: 'Giọng Kể Chuyện Trầm Ấm - vi-VN', baseVoice: 'vi-VN-NamMinhNeural', rate: '-6%', pitch: '+0Hz' },
    { id: 'capcut-drama', label: 'Nữ Kịch Tính / Mạn Kịch - vi-VN', baseVoice: 'vi-VN-HoaiMyNeural', rate: '+8%', pitch: '+0Hz' },
    { id: 'capcut-en-recap', label: 'Movie Recap Narrator - en-US', baseVoice: 'en-US-GuyNeural', rate: '+8%', pitch: '+0Hz' },
    { id: 'capcut-es-recap', label: 'Narrador Resumen Rápido (LatAm) - es-MX', baseVoice: 'es-MX-JorgeNeural', rate: '+10%', pitch: '+0Hz' },
    { id: 'capcut-es-drama', label: 'Narradora Drama / Manhwa (LatAm) - es-MX', baseVoice: 'es-MX-DaliaNeural', rate: '+10%', pitch: '+0Hz' },
    { id: 'capcut-pt-recap', label: 'Narrador Resumo Rápido (Brasil) - pt-BR', baseVoice: 'pt-BR-AntonioNeural', rate: '+10%', pitch: '+0Hz' },
    { id: 'capcut-pt-drama', label: 'Narradora Drama / Manhwa (Brasil) - pt-BR', baseVoice: 'pt-BR-FranciscaNeural', rate: '+10%', pitch: '+0Hz' },
  ],
  google: [
    { id: 'vi', label: 'Tiếng Việt (Google) - vi-VN' },
    { id: 'en', label: 'English (Google) - en-US' },
    { id: 'zh-CN', label: '中文 (Google) - zh-CN' },
    { id: 'ja', label: '日本語 (Google) - ja-JP' },
    { id: 'ko', label: '한국어 (Google) - ko-KR' },
    { id: 'es', label: 'Español (Google) - es' },
    { id: 'pt-BR', label: 'Português (Google) - pt-BR' },
  ],
  local: [
    { id: 'vieneu', label: 'VieNeu-TTS v3 Turbo (Local Offline)' },
    { id: 'sapi', label: 'Windows SAPI Local (Offline)' },
    { id: 'openai-alloy', label: 'OpenAI TTS - Alloy' },
    { id: 'openai-onyx', label: 'OpenAI TTS - Onyx (Nam trầm)' },
    { id: 'openai-nova', label: 'OpenAI TTS - Nova (Nữ sáng)' },
    { id: 'elevenlabs', label: 'ElevenLabs Multilingual v2' },
  ],
};

function readVoiceProfiles() {
  ensureDir(VOICES_DIR);
  if (!fs.existsSync(VOICES_FILE)) return [];
  try {
    return JSON.parse(fs.readFileSync(VOICES_FILE, 'utf8'));
  } catch {
    return [];
  }
}

function saveVoiceProfiles(list) {
  ensureDir(VOICES_DIR);
  fs.writeFileSync(VOICES_FILE, JSON.stringify(list, null, 2), 'utf8');
}

function runPythonWorker(task, extraArgs = [], timeoutMs = 180000) {
  const settings = loadSettings();
  const py = settings.pythonPath || 'python';
  const extraPaths = Array.isArray(settings.extraPythonPaths) ? settings.extraPythonPaths.join(path.delimiter) : '';
  const args = [WORKER_SCRIPT, task, ...extraArgs];
  if (extraPaths) args.push('--extra-paths', extraPaths);

  return new Promise((resolve, reject) => {
    execFile(py, args, { maxBuffer: 50 * 1024 * 1024, timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      const text = (stdout || '').trim();
      const lines = text.split(/\r?\n/).filter(Boolean);
      const lastLine = lines[lines.length - 1] || '';
      try {
        const parsed = JSON.parse(lastLine);
        if (parsed.ok) return resolve(parsed);
        return reject(new Error(parsed.error || stderr?.trim() || err?.message || 'Python worker error'));
      } catch {
        return reject(new Error(stderr?.trim() || text.slice(0, 300) || err?.message || 'Python worker failed'));
      }
    });
  });
}

let cachedWorkerCaps = null;
async function probeLocalAiCapabilities(force = false) {
  if (cachedWorkerCaps && Object.keys(cachedWorkerCaps).length > 0 && !force) return cachedWorkerCaps;
  try {
    const res = await runPythonWorker('probe', [], 30000);
    if (res.modules && Object.keys(res.modules).length > 0) {
      cachedWorkerCaps = res.modules;
      return cachedWorkerCaps;
    }
  } catch {
    // Do NOT poison cache with {} on transient failure
  }
  return {};
}

function formatEdgeRate(rateVal) {
  if (typeof rateVal === 'string' && /^[+-]\d+%$/.test(rateVal)) return rateVal;
  const n = Number(rateVal) || 0;
  // Map slider -5..5 -> -50%..+50%
  const pct = Math.max(-50, Math.min(80, Math.round(n * 10)));
  return `${pct >= 0 ? '+' : ''}${pct}%`;
}

function formatEdgePitch(pitchVal) {
  if (typeof pitchVal === 'string' && /^[+-]\d+Hz$/i.test(pitchVal)) return pitchVal;
  const n = Number(pitchVal) || 0;
  const hz = Math.max(-30, Math.min(30, Math.round(n * 3)));
  return `${hz >= 0 ? '+' : ''}${hz}Hz`;
}

let edgeCooldownUntil = 0;

const waitMs = (ms) => new Promise((r) => setTimeout(r, ms));
// Dub retry pacing. N3ON_FAST_RETRY=1 shrinks the waits for automated tests only.
const FAST_RETRY = process.env.N3ON_FAST_RETRY === '1';
const DUB_CUE_RETRY_DELAYS_MS = FAST_RETRY ? [0, 5, 10] : [0, 3000, 12000];
const DUB_LOT_RETRY_WAIT_MS = FAST_RETRY ? 10 : 20000;
const DUB_MAX_LOT_RETRIES = 6;

/** Edge TTS only (python edge_tts, then Node msedge-tts). Returns null instead of falling back to Google. */
async function tryEdgeVoice(text, outputPath, voice, rateStr, pitchStr, { tripCooldown = true } = {}) {
  let caps = await probeLocalAiCapabilities();
  if (!caps.edge_tts) caps = await probeLocalAiCapabilities(true);

  // Tier 1: Python edge_tts
  if (caps.edge_tts) {
    ensureDir(TEMP_DIR);
    const payloadFile = path.join(TEMP_DIR, `edge_${Date.now()}_${Math.random().toString(16).slice(2, 6)}.json`);
    fs.writeFileSync(payloadFile, JSON.stringify({ text, voice, rate: rateStr, pitch: pitchStr }), 'utf8');
    try {
      const res = await runPythonWorker('edge_tts', ['--input', payloadFile, '--output', outputPath], 15000);
      if (res && res.path && fs.existsSync(res.path)) return { path: res.path, provider: res.provider || `edge-tts:${voice}` };
    } catch {
      // try Node client
    } finally {
      try { fs.unlinkSync(payloadFile); } catch { /* ignore */ }
    }
  }

  // Tier 2: Node msedge-tts (strict timeout so it never hangs)
  try {
    const buf = await Promise.race([
      (async () => {
        const tts = new MsEdgeTTS();
        await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
        const { audioStream } = tts.toStream(text, { rate: rateStr, pitch: pitchStr });
        const chunks = [];
        await new Promise((resolve, reject) => {
          audioStream.on('data', (c) => chunks.push(c));
          audioStream.on('end', resolve);
          audioStream.on('error', reject);
        });
        return Buffer.concat(chunks);
      })(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('msedge timeout')), 6000)),
    ]);
    if (buf && buf.length > 0) {
      fs.writeFileSync(outputPath, buf);
      return { path: outputPath, provider: `edge-tts:${voice}` };
    }
  } catch {
    // Trip 90s circuit breaker so interactive TTS skips a dead Edge immediately.
    if (tripCooldown) edgeCooldownUntil = Date.now() + 90000;
  }
  return null;
}

function googleLangForVoice(voice) {
  const v = String(voice || '');
  if (v.startsWith('en-')) return 'en';
  if (v.startsWith('es-')) return 'es';
  if (v.startsWith('pt-')) return 'pt-BR';
  if (v.startsWith('zh-')) return 'zh-CN';
  if (v.startsWith('ja-')) return 'ja';
  if (v.startsWith('ko-')) return 'ko';
  return 'vi';
}

async function generateEdgeTts(text, outputPath, voice = 'vi-VN-HoaiMyNeural', rate = 0, pitch = 0) {
  const rateStr = formatEdgeRate(rate);
  const pitchStr = formatEdgePitch(pitch);
  if (Date.now() >= edgeCooldownUntil) {
    const r = await tryEdgeVoice(text, outputPath, voice, rateStr, pitchStr);
    if (r) return r;
  }
  // Tier 3: Instant Google TTS fallback (interactive TTS only; dubbing uses tryEdgeVoice with retries)
  const g = await generateGoogleTts(text, outputPath, googleLangForVoice(voice));
  return { ...g, provider: `google-fast(${voice})` };
}

function generateLocalWindowsTts(text, outputPath, rate = 0) {
  return new Promise((resolve, reject) => {
    const psScript = `
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$synth.Rate = ${Math.max(-5, Math.min(5, Number(rate) || 0))}
$synth.SetOutputToWaveFile('${outputPath.replace(/'/g, "''")}')
$synth.Speak('${text.replace(/'/g, "''").replace(/\r?\n/g, ' ')}')
$synth.Dispose()
`;
    execFile('powershell.exe', ['-NoProfile', '-Command', psScript], { timeout: 60000, windowsHide: true }, (err, _stdout, stderr) => {
      if (err) return reject(new Error(stderr?.trim() || err.message));
      resolve({ path: outputPath, provider: 'windows-sapi' });
    });
  });
}

async function generateOpenAiTts(text, outputPath, voice = 'alloy', apiKey) {
  const cleanVoice = voice.replace(/^openai-/, '') || 'alloy';
  const res = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ model: 'tts-1', voice: cleanVoice, input: text }),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`OpenAI TTS lỗi (${res.status}): ${errText.slice(0, 200)}`);
  }
  fs.writeFileSync(outputPath, Buffer.from(await res.arrayBuffer()));
  recordUsage({ provider: 'openai', model: 'tts-1', kind: 'tts', characters: text.length });
  return { path: outputPath, provider: `openai-tts:${cleanVoice}` };
}

async function ensureElevenLabsClonedVoice(profile, apiKey) {
  if (profile.elevenVoiceId) return profile.elevenVoiceId;
  if (!profile.samplePath || !fs.existsSync(profile.samplePath)) {
    throw new Error('Hồ sơ giọng không có tệp mẫu âm thanh.');
  }
  const buf = fs.readFileSync(profile.samplePath);
  const form = new FormData();
  form.append('name', `N3ON_${profile.name}`);
  form.append('files', new Blob([buf]), path.basename(profile.samplePath));
  const res = await fetch('https://api.elevenlabs.io/v1/voices/add', {
    method: 'POST',
    headers: { 'xi-api-key': apiKey },
    body: form,
  });
  const data = await res.json();
  if (!res.ok || !data.voice_id) {
    throw new Error(data.detail?.message || `ElevenLabs clone lỗi (${res.status})`);
  }
  const all = readVoiceProfiles().map((v) => (v.id === profile.id ? { ...v, elevenVoiceId: data.voice_id } : v));
  saveVoiceProfiles(all);
  return data.voice_id;
}

async function generateElevenLabsTts(text, outputPath, voiceId = '21m00Tcm4TlvDq8ikWAM', apiKey) {
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`, {
    method: 'POST',
    headers: {
      'xi-api-key': apiKey,
      'Content-Type': 'application/json',
      Accept: 'audio/mpeg',
    },
    body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2' }),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`ElevenLabs lỗi (${res.status}): ${errText.slice(0, 200)}`);
  }
  fs.writeFileSync(outputPath, Buffer.from(await res.arrayBuffer()));
  recordUsage({ provider: 'elevenlabs', model: 'eleven_multilingual_v2', kind: 'tts', characters: text.length });
  return { path: outputPath, provider: 'elevenlabs' };
}

async function generateGoogleTts(text, outputPath, lang = 'vi') {
  const chunks = [];
  let remaining = text.trim();
  while (remaining.length > 0) {
    if (remaining.length <= 180) {
      chunks.push(remaining);
      break;
    }
    let cut = remaining.lastIndexOf(' ', 180);
    if (cut < 40) cut = 180;
    chunks.push(remaining.slice(0, cut).trim());
    remaining = remaining.slice(cut).trim();
  }
  const buffers = await Promise.all(
    chunks.map(async (chunk) => {
      const url = `https://translate.googleapis.com/translate_tts?ie=UTF-8&tl=${encodeURIComponent(lang)}&client=tw-ob&q=${encodeURIComponent(chunk)}`;
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
      if (!res.ok) throw new Error(`Google TTS lỗi (${res.status})`);
      return Buffer.from(await res.arrayBuffer());
    })
  );
  fs.writeFileSync(outputPath, Buffer.concat(buffers));
  return { path: outputPath, provider: 'google-tts' };
}

function applyFfmpegVoiceMatch(inputAudio, outputPath, { pitchSemitones = 0, warmthDb = 2 }) {
  const settings = loadSettings();
  const ratio = Math.pow(2, pitchSemitones / 12);
  const filters = [];
  if (Math.abs(pitchSemitones) > 0.1) {
    filters.push(`asetrate=24000*${ratio.toFixed(4)},aresample=24000,atempo=${(1 / ratio).toFixed(4)}`);
  }
  filters.push(`equalizer=f=220:t=q:w=1.2:g=${warmthDb}`, 'dynaudnorm=f=150:g=15');
  return new Promise((resolve, reject) => {
    execFile(
      settings.ffmpegPath,
      ['-y', '-i', inputAudio, '-af', filters.join(','), '-c:a', 'libmp3lame', '-q:a', '2', outputPath],
      { timeout: 60000, windowsHide: true },
      (err, _out, stderr) => {
        if (err) return reject(new Error(stderr?.trim() || err.message));
        resolve(outputPath);
      }
    );
  });
}

async function synthesizeWithCloneProfile({ text, profileId, rate = 0, pitch = 0, lang = 'vi' }) {
  const settings = loadSettings();
  const profiles = readVoiceProfiles();
  const profile = profiles.find((p) => p.id === profileId);
  if (!profile) throw new Error('Không tìm thấy hồ sơ giọng clone.');

  const exportsDir = getExportsDir();
  ensureDir(TEMP_DIR);
  const stamp = Date.now().toString().slice(-6);
  let caps = await probeLocalAiCapabilities();
  if (!caps.faster_whisper) {
    caps = await probeLocalAiCapabilities(true);
  }

  // Tier 1: Local zero-shot voice clone via VieNeu or Chatterbox
  if (caps.vieneu && lang.startsWith('vi') && profile.samplePath && fs.existsSync(profile.samplePath)) {
    const payloadFile = path.join(TEMP_DIR, `vieneu_${stamp}.json`);
    const outPath = path.join(exportsDir, `clone_vieneu_${stamp}.wav`);
    fs.writeFileSync(payloadFile, JSON.stringify({ text, ref_audio: profile.samplePath, ref_text: profile.refText || '' }), 'utf8');
    try {
      return await runPythonWorker('vieneu', ['--input', payloadFile, '--output', outPath, '--model-dir', settings.vieneuDir || '']);
    } catch {
      // fall through
    }
  }

  if (caps.chatterbox && profile.samplePath && fs.existsSync(profile.samplePath)) {
    const payloadFile = path.join(TEMP_DIR, `cb_${stamp}.json`);
    const outPath = path.join(exportsDir, `clone_chatterbox_${stamp}.wav`);
    fs.writeFileSync(payloadFile, JSON.stringify({ text, ref_audio: profile.samplePath }), 'utf8');
    try {
      return await runPythonWorker('chatterbox', ['--input', payloadFile, '--output', outPath]);
    } catch {
      // fall through
    }
  }

  // Tier 2: ElevenLabs Instant Voice Clone (real neural clone if key exists)
  const elevenKey = resolveKey(settings, 'elevenlabs');
  if (elevenKey && profile.samplePath && fs.existsSync(profile.samplePath)) {
    const voiceId = await ensureElevenLabsClonedVoice(profile, elevenKey);
    const outPath = path.join(exportsDir, `clone_11labs_${stamp}.mp3`);
    const r = await generateElevenLabsTts(text, outPath, voiceId, elevenKey);
    return { ...r, provider: `elevenlabs-clone:${profile.name}` };
  }

  // Tier 3: Edge Neural base + FFmpeg acoustic profile match (works with zero API keys)
  const baseVoice = profile.gender === 'male' ? 'vi-VN-NamMinhNeural' : 'vi-VN-HoaiMyNeural';
  const rawTmp = path.join(TEMP_DIR, `clone_raw_${stamp}.mp3`);
  const outPath = path.join(exportsDir, `clone_${profile.id}_${stamp}.mp3`);
  await generateEdgeTts(text, rawTmp, baseVoice, rate, pitch);
  const pitchShift = Number(profile.pitchShift || (profile.gender === 'male' ? -1.2 : 0.8));
  await applyFfmpegVoiceMatch(rawTmp, outPath, { pitchSemitones: pitchShift, warmthDb: 2.5 });
  try { fs.unlinkSync(rawTmp); } catch { /* ignore */ }
  return { path: outPath, provider: `clone-neural-dsp:${profile.name}` };
}

async function generateVoiceover({ text, provider = 'edge', voice = 'vi-VN-HoaiMyNeural', rate = 0, pitch = 0, voiceProfileId = '' }) {
  if (!text || !text.trim()) throw new Error('Vui lòng nhập nội dung cần đọc.');
  const cleanText = text.trim();
  const settings = loadSettings();
  const exportsDir = getExportsDir();
  const stamp = Date.now().toString().slice(-6);

  if (voiceProfileId || provider === 'clone' || String(voice).startsWith('voice_')) {
    const pid = voiceProfileId || voice;
    return synthesizeWithCloneProfile({ text: cleanText, profileId: pid, rate, pitch });
  }

  if (provider === 'edge') {
    const targetVoice = voice && voice.includes('Neural') ? voice : 'vi-VN-HoaiMyNeural';
    const outPath = path.join(exportsDir, `tts_edge_${stamp}.mp3`);
    return generateEdgeTts(cleanText, outPath, targetVoice, rate, pitch);
  }

  if (provider === 'capcut') {
    const preset = VOICE_CATALOG.capcut.find((v) => v.id === voice) || VOICE_CATALOG.capcut[0];
    const outPath = path.join(exportsDir, `tts_capcut_${stamp}.mp3`);
    const effRate = rate ? formatEdgeRate(rate) : preset.rate;
    const effPitch = pitch ? formatEdgePitch(pitch) : preset.pitch;
    const r = await generateEdgeTts(cleanText, outPath, preset.baseVoice, effRate, effPitch);
    return { ...r, provider: `capcut-style:${preset.id}` };
  }

  if (provider === 'google') {
    const lang = mapLangCode(voice || 'vi');
    const outPath = path.join(exportsDir, `tts_google_${stamp}.mp3`);
    return generateGoogleTts(cleanText, outPath, lang);
  }

  if (provider === 'openai' || String(voice).startsWith('openai-')) {
    const key = resolveKey(settings, 'openai');
    if (!key) throw new Error('Chưa cấu hình OpenAI API Key trong Thiết lập chung.');
    const outPath = path.join(exportsDir, `tts_openai_${stamp}.mp3`);
    return generateOpenAiTts(cleanText, outPath, voice, key);
  }

  if (provider === 'elevenlabs' || voice === 'elevenlabs') {
    const key = resolveKey(settings, 'elevenlabs');
    if (!key) throw new Error('Chưa cấu hình ElevenLabs API Key trong Thiết lập chung.');
    const outPath = path.join(exportsDir, `tts_11labs_${stamp}.mp3`);
    return generateElevenLabsTts(cleanText, outPath, voice === 'elevenlabs' ? '21m00Tcm4TlvDq8ikWAM' : voice, key);
  }

  if (provider === 'local' && voice === 'vieneu') {
    let caps = await probeLocalAiCapabilities();
  if (!caps.faster_whisper) {
    caps = await probeLocalAiCapabilities(true);
  }
    if (caps.vieneu) {
      ensureDir(TEMP_DIR);
      const payloadFile = path.join(TEMP_DIR, `vieneu_${stamp}.json`);
      const outPath = path.join(exportsDir, `tts_vieneu_${stamp}.wav`);
      fs.writeFileSync(payloadFile, JSON.stringify({ text: cleanText }), 'utf8');
      return runPythonWorker('vieneu', ['--input', payloadFile, '--output', outPath, '--model-dir', settings.vieneuDir || '']);
    }
    // Fallback cleanly to Windows SAPI
    const outPath = path.join(exportsDir, `tts_sapi_${stamp}.wav`);
    return generateLocalWindowsTts(cleanText, outPath, rate);
  }

  const outPath = path.join(exportsDir, `tts_sapi_${stamp}.wav`);
  return generateLocalWindowsTts(cleanText, outPath, rate);
}

// TTS Batch Queue (persisted to data/queues/tts.json)
const ttsQueue = [];
const ttsStore = createJobStore('tts', { maxItems: 200 });
const persistTts = () => ttsStore.save(() => ttsQueue);
async function enqueueTtsBatch(items) {
  const created = [];
  for (const item of items) {
    const job = {
      id: `tts_${crypto.randomBytes(4).toString('hex')}`,
      text: item.text,
      provider: item.provider || 'edge',
      voice: item.voice || 'vi-VN-HoaiMyNeural',
      rate: item.rate || 0,
      pitch: item.pitch || 0,
      voiceProfileId: item.voiceProfileId || '',
      status: 'pending',
      outputPath: null,
      usedProvider: null,
      error: null,
      createdAt: new Date().toISOString(),
    };
    ttsQueue.unshift(job);
    created.push(job);
  }
  persistTts();
  processTtsQueue();
  return created;
}

let ttsProcessing = false;
async function processTtsQueue() {
  if (ttsProcessing) return;
  ttsProcessing = true;
  try {
    while (true) {
      const next = [...ttsQueue].reverse().find((j) => j.status === 'pending');
      if (!next) break;
      next.status = 'running';
      next.startedAt = new Date().toISOString();
      persistTts();
      try {
        const res = await generateVoiceover(next);
        if (next.status === 'cancelled') continue;
        next.status = 'done';
        next.outputPath = res.path;
        next.usedProvider = res.provider;
      } catch (e) {
        if (next.status === 'cancelled') continue;
        next.status = 'error';
        next.error = e.message;
      } finally {
        next.finishedAt = new Date().toISOString();
        persistTts();
      }
    }
  } finally {
    ttsProcessing = false;
  }
}

function listTtsQueue() {
  return ttsQueue.slice(0, 50);
}

// In-memory STT Cache so repeated Review Phim / re-dubbing on the same video skips Whisper completely (0.00s!)
const sttCache = new Map();

// Real STT: Local faster-whisper OR OpenAI Whisper API
// `words: true` additionally returns word-level timestamps ({word,start,end}[]) for karaoke captions.
async function transcribeMedia({ filePath, model = 'small', language = 'auto', mode = 'auto', words = false }) {
  if (!filePath || !fs.existsSync(filePath)) throw new Error('File media không tồn tại.');
  const wantWords = Boolean(words);
  const fstat = fs.statSync(filePath);
  const cacheKey = `${filePath}|${fstat.size}|${Math.round(fstat.mtimeMs)}|${model}|${language}|${mode}`;
  const wordsKey = `${cacheKey}|words`;
  if (sttCache.has(wantWords ? wordsKey : cacheKey)) {
    return sttCache.get(wantWords ? wordsKey : cacheKey);
  }
  // A word-level result also satisfies a plain request.
  if (!wantWords && sttCache.has(wordsKey)) {
    const { words: _w, ...plain } = sttCache.get(wordsKey);
    return plain;
  }
  const remember = (out) => {
    if (sttCache.size > 30) sttCache.delete(sttCache.keys().next().value);
    sttCache.set(wantWords ? wordsKey : cacheKey, out);
    return out;
  };
  const settings = loadSettings();
  let caps = await probeLocalAiCapabilities();
  if (!caps.faster_whisper) {
    caps = await probeLocalAiCapabilities(true);
  }

  const tryLocal = (mode === 'local' || mode === 'auto') && caps.faster_whisper;
  let localErrorMsg = '';
  if (tryLocal) {
    try {
      const res = await runPythonWorker(
        'whisper',
        [
          '--input', filePath,
          '--model', model || 'small',
          '--lang', language || 'auto',
          '--model-dir', settings.sttModelsDir || '',
          '--ffmpeg', settings.ffmpegPath || 'ffmpeg',
          ...(wantWords ? ['--words'] : []),
        ],
        900000
      );
      const out = { srt: res.srt, provider: res.provider, language: res.language };
      if (wantWords && Array.isArray(res.words)) out.words = res.words;
      return remember(out);
    } catch (localErr) {
      localErrorMsg = localErr.message;
      if (mode === 'local') throw localErr;
    }
  }

  // Fallback to OpenAI Whisper API (extracts lightweight mp3 first if video > 24MB)
  const openaiKey = resolveKey(settings, 'openai');
  if (!openaiKey) {
    throw new Error(
      localErrorMsg
        ? `faster-whisper local lỗi: ${localErrorMsg}`
        : 'Chưa cài faster-whisper local và cũng chưa có OpenAI API Key. Cài `pip install faster-whisper` hoặc nhập OpenAI Key trong Thiết lập chung.'
    );
  }

  let uploadPath = filePath;
  let cleanupTmp = false;
  const stat = fs.statSync(filePath);
  if (stat.size > 22 * 1024 * 1024 || /\.(mp4|mkv|webm|mov)$/i.test(filePath)) {
    ensureDir(TEMP_DIR);
    uploadPath = path.join(TEMP_DIR, `stt_${Date.now()}.mp3`);
    await new Promise((resolve, reject) => {
      execFile(
        settings.ffmpegPath,
        ['-y', '-i', filePath, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '48k', uploadPath],
        { timeout: 120000, windowsHide: true },
        (err, _out, stderr) => (err ? reject(new Error(stderr?.trim() || err.message)) : resolve())
      );
    });
    cleanupTmp = true;
  }

  try {
    const buf = fs.readFileSync(uploadPath);
    const form = new FormData();
    form.append('file', new Blob([buf]), path.basename(uploadPath));
    form.append('model', 'whisper-1');
    if (wantWords) {
      form.append('response_format', 'verbose_json');
      form.append('timestamp_granularities[]', 'word');
      form.append('timestamp_granularities[]', 'segment');
    } else {
      form.append('response_format', 'srt');
    }
    if (language && language !== 'auto') form.append('language', language);

    const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${openaiKey}` },
      body: form,
    });
    const body = await res.text();
    if (!res.ok) throw new Error(`Whisper API lỗi (${res.status}): ${body.slice(0, 200)}`);
    if (!wantWords) {
      // Billed per audio minute: use the end of the last cue as the (slightly low) duration estimate.
      const lastTc = (body.match(/-->\s*(\d+:\d+:\d+[,.]\d+)/g) || []).pop();
      const secs = lastTc ? tcToSeconds(lastTc.replace(/-->\s*/, '')) : 0;
      recordUsage({ provider: 'openai', model: 'whisper-1', kind: 'stt', seconds: secs, estimated: true });
      return remember({ srt: body.trim(), provider: 'openai-whisper' });
    }

    let data;
    try {
      data = JSON.parse(body);
    } catch {
      throw new Error('Whisper API trả về dữ liệu không hợp lệ (verbose_json).');
    }
    recordUsage({ provider: 'openai', model: 'whisper-1', kind: 'stt', seconds: Number(data.duration) || 0 });
    const segs = Array.isArray(data.segments) ? data.segments : [];
    const srt = segs
      .filter((s) => String(s.text || '').trim())
      .map((s, i) => `${i + 1}\n${secondsToSrtTc(s.start)} --> ${secondsToSrtTc(s.end)}\n${String(s.text).trim()}\n`)
      .join('\n')
      .trim();
    const wordList = (Array.isArray(data.words) ? data.words : [])
      .map((w) => ({ word: String(w.word || '').trim(), start: Number(w.start) || 0, end: Number(w.end) || 0 }))
      .filter((w) => w.word);
    return remember({ srt, provider: 'openai-whisper', language: data.language, words: wordList });
  } finally {
    if (cleanupTmp) {
      try { fs.unlinkSync(uploadPath); } catch { /* ignore */ }
    }
  }
}

// STT Queue (persisted to data/queues/stt.json)
const sttQueue = [];
const sttStore = createJobStore('stt', {
  maxItems: 120,
  // Large transcripts stay in the saved .srt file; the queue keeps only a preview.
  serialize: (j) => ({ ...j, srt: String(j.srt || '').length > 200000 ? '' : j.srt }),
});
const persistStt = () => sttStore.save(() => sttQueue);
function enqueueSttJob(payload) {
  const job = {
    id: `stt_${crypto.randomBytes(4).toString('hex')}`,
    filePath: payload.filePath,
    model: payload.model || 'small',
    language: payload.language || 'auto',
    targetLang: payload.targetLang || 'none',
    translateMode: payload.translateMode || 'online',
    provider: payload.provider || 'auto',
    status: 'pending',
    srtPath: null,
    srt: '',
    usedProvider: null,
    error: null,
    createdAt: new Date().toISOString(),
  };
  sttQueue.unshift(job);
  persistStt();
  processSttQueue();
  return job;
}

let sttProcessing = false;
async function processSttQueue() {
  if (sttProcessing) return;
  sttProcessing = true;
  try {
    while (true) {
      const next = [...sttQueue].reverse().find((j) => j.status === 'pending');
      if (!next) break;
      next.status = 'running';
      next.startedAt = new Date().toISOString();
      persistStt();
      try {
        const res = await transcribeMedia({
          filePath: next.filePath,
          model: next.model,
          language: next.language,
        });
        let output = res.srt;
        if (next.targetLang && next.targetLang !== 'none') {
          const tr = await translateSrt({
            content: output,
            targetLang: next.targetLang,
            mode: next.translateMode,
            provider: next.provider,
            sourceLang: next.language,
          });
          output = tr.translated;
        }
        const saved = saveSrt({ filename: `${path.parse(next.filePath).name}_stt.srt`, content: output });
        if (next.status === 'cancelled') continue;
        next.srt = output;
        next.srtPath = saved.path;
        next.usedProvider = res.provider;
        next.status = 'done';
      } catch (e) {
        if (next.status === 'cancelled') continue;
        next.status = 'error';
        next.error = e.message;
      } finally {
        next.finishedAt = new Date().toISOString();
        persistStt();
      }
    }
  } finally {
    sttProcessing = false;
  }
}

function listSttQueue() {
  return sttQueue.slice(0, 50);
}

// ---- Queue control shared by TTS / STT (used by the task dashboard) ----
function queueFor(kind) {
  if (kind === 'tts') return { list: ttsQueue, persist: persistTts, run: processTtsQueue };
  if (kind === 'stt') return { list: sttQueue, persist: persistStt, run: processSttQueue };
  return null;
}

function controlVoiceJob(kind, id, action) {
  const q = queueFor(kind);
  if (!q) return null;
  const idx = q.list.findIndex((j) => j.id === id);
  if (idx < 0) return null;
  const job = q.list[idx];
  if (action === 'cancel') {
    // A running python worker cannot be interrupted safely; its result is discarded instead.
    if (job.status === 'pending' || job.status === 'running') {
      job.status = 'cancelled';
      job.finishedAt = new Date().toISOString();
    }
  } else if (action === 'retry') {
    if (job.status === 'error' || job.status === 'cancelled') {
      job.status = 'pending';
      job.error = null;
      job.finishedAt = null;
      setImmediate(q.run);
    }
  } else if (action === 'remove') {
    if (job.status === 'running') job.status = 'cancelled';
    q.list.splice(idx, 1);
  }
  q.persist();
  return job;
}

function restoreVoiceQueues() {
  const restore = (store, list) => {
    for (const rec of store.load()) {
      if (!rec || !rec.id || list.some((j) => j.id === rec.id)) continue;
      if (rec.status === 'running') {
        rec.status = 'pending';
        rec.restored = true;
      }
      list.push(rec);
    }
  };
  restore(ttsStore, ttsQueue);
  restore(sttStore, sttQueue);
  setImmediate(() => {
    processTtsQueue();
    processSttQueue();
  });
}

function parseSrtBlocks(raw) {
  const blocks = String(raw || '').trim().split(/\r?\n\r?\n+/);
  const cues = [];
  for (const b of blocks) {
    const lines = b.split(/\r?\n/);
    const tIdx = lines.findIndex((l) => l.includes('-->'));
    if (tIdx < 0) continue;
    const timing = lines[tIdx].trim();
    const text = lines.slice(tIdx + 1).join(' ').trim();
    cues.push({ timing, text });
  }
  return cues;
}

function saveSrt({ filename, content }) {
  if (!content || !content.trim()) throw new Error('Nội dung SRT đang trống.');
  const exportsDir = getExportsDir();
  const safeBase = (filename || `subtitle_${Date.now().toString().slice(-5)}`).replace(/[^\w\-\.]/g, '_');
  const finalName = safeBase.endsWith('.srt') ? safeBase : `${safeBase}.srt`;
  const fullPath = path.join(exportsDir, finalName);
  fs.writeFileSync(fullPath, content, 'utf8');
  return { name: finalName, path: fullPath };
}

async function translateSrt({ content, targetLang = 'Vietnamese', mode = 'online', provider = 'auto', sourceLang = 'auto' }) {
  if (!content || !content.trim()) throw new Error('Thiếu nội dung SRT cần dịch.');
  const settings = loadSettings();
  const cues = parseSrtBlocks(content);
  if (cues.length === 0) {
    // Plain text translation
    const res = await translateBatchLines(content.split(/\r?\n/), targetLang, provider, sourceLang);
    return { translated: res.lines.join('\n'), provider: res.provider };
  }

  const texts = cues.map((c) => c.text);

  // Local offline M2M100 if requested & available
  if (mode === 'local') {
    let caps = await probeLocalAiCapabilities();
  if (!caps.faster_whisper) {
    caps = await probeLocalAiCapabilities(true);
  }
    if (caps.ctranslate2 && caps.sentencepiece && settings.m2m100Dir && fs.existsSync(settings.m2m100Dir)) {
      ensureDir(TEMP_DIR);
      const inFile = path.join(TEMP_DIR, `m2m_${Date.now()}.json`);
      const guarded = protectTerms(texts, 'subtitle');
      fs.writeFileSync(
        inFile,
        JSON.stringify({
          lines: guarded.lines,
          src_lang: sourceLang === 'auto' ? 'zh' : mapLangCode(sourceLang).split('-')[0],
          tgt_lang: mapLangCode(targetLang).split('-')[0],
        }),
        'utf8'
      );
      try {
        const res = await runPythonWorker('m2m100', ['--input', inFile, '--model-dir', settings.m2m100Dir], 300000);
        try { fs.unlinkSync(inFile); } catch { /* ignore */ }
        const outLines = enforceTargets(guarded.restore(res.lines || []), texts, 'subtitle');
        const rebuilt = cues
          .map((c, idx) => `${idx + 1}\n${c.timing}\n${outLines[idx] || c.text}\n`)
          .join('\n');
        return { translated: rebuilt.trim(), provider: res.provider };
      } catch {
        // fallback cleanly to free Google Translate
      }
    }
  }

  const res = await translateBatchLines(texts, targetLang, provider, sourceLang, { scope: 'subtitle' });
  const rebuilt = cues
    .map((c, idx) => `${idx + 1}\n${c.timing}\n${res.lines[idx] || c.text}\n`)
    .join('\n');
  return { translated: rebuilt.trim(), provider: res.provider };
}

/**
 * Voice + provider able to speak `targetLang`. English keeps the CapCut recap narrator for CapCut
 * voices (previous behaviour); other languages swap a mismatched voice for that language's Edge voice.
 */
function pickVoiceForLanguage({ targetLang, voice, provider, voiceProfileId }) {
  const baseProvider = voiceProfileId ? 'clone' : provider || 'capcut';
  if (!voiceProfileId && findLanguage(targetLang).key === 'en' && /^capcut-/.test(String(voice || ''))) {
    return { voice: 'capcut-en-recap', provider: 'capcut' };
  }
  const r = resolveVoiceForLanguage({ targetLang, voice, provider: baseProvider, voiceProfileId, catalog: VOICE_CATALOG });
  return { voice: r.voice, provider: r.provider };
}

function buildTimedSrtFromScript(script, totalDurationSec = 15) {
  const sentences = script
    .split(/(?<=[.!?…])\s+|\r?\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (sentences.length === 0) return '';
  const totalChars = sentences.reduce((acc, s) => acc + s.length, 0) || 1;
  const fmt = (sec) => {
    const ms = Math.max(0, Math.round(sec * 1000));
    const h = Math.floor(ms / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    const r = ms % 1000;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(r).padStart(3, '0')}`;
  };
  let cursor = 0;
  return sentences
    .map((line, i) => {
      const dur = Math.max(1.2, (line.length / totalChars) * totalDurationSec);
      const start = cursor;
      const end = i === sentences.length - 1 ? Math.max(start + 1.0, totalDurationSec) : start + dur;
      cursor = end;
      return `${i + 1}\n${fmt(start)} --> ${fmt(end)}\n${line}\n`;
    })
    .join('\n');
}

async function createMovieReview({
  videoPath = '',
  sourceMode = 'audio',
  sourceText = '',
  characterName = '',
  storyContext = '',
  language = 'Tiếng Việt',
  voice = 'capcut-hoatngon',
  provider = 'capcut',
  voiceProfileId = '',
  includeQuotes = false,
}) {
  let extractedSource = sourceText.trim();
  const hasConfiguredLlm = listProviders().some((p) => p.configured && p.id !== 'google-translate' && !p.local);

  // Only run Whisper STT if an AI LLM is configured to actually summarize the transcript (or if already cached!)
  if (!extractedSource && videoPath && fs.existsSync(videoPath) && sourceMode === 'audio' && hasConfiguredLlm) {
    try {
      const stt = await transcribeMedia({ filePath: videoPath, model: 'small', language: 'auto', mode: 'auto' });
      extractedSource = parseSrtBlocks(stt.srt).map((c) => c.text).join(' ').slice(0, 3500);
    } catch {
      // keep empty if no STT runtime/key
    }
  }

  let script = '';
  const prompt = `Viết kịch bản lời dẫn review phim ngắn hấp dẫn, nhịp nhanh, kể chuyện tự nhiên như kênh review phim triệu view bằng ${language} (khoảng 100-180 từ, chia thành 5-8 câu rõ ràng, không đánh dấu markdown, không ghi chú đạo diễn).
Nhân vật chính: ${characterName || 'Tự đặt/nhận diện theo ngữ cảnh'}
Ngữ cảnh cốt truyện: ${storyContext || 'Phim ngắn kịch tính, cao trào bất ngờ'}
${includeQuotes ? 'Có lồng ghép 1-2 câu thoại đắt giá trích dẫn từ nhân vật.' : ''}
Nội dung/phụ đề gốc của phim: ${extractedSource || '(Chưa trích được phụ đề gốc, hãy viết lời dẫn mở đầu lôi cuốn theo bối cảnh trên)'}`;

  let aiScript = false;
  try {
    const aiRes = await generateText({ prompt });
    script = aiRes.text;
    aiScript = true;
  } catch {
    const hero = characterName || 'nhân vật chính';
    const ctx = storyContext || 'một biến cố không ai ngờ tới đã đảo lộn hoàn toàn cục diện';
    script = [
      `Mở đầu tập phim hôm nay, bầu không khí lập tức trở nên căng thẳng xoay quanh ${hero}.`,
      `Tưởng chừng mọi chuyện đã đi vào quỹ đạo yên bình, nhưng ${ctx}.`,
      `Không còn đường lui, ${hero} buộc phải đưa ra một quyết định táo bạo ngay trước mắt tất cả mọi người.`,
      `Từng ánh mắt hoài nghi bắt đầu đổ dồn về phía cậu, đẩy cao trào câu chuyện lên đỉnh điểm.`,
      `Liệu ${hero} có lật ngược được thế cờ trong giây phút sinh tử này hay không? Hãy cùng theo dõi diễn biến tiếp theo ngay sau đây nhé!`,
    ].join(' ');
  }

  // The offline fallback script is Vietnamese: translate it when another language was requested.
  const reviewLang = findLanguage(language);
  if (!aiScript && reviewLang.key !== 'vi') {
    try {
      const tr = await translateBatchLines([script], reviewLang.llmName, 'google-translate', 'Vietnamese');
      if (tr.lines[0]) script = tr.lines[0];
    } catch {
      // keep the Vietnamese fallback
    }
  }

  const picked = pickVoiceForLanguage({ targetLang: language, voice, provider, voiceProfileId });
  const useProvider = picked.provider;
  const tts = await generateVoiceover({
    text: script,
    provider: useProvider,
    voice: picked.voice,
    voiceProfileId,
  });

  // Measure real audio duration via ffprobe so SRT timestamps match the spoken audio!
  let audioDur = 15;
  try {
    const info = await probeMedia(tts.path);
    if (info.duration > 1) audioDur = info.duration;
  } catch {
    audioDur = Math.max(8, Math.round(script.split(/\s+/).length / 2.6));
  }

  const srt = buildTimedSrtFromScript(script, audioDur);
  const savedSrt = saveSrt({ filename: `review_${Date.now().toString().slice(-5)}.srt`, content: srt });

  return {
    script,
    extractedSource: extractedSource ? extractedSource.slice(0, 400) : '',
    audioPath: tts.path,
    audioDuration: audioDur,
    ttsProvider: tts.provider,
    srtPath: savedSrt.path,
    srtContent: srt,
  };
}

function tcToSeconds(tc) {
  const m = String(tc || '').match(/(\d+):(\d+):(\d+)(?:[.,](\d+))?/);
  if (!m) return 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4] || 0) / 1000;
}

function parseDetailedSrt(raw) {
  const blocks = String(raw || '').trim().split(/\r?\n\r?\n+/);
  const cues = [];
  for (const b of blocks) {
    const lines = b.split(/\r?\n/);
    const tIdx = lines.findIndex((l) => l.includes('-->'));
    if (tIdx < 0) continue;
    const [startTc, endTc] = lines[tIdx].split('-->').map((x) => x.trim());
    const text = lines.slice(tIdx + 1).join(' ').trim();
    if (!text) continue;
    cues.push({
      id: `cue_${cues.length + 1}`,
      index: cues.length + 1,
      startTc,
      endTc,
      startSec: tcToSeconds(startTc),
      endSec: tcToSeconds(endTc),
      text,
    });
  }
  return cues;
}

function secondsToSrtTc(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = Math.floor(s % 60);
  const ms = Math.round((s - Math.floor(s)) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

function probeAudioDuration(filePath) {
  const settings = loadSettings();
  const ffprobe = settings.ffmpegPath.replace(/ffmpeg(\.exe)?$/i, 'ffprobe$1');
  return new Promise((resolve) => {
    execFile(
      ffprobe,
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath],
      { timeout: 10000, windowsHide: true },
      (err, stdout) => {
        const d = parseFloat(String(stdout || '').trim());
        resolve(!err && Number.isFinite(d) && d > 0 ? d : 0);
      }
    );
  });
}

function mergeTimedAudioSegments(segments, outputPath) {
  const settings = loadSettings();
  const valid = segments
    .filter((s) => s.audioPath && fs.existsSync(s.audioPath))
    .sort((a, b) => Number(a.startSec || 0) - Number(b.startSec || 0));
  if (valid.length === 0) return Promise.reject(new Error('Không có đoạn audio nào để ghép.'));
  if (valid.length === 1) {
    const delayMs = Math.max(0, Math.round(Number(valid[0].startSec || 0) * 1000));
    return new Promise((resolve, reject) => {
      const af = delayMs >= 50 ? `adelay=${delayMs}|${delayMs},aresample=44100` : 'aresample=44100';
      execFile(
        settings.ffmpegPath,
        ['-y', '-i', valid[0].audioPath, '-af', af, '-ar', '44100', '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '128k', outputPath],
        { timeout: 120000, windowsHide: true },
        (err, _out, stderr) => (err ? reject(new Error(stderr?.trim() || err.message)) : resolve(outputPath))
      );
    });
  }

  // Merge in chunks of 24 if large so FFmpeg filtergraph stays fast & stable
  if (valid.length > 24) {
    return (async () => {
      const tempChunks = [];
      for (let i = 0; i < valid.length; i += 24) {
        const chunkOut = `${outputPath}.part${i}.mp3`;
        await mergeTimedAudioSegments(valid.slice(i, i + 24), chunkOut);
        tempChunks.push({ audioPath: chunkOut, startSec: 0, audioDurSec: 0 });
      }
      try {
        return await mergeTimedAudioSegments(tempChunks, outputPath);
      } finally {
        for (const tc of tempChunks) {
          try { fs.unlinkSync(tc.audioPath); } catch { /* ignore */ }
        }
      }
    })();
  }

  const args = ['-y'];
  const filterParts = [];
  const labels = [];
  for (let i = 0; i < valid.length; i++) {
    args.push('-i', valid[i].audioPath);
    const curStart = Number(valid[i].startSec || 0);
    const delayMs = Math.max(0, Math.round(curStart * 1000));
    // Auto-atempo anti-overlap: speed up slightly (max 1.45x) if spoken audio runs into the next cue!
    let tempoFilter = '';
    const dur = Number(valid[i].audioDurSec || 0);
    const nextStart = valid[i + 1] ? Number(valid[i + 1].startSec || 0) : 0;
    if (dur > 0.6 && nextStart > curStart + 0.4) {
      const slot = nextStart - curStart - 0.06;
      if (dur > slot && slot > 0.45) {
        const ratio = Math.min(1.45, Math.max(1.02, dur / slot));
        tempoFilter = `atempo=${ratio.toFixed(3)},`;
      }
    }
    filterParts.push(`[${i}:a]${tempoFilter}adelay=${delayMs}|${delayMs},aresample=44100[a${i}]`);
    labels.push(`[a${i}]`);
  }
  filterParts.push(`${labels.join('')}amix=inputs=${valid.length}:duration=longest:normalize=0[aout]`);
  args.push('-filter_complex', filterParts.join(';'), '-map', '[aout]', '-ar', '44100', '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '128k', outputPath);

  return new Promise((resolve, reject) => {
    execFile(settings.ffmpegPath, args, { timeout: 180000, windowsHide: true }, (err, _out, stderr) => {
      if (err) return reject(new Error(stderr?.trim() || err.message));
      resolve(outputPath);
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Dub timing fit + quality report
// ---------------------------------------------------------------------------------------------

// Characters per second a neural voice speaks at ~+10% rate. [GUESS: ~15 cps for es / pt]
const DUB_CHARS_PER_SEC = 15;

function dubSlotSec(cues, i) {
  const c = cues[i];
  const next = cues[i + 1];
  if (next && next.startSec > c.startSec + 0.4) return next.startSec - c.startSec - 0.06;
  return Infinity;
}

function extractJsonObject(text) {
  const s = String(text || '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try {
    return JSON.parse(s.slice(a, b + 1));
  } catch {
    return null;
  }
}

/** Rewrites (via LLM) only the translated lines too long for their slot. Timings never change. */
async function fitDubLinesToTiming(srt, targetLang) {
  const cues = parseDetailedSrt(srt);
  const over = [];
  cues.forEach((c, i) => {
    const slot = dubSlotSec(cues, i);
    if (!Number.isFinite(slot)) return;
    const budget = Math.max(8, Math.floor(slot * DUB_CHARS_PER_SEC));
    if (c.text.length > budget * 1.15) over.push({ i, budget });
  });
  if (!over.length) return { srt, shortened: 0, note: '' };
  // Local engines (Ollama / LM Studio) always report "configured"; only count them when actually selected.
  const activeAi = loadSettings().activeAiProvider;
  const hasLlm = listProviders().some((p) => p.configured && !p.free && (!p.local || activeAi === p.id));
  if (!hasLlm) {
    return {
      srt,
      shortened: 0,
      note: `${over.length} câu dịch dài hơn thời lượng (chưa cắm AI để rút gọn) — sẽ phải đọc nhanh hơn.`,
    };
  }
  const langName = findLanguage(targetLang).llmName;
  let shortened = 0;
  for (let k = 0; k < over.length; k += 40) {
    const chunk = over.slice(k, k + 40);
    const prompt = [
      `Rewrite each dubbing line in ${langName} so it is SHORTER, keeps the same meaning and sounds natural when spoken.`,
      'Each line must not exceed its max_chars. Do not merge or drop lines. No quotes, no notes.',
      'Return only JSON: {"lines":[{"id":<id>,"text":"..."}]}',
      JSON.stringify(chunk.map((o) => ({ id: o.i, max_chars: o.budget, text: cues[o.i].text }))),
    ].join('\n');
    try {
      const res = await generateText({ prompt, system: 'You are a professional dubbing script adapter. Reply with valid JSON only.' });
      const parsed = extractJsonObject(res.text);
      for (const item of (parsed && Array.isArray(parsed.lines) ? parsed.lines : [])) {
        const idx = Number(item.id);
        const t = String(item.text || '').replace(/\s+/g, ' ').trim();
        if (!chunk.some((o) => o.i === idx) || !t) continue;
        if (t.length < cues[idx].text.length) {
          cues[idx].text = t;
          shortened++;
        }
      }
    } catch {
      // keep the original translation for this chunk
    }
  }
  const rebuilt = cues.map((c, idx) => `${idx + 1}\n${c.startTc} --> ${c.endTc}\n${c.text}`).join('\n\n');
  const note = shortened < over.length ? `Đã rút gọn ${shortened}/${over.length} câu dịch quá dài.` : '';
  return { srt: rebuilt, shortened, note };
}

function fmtReportTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

/**
 * Per-video dub quality: silent lines, lines switched to the Google fallback voice, lines sped up a lot,
 * lines that still overlap the next one (mergeTimedAudioSegments caps speed-up at 1.45x), background status.
 */
function buildDubSyncReport(cues, { timed = true, shortenedLines = 0, backgroundRequested = false, backgroundOk = false } = {}) {
  const issues = [];
  let missing = 0;
  let google = 0;
  let fast = 0;
  let overlap = 0;
  if (timed) {
    cues.forEach((c, i) => {
      const at = fmtReportTime(c.startSec);
      if (!c.audioPath || !fs.existsSync(c.audioPath)) {
        missing++;
        issues.push({ line: i + 1, time: at, startSec: c.startSec, kind: 'missing', detail: 'Mất tiếng (không tạo được giọng)' });
        return;
      }
      if (c.ttsEngine === 'google') {
        google++;
        issues.push({ line: i + 1, time: at, startSec: c.startSec, kind: 'voice_switch', detail: 'Đổi sang giọng Google dự phòng' });
      }
      const slot = dubSlotSec(cues, i);
      const dur = Number(c.audioDurSec) || 0;
      if (!Number.isFinite(slot) || dur <= 0) return;
      const ratio = dur / Math.max(0.01, slot);
      if ((slot > 0.45 && ratio > 1.45) || (slot <= 0.45 && dur > slot + 0.15)) {
        overlap++;
        issues.push({ line: i + 1, time: at, startSec: c.startSec, kind: 'overlap', detail: `Chồng tiếng với câu sau (cần x${ratio.toFixed(2)}, tối đa x1.45)` });
      } else if (ratio > 1.25) {
        fast++;
        issues.push({ line: i + 1, time: at, startSec: c.startSec, kind: 'fast', detail: `Đọc nhanh x${ratio.toFixed(2)}` });
      }
    });
  }
  const backgroundSeparated = backgroundRequested ? backgroundOk : null;
  const needsReview = !timed || missing > 0 || overlap > 0 || google > 0 || backgroundSeparated === false;
  const parts = [];
  if (!timed) parts.push('Không khớp từng câu (đọc liền một mạch)');
  if (missing) parts.push(`${missing} câu mất tiếng`);
  if (overlap) parts.push(`${overlap} câu chồng tiếng`);
  if (google) parts.push(`${google} câu đổi giọng Google`);
  if (fast) parts.push(`${fast} câu đọc nhanh >x1.25`);
  if (backgroundSeparated === false) parts.push('tách nhạc nền thất bại (còn lẫn tiếng gốc 22%)');
  const summary = parts.length
    ? `${needsReview ? 'CẦN KIỂM TRA' : 'Tạm ổn'}: ${parts.join(', ')}.`
    : `Tiếng chuẩn: ${cues.length}/${cues.length} câu khớp giờ, không chồng, không mất tiếng.`;
  return {
    totalLines: cues.length,
    timed,
    missingLines: missing,
    overlapLines: overlap,
    googleFallbackLines: google,
    fastLines: fast,
    shortenedLines,
    backgroundSeparated,
    needsReview,
    summary,
    issues: issues.sort((a, b) => a.startSec - b.startSec).slice(0, 60),
  };
}

async function remixDubSegments({ cues = [], outputDir = '' }) {
  const valid = (Array.isArray(cues) ? cues : []).filter((c) => c && c.audioPath && fs.existsSync(c.audioPath));
  if (valid.length === 0) {
    throw new Error('Không có đoạn audio lồng tiếng nào trên timeline để đồng bộ lại.');
  }
  const targetDir = outputDir && outputDir.trim() ? outputDir.trim() : path.dirname(path.dirname(valid[0].audioPath)) || getExportsDir();
  ensureDir(targetDir);
  const stamp = Date.now().toString().slice(-5);
  const outPath = path.join(targetDir, `dub_sync_${stamp}.mp3`);

  // Ensure each segment has probed duration for accurate auto-atempo anti-overlap
  const enriched = [];
  for (const c of valid) {
    const dur = Number(c.audioDurSec || 0) || (await probeAudioDuration(c.audioPath));
    enriched.push({ ...c, audioDurSec: dur });
  }
  enriched.sort((a, b) => Number(a.startSec || 0) - Number(b.startSec || 0));
  let spedUpCount = 0;
  for (let i = 0; i < enriched.length - 1; i++) {
    const slot = Number(enriched[i + 1].startSec || 0) - Number(enriched[i].startSec || 0) - 0.06;
    if (enriched[i].audioDurSec > slot && slot > 0.45) spedUpCount++;
  }

  await mergeTimedAudioSegments(enriched, outPath);
  return { audioPath: outPath, cueCount: enriched.length, spedUpCount };
}

// 1-click Local GPU Voice Clone installer (PyTorch CUDA + VieNeu into .tools/py-ai)
let gpuInstallState = {
  status: 'idle',
  logs: [],
  startedAt: null,
  finishedAt: null,
  error: null,
};

function startGpuCloneInstall() {
  if (gpuInstallState.status === 'running') return gpuInstallState;
  const settings = loadSettings();
  const py = settings.pythonPath || 'python';
  const targetDir = path.join(__dirname, '..', '.tools', 'py-ai');
  ensureDir(targetDir);

  gpuInstallState = {
    status: 'running',
    logs: [`[GPU Installer] Python: ${py}`, `[GPU Installer] Target: ${targetDir}`, '[GPU Installer] Đang cài PyTorch CUDA (RTX GPU) + VieNeu TTS...'],
    startedAt: new Date().toISOString(),
    finishedAt: null,
    error: null,
  };

  const args = [
    '-m',
    'pip',
    'install',
    '--target',
    targetDir,
    '--upgrade',
    'torch',
    'torchaudio',
    '--index-url',
    'https://download.pytorch.org/whl/cu124',
  ];
  const child = spawn(py, args, { windowsHide: true });
  const pushLog = (chunk) => {
    const lines = chunk.toString('utf8').split(/\r?\n/).filter(Boolean);
    gpuInstallState.logs.push(...lines);
    if (gpuInstallState.logs.length > 80) gpuInstallState.logs = gpuInstallState.logs.slice(-80);
  };
  child.stdout.on('data', pushLog);
  child.stderr.on('data', pushLog);
  child.on('error', (err) => {
    gpuInstallState.status = 'error';
    gpuInstallState.error = err.message;
    gpuInstallState.finishedAt = new Date().toISOString();
  });
  child.on('close', (code) => {
    if (code !== 0) {
      gpuInstallState.status = 'error';
      gpuInstallState.error = `pip torch exited with code ${code}`;
      gpuInstallState.finishedAt = new Date().toISOString();
      return;
    }
    gpuInstallState.logs.push('[GPU Installer] PyTorch CUDA xong! Đang cài gói vieneu...');
    const c2 = spawn(py, ['-m', 'pip', 'install', '--target', targetDir, 'vieneu'], { windowsHide: true });
    c2.stdout.on('data', pushLog);
    c2.stderr.on('data', pushLog);
    c2.on('close', (code2) => {
      gpuInstallState.finishedAt = new Date().toISOString();
      if (code2 === 0) {
        gpuInstallState.status = 'done';
        gpuInstallState.logs.push('[GPU Installer] HOÀN TẤT! Voice Clone GPU Local đã sẵn sàng.');
      } else {
        gpuInstallState.status = 'done';
        gpuInstallState.logs.push(`[GPU Installer] PyTorch CUDA đã cài xong (gói vieneu trả mã ${code2}; có thể dùng Chatterbox/OpenVoice/VieNeu).`);
      }
    });
  });

  return gpuInstallState;
}

function getGpuCloneInstallStatus() {
  return gpuInstallState;
}

async function createAiDubbing({
  videoPath = '',
  sourceMode = 'audio',
  subtitlePath = '',
  sourceSrt = '',
  sourceLang = 'auto',
  targetLang = 'Tiếng Việt',
  voice = 'capcut-hoatngon',
  provider = 'capcut',
  voiceProfileId = '',
  addOriginalSub = false,
  addDubSub = true,
  autoCheSub = false,
  outputDir = '',
  keepBackground = false,
  multiSpeaker = false,
  speakerVoices = null,
}) {
  const targetDir = outputDir && outputDir.trim() ? outputDir.trim() : getExportsDir();
  ensureDir(targetDir);
  const stamp = Date.now().toString().slice(-5);
  const warnings = [];

  // Background separation runs in parallel with STT / translation / TTS (Demucs can take minutes).
  let separationPromise = null;
  if (keepBackground) {
    if (videoPath && fs.existsSync(videoPath)) {
      separationPromise = separateAudio({ filePath: videoPath, outputDir: targetDir }).catch((e) => ({ error: String(e.message || e) }));
    } else {
      warnings.push('Giữ nhạc nền cần tệp video/âm thanh gốc — bỏ qua bước tách nhạc nền.');
    }
  }

  // 1. Obtain original SRT from either subtitle layer or real STT on video/audio
  let originalSrt = String(sourceSrt || '').trim();
  if (!originalSrt && sourceMode === 'sub' && subtitlePath && fs.existsSync(subtitlePath)) {
    originalSrt = fs.readFileSync(subtitlePath, 'utf8').trim();
  }
  let sttProvider = 'subtitle-layer';
  if (!originalSrt && videoPath && fs.existsSync(videoPath)) {
    try {
      const stt = await transcribeMedia({ filePath: videoPath, model: 'small', language: sourceLang || 'auto', mode: 'auto' });
      originalSrt = stt.srt;
      sttProvider = stt.provider;
    } catch (e) {
      throw new Error(`Không trích xuất được lời thoại gốc từ video để lồng tiếng: ${e.message}`);
    }
  }
  if (!originalSrt) {
    throw new Error('Cần có tệp video/audio trên Layer hoặc tệp phụ đề gốc (.srt) để chạy Lồng tiếng AI.');
  }

  // 2. Translate dialogue line-by-line preserving timestamps
  const tr = await translateSrt({
    content: originalSrt,
    // Canonical name ("Spanish (Latin America)", "Brazilian Portuguese"…) for LLMs and Google codes.
    targetLang: findLanguage(targetLang || 'Vietnamese').llmName,
    mode: 'online',
    provider: 'auto',
    sourceLang: sourceLang || 'auto',
  });
  let dubbedSrt = tr.translated;

  // 2b. Spanish / Portuguese run ~20-30% longer than the source: ask the LLM (when one is configured)
  // to rewrite only the lines that would not fit their time slot, so they never need heavy speed-up.
  let shortenedLines = 0;
  try {
    const fit = await fitDubLinesToTiming(dubbedSrt, targetLang);
    dubbedSrt = fit.srt;
    shortenedLines = fit.shortened;
    if (fit.note) warnings.push(fit.note);
  } catch (e) {
    warnings.push(`Không rút gọn được câu dịch dài (${String(e.message || e).slice(0, 120)}) — giữ bản dịch gốc.`);
  }

  // 3. Save original & dubbed SRT files in outputDir
  let originalSrtPath = '';
  if (addOriginalSub) {
    originalSrtPath = path.join(targetDir, `dub_orig_${stamp}.srt`);
    fs.writeFileSync(originalSrtPath, originalSrt, 'utf8');
  }
  let dubSrtPath = '';
  if (addDubSub) {
    dubSrtPath = path.join(targetDir, `dub_${findLanguage(targetLang).key}_${stamp}.srt`);
    fs.writeFileSync(dubSrtPath, dubbedSrt, 'utf8');
  }

  // 4. Generate timestamp-synced per-cue audio segments (up to 200 segments, 10x parallel with retry!)
  const cues = parseDetailedSrt(dubbedSrt);
  // The voice must speak the target language (e.g. Spanish text is never read by a Vietnamese voice).
  const { voice: useVoice, provider: useProvider } = pickVoiceForLanguage({ targetLang, voice, provider, voiceProfileId });
  const usedProviders = new Set();
  let finalAudioPath = '';
  const segDir = path.join(targetDir, `segments_${stamp}`);

  // 4a. Optional speaker detection -> one voice per speaker
  let speakers;
  let speakerProvider = '';
  let speakerPlan = null;
  if (multiSpeaker) {
    if (!videoPath || !fs.existsSync(videoPath)) {
      warnings.push('Lồng tiếng nhiều giọng cần video/âm thanh gốc để nhận diện người nói — đang dùng một giọng.');
    } else if (cues.length === 0 || cues.length > MAX_TIMED_DUB_CUES) {
      warnings.push(`Lồng tiếng nhiều giọng chỉ hỗ trợ 1–${MAX_TIMED_DUB_CUES} câu thoại có mốc thời gian — đang dùng một giọng.`);
    } else {
      try {
        const det = await detectSpeakers({ mediaPath: videoPath, cues });
        speakerProvider = det.provider;
        warnings.push(...det.notes);
        det.labels.forEach((id, i) => { cues[i].speaker = id; });
        speakerPlan = assignSpeakerVoices(det.speakers, {
          targetLang,
          mainVoice: voiceProfileId ? '' : useVoice,
          mainProvider: useProvider,
          voiceProfileId,
          overrides: speakerVoices && typeof speakerVoices === 'object' ? speakerVoices : {},
          catalog: VOICE_CATALOG,
        });
        speakers = det.speakers.map((s) => ({
          id: s.id,
          voice: speakerPlan[s.id].voice,
          cueCount: s.cueCount,
          gender: s.gender,
          medianPitch: s.medianPitch,
          pitch: speakerPlan[s.id].pitch || undefined,
          rate: speakerPlan[s.id].rate || undefined,
        }));
        if (det.speakers.length === 1) warnings.push('Chỉ nhận diện được 1 người nói — toàn bộ dùng một giọng.');
      } catch (e) {
        warnings.push(`Không nhận diện được người nói (${String(e.message || e).slice(0, 200)}) — đang dùng một giọng.`);
        for (const c of cues) delete c.speaker;
        speakerPlan = null;
      }
    }
  }

  // Per-cue synthesis plan. `batch` is set when the cue can go through the fast edge_tts batch worker.
  const planFor = (c) => {
    const sp = speakerPlan && c.speaker ? speakerPlan[c.speaker] : null;
    const prov = sp ? sp.provider : useProvider;
    const v = sp ? sp.voice : useVoice;
    const profile = sp ? sp.voiceProfileId : voiceProfileId;
    let batch = null;
    if (!profile && (prov === 'capcut' || prov === 'edge')) {
      const capPreset = VOICE_CATALOG.capcut.find((x) => x.id === v);
      const baseVoice = capPreset ? capPreset.baseVoice : v && String(v).includes('Neural') ? v : 'vi-VN-HoaiMyNeural';
      batch = {
        voice: baseVoice,
        rate: (sp && sp.rate) || (capPreset ? capPreset.rate : '+0%'),
        pitch: (sp && sp.pitch) || (capPreset ? capPreset.pitch : '+0Hz'),
        label: capPreset ? `capcut-batch:${capPreset.id}` : '',
      };
    }
    return { provider: prov, voice: v, voiceProfileId: profile, rate: sp ? sp.rate : '', pitch: sp ? sp.pitch : '', batch };
  };

  if (cues.length > 0 && cues.length <= MAX_TIMED_DUB_CUES) {
    ensureDir(segDir);
    const plans = cues.map(planFor);

    // Fast path: 1 Python process per voice running 10 concurrent async edge_tts tasks (skip if Edge on cooldown!)
    const groups = new Map();
    plans.forEach((p, idx) => {
      if (!p.batch) return;
      const key = `${p.batch.voice}|${p.batch.rate}|${p.batch.pitch}`;
      if (!groups.has(key)) groups.set(key, { ...p.batch, idx: [] });
      groups.get(key).idx.push(idx);
    });
    if (groups.size > 0) {
      const caps = await probeLocalAiCapabilities();
      if (caps.edge_tts) {
        ensureDir(TEMP_DIR);
        // Long films: split each voice group into lots of EDGE_BATCH_SIZE so one worker call never
        // hits its timeout. A lot Microsoft rejects is retried after a pause instead of switching voice.
        const lots = [];
        for (const g of groups.values()) {
          for (let k = 0; k < g.idx.length; k += EDGE_BATCH_SIZE) lots.push({ ...g, idx: g.idx.slice(k, k + EDGE_BATCH_SIZE) });
        }
        let lotRetries = 0;
        for (let li = 0; li < lots.length; li++) {
          const g = lots[li];
          const pending = g.idx.filter((idx) => !cues[idx].audioPath);
          if (!pending.length) continue;
          const batchFile = path.join(TEMP_DIR, `edge_batch_${Date.now()}_${Math.random().toString(16).slice(2, 6)}.json`);
          const items = pending.map((idx) => ({
            index: idx,
            text: cues[idx].text,
            outPath: path.join(segDir, `AUDIO_${String(idx + 1).padStart(4, '0')}.mp3`),
          }));
          fs.writeFileSync(batchFile, JSON.stringify({ items, voice: g.voice, rate: g.rate, pitch: g.pitch, concurrency: 10 }), 'utf8');
          let okCount = 0;
          try {
            const bres = await runPythonWorker('edge_tts_batch', ['--input', batchFile], Math.max(60000, items.length * 1500));
            for (const r of bres.results || []) {
              const c = cues[r.index];
              if (r.ok && r.path && fs.existsSync(r.path) && c) {
                c.audioPath = r.path;
                c.audioName = path.basename(r.path);
                c.ttsEngine = 'edge';
                okCount++;
              }
            }
            if (okCount > 0) usedProviders.add(g.label || bres.provider);
          } catch {
            okCount = 0;
          } finally {
            try { fs.unlinkSync(batchFile); } catch { /* ignore */ }
          }
          // Whole lot rejected (rate limit / network blip): pause and retry the same lot.
          if (okCount === 0 && lotRetries < DUB_MAX_LOT_RETRIES) {
            lotRetries++;
            warnings.push(`Edge TTS tạm từ chối lô ${li + 1}/${lots.length} — chờ rồi thử lại (lần ${lotRetries}).`);
            await waitMs(DUB_LOT_RETRY_WAIT_MS);
            li--;
          }
        }
      }
    }

    // Fill any missed cue one by one: same voice with retries; Google only as a flagged last resort.
    const missingIdx = cues.map((c, idx) => (!c.audioPath ? idx : -1)).filter((i) => i >= 0);
    if (missingIdx.length > 0) {
      const CONCURRENCY = 6;
      let cursor = 0;
      const worker = async () => {
        while (cursor < missingIdx.length) {
          const i = missingIdx[cursor++];
          const c = cues[i];
          const p = plans[i];
          const segBase = path.join(segDir, `AUDIO_${String(i + 1).padStart(4, '0')}`);
          for (let attempt = 0; attempt < DUB_CUE_RETRY_DELAYS_MS.length && !c.audioPath; attempt++) {
            if (DUB_CUE_RETRY_DELAYS_MS[attempt]) await waitMs(DUB_CUE_RETRY_DELAYS_MS[attempt]);
            try {
              if (p.batch) {
                const r = await tryEdgeVoice(c.text, `${segBase}.mp3`, p.batch.voice, p.batch.rate, p.batch.pitch, { tripCooldown: false });
                if (r) {
                  c.audioPath = r.path;
                  c.audioName = path.basename(r.path);
                  c.ttsEngine = 'edge';
                  usedProviders.add(p.batch.label || r.provider);
                }
              } else {
                const res = await generateVoiceover({
                  text: c.text,
                  provider: p.provider,
                  voice: p.voice,
                  voiceProfileId: p.voiceProfileId,
                  rate: p.rate || 0,
                  pitch: p.pitch || 0,
                });
                const segFile = `${segBase}${path.extname(res.path) || '.mp3'}`;
                fs.copyFileSync(res.path, segFile);
                c.audioPath = segFile;
                c.audioName = path.basename(segFile);
                c.ttsEngine = /google/i.test(String(res.provider)) ? 'google' : String(res.provider || p.provider);
                usedProviders.add(res.provider);
              }
            } catch {
              // next attempt
            }
          }
          // Last resort for Edge voices: a different (Google) voice beats a silent line — flagged in the report.
          if (!c.audioPath && p.batch) {
            try {
              const g = await generateGoogleTts(c.text, `${segBase}.mp3`, googleLangForVoice(p.batch.voice));
              c.audioPath = g.path;
              c.audioName = path.basename(g.path);
              c.ttsEngine = 'google';
              usedProviders.add('google-tts (dự phòng)');
            } catch {
              c.audioPath = '';
            }
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, missingIdx.length) }, () => worker()));
    }

    // Probe segment durations with a 16-wide pool (a long film can have thousands of cues; spawning one
    // ffprobe per cue at once would exhaust Windows process handles).
    let probeCursor = 0;
    const probeWorker = async () => {
      while (probeCursor < cues.length) {
        const c = cues[probeCursor++];
        if (c.audioPath && fs.existsSync(c.audioPath)) {
          const dur = await probeAudioDuration(c.audioPath);
          c.audioDurSec = dur > 0 ? Number(dur.toFixed(2)) : Math.max(1.2, Math.min(8, c.endSec - c.startSec));
        } else {
          c.audioDurSec = Math.max(1, Math.min(6, c.endSec - c.startSec));
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(16, cues.length) }, () => probeWorker()));

    // Clamp overly long Whisper gaps so timeline blocks match real spoken duration!
    for (let i = 0; i < cues.length; i++) {
      const c = cues[i];
      const nextStart = cues[i + 1] ? cues[i + 1].startSec - 0.08 : c.startSec + (c.audioDurSec || 2) + 0.5;
      const naturalEnd = Math.min(nextStart, c.startSec + Math.max((c.audioDurSec || 2) + 0.25, 1.4));
      if (c.endSec - c.startSec > (c.audioDurSec || 2) + 3.0) {
        c.endSec = Number(Math.max(c.startSec + 0.8, naturalEnd).toFixed(2));
        c.endTc = secondsToSrtTc(c.endSec);
      }
    }
    const masterOut = path.join(targetDir, `dub_master_${stamp}.mp3`);
    try {
      finalAudioPath = await mergeTimedAudioSegments(cues, masterOut);
    } catch (e) {
      finalAudioPath = cues.find((c) => c.audioPath)?.audioPath || '';
      warnings.push(`Không ghép được các đoạn lồng tiếng thành một tệp (${String(e.message || e).slice(0, 160)}) — tạm dùng đoạn đầu tiên.`);
    }
    // Rewrite dubbedSrt with clean clamped timestamps so exported subtitles match audio!
    if (dubSrtPath) {
      const cleanSrt = cues.map((c, idx) => `${idx + 1}\n${c.startTc} --> ${c.endTc}\n${c.text}`).join('\n\n');
      fs.writeFileSync(dubSrtPath, cleanSrt, 'utf8');
    }
  } else {
    const fullDubText = cues.length ? cues.map((c) => c.text).join('. ') : dubbedSrt;
    const tts = await generateVoiceover({
      text: fullDubText,
      provider: useProvider,
      voice: useVoice,
      voiceProfileId,
    });
    usedProviders.add(tts.provider);
    finalAudioPath = tts.path;
    if (path.resolve(path.dirname(tts.path)) !== path.resolve(targetDir)) {
      const dest = path.join(targetDir, path.basename(tts.path));
      fs.copyFileSync(tts.path, dest);
      finalAudioPath = dest;
    }
  }

  // 5. Background stem: dub sits on the full-level instrumental instead of the original ducked to 25%.
  let backgroundPath = '';
  let separationProvider = '';
  let mixedAudioPath = '';
  if (separationPromise) {
    const sep = await separationPromise;
    if (sep.error) {
      warnings.push(`Tách nhạc nền thất bại: ${sep.error}`);
    } else {
      warnings.push(...(sep.notes || []));
      if (sep.backgroundPath) {
        backgroundPath = sep.backgroundPath;
        separationProvider = sep.provider;
        if (finalAudioPath && fs.existsSync(finalAudioPath)) {
          try {
            mixedAudioPath = await mixDubOverBackground(finalAudioPath, backgroundPath, path.join(targetDir, `dub_mix_${stamp}.mp3`));
          } catch (e) {
            warnings.push(`Không trộn được lồng tiếng với nhạc nền: ${String(e.message || e).slice(0, 200)}`);
          }
        }
      } else {
        separationProvider = sep.provider;
        if (sep.message) warnings.push(sep.message);
      }
    }
  }

  const ttsProvider = [...usedProviders].filter(Boolean).join(', ') || useProvider;
  const syncReport = buildDubSyncReport(cues, {
    timed: cues.length > 0 && cues.length <= MAX_TIMED_DUB_CUES,
    shortenedLines,
    backgroundRequested: Boolean(separationPromise),
    backgroundOk: Boolean(mixedAudioPath),
  });
  return {
    audioPath: finalAudioPath,
    ttsProvider,
    syncReport,
    sttProvider,
    translateProvider: tr.provider,
    originalSrtPath,
    dubSrtPath,
    dubbedSrt,
    cues,
    autoCheSub: Boolean(autoCheSub),
    cueCount: cues.length,
    backgroundPath: backgroundPath || undefined,
    separationProvider: separationProvider || undefined,
    // Dub master already mixed over the background stem at full level (play this with the original muted).
    mixedAudioPath: mixedAudioPath || undefined,
    speakers,
    speakerProvider: speakerProvider || undefined,
    warnings: warnings.length ? warnings : undefined,
  };
}

restoreVoiceQueues();

module.exports = {
  VOICE_CATALOG,
  controlVoiceJob,
  readVoiceProfiles,
  saveVoiceProfiles,
  probeLocalAiCapabilities,
  runPythonWorker,
  generateVoiceover,
  enqueueTtsBatch,
  listTtsQueue,
  transcribeMedia,
  enqueueSttJob,
  listSttQueue,
  saveSrt,
  translateSrt,
  createMovieReview,
  createAiDubbing,
  remixDubSegments,
  startGpuCloneInstall,
  getGpuCloneInstallStatus,
  parseSrtBlocks,
  buildDubSyncReport,
  fitDubLinesToTiming,
};
