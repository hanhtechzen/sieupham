// AI title / description / hashtags suggestions per platform + thumbnail frame picking and rendering.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { loadSettings, ensureDir } = require('./config');
const { probeMedia, getExportsDir } = require('./editor');
const { generateText } = require('./ai');
const {
  findTranscriptForFile,
  getOrCreateTranscript,
  findSceneTimesForFile,
  extractJson,
  parseSrt,
  isMissingBinaryError,
  FFMPEG_MISSING_MSG,
} = require('./shorts');

const PLATFORMS = {
  youtube: {
    label: 'YouTube',
    titleMax: 100,
    hashtagMax: 5,
    tagMax: 15,
    rules: [
      'Tiêu đề: tối đa 100 ký tự (lý tưởng 50-70), có từ khoá chính ở đầu, gây tò mò nhưng không giật tít sai sự thật.',
      'Mô tả: 120-250 từ; 2 dòng đầu là hook (hiển thị trước "Xem thêm"), sau đó tóm tắt nội dung, kêu gọi like/đăng ký, các hashtag ở cuối.',
      'Hashtag: 3-5 hashtag liên quan nhất. Tags: 10-15 từ khoá SEO (mỗi tag <= 30 ký tự).',
    ],
  },
  tiktok: {
    label: 'TikTok',
    titleMax: 150,
    hashtagMax: 8,
    tagMax: 12,
    rules: [
      'Tiêu đề = caption ngắn: tối đa 150 ký tự, hook mạnh ngay từ đầu, giọng tự nhiên, có thể dùng 1-2 emoji.',
      'Mô tả: 1-3 câu ngắn, có câu hỏi kích thích bình luận.',
      'Hashtag: 4-8 hashtag, trộn hashtag phổ biến và hashtag ngách. Tags: các từ khoá tìm kiếm (SEO TikTok).',
    ],
  },
  facebook: {
    label: 'Facebook',
    titleMax: 90,
    hashtagMax: 5,
    tagMax: 12,
    rules: [
      'Tiêu đề: tối đa 90 ký tự, rõ ràng và gợi cảm xúc.',
      'Mô tả: 2-4 đoạn ngắn, kể chuyện / nêu giá trị của video, kết thúc bằng câu hỏi để tăng tương tác.',
      'Hashtag: 2-5 hashtag. Tags: từ khoá liên quan.',
    ],
  },
};

const LANG_NAMES = { vi: 'tiếng Việt', en: 'English', zh: '中文 (giản thể)', ja: '日本語', ko: '한국어', th: 'ภาษาไทย', id: 'Bahasa Indonesia' };

// ---------------------------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------------------------

function removeDiacritics(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

/** "My_Video-Name [abc123XYZ].mp4" -> "My Video Name" */
function cleanVideoName(filePath) {
  return path
    .parse(String(filePath || ''))
    .name.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/\b[A-Za-z0-9_-]{11}\b(?=\s*$)/, ' ')
    .replace(/[_.\-–—"'“”‘’]+/g, ' ')
    .replace(/\b(1080p|720p|480p|2160p|4k|hd|fhd|uhd|x264|x265|h264|h265|studio|final|copy|\d{5,})\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const STOPWORDS = new Set(
  (
    // Vietnamese function words
    'và với của là có không được cho các những một này đó thì mà như khi để từ trong ra vào lên xuống rồi đã đang sẽ cũng rất nhiều ít hơn nhất ' +
    'bạn mình tôi chúng ta họ anh chị em ông bà nó ai gì sao nào đâu đây kia ấy nhé nha nhá ạ à ơi ừ vâng thế vậy nữa lại còn chỉ mới đều cả ' +
    'nhưng nếu vì nên tại bởi do theo về trên dưới sau trước giữa ngoài người cái con việc điều lúc ngày năm tháng hôm nay mai qua hay thôi luôn đi đến ' +
    'phải biết thấy làm muốn nói xem đó này kìa vẫn chưa bị nhau mọi tất ' +
    // English
    'the a an and or but if of to in on at for with by from as is are was were be been being it its this that these those i you he she we they me my your ' +
    'our their them his her not no yes do does did have has had will would can could should just so very too also then than there here what which who how ' +
    'when where why all any some more most about into over out up down off again only own same video official full episode part ep vs'
  ).split(/\s+/)
);

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/**
 * Keyword extraction for the no-AI fallback: frequency of unigrams (>= 3 chars) and bigrams of
 * consecutive non-stopwords; bigrams weigh 1.6x (Vietnamese words are mostly two syllables) and
 * anything from the file name / extra context weighs 3x because it is usually on-topic.
 */
function extractKeywords({ name = '', context = '', transcript = '' }, limit = 12) {
  const scores = new Map();
  const add = (text, weight) => {
    // Bigrams never cross punctuation (sentence / clause boundaries).
    for (const chunk of String(text || '').split(/[.,!?;:…\n()"“”|/]+/)) addChunk(tokenize(chunk), weight);
  };
  const addChunk = (toks, weight) => {
    for (let i = 0; i < toks.length; i++) {
      const w = toks[i];
      if (STOPWORDS.has(w) || /^\d+$/.test(w)) continue;
      if (w.length >= 3) scores.set(w, (scores.get(w) || 0) + weight);
      const n = toks[i + 1];
      if (n && !STOPWORDS.has(n) && !/^\d+$/.test(n)) {
        const bi = `${w} ${n}`;
        scores.set(bi, (scores.get(bi) || 0) + weight * 1.6);
      }
    }
  };
  add(name, 3);
  add(context, 3);
  add(transcript, 1);
  const ranked = Array.from(scores.entries())
    .filter(([k, v]) => v >= 2 || k.includes(' ') || scores.size < 20)
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length);
  const out = [];
  for (const [k] of ranked) {
    // Skip keywords sharing a word with one already chosen ("nấu phở" after "phở bò").
    const words = k.split(' ');
    if (out.some((o) => o.split(' ').some((w) => words.includes(w)))) continue;
    out.push(k);
    if (out.length >= limit) break;
  }
  return out;
}

function toHashtag(s) {
  const core = removeDiacritics(String(s || '').replace(/^#+/, ''))
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .toLowerCase();
  return core ? `#${core.slice(0, 40)}` : '';
}

const capitalize = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

function uniqueBy(list, keyFn) {
  const seen = new Set();
  const out = [];
  for (const v of list) {
    const k = keyFn(v);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(v);
  }
  return out;
}

function clipText(s, max) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trim()}…` : t;
}

/** Normalise an LLM (or heuristic) result into the response shape. */
function normalizeSuggestion(raw, platform) {
  const cfg = PLATFORMS[platform] || PLATFORMS.youtube;
  const asList = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,\n]+/) : []);
  const titles = uniqueBy(
    asList(raw?.titles || raw?.title_options || raw?.title).map((t) => clipText(String(t).replace(/^\s*\d+[.)]\s*/, '').replace(/^["']|["']$/g, ''), cfg.titleMax)),
    (t) => t.toLowerCase()
  ).slice(0, 5);
  const hashtagSrc = asList(raw?.hashtags).flatMap((h) => String(h).split(/\s+(?=#)/));
  const hashtags = uniqueBy(hashtagSrc.map(toHashtag), (h) => h).slice(0, Math.max(cfg.hashtagMax, 3) + 3);
  const tags = uniqueBy(asList(raw?.tags || raw?.keywords).map((t) => clipText(String(t).trim().replace(/^#+/, ''), 30)), (t) => t.toLowerCase()).slice(0, cfg.tagMax + 5);
  const description = String(raw?.description || '').trim();
  return { titles, description, hashtags, tags };
}

function transcriptExcerpt(srt, maxChars = 6000) {
  const text = parseSrt(srt)
    .map((c) => c.text.replace(/\s*\n\s*/g, ' '))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= maxChars) return text;
  const head = Math.round(maxChars * 0.75);
  return `${text.slice(0, head)} … ${text.slice(text.length - (maxChars - head))}`;
}

function heuristicSuggestion({ name, context, transcript, platform, language }) {
  const en = language === 'en';
  const kw = extractKeywords({ name, context, transcript });
  const k1 = kw[0] || (en ? 'this video' : 'video này');
  const k2 = kw[1] || kw[0] || (en ? 'the best moments' : 'khoảnh khắc hay');
  const titleBase = name && name.length >= 6 ? capitalize(name) : capitalize(k1);
  const titles = en
    ? [titleBase, `${capitalize(k1)}: what nobody tells you`, `The truth about ${k1} will surprise you`, `${capitalize(k1)} & ${k2} — watch till the end!`, `Best ${k1} moments you can't miss`]
    : [titleBase, `${capitalize(k1)}: điều ít ai biết`, `Sự thật về ${k1} khiến ai cũng bất ngờ`, `${capitalize(k1)} và ${k2} — xem đến cuối!`, `Những khoảnh khắc ${k1} đáng xem nhất`];
  const sentences = String(transcript || '').match(/[^.!?…。！？]+[.!?…。！？]+/g) || [];
  const lead = clipText(sentences.slice(0, 3).join(' ') || context || '', 320);
  const tail = en
    ? `\n\nKeywords: ${kw.slice(0, 6).join(', ')}.\nLike, share and follow for more!`
    : `\n\nNội dung chính: ${kw.slice(0, 6).join(', ')}.\nĐừng quên thích, chia sẻ và theo dõi để xem thêm video mới!`;
  const platformTags = { youtube: ['#shorts'], tiktok: ['#fyp', en ? '#viral' : '#xuhuong'], facebook: ['#reels'] }[platform] || [];
  const hashtags = [...kw.slice(0, 6).map(toHashtag), ...platformTags];
  return normalizeSuggestion({ titles, description: `${lead || titleBase}${tail}`, hashtags, tags: kw }, platform);
}

async function suggestMetadata(payload = {}) {
  const filePath = String(payload.filePath || '').trim();
  const platform = PLATFORMS[payload.platform] ? payload.platform : 'youtube';
  const language = String(payload.language || 'vi').slice(0, 12);
  const extraContext = clipText(payload.extraContext || '', 1500);
  if (!filePath && !extraContext) throw new Error('Chọn video hoặc nhập mô tả nội dung để gợi ý.');
  if (filePath && !fs.existsSync(filePath)) throw new Error('File video không tồn tại.');

  const name = filePath ? cleanVideoName(filePath) : '';
  let transcript = '';
  let transcriptSource = '';
  const notes = [];
  if (filePath) {
    let t = findTranscriptForFile(filePath);
    if (!t && payload.transcribe) {
      try {
        const r = await getOrCreateTranscript(filePath, { model: payload.sttModel || 'small', language: payload.sttLanguage || 'auto' });
        t = { srt: r.srt, srtPath: r.srtPath, source: 'whisper' };
      } catch (e) {
        notes.push(`Không nhận dạng được lời thoại: ${e.message}`);
      }
    }
    if (t) {
      transcript = transcriptExcerpt(t.srt);
      transcriptSource = t.source;
    }
  }
  let durationSec = 0;
  if (filePath) {
    try {
      durationSec = Math.round((await probeMedia(filePath)).duration || 0);
    } catch {
      /* optional */
    }
  }

  const cfg = PLATFORMS[platform];
  const langName = LANG_NAMES[language] || language;
  const system = `Bạn là chuyên gia tối ưu nội dung mạng xã hội (${cfg.label}). Chỉ trả lời bằng JSON hợp lệ.`;
  const prompt = [
    `Viết metadata đăng video lên ${cfg.label}, bằng ${langName}.`,
    ...cfg.rules.map((r) => `- ${r}`),
    '- Không bịa thông tin không có trong dữ liệu. Không dùng ký tự < >.',
    '',
    `Tên file: ${name || '(không có)'}`,
    durationSec ? `Thời lượng: ${durationSec} giây` : '',
    extraContext ? `Thông tin thêm từ người dùng: ${extraContext}` : '',
    transcript ? `Lời thoại (trích):\n${transcript}` : 'Không có lời thoại — dựa vào tên file và thông tin thêm.',
    '',
    'Trả về đúng JSON: {"titles":["5 phương án tiêu đề khác nhau"],"description":"...","hashtags":["#..."],"tags":["..."]}',
  ]
    .filter((l) => l !== '')
    .join('\n');

  let aiError = '';
  try {
    const res = await generateText({ prompt, system, provider: payload.provider || 'auto' });
    const parsed = extractJson(res.text);
    const norm = parsed && !Array.isArray(parsed) ? normalizeSuggestion(parsed, platform) : null;
    if (norm && norm.titles.length && norm.description) {
      return { ...norm, platform, aiUsed: true, provider: res.provider, model: res.model, transcriptUsed: Boolean(transcript), transcriptSource, notes };
    }
    aiError = 'AI trả về dữ liệu không đúng định dạng JSON.';
  } catch (e) {
    aiError = e.message;
  }
  const fallback = heuristicSuggestion({ name, context: extraContext, transcript, platform, language });
  notes.push(`Gợi ý tự động (KHÔNG dùng AI) từ tên file${transcript ? ', lời thoại' : ''}${extraContext ? ', mô tả thêm' : ''} — nên chỉnh lại trước khi đăng.`);
  return { ...fallback, platform, aiUsed: false, aiError, provider: null, model: null, transcriptUsed: Boolean(transcript), transcriptSource, notes };
}

// ---------------------------------------------------------------------------------------------
// FFmpeg helpers
// ---------------------------------------------------------------------------------------------

/**
 * Escape a value for a filter option inside a filtergraph (ffmpeg-filters "Notes on filtergraph
 * escaping"): first the option level (\ ' :), then the graph level (\ ' [ ] , ;).
 */
function escapeFilterValue(value) {
  const level1 = String(value).replace(/[\\':]/g, (c) => `\\${c}`);
  return level1.replace(/[\\'[\],;]/g, (c) => `\\${c}`);
}

const FONT_CHOICES = {
  'segoe-black': ['seguibl.ttf', 'segoeuib.ttf', 'arialbd.ttf'],
  'segoe-bold': ['segoeuib.ttf', 'arialbd.ttf'],
  'arial-bold': ['arialbd.ttf', 'segoeuib.ttf'],
  'tahoma-bold': ['tahomabd.ttf', 'arialbd.ttf'],
  impact: ['impact.ttf', 'arialbd.ttf'],
};

/** Absolute path of a bold font for drawtext (Windows Fonts first, common Linux/mac fallbacks). */
function findFontFile(font = 'segoe-black') {
  const winDir = path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts');
  const names = FONT_CHOICES[font] || FONT_CHOICES['segoe-black'];
  const candidates = [
    ...names.map((n) => path.join(winDir, n)),
    path.join(winDir, 'segoeuib.ttf'),
    path.join(winDir, 'arialbd.ttf'),
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    '/Library/Fonts/Arial Bold.ttf',
  ];
  return candidates.find((c) => fs.existsSync(c)) || '';
}

function runFfmpeg(args, timeoutMs = 60000) {
  const settings = loadSettings();
  return new Promise((resolve, reject) => {
    execFile(settings.ffmpegPath || 'ffmpeg', args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, _out, stderr) => {
      if (err) {
        if (isMissingBinaryError(err)) return reject(new Error(FFMPEG_MISSING_MSG));
        const tail = String(stderr || '').trim().split(/\r?\n/).slice(-3).join(' | ');
        return reject(new Error(`FFmpeg lỗi: ${tail || err.message}`));
      }
      resolve();
    });
  });
}

async function probeOrFriendly(filePath) {
  try {
    return await probeMedia(filePath);
  } catch (e) {
    if (isMissingBinaryError(e)) throw new Error(FFMPEG_MISSING_MSG);
    throw new Error(`Không đọc được video: ${e.message}`);
  }
}

function safeBase(filePath) {
  return path.parse(filePath).name.replace(/[^\p{L}\p{N}_\- ]/gu, '').trim().replace(/\s+/g, '_').slice(0, 50) || 'video';
}

/**
 * Pick `count` frame times spread over the video: the usable range (minus a 3 % margin) is split
 * into equal slots and each slot prefers its scene cut closest to the slot centre (+0.5 s so the
 * frame is past the transition), otherwise the slot centre itself.
 */
function pickFrameTimes(duration, sceneTimes, count) {
  const n = Math.max(1, count);
  const margin = Math.min(3, duration * 0.03);
  const usable = Math.max(0.1, duration - 2 * margin);
  const slot = usable / n;
  const scenes = Array.isArray(sceneTimes) ? sceneTimes.filter((t) => t > margin && t < duration - margin - 0.6) : [];
  const out = [];
  for (let i = 0; i < n; i++) {
    const lo = margin + i * slot;
    const hi = lo + slot;
    const centre = (lo + hi) / 2;
    let best = null;
    for (const t of scenes) {
      if (t < lo || t >= hi) continue;
      if (best === null || Math.abs(t - centre) < Math.abs(best - centre)) best = t;
    }
    out.push({ time: Math.round((best !== null ? best + 0.5 : centre) * 100) / 100, fromScene: best !== null });
  }
  return out;
}

function fmtClock(sec) {
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

async function extractThumbnailCandidates(payload = {}) {
  const filePath = String(payload.filePath || '').trim();
  if (!filePath || !fs.existsSync(filePath)) throw new Error('Chưa chọn video hoặc file không tồn tại.');
  const count = Math.min(16, Math.max(2, Number(payload.count) || 8));
  const info = await probeOrFriendly(filePath);
  if (!info.width || !info.height) throw new Error('File này không có hình ảnh để lấy khung thumbnail.');
  const duration = Number(info.duration) || 0;
  if (!duration) throw new Error('Không xác định được thời lượng video.');

  const sceneTimes = findSceneTimesForFile(filePath);
  const picks = pickFrameTimes(duration, sceneTimes, count);
  const outDir = path.join(getExportsDir(), 'thumbnails', `${safeBase(filePath)}_frames_${Date.now().toString(36)}`);
  ensureDir(outDir);

  const frames = [];
  const errors = [];
  for (let i = 0; i < picks.length; i++) {
    const p = picks[i];
    const out = path.join(outDir, `frame_${String(i + 1).padStart(2, '0')}.jpg`);
    // `thumbnail` picks the most representative of the next ~40 frames (avoids blurry/transition frames).
    const args = ['-y', '-hide_banner', '-loglevel', 'error', '-ss', p.time.toFixed(2), '-i', filePath, '-an', '-sn', '-vf', "thumbnail=40,scale='min(1920,iw)':-2", '-frames:v', '1', '-q:v', '2', out];
    try {
      await runFfmpeg(args, 45000);
      if (fs.existsSync(out)) frames.push({ path: out, time: p.time, label: fmtClock(p.time), fromScene: p.fromScene });
    } catch (e) {
      if (e.message === FFMPEG_MISSING_MSG) throw e;
      errors.push(`${fmtClock(p.time)}: ${e.message}`);
    }
  }
  if (!frames.length) throw new Error(`Không trích được khung hình nào. ${errors[0] || ''}`.trim());
  return { dir: outDir, frames, usedSceneTimes: Boolean(sceneTimes && sceneTimes.length), errors };
}

/** Greedy word wrap; returns null when the text needs more than maxLines lines. */
function wrapLines(text, maxChars, maxLines) {
  const words = String(text || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const lines = [];
  let cur = '';
  for (const w of words) {
    if (!cur) cur = w;
    else if (`${cur} ${w}`.length <= maxChars) cur = `${cur} ${w}`;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines.length <= maxLines ? lines : null;
}

/** Fit text into maxLines by shrinking the font (down to 60 %), then truncating with an ellipsis. */
function layoutText(text, { width, fontSize, maxLines }) {
  let fs0 = fontSize;
  for (let attempt = 0; attempt < 5; attempt++) {
    const maxChars = Math.max(6, Math.floor((width * 0.9) / (fs0 * 0.56)));
    const lines = wrapLines(text, maxChars, maxLines);
    if (lines) return { lines, fontSize: Math.round(fs0) };
    fs0 *= 0.88;
  }
  const maxChars = Math.max(6, Math.floor((width * 0.9) / (fs0 * 0.56)));
  const all = wrapLines(text, maxChars, 99) || [String(text)];
  const lines = all.slice(0, maxLines);
  lines[maxLines - 1] = `${lines[maxLines - 1].replace(/[.,;:!?…]*$/, '')}…`;
  return { lines, fontSize: Math.round(fs0) };
}

const hexColor = (v, def) => {
  const m = String(v || '').trim().match(/^#?([0-9a-f]{6})$/i);
  return `0x${(m ? m[1] : def).toUpperCase()}`;
};

/** Build the -filter_complex graph for a thumbnail (pure; unit-tested). */
function buildThumbnailFilter(opts) {
  const { width: W, height: H } = opts;
  const style = ['gradient', 'box', 'outline'].includes(opts.style) ? opts.style : 'gradient';
  const position = ['top', 'center', 'bottom'].includes(opts.position) ? opts.position : 'bottom';
  const scale = Math.min(1.6, Math.max(0.6, Number(opts.fontScale) || 1));
  const fill = hexColor(opts.textColor, 'FFFFFF');
  const stroke = hexColor(opts.strokeColor, '000000');
  const accent = hexColor(opts.subtitleColor || opts.accentColor, 'FFD60A');
  const fontFile = opts.fontFile || '';
  const portrait = H > W;

  const parts = [];
  if (opts.fit === 'blur') {
    parts.push(`[0:v]split=2[bg][fg]`);
    parts.push(`[bg]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=20:3[bgb]`);
    parts.push(`[fg]scale=${W}:${H}:force_original_aspect_ratio=decrease[fgs]`);
    parts.push(`[bgb][fgs]overlay=(W-w)/2:(H-h)/2,setsar=1[base]`);
  } else {
    parts.push(`[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1[base]`);
  }

  const title = String(opts.title || '').trim();
  const subtitle = String(opts.subtitle || '').trim();
  const chain = [];
  if (title || subtitle) {
    const t = title ? layoutText(title, { width: W, fontSize: H * (portrait ? 0.062 : 0.105) * scale, maxLines: 3 }) : { lines: [], fontSize: 0 };
    const s = subtitle ? layoutText(subtitle, { width: W, fontSize: (t.fontSize || H * 0.08) * 0.5, maxLines: 2 }) : { lines: [], fontSize: 0 };
    const tLh = Math.round(t.fontSize * 1.18);
    const sLh = Math.round(s.fontSize * 1.2);
    const gap = t.lines.length && s.lines.length ? Math.round(t.fontSize * 0.35) : 0;
    const blockH = t.lines.length * tLh + gap + s.lines.length * sLh;
    const y0 = Math.round(position === 'top' ? H * 0.07 : position === 'center' ? (H - blockH) / 2 : H - blockH - H * 0.08);

    if (style === 'gradient') {
      // Dark gradient behind the text, built from stacked translucent strips (works on any ffmpeg build).
      const strips = 16;
      let from;
      let to;
      if (position === 'bottom') {
        from = Math.max(0, y0 - H * 0.18);
        to = H;
      } else if (position === 'top') {
        from = 0;
        to = Math.min(H, y0 + blockH + H * 0.18);
      } else {
        from = Math.max(0, y0 - H * 0.12);
        to = Math.min(H, y0 + blockH + H * 0.12);
      }
      const stripH = Math.ceil((to - from) / strips);
      for (let k = 0; k < strips; k++) {
        const f = (k + 0.5) / strips;
        const a = position === 'bottom' ? 0.82 * f : position === 'top' ? 0.82 * (1 - f) : 0.7 * Math.sin(Math.PI * f);
        chain.push(`drawbox=x=0:y=${Math.round(from + k * stripH)}:w=iw:h=${stripH}:color=black@${a.toFixed(3)}:t=fill`);
      }
    }
    const fontOpt = fontFile ? `fontfile=${escapeFilterValue(fontFile.replace(/\\/g, '/'))}:` : '';
    const drawLine = (text, size, color, y, isTitle) => {
      const border = Math.max(2, Math.round(size * (style === 'outline' ? 0.09 : 0.06)));
      let o = `drawtext=${fontOpt}expansion=none:text=${escapeFilterValue(text)}:fontsize=${size}:fontcolor=${color}:x=(w-text_w)/2:y=${y}:borderw=${border}:bordercolor=${stroke}`;
      if (style === 'box') o += `:box=1:boxcolor=black@0.6:boxborderw=${Math.round(size * 0.22)}`;
      if (isTitle) o += `:shadowx=${Math.round(size * 0.04)}:shadowy=${Math.round(size * 0.05)}:shadowcolor=black@0.55`;
      return o;
    };
    let y = y0;
    for (const line of t.lines) {
      chain.push(drawLine(line, t.fontSize, fill, y, true));
      y += tLh;
    }
    y += gap;
    for (const line of s.lines) {
      chain.push(drawLine(line, s.fontSize, accent, y, false));
      y += sLh;
    }
  }
  parts.push(chain.length ? `[base]${chain.join(',')}[out]` : '[base]null[out]');
  return parts.join(';');
}

const THUMB_SIZES = { '1280x720': [1280, 720], '1920x1080': [1920, 1080], '1080x1920': [1080, 1920], '1080x1080': [1080, 1080] };

async function renderThumbnail(payload = {}) {
  const framePath = String(payload.framePath || '').trim();
  if (!framePath || !fs.existsSync(framePath)) throw new Error('Chưa chọn khung hình hoặc file ảnh không tồn tại.');
  if (!/\.(jpe?g|png|webp|bmp)$/i.test(framePath)) throw new Error('Khung hình phải là ảnh (jpg, png, webp).');
  const [width, height] = THUMB_SIZES[payload.size] || THUMB_SIZES['1280x720'];
  const fontFile = findFontFile(payload.font);
  const graph = buildThumbnailFilter({ ...payload, width, height, fontFile });
  const outDir = path.join(getExportsDir(), 'thumbnails');
  ensureDir(outDir);
  // Frames from extractThumbnailCandidates live in "<video>_frames_<stamp>/frame_NN.jpg": name after the video.
  const parent = path.basename(path.dirname(framePath));
  const stem = /_frames_[a-z0-9]+$/.test(parent) ? parent.replace(/_frames_[a-z0-9]+$/, '') : safeBase(framePath);
  const name = `${stem}_thumb_${width}x${height}_${Date.now().toString(36)}.png`;
  const outPath = path.join(outDir, name);
  await runFfmpeg(['-y', '-hide_banner', '-loglevel', 'error', '-i', framePath, '-filter_complex', graph, '-map', '[out]', '-frames:v', '1', '-update', '1', outPath], 60000);
  if (!fs.existsSync(outPath)) throw new Error('FFmpeg không tạo được file thumbnail.');
  return { path: outPath, name, width, height, size: fs.statSync(outPath).size, font: fontFile ? path.basename(fontFile) : '(mặc định FFmpeg)' };
}

module.exports = {
  PLATFORMS,
  suggestMetadata,
  extractThumbnailCandidates,
  renderThumbnail,
  // pure helpers (unit tests)
  cleanVideoName,
  extractKeywords,
  toHashtag,
  normalizeSuggestion,
  heuristicSuggestion,
  escapeFilterValue,
  pickFrameTimes,
  layoutText,
  buildThumbnailFilter,
  findFontFile,
};
