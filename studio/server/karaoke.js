// Karaoke / word-by-word (TikTok style) caption export as .ASS.
// Styles:
//   karaoke : one line at a time, words fill with the highlight colour as they are sung (\kf or \k)
//   pop     : 1-3 big bold words at a time, the word being spoken is highlighted and pops in
const fs = require('fs');
const path = require('path');
const { getExportsDir } = require('./editor');

const CJK_RE = /[぀-ヿ㐀-鿿가-힯豈-﫿]/;

function hexToAss(hex, alpha = 0) {
  let h = String(hex || '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(h)) h = h.split('').map((c) => c + c).join('');
  if (!/^[0-9a-f]{6}$/i.test(h)) h = 'ffffff';
  const rr = h.slice(0, 2);
  const gg = h.slice(2, 4);
  const bb = h.slice(4, 6);
  const aa = Math.max(0, Math.min(255, Math.round(alpha))).toString(16).padStart(2, '0');
  return `&H${aa}${bb}${gg}${rr}`.toUpperCase();
}

function assTime(sec) {
  const cs = Math.max(0, Math.round(Number(sec || 0) * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const r = cs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(r).padStart(2, '0')}`;
}

function escapeAss(text) {
  return String(text || '')
    .replace(/\\/g, '/')
    .replace(/\{/g, '(')
    .replace(/\}/g, ')')
    .replace(/\r?\n/g, ' ');
}

function tcToSeconds(tc) {
  const m = String(tc || '').match(/(\d+):(\d+):(\d+)(?:[.,](\d+))?/);
  if (!m) return 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(`0.${m[4] || '0'}`);
}

function parseSrtCues(raw) {
  const cues = [];
  for (const b of String(raw || '').trim().split(/\r?\n\r?\n+/)) {
    const lines = b.split(/\r?\n/);
    const t = lines.findIndex((l) => l.includes('-->'));
    if (t < 0) continue;
    const [a, z] = lines[t].split('-->').map((x) => x.trim());
    const text = lines.slice(t + 1).join(' ').replace(/<[^>]+>/g, '').trim();
    if (!text) continue;
    cues.push({ start: tcToSeconds(a), end: tcToSeconds(z), text });
  }
  return cues;
}

/** Splits cue text into display tokens; CJK text without spaces is split per character. */
function tokenize(text) {
  const parts = String(text || '').trim().split(/\s+/).filter(Boolean);
  const out = [];
  for (const p of parts) {
    if (CJK_RE.test(p) && p.length > 1) {
      // keep trailing punctuation glued to the previous character
      for (const ch of Array.from(p)) {
        if (/^[\p{P}\p{S}]$/u.test(ch) && out.length) out[out.length - 1] += ch;
        else out.push(ch);
      }
    } else out.push(p);
  }
  return out;
}

/**
 * Approximates per-word timing for subtitles without word timestamps: each cue's duration is
 * distributed over its words weighted by length (letters + a small constant per word).
 */
function approximateWordsFromCues(cues) {
  const words = [];
  cues.forEach((c, ci) => {
    const toks = tokenize(c.text);
    if (!toks.length) return;
    const start = Number(c.start) || 0;
    const end = Math.max(start + 0.2, Number(c.end) || start + 0.2);
    const weights = toks.map((t) => Array.from(t.replace(/[\p{P}\p{S}]/gu, '')).length + 1.5);
    const total = weights.reduce((a, b) => a + b, 0);
    let cursor = start;
    toks.forEach((t, i) => {
      const dur = ((end - start) * weights[i]) / total;
      words.push({ word: t, start: cursor, end: cursor + dur, cue: ci });
      cursor += dur;
    });
  });
  return words;
}

function normalizeWords(list) {
  return (Array.isArray(list) ? list : [])
    .map((w) => ({
      word: String(w.word ?? w.text ?? '').trim(),
      start: Number(w.start),
      end: Number(w.end),
      cue: w.cue ?? w.segment,
    }))
    .filter((w) => w.word && Number.isFinite(w.start) && Number.isFinite(w.end))
    .map((w) => ({ ...w, end: Math.max(w.end, w.start + 0.05) }))
    .sort((a, b) => a.start - b.start);
}

/** Groups words into display lines: max words, max characters, pauses, sentence ends and cue boundaries. */
function groupWords(words, { maxWords = 7, maxChars = 42, gapSec = 0.7 } = {}) {
  const lines = [];
  let cur = [];
  let chars = 0;
  const flush = () => {
    if (cur.length) lines.push(cur);
    cur = [];
    chars = 0;
  };
  words.forEach((w, i) => {
    const prev = words[i - 1];
    if (cur.length) {
      const breakCue = prev && w.cue !== undefined && prev.cue !== undefined && w.cue !== prev.cue;
      const breakGap = prev && w.start - prev.end > gapSec;
      const breakSize = cur.length >= maxWords || chars + w.word.length + 1 > maxChars;
      const breakSentence = prev && /[.!?。！？…]$/.test(prev.word) && cur.length >= 2;
      if (breakCue || breakGap || breakSize || breakSentence) flush();
    }
    cur.push(w);
    chars += w.word.length + 1;
  });
  flush();
  return lines;
}

function joinTokens(tokens) {
  // No spaces between CJK characters, spaces elsewhere.
  let s = '';
  tokens.forEach((t, i) => {
    if (i > 0 && !(CJK_RE.test(tokens[i - 1].plain) && CJK_RE.test(t.plain))) s += ' ';
    s += t.text;
  });
  return s;
}

function buildHeader({ playResX, playResY, styles }) {
  return `[Script Info]
; Generated by N3ON Studio (karaoke)
ScriptType: v4.00+
PlayResX: ${playResX}
PlayResY: ${playResY}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
${styles.join('\n')}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
}

/**
 * Builds the .ass text.
 * @param {object} o
 * @param {Array<{word:string,start:number,end:number,cue?:number}>} o.words
 * @param {'karaoke'|'pop'} [o.style]
 */
function buildKaraokeAss(o) {
  const style = o.style === 'pop' ? 'pop' : 'karaoke';
  const vertical = o.aspect === '9:16';
  const playResX = vertical ? 1080 : 1920;
  const playResY = vertical ? 1920 : 1080;
  const fontName = String(o.fontName || (style === 'pop' ? 'Arial Black' : 'Arial')).replace(/,/g, ' ');
  const fontSize = Math.max(12, Math.min(240, Number(o.fontSize) || (style === 'pop' ? (vertical ? 96 : 86) : vertical ? 64 : 62)));
  const primary = hexToAss(o.primaryColor || '#ffffff');
  const highlight = hexToAss(o.highlightColor || (style === 'pop' ? '#ffe600' : '#00e5ff'));
  const outline = hexToAss(o.outlineColor || '#000000');
  const back = hexToAss('#000000', 0x80);
  const defaultMarginV = style === 'pop' ? Math.round(playResY * 0.28) : Math.round(playResY * 0.07);
  const marginV = Math.max(0, Math.min(playResY - 50, Number.isFinite(Number(o.marginV)) && o.marginV !== '' && o.marginV !== null ? Number(o.marginV) : defaultMarginV));
  const maxWords = Math.max(1, Math.min(14, Number(o.maxWordsPerLine) || (style === 'pop' ? 3 : 7)));
  const uppercase = Boolean(o.uppercase);
  const sweep = o.karaokeMode !== 'instant';
  const words = normalizeWords(o.words);
  if (!words.length) throw new Error('Không có từ nào để tạo phụ đề karaoke.');

  const styles = [];
  const events = [];
  const lines = groupWords(words, {
    maxWords,
    maxChars: style === 'pop' ? (vertical ? 18 : 24) : vertical ? 26 : 42,
    gapSec: style === 'pop' ? 0.5 : 0.8,
  });
  const show = (w) => escapeAss(uppercase ? w.toLocaleUpperCase() : w);

  if (style === 'karaoke') {
    // Karaoke tags fill from SecondaryColour (not yet sung) to PrimaryColour (sung).
    styles.push(
      `Style: Karaoke,${fontName},${fontSize},${highlight},${primary},${outline},${back},-1,0,0,0,100,100,0,0,1,4,1,2,60,60,${marginV},1`
    );
    const tag = sweep ? 'kf' : 'k';
    // Each line appears up to 0.2s early (never before the previous line's last word ends) and
    // disappears when the next line appears, so two karaoke lines never overlap on screen.
    const starts = lines.map((line, li) => {
      const prevEnd = li > 0 ? lines[li - 1][lines[li - 1].length - 1].end : 0;
      return Math.max(prevEnd, line[0].start - 0.2, 0);
    });
    lines.forEach((line, li) => {
      const lineStart = starts[li];
      const nextStart = li + 1 < starts.length ? starts[li + 1] : Infinity;
      const lastEnd = line[line.length - 1].end;
      const lineEnd = Math.max(lastEnd, Math.min(nextStart, lastEnd + 0.4));
      const cs = (t) => Math.round((t - lineStart) * 100);
      const tokens = [];
      // Silent lead-in so the first word starts filling exactly when it is spoken.
      const lead = cs(line[0].start);
      line.forEach((w, i) => {
        const from = cs(w.start);
        const to = i < line.length - 1 ? cs(line[i + 1].start) : cs(w.end);
        const pre = i === 0 && lead > 0 ? `{\\k${lead}}` : '';
        tokens.push({ text: `${pre}{\\${tag}${Math.max(1, to - from)}}${show(w.word)}`, plain: w.word });
      });
      events.push(`Dialogue: 0,${assTime(lineStart)},${assTime(lineEnd)},Karaoke,,0,0,0,,${joinTokens(tokens)}`);
    });
  } else {
    styles.push(
      `Style: Pop,${fontName},${fontSize},${primary},${highlight},${outline},${back},-1,0,0,0,100,100,0,0,1,6,2,2,50,50,${marginV},1`
    );
    const hlTag = `${highlight.replace(/^&H[0-9A-F]{2}/, '&H')}&`; // override tags take &HBBGGRR&
    lines.forEach((line, li) => {
      const nextStart = lines[li + 1] ? lines[li + 1][0].start : Infinity;
      const groupEnd = Math.min(nextStart, line[line.length - 1].end + 0.35);
      line.forEach((w, wi) => {
        const evStart = wi === 0 ? line[0].start : w.start;
        const evEnd = wi < line.length - 1 ? line[wi + 1].start : groupEnd;
        if (evEnd - evStart < 0.01) return;
        const tokens = line.map((x, xi) => ({
          plain: x.word,
          text: xi === wi ? `{\\c${hlTag}\\fscx112\\fscy112}${show(x.word)}{\\r}` : show(x.word),
        }));
        // Pop-in only when a new group appears; later words in the group just move the highlight.
        const intro = wi === 0 ? '{\\fscx70\\fscy70\\t(0,90,\\fscx100\\fscy100)}' : '';
        events.push(`Dialogue: 0,${assTime(evStart)},${assTime(evEnd)},Pop,,0,0,0,,${intro}${joinTokens(tokens)}`);
      });
    });
  }

  return {
    content: buildHeader({ playResX, playResY, styles }) + events.join('\n') + '\n',
    lineCount: lines.length,
    wordCount: words.length,
    eventCount: events.length,
  };
}

function saveKaraokeAss({ filename, ...opts }) {
  const built = buildKaraokeAss(opts);
  const dir = getExportsDir();
  const style = opts.style === 'pop' ? 'pop' : 'karaoke';
  const safe = String(filename || `${style}_${Date.now().toString().slice(-6)}`).replace(/[^\w\-.]/g, '_');
  const name = safe.toLowerCase().endsWith('.ass') ? safe : `${safe}.ass`;
  const full = path.join(dir, name);
  fs.writeFileSync(full, '﻿' + built.content, 'utf8');
  return { path: full, name, lineCount: built.lineCount, wordCount: built.wordCount, eventCount: built.eventCount };
}

const APPROX_NOTE =
  'Phụ đề không có mốc thời gian từng chữ nên thời gian mỗi chữ được ước lượng (chia đều thời lượng câu theo độ dài chữ). Dùng "Nhận dạng lại từ media" để có mốc chính xác từ Whisper.';

/**
 * Word source priority: explicit `words` > `srt` text > `filePath` (.srt read directly, media
 * transcribed with Whisper word timestamps; falls back to approximation if the engine has none).
 */
async function createKaraokeSubtitle(body = {}) {
  const { words, srt, filePath, model = 'small', language = 'auto', mode = 'auto', ...style } = body;
  let list = normalizeWords(words);
  let timing = 'words';
  let note = '';
  let provider = '';

  if (!list.length) {
    let srtText = String(srt || '').trim();
    if (!srtText && filePath && /\.srt$/i.test(filePath)) {
      if (!fs.existsSync(filePath)) throw new Error('Tệp phụ đề không tồn tại.');
      srtText = fs.readFileSync(filePath, 'utf8');
    }
    if (srtText) {
      list = approximateWordsFromCues(parseSrtCues(srtText));
      timing = 'approximate';
      note = APPROX_NOTE;
    } else if (filePath) {
      if (!fs.existsSync(filePath)) throw new Error('Tệp media không tồn tại.');
      const { transcribeMedia } = require('./voiceover');
      const stt = await transcribeMedia({ filePath, model, language, mode, words: true });
      provider = stt.provider;
      list = normalizeWords(stt.words);
      if (list.length) {
        timing = 'whisper';
      } else {
        list = approximateWordsFromCues(parseSrtCues(stt.srt));
        timing = 'approximate';
        note = `${stt.provider} không trả về mốc thời gian từng chữ. ${APPROX_NOTE}`;
      }
    } else {
      throw new Error('Cần danh sách từ (words), nội dung SRT hoặc đường dẫn tệp (filePath) để tạo phụ đề karaoke.');
    }
  }
  if (!list.length) throw new Error('Không tìm thấy lời thoại nào để tạo phụ đề karaoke.');

  const base = filePath ? path.parse(filePath).name.replace(/[^\w\-]+/g, '_').slice(0, 50) : '';
  const styleName = style.style === 'pop' ? 'pop' : 'karaoke';
  const saved = saveKaraokeAss({
    ...style,
    words: list,
    filename: style.filename || `${base ? `${base}_` : ''}${styleName}_${Date.now().toString().slice(-6)}.ass`,
  });
  return { ...saved, style: styleName, timing, note: note || undefined, provider: provider || undefined };
}

module.exports = {
  createKaraokeSubtitle,
  buildKaraokeAss,
  saveKaraokeAss,
  approximateWordsFromCues,
  parseSrtCues,
  normalizeWords,
  tokenize,
  hexToAss,
};
