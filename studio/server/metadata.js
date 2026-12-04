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

const LANG_NAMES = {
  vi: 'tiếng Việt',
  en: 'English',
  es: 'Español (neutro / Latinoamérica)',
  pt: 'Português (Brasil)',
  zh: '中文 (giản thể)',
  ja: '日本語',
  ko: '한국어',
  th: 'ภาษาไทย',
  id: 'Bahasa Indonesia',
  fr: 'Français',
  de: 'Deutsch',
};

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
    'tap tập chap chapter phan phần raw vietsub engsub thuyet minh mp4 mkv mov reup studio clip short shorts hd fullhd 1080p 720p ' +
    // English
    'the a an and or but if of to in on at for with by from as is are was were be been being it its this that these those i you he she we they me my your ' +
    'our their them his her not no yes do does did have has had will would can could should just so very too also then than there here what which who how ' +
    'when where why all any some more most about into over out up down off again only own same video official full episode part ep vs ' +
    // Spanish & Portuguese
    'el la los las un una unos unas de del al en por para con sin sobre entre como que quien cual cuando donde este esta estos estas ese esa mi tu su sus ' +
    'es son fue era ser estar hay mas muy pero ya todo todos toda una uno nos les le lo se no si ' +
    'o a os as um uma do da dos das no na nos nas com sem mas como quem onde esse essa meu seu foi mais muito todos'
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

function toSeoSlug(s) {
  const slug = removeDiacritics(String(s || ''))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 68)
    .replace(/-+$/g, '');
  return slug || 'video-studio';
}

function fmtChapterTc(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function buildDefaultChapters({ srt = '', durationSec = 0, language = 'vi', kw = [] }) {
  const total = Math.max(45, Number(durationSec) || 180);
  const cues = srt ? parseSrt(srt) : [];
  const labelsByLang = {
    es: ['Inicio y gancho principal', 'El conflicto estalla', 'El despertar del poder', 'Giro inesperado', 'Clímax y desenlace'],
    pt: ['Início e gancho principal', 'O conflito começa', 'O despertar do poder', 'Reviravolta inesperada', 'Clímax e conclusão'],
    en: ['Opening Hook', 'Rising Conflict', 'Hidden Power Awakens', 'Unexpected Twist', 'Climax & Ending'],
    vi: ['Mở đầu & Hook cao trào', 'Biến cố ập đến', 'Thức tỉnh thực lực', 'Cú ngoặt bất ngờ', 'Cao trào & Kết cục'],
  };
  const labels = labelsByLang[language] || labelsByLang.vi;
  const count = total < 90 ? 3 : total < 300 ? 4 : 5;
  const chapters = [];
  for (let i = 0; i < count; i++) {
    const targetSec = i === 0 ? 0 : Math.max(i * 12, Math.round((total * i) / count));
    let label = labels[i] || `${labels[labels.length - 1]} ${i + 1}`;
    if (cues.length >= count) {
      const near = cues.find((c) => c.start >= targetSec - 4) || cues[Math.min(cues.length - 1, Math.floor((cues.length * i) / count))];
      if (near && near.text && i > 0) {
        const snippet = clipText(near.text.replace(/\s+/g, ' '), 44);
        if (snippet.length >= 6) label = snippet;
      }
    } else if (kw[i] && i > 0) {
      label = `${labels[i]} (${kw[i]})`;
    }
    chapters.push({ time: i === 0 ? '00:00' : fmtChapterTc(targetSec), title: label });
  }
  return chapters;
}

function buildPublishGuide(language = 'vi') {
  const guides = {
    es: {
      audioLanguage: 'es',
      metadataLanguage: 'es',
      recommendedPrivacy: 'unlisted / schedule (+2h)',
      goldenHoursVn: '05:00 – 09:30 sáng & 20:00 – 22:30 tối (giờ VN • trúng tối Mỹ Latin/US Hispanic & trưa Tây Ban Nha)',
      checklist: [
        'Đổi tên file .mp4 & .jpg sang SEO Filename không dấu trước khi tải lên.',
        'Đặt Ngôn ngữ video & âm thanh = Español (Latinoamérica / es) để thuật toán phân phối đúng tệp.',
        'Tải lên ở chế độ Không công khai / Lên lịch trước tối thiểu 2 giờ để YouTube xử lý xong codec VP9/HD và quét bản quyền.',
        'Gắn Màn hình kết thúc (End Screen) ở 15–20 giây cuối trỏ thẳng sang Tập tiếp theo hoặc Playlist.',
        'Ngay khi công khai: thả Bình luận ghim (Bước 9) + đăng 1 bài Poll ở Tab Cộng đồng (Bước 10).',
      ],
    },
    pt: {
      audioLanguage: 'pt-BR',
      metadataLanguage: 'pt-BR',
      recommendedPrivacy: 'unlisted / schedule (+2h)',
      goldenHoursVn: '04:00 – 08:30 sáng & 21:30 – 23:30 tối (giờ VN • trúng giờ vàng tối 18h–22h tại Brazil)',
      checklist: [
        'Đổi tên file .mp4 & .jpg sang SEO Filename không dấu trước khi tải lên.',
        'Đặt Ngôn ngữ video & âm thanh = Português (Brasil / pt-BR).',
        'Tải lên ở chế độ Không công khai / Lên lịch trước tối thiểu 2 giờ để xử lý HD/VP9.',
        'Gắn End Screen 15 giây cuối kéo khán giả xem nối tiếp Tập sau (tăng Session Time).',
        'Ghim ngay 1 bình luận câu hỏi tranh luận + đăng Poll Tab Cộng đồng.',
      ],
    },
    en: {
      audioLanguage: 'en',
      metadataLanguage: 'en',
      recommendedPrivacy: 'unlisted / schedule (+2h)',
      goldenHoursVn: '05:00 – 09:00 sáng & 19:00 – 22:00 tối (giờ VN • trúng tối EST/PST Mỹ & tối UK)',
      checklist: [
        'Đổi tên file .mp4 & .jpg sang SEO Filename trước khi tải lên.',
        'Đặt Ngôn ngữ video & âm thanh = English (United States / en).',
        'Lên lịch (Schedule) trước 2 giờ để hoàn tất xử lý VP9 & kiểm tra Content ID.',
        'Gắn End Screen 15 giây cuối + thẻ Playlist tăng thời lượng phiên xem.',
        'Ghim bình luận đặt câu hỏi mở + đăng Poll Tab Cộng đồng.',
      ],
    },
    vi: {
      audioLanguage: 'vi',
      metadataLanguage: 'vi',
      recommendedPrivacy: 'unlisted / schedule (+1-2h)',
      goldenHoursVn: '11:30 – 13:00 trưa & 19:30 – 21:30 tối (giờ VN)',
      checklist: [
        'Đổi tên file .mp4 & .jpg sang SEO Filename không dấu trước khi tải lên.',
        'Đặt Ngôn ngữ video & âm thanh = Tiếng Việt (vi).',
        'Tải lên ở chế độ Không công khai / Lên lịch trước 1–2 giờ để lên chuẩn nét HD/VP9.',
        'Chèn Màn hình kết thúc (End Screen) 15 giây cuối trỏ vào video liên quan.',
        'Thả bình luận ghim Seeding + bài bình chọn Tab Cộng đồng.',
      ],
    },
  };
  return guides[language] || guides.vi;
}

function localizedExtras(language, k1, k2) {
  if (language === 'es') {
    return {
      endScreenScript: `Pero lo que ${k1} acaba de descubrir es solo el comienzo de una guerra mucho mayor. Haz clic en el video que aparece en pantalla ahora mismo para ver la Parte 2 y descubrir su verdadera venganza.`,
      pinnedComments: [
        `¿Qué habrías hecho tú en el lugar de ${k1}? ¿Perdonarías o irías por la venganza total? ¡Te leo en los comentarios! 👇`,
        `¿Soy el único que piensa que el giro final con ${k2} cambió toda la historia? ¿Quién creen que ganará en el próximo episodio?`,
        `Del 1 al 10, ¿qué calificación le das a este despertar de poder? ¡Comenta "PARTE 2" si quieres la continuación hoy mismo! 🔥`,
      ],
      communityPost: {
        text: `¡Nuevo episodio en el canal sobre ${k1}! 🔥 La batalla contra ${k2} llegó al límite. Antes de ver el próximo capítulo, vota aquí abajo:`,
        pollQuestion: `¿Cuál debería ser el siguiente movimiento de ${k1}?`,
        pollOptions: [
          'Revelar todo su poder oculto de inmediato ⚡',
          'Seguir fingiendo debilidad para tenderles una trampa 🧠',
          'Aliarse con su antiguo rival temporalmente 🤝',
          'Quiero ver la Parte 2 ya mismo 🔥',
        ],
      },
    };
  }
  if (language === 'pt') {
    return {
      endScreenScript: `Mas o que ${k1} acabou de descobrir é apenas o começo de algo muito maior. Clique no vídeo que está aparecendo na tela agora mesmo para assistir à Parte 2 sem perder nada!`,
      pinnedComments: [
        `O que você faria no lugar de ${k1}? Teria piedade ou iria atrás de vingança total? Comenta aqui embaixo! 👇`,
        `Mais alguém ficou chocado com essa reviravolta envolvendo ${k2}? Quem leva a melhor no próximo episódio?`,
        `De 1 a 10, que nota você dá para essa cena final? Comente "PARTE 2" para eu soltar a continuação hoje! 🔥`,
      ],
      communityPost: {
        text: `Vídeo novo no ar sobre ${k1}! 🔥 O confronto com ${k2} pegou fogo. Vote na enquete abaixo:`,
        pollQuestion: `Qual deve ser o próximo passo de ${k1}?`,
        pollOptions: [
          'Mostrar todo o seu poder verdadeiro agora ⚡',
          'Esconder a força e preparar uma armadilha 🧠',
          'Unir forças temporariamente com o rival 🤝',
          'Solta a Parte 2 logo! 🔥',
        ],
      },
    };
  }
  if (language === 'en') {
    return {
      endScreenScript: `What ${k1} just uncovered is only the tip of the iceberg. Click the video on your screen right now to jump straight into Part 2 and see how the payback unfolds!`,
      pinnedComments: [
        `Be honest — what would you have done in ${k1}'s shoes at that moment? Drop your thoughts below! 👇`,
        `Did anyone else catch that subtle detail with ${k2} before the final twist? Who wins the next round?`,
        `Rate this episode from 1 to 10! Comment "PART 2" if you want the next chapter uploaded ASAP! 🔥`,
      ],
      communityPost: {
        text: `New recap episode featuring ${k1} is live! 🔥 Things escalated fast with ${k2}. Cast your vote below:`,
        pollQuestion: `What should ${k1}'s next move be?`,
        pollOptions: [
          'Unleash full hidden power immediately ⚡',
          'Play weak and set up the ultimate trap 🧠',
          'Form a temporary alliance with the rival 🤝',
          'Drop Part 2 right now! 🔥',
        ],
      },
    };
  }
  return {
    endScreenScript: `Nhưng thứ mà ${k1} vừa chạm tới mới chỉ là phần nổi của tảng băng chìm. Bấm ngay vào video đang hiện trên màn hình để xem tiếp Phần 2 và chứng kiến màn phản đòn cuối cùng!`,
    pinnedComments: [
      `Nếu ở vào tình thế của ${k1} lúc đó, anh em sẽ chọn nhẫn nhịn tiếp hay lật bài ngửa luôn? Comment bàn luận bên dưới nhé! 👇`,
      `Có ai để ý chi tiết ẩn liên quan tới ${k2} ở đoạn cao trào không? Theo mọi người tập sau phe nào thắng?`,
      `Chấm điểm tập hôm nay trên thang 1–10 nhé! Comment "PHẦN 2" để mình lên ngay tập tiếp theo tối nay! 🔥`,
    ],
    communityPost: {
      text: `Tập mới về ${k1} vừa lên sóng! 🔥 Màn đối đầu với ${k2} đang căng như dây đàn. Anh em bình chọn hướng đi tập tiếp theo nhé:`,
      pollQuestion: `Theo bạn ${k1} nên ra tay thế nào ở tập tới?`,
      pollOptions: [
        'Tung toàn bộ thực lực thật sự nghiền ép luôn ⚡',
        'Tiếp tục giả yếu dụ kẻ địch vào bẫy lớn 🧠',
        'Tạm bắt tay với đối thủ cũ để lật kèo 🤝',
        'Hóng Phần 2 lên sóng ngay tối nay! 🔥',
      ],
    },
  };
}

/** Normalise an LLM (or heuristic) result into the full 15-step YouTube A-Z response shape. */
function normalizeSuggestion(raw, platform, ctx = {}) {
  const cfg = PLATFORMS[platform] || PLATFORMS.youtube;
  const language = ctx.language || 'vi';
  const fallbackChapters = buildDefaultChapters({ srt: ctx.rawSrt || '', durationSec: ctx.durationSec || 0, language, kw: ctx.kw || [] });
  const asList = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,\n]+/) : []);
  const titles = uniqueBy(
    asList(raw?.titles || raw?.title_options || raw?.title).map((t) => clipText(String(t).replace(/^\s*\d+[.)]\s*/, '').replace(/^["']|["']$/g, ''), cfg.titleMax)),
    (t) => t.toLowerCase()
  ).slice(0, 5);
  const hashtagSrc = asList(raw?.hashtags).flatMap((h) => String(h).split(/\s+(?=#)/));
  const hashtags = uniqueBy(hashtagSrc.map(toHashtag), (h) => h).slice(0, Math.min(12, Math.max(cfg.hashtagMax, 3) + 2));
  const tags = uniqueBy(asList(raw?.tags || raw?.keywords).map((t) => clipText(String(t).trim().replace(/^#+/, ''), 30)), (t) => t.toLowerCase()).slice(0, cfg.tagMax + 5);

  const primaryKeyword = clipText(String(raw?.primaryKeyword || raw?.primary_keyword || tags[0] || titles[0] || 'video').trim(), 60);
  const slugBasis = raw?.seoFilename
    ? String(raw.seoFilename).replace(/\.(mp4|mov|mkv)$/i, '')
    : primaryKeyword.length >= 12
      ? primaryKeyword
      : titles[0] || primaryKeyword;
  const slug = toSeoSlug(slugBasis);
  const seoFilename = `${slug}.mp4`;
  const seoThumbFilename = `${slug}-thumb.jpg`;

  // Normalize chapters: always start with 00:00 and keep >= 3 entries for YouTube
  let chapters = [];
  if (Array.isArray(raw?.chapters) && raw.chapters.length >= 3) {
    chapters = raw.chapters
      .map((c, idx) => {
        if (typeof c === 'string') {
          const m = c.trim().match(/^(\d{1,2}:\d{2}(?::\d{2})?)\s*[-–—:]?\s*(.+)$/);
          if (m) return { time: idx === 0 ? '00:00' : m[1], title: clipText(m[2], 60) };
          return null;
        }
        if (c && typeof c === 'object') {
          return { time: idx === 0 ? '00:00' : String(c.time || '00:00').trim(), title: clipText(c.title || c.label || `Part ${idx + 1}`, 60) };
        }
        return null;
      })
      .filter((c) => c && c.title);
  }
  if (chapters.length < 3) chapters = fallbackChapters;
  chapters[0].time = '00:00';
  const chaptersText = chapters.map((c) => `${c.time} ${c.title}`).join('\n');

  let description = String(raw?.description || '').trim();
  if (platform === 'youtube' && description && !/\b00:00\b/.test(description)) {
    description = `${description}\n\n⏱️ Chapters:\n${chaptersText}`;
  }
  if (hashtags.length && description && !/#\w+/.test(description)) {
    description = `${description}\n\n${hashtags.slice(0, 5).join(' ')}`;
  }

  const defaults = localizedExtras(language, primaryKeyword, tags[1] || primaryKeyword);
  const endScreenScript = clipText(String(raw?.endScreenScript || raw?.end_screen_script || defaults.endScreenScript), 360);
  const rawComments = asList(raw?.pinnedComments || raw?.pinned_comments)
    .map((s) => clipText(String(s).replace(/^\s*\d+[.)]\s*/, ''), 280))
    .filter(Boolean);
  const pinnedComments = rawComments.length >= 2 ? rawComments.slice(0, 3) : defaults.pinnedComments;

  const rawCp = raw?.communityPost || raw?.community_post || {};
  const pollOpts = asList(rawCp?.pollOptions || rawCp?.poll_options)
    .map((o) => clipText(String(o), 65))
    .filter(Boolean)
    .slice(0, 4);
  const communityPost = {
    text: clipText(String(rawCp?.text || defaults.communityPost.text), 400),
    pollQuestion: clipText(String(rawCp?.pollQuestion || rawCp?.poll_question || defaults.communityPost.pollQuestion), 120),
    pollOptions: pollOpts.length >= 2 ? pollOpts : defaults.communityPost.pollOptions,
  };

  return {
    primaryKeyword,
    seoFilename,
    seoThumbFilename,
    titles,
    description,
    chapters,
    chaptersText,
    hashtags,
    tags,
    endScreenScript,
    pinnedComments,
    communityPost,
    publishGuide: buildPublishGuide(language),
  };
}

function applySeriesBranding(kit, { seriesName = '', episodeNumber = 0, language = 'es' } = {}) {
  const sName = String(seriesName || '').trim();
  const ep = Math.max(0, Math.floor(Number(episodeNumber) || 0));
  if (!sName && !ep) return kit;

  const lang = String(language || 'es').toLowerCase().slice(0, 2);
  const cfg = {
    es: { epWord: 'Capítulo', nextWord: 'Capítulo', badge: 'CAP.', langTag: 'Español Latino', slug: 'cap' },
    pt: { epWord: 'Episódio', nextWord: 'Episódio', badge: 'EP.', langTag: 'Português BR', slug: 'ep' },
    en: { epWord: 'Episode', nextWord: 'Episode', badge: 'EP.', langTag: 'English', slug: 'ep' },
    vi: { epWord: 'Tập', nextWord: 'Tập', badge: 'TẬP', langTag: 'Thuyết Minh', slug: 'tap' },
  }[lang] || { epWord: 'Episode', nextWord: 'Episode', badge: 'EP.', langTag: '', slug: 'ep' };

  const epPad = ep > 0 ? String(ep).padStart(2, '0') : '';
  const nextPad = ep > 0 ? String(ep + 1).padStart(2, '0') : '';
  const headerPrefix = [sName, ep > 0 ? `${cfg.epWord} ${epPad}` : ''].filter(Boolean).join(' ');
  const nextEpisodeLabel = ep > 0 ? `${cfg.nextWord} ${nextPad}` : '';

  const stripSeriesNoise = (t) =>
    String(t || '')
      .replace(/\|\s*(Resumen Completo|Resumo Completo|Full Recap|Tóm tắt trọn bộ)\s*$/i, '')
      .trim();

  const titles = (kit.titles || []).map((raw, idx) => {
    const clean = stripSeriesNoise(raw);
    const hasEp = ep > 0 && new RegExp(`\\b0?${ep}\\b`).test(clean);
    const hasSeries = sName && clean.toLowerCase().includes(sName.toLowerCase());
    if (hasSeries && hasEp) return clipText(clean, 100);
    if (idx === 0) {
      const hook = clean && clean.toLowerCase() !== sName.toLowerCase() ? ` — ${clean}` : '';
      const suffix = cfg.langTag ? ` (${cfg.langTag})` : '';
      return clipText(`${headerPrefix}${hook}${suffix}`, 100);
    }
    return clipText(`${headerPrefix} | ${clean}`, 100);
  });

  const seriesSlug = sName ? toSeoSlug(sName) : '';
  const kwSlug = toSeoSlug(kit.primaryKeyword || '');
  const kwTail = kwSlug && kwSlug !== seriesSlug ? `-${kwSlug.slice(0, 26)}` : '';
  const epSlug = ep > 0 ? `${cfg.slug}-${epPad}` : '';
  const fullSlug = [seriesSlug, epSlug].filter(Boolean).join('-') + kwTail;
  const seoFilename = `${toSeoSlug(fullSlug || kit.seoFilename)}.mp4`;
  const seoThumbFilename = `${toSeoSlug(fullSlug || kit.seoFilename)}-thumb.jpg`;

  const replaceNextRef = (text) => {
    if (!text || !nextEpisodeLabel) return text;
    return String(text).replace(/\b(Parte\s*2|Part\s*2|Phần\s*2|PARTE\s*2|PART\s*2|PHẦN\s*2)\b/g, (m) =>
      m === m.toUpperCase() ? nextEpisodeLabel.toUpperCase() : nextEpisodeLabel
    );
  };

  const seriesTag = sName ? toHashtag(sName) : '';
  const hashtags = uniqueBy([seriesTag, ...(kit.hashtags || [])].filter(Boolean), (h) => h).slice(0, 8);
  const tags = uniqueBy([sName, ep > 0 ? `${sName} ${cfg.epWord} ${epPad}`.trim() : '', ...(kit.tags || [])].filter(Boolean), (t) => t.toLowerCase()).slice(0, 20);
  const seriesBadge = [ep > 0 ? `${cfg.badge} ${epPad}` : '', sName ? sName.toUpperCase() : ''].filter(Boolean).join(' • ');

  const descLead = headerPrefix && !String(kit.description || '').toLowerCase().includes(headerPrefix.toLowerCase())
    ? `🎬 ${headerPrefix}${cfg.langTag ? ` (${cfg.langTag})` : ''}\n`
    : '';

  return {
    ...kit,
    seriesName: sName,
    episodeNumber: ep || undefined,
    seriesBadge,
    titles,
    seoFilename,
    seoThumbFilename,
    description: `${descLead}${replaceNextRef(kit.description || '')}`,
    endScreenScript: replaceNextRef(kit.endScreenScript || ''),
    pinnedComments: (kit.pinnedComments || []).map(replaceNextRef),
    communityPost: kit.communityPost
      ? {
          ...kit.communityPost,
          text: replaceNextRef(kit.communityPost.text),
          pollQuestion: replaceNextRef(kit.communityPost.pollQuestion),
          pollOptions: (kit.communityPost.pollOptions || []).map(replaceNextRef),
        }
      : kit.communityPost,
    hashtags,
    tags,
  };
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

function heuristicSuggestion({ name, context, transcript, rawSrt = '', durationSec = 0, platform, language }) {
  const kwSourceName = language && language !== 'vi' && (context || transcript) ? '' : name;
  const kw = extractKeywords({ name: kwSourceName, context, transcript });
  const defaultsByLang = {
    es: { f1: 'esta historia', f2: 'el momento decisivo' },
    pt: { f1: 'esta história', f2: 'o momento decisivo' },
    en: { f1: 'this story', f2: 'the turning point' },
    vi: { f1: 'câu chuyện này', f2: 'khoảnh khắc cao trào' },
  };
  const fb = defaultsByLang[language] || defaultsByLang.vi;
  const k1 = kw[0] || fb.f1;
  const k2 = kw[1] || kw[0] || fb.f2;
  const titleBase = (!kwSourceName || kwSourceName.length < 6) ? capitalize(k1) : capitalize(kwSourceName);
  let titles;
  if (language === 'es') {
    titles = [
      `${titleBase} | Resumen Completo`,
      `Todos se burlaron de ${k1}, pero nadie esperaba su verdadero poder`,
      `${capitalize(k1)}: El giro final que dejó a todos en shock`,
      `La historia completa de ${k1} y ${k2} — Resumen en Español`,
      `¿Cómo logró ${k1} cambiar su destino? ¡Míralo hasta el final!`,
    ];
  } else if (language === 'pt') {
    titles = [
      `${titleBase} | Resumo Completo`,
      `Todos duvidaram de ${k1}, até ele revelar seu verdadeiro poder`,
      `${capitalize(k1)}: A reviravolta final que chocou a todos`,
      `A história completa de ${k1} e ${k2} — Resumo em Português`,
      `Como ${k1} virou o jogo no último segundo? Assista até o fim!`,
    ];
  } else if (language === 'en') {
    titles = [
      `${titleBase} | Full Recap`,
      `Everyone Looked Down on ${capitalize(k1)} Until True Power Awakened`,
      `The Truth About ${capitalize(k1)} Will Leave You Speechless`,
      `${capitalize(k1)} & ${capitalize(k2)} — Watch Till the End!`,
      `How ${capitalize(k1)} Turned the Tables Against All Odds`,
    ];
  } else {
    titles = [
      titleBase,
      `${capitalize(k1)}: Màn lật kèo khiến tất cả sững sờ`,
      `Bị coi thường và cú phản đòn của ${k1} — Tóm tắt trọn bộ`,
      `${capitalize(k1)} và ${k2} — Xem đến phút cuối!`,
      `Sự thật đằng sau ${k1} ít ai ngờ tới`,
    ];
  }
  const sentences = String(transcript || '').match(/[^.!?…。！？]+[.!?…。！？]+/g) || [];
  const lead = clipText(sentences.slice(0, 3).join(' ') || context || titleBase, 320);
  const tailMap = {
    es: `\n\n📌 Tema principal: ${kw.slice(0, 6).join(', ') || k1}.\n¡Suscríbete, deja tu like y activa la campanita para no perderte la siguiente parte!`,
    pt: `\n\n📌 Tema principal: ${kw.slice(0, 6).join(', ') || k1}.\nInscreva-se no canal, deixe seu like e ative o sininho para a próxima parte!`,
    en: `\n\n📌 Main topics: ${kw.slice(0, 6).join(', ') || k1}.\nSubscribe, hit like and turn on notifications so you never miss Part 2!`,
    vi: `\n\n📌 Nội dung chính: ${kw.slice(0, 6).join(', ') || k1}.\nĐừng quên nhấn Thích, Đăng ký kênh và bật chuông để đón xem phần tiếp theo!`,
  };
  const platformTags = {
    youtube: language === 'es' ? ['#resumen', '#historia'] : language === 'pt' ? ['#resumo', '#historia'] : ['#recap', '#shorts'],
    tiktok: ['#fyp', language === 'vi' ? '#xuhuong' : '#viral'],
    facebook: ['#reels'],
  }[platform] || [];
  const hashtags = [...kw.slice(0, 4).map(toHashtag), ...platformTags];
  return normalizeSuggestion(
    { primaryKeyword: k1, titles, description: `${lead}${tailMap[language] || tailMap.vi}`, hashtags, tags: kw },
    platform,
    { language, rawSrt, durationSec, kw }
  );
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
  let rawSrt = '';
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
      rawSrt = t.srt || '';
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

  const seriesName = String(payload.seriesName || '').trim();
  const episodeNumber = Math.max(0, Math.floor(Number(payload.episodeNumber) || 0));
  const seriesHint = seriesName || episodeNumber
    ? `Phim bộ: "${seriesName || '(chưa đặt tên)'}"${episodeNumber ? ` — Tập ${episodeNumber}` : ''}`
    : '';
  const kw = extractKeywords({ name, context: [seriesName, extraContext].filter(Boolean).join(' '), transcript });
  const cfg = PLATFORMS[platform];
  const langName = LANG_NAMES[language] || language;
  const system = `Bạn là chuyên gia tăng trưởng kênh ${cfg.label} (SEO, CTR, giữ chân Session Time). Chỉ trả lời bằng JSON hợp lệ.`;
  const prompt = [
    `Xây trọn bộ gói xuất bản YouTube A-Z cho video đăng lên ${cfg.label}, hoàn toàn bằng ${langName}.`,
    ...cfg.rules.map((r) => `- ${r}`),
    '- primaryKeyword: 1 cụm từ khóa SEO hạt nhân chính (2-5 từ) đặt ngay đầu tiêu đề số 1 và 2 dòng đầu mô tả.',
    '- chapters: mảng 4-6 phân đoạn thời gian bắt đầu chính xác từ "00:00" (VD [{"time":"00:00","title":"..."}]) khớp thời lượng video.',
    '- endScreenScript: 1-2 câu lời dẫn 15 giây cuối video gây tò mò kéo người xem bấm vào Màn hình kết thúc (End Screen / tập tiếp theo).',
    '- pinnedComments: 3 câu bình luận ghim (Seeding) đặt câu hỏi gây tranh luận để kéo bình luận.',
    '- communityPost: bài đăng Tab Cộng đồng gồm {"text":"...","pollQuestion":"...","pollOptions":["4 lựa chọn ngắn gọn"]}.',
    '- Không bịa thông tin ngoài dữ liệu. Không dùng ký tự < >.',
    '',
    seriesHint,
    `Tên file: ${name || '(không có)'}`,
    durationSec ? `Thời lượng: ${durationSec} giây` : '',
    extraContext ? `Thông tin thêm từ người dùng: ${extraContext}` : '',
    transcript ? `Lời thoại (trích):\n${transcript}` : 'Không có lời thoại — dựa vào tên file và thông tin thêm.',
    '',
    'Trả về đúng JSON: {"primaryKeyword":"...","titles":["5 tiêu đề"],"description":"...","chapters":[{"time":"00:00","title":"..."}],"hashtags":["#..."],"tags":["..."],"endScreenScript":"...","pinnedComments":["3 câu"],"communityPost":{"text":"...","pollQuestion":"...","pollOptions":["...","...","...","..."]}}',
  ]
    .filter((l) => l !== '')
    .join('\n');

  let aiError = '';
  try {
    const res = await generateText({ prompt, system, provider: payload.provider || 'auto' });
    const parsed = extractJson(res.text);
    const norm = parsed && !Array.isArray(parsed) ? normalizeSuggestion(parsed, platform, { language, rawSrt, durationSec, kw }) : null;
    if (norm && norm.titles.length && norm.description) {
      const branded = applySeriesBranding(norm, { seriesName, episodeNumber, language });
      return { ...branded, platform, language, aiUsed: true, provider: res.provider, model: res.model, transcriptUsed: Boolean(transcript), transcriptSource, notes };
    }
    aiError = 'AI trả về dữ liệu không đúng định dạng JSON.';
  } catch (e) {
    aiError = e.message;
  }
  const fallback = heuristicSuggestion({ name, context: [seriesName, extraContext].filter(Boolean).join(' '), transcript, rawSrt, durationSec, platform, language });
  const branded = applySeriesBranding(fallback, { seriesName, episodeNumber, language });
  notes.push(`Gợi ý tự động (KHÔNG dùng AI) từ tên file${transcript ? ', lời thoại' : ''}${extraContext ? ', mô tả thêm' : ''} — nên chỉnh lại trước khi đăng.`);
  return { ...branded, platform, language, aiUsed: false, aiError, provider: null, model: null, transcriptUsed: Boolean(transcript), transcriptSource, notes };
}

/**
 * Step 13 (SEO Thô — raw file slug): safely renames a local video file inside downloadDir/exports
 * to a clean keyword-rich filename before uploading to YouTube.
 */
function renameSeoMediaFile({ filePath, newName } = {}) {
  const src = String(filePath || '').trim();
  if (!src || !fs.existsSync(src) || !fs.statSync(src).isFile()) {
    throw new Error('File video nguồn không tồn tại.');
  }
  const settings = loadSettings();
  const allowedRoot = path.resolve(settings.downloadDir);
  const resolvedSrc = path.resolve(src);
  if (!resolvedSrc.toLowerCase().startsWith(allowedRoot.toLowerCase())) {
    throw new Error('Chỉ cho phép đổi tên SEO với file nằm trong thư mục tải về / exports của Studio.');
  }
  const ext = path.extname(resolvedSrc) || '.mp4';
  const rawSlug = toSeoSlug(String(newName || '').replace(/\.[a-z0-9]{2,4}$/i, ''));
  const dir = path.dirname(resolvedSrc);
  let candidate = path.join(dir, `${rawSlug}${ext}`);
  if (path.resolve(candidate) === resolvedSrc) {
    return { path: resolvedSrc, name: path.basename(resolvedSrc), unchanged: true };
  }
  for (let i = 2; fs.existsSync(candidate) && i < 200; i++) {
    candidate = path.join(dir, `${rawSlug}-${i}${ext}`);
  }
  fs.renameSync(resolvedSrc, candidate);
  return { path: candidate, name: path.basename(candidate), unchanged: false };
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
  renameSeoMediaFile,
  extractThumbnailCandidates,
  renderThumbnail,
  // pure helpers (unit tests)
  cleanVideoName,
  extractKeywords,
  toHashtag,
  toSeoSlug,
  applySeriesBranding,
  buildDefaultChapters,
  buildPublishGuide,
  normalizeSuggestion,
  heuristicSuggestion,
  escapeFilterValue,
  pickFrameTimes,
  layoutText,
  buildThumbnailFilter,
  findFontFile,
};
