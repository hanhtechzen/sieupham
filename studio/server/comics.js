const fs = require('fs');
const path = require('path');
const { DATA_DIR, ensureDir } = require('./config');
const { getExportsDir } = require('./editor');
const { generateText, translateBatchLines } = require('./ai');
const { runPythonWorker, probeLocalAiCapabilities } = require('./voiceover');

const TEMP_DIR = path.join(DATA_DIR, 'temp');

async function ocrAndTranslateComic({
  imageBase64,
  filePath = '',
  mimeType = 'image/png',
  targetLang = 'Vietnamese',
  engine = 'auto',
  translateProvider = 'auto',
}) {
  let cleanBase64 = '';
  let inputFile = filePath;
  let cleanupTmp = false;

  if (filePath && fs.existsSync(filePath)) {
    const ext = path.extname(filePath).toLowerCase();
    mimeType = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png';
    cleanBase64 = fs.readFileSync(filePath).toString('base64');
  } else if (imageBase64) {
    cleanBase64 = imageBase64.replace(/^data:image\/[\w+.-]+;base64,/, '');
    ensureDir(TEMP_DIR);
    const ext = mimeType.includes('jpeg') || mimeType.includes('jpg') ? '.jpg' : mimeType.includes('webp') ? '.webp' : '.png';
    inputFile = path.join(TEMP_DIR, `comic_${Date.now()}_${Math.random().toString(16).slice(2, 6)}${ext}`);
    fs.writeFileSync(inputFile, Buffer.from(cleanBase64, 'base64'));
    cleanupTmp = true;
  } else {
    throw new Error('Thiếu dữ liệu ảnh hoặc đường dẫn tệp.');
  }

  try {
    // Tier 1: Local offline RapidOCR + OpenCV Inpainting (works with ZERO API keys!)
    const caps = await probeLocalAiCapabilities();
    if ((engine === 'local' || engine === 'auto') && caps.rapidocr && caps.cv2) {
      try {
        const ocr = await runPythonWorker('comic_ocr', ['--input', inputFile], 120000);
        const bubbles = ocr.bubbles || [];
        let trProvider = 'none';
        if (bubbles.length > 0 && targetLang !== 'none') {
          const originals = bubbles.map((b) => b.original);
          const tr = await translateBatchLines(originals, targetLang, translateProvider);
          trProvider = tr.provider;
          bubbles.forEach((b, idx) => {
            b.translated = tr.lines[idx] || b.original;
          });
        }
        return {
          bubbles,
          cleanedImageBase64: ocr.cleanedImageBase64,
          provider: `${ocr.provider} + ${trProvider}`,
        };
      } catch (localErr) {
        if (engine === 'local') throw localErr;
      }
    }

    // Tier 2: Vision LLM (Gemini / OpenAI / Claude / OpenRouter / Ollama)
    const prompt = `Extract all speech bubble text from this comic/manga page and translate each bubble to ${targetLang}.
Return ONLY a JSON array of objects with fields: "original", "translated", "x" (0-100 center percent from left), "y" (0-100 center percent from top), "w" (width percent 8-40), "h" (height percent 5-25). No markdown fences.`;

    const res = await generateText({
      prompt,
      imageBase64: cleanBase64,
      mimeType,
      provider: engine === 'vision' ? 'auto' : engine,
    });
    const raw = res.text.replace(/```json|```/g, '').trim();
    const parsed = JSON.parse(raw);
    return {
      bubbles: Array.isArray(parsed) ? parsed : [],
      cleanedImageBase64: null,
      provider: `vision:${res.provider}`,
    };
  } finally {
    if (cleanupTmp && inputFile) {
      try { fs.unlinkSync(inputFile); } catch { /* ignore */ }
    }
  }
}

function saveComicExport({ imageBase64, filename, subfolder = '' }) {
  if (!imageBase64) throw new Error('Thiếu dữ liệu ảnh xuất.');
  const exportsDir = getExportsDir();
  const targetDir = subfolder
    ? path.join(exportsDir, 'comics', subfolder.replace(/[<>:"/\\|?*]+/g, '').slice(0, 60))
    : exportsDir;
  ensureDir(targetDir);
  const safeBase = (filename || `comic_${Date.now().toString().slice(-5)}`).replace(/[^\w\-\.]/g, '_');
  const finalName = safeBase.endsWith('.png') ? safeBase : `${safeBase}.png`;
  const fullPath = path.join(targetDir, finalName);
  const cleanBase64 = imageBase64.replace(/^data:image\/[\w+.-]+;base64,/, '');
  fs.writeFileSync(fullPath, Buffer.from(cleanBase64, 'base64'));
  return { name: finalName, path: fullPath };
}

function listFolderImages(dirPath) {
  if (!dirPath || !fs.existsSync(dirPath)) throw new Error('Thư mục truyện không tồn tại.');
  const files = fs
    .readdirSync(dirPath)
    .filter((f) => /\.(png|jpe?g|webp)$/i.test(f))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map((f) => ({
      name: f,
      path: path.join(dirPath, f),
    }));
  return { dirPath, images: files };
}

module.exports = {
  ocrAndTranslateComic,
  saveComicExport,
  listFolderImages,
};
