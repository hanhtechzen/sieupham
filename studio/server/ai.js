const { loadSettings } = require('./config');

const AI_PROVIDERS = [
  { id: 'gemini', label: 'Google Gemini', defaultModel: 'gemini-2.0-flash', kind: 'gemini', vision: true },
  { id: 'openai', label: 'OpenAI', defaultModel: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1', kind: 'openai', vision: true },
  { id: 'anthropic', label: 'Anthropic Claude', defaultModel: 'claude-3-5-haiku-latest', kind: 'anthropic', vision: true },
  { id: 'deepseek', label: 'DeepSeek', defaultModel: 'deepseek-chat', baseUrl: 'https://api.deepseek.com/v1', kind: 'openai', vision: false },
  { id: 'groq', label: 'Groq', defaultModel: 'llama-3.3-70b-versatile', baseUrl: 'https://api.groq.com/openai/v1', kind: 'openai', vision: true },
  { id: 'openrouter', label: 'OpenRouter', defaultModel: 'google/gemini-2.0-flash-001', baseUrl: 'https://openrouter.ai/api/v1', kind: 'openai', vision: true },
  { id: 'qwen', label: 'Qwen (DashScope)', defaultModel: 'qwen-plus', baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', kind: 'openai', vision: true },
  { id: 'moonshot', label: 'Moonshot (Kimi)', defaultModel: 'moonshot-v1-8k', baseUrl: 'https://api.moonshot.cn/v1', kind: 'openai', vision: false },
  { id: 'xai', label: 'xAI (Grok)', defaultModel: 'grok-2-latest', baseUrl: 'https://api.x.ai/v1', kind: 'openai', vision: false },
  { id: 'mistral', label: 'Mistral AI', defaultModel: 'mistral-small-latest', baseUrl: 'https://api.mistral.ai/v1', kind: 'openai', vision: false },
  { id: 'siliconflow', label: 'SiliconFlow', defaultModel: 'Qwen/Qwen2.5-7B-Instruct', baseUrl: 'https://api.siliconflow.cn/v1', kind: 'openai', vision: false },
  { id: 'ollama', label: 'Ollama (Local)', defaultModel: 'qwen2.5:7b', kind: 'ollama', vision: true, local: true },
  { id: 'lmstudio', label: 'LM Studio (Local)', defaultModel: 'local-model', kind: 'lmstudio', vision: false, local: true },
  { id: 'custom', label: 'Custom OpenAI API', defaultModel: 'gpt-4o-mini', kind: 'custom', vision: true },
  { id: 'google-translate', label: 'Google Translate (Free)', defaultModel: 'gtx', kind: 'translate', vision: false, free: true },
];

function getProviderMeta(id) {
  return AI_PROVIDERS.find((p) => p.id === id) || null;
}

function resolveKey(settings, providerId) {
  const keys = settings.aiKeys || {};
  if (providerId === 'gemini') return keys.gemini || settings.geminiApiKey || '';
  if (providerId === 'openai') return keys.openai || settings.openaiApiKey || '';
  if (providerId === 'elevenlabs') return keys.elevenlabs || settings.elevenLabsApiKey || '';
  return keys[providerId] || '';
}

function listProviders() {
  const settings = loadSettings();
  return AI_PROVIDERS.map((p) => ({
    ...p,
    configured: Boolean(p.free || p.local || resolveKey(settings, p.id)),
  }));
}

function pickProvider(settings, requested, requireVision = false) {
  const candidates = [];
  if (requested && requested !== 'auto') candidates.push(requested);
  if (settings.activeAiProvider && settings.activeAiProvider !== 'auto') {
    candidates.push(settings.activeAiProvider);
  }
  for (const p of AI_PROVIDERS) {
    if (p.id !== 'google-translate' && !p.local) candidates.push(p.id);
  }
  for (const id of candidates) {
    const meta = getProviderMeta(id);
    if (!meta || meta.id === 'google-translate') continue;
    if (requireVision && !meta.vision) continue;
    if (meta.local) return meta;
    if (resolveKey(settings, id)) return meta;
  }
  return null;
}

async function callGemini({ apiKey, model, prompt, system, imageBase64, mimeType }) {
  const parts = [];
  if (system) parts.push({ text: `${system}\n\n${prompt}` });
  else parts.push({ text: prompt });
  if (imageBase64) {
    const clean = imageBase64.replace(/^data:image\/\w+;base64,/, '');
    parts.push({ inline_data: { mime_type: mimeType || 'image/png', data: clean } });
  }
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ contents: [{ parts }] }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || `Gemini HTTP ${res.status}`);
  return (data.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
}

async function callAnthropic({ apiKey, model, prompt, system, imageBase64, mimeType }) {
  const content = [];
  if (imageBase64) {
    const clean = imageBase64.replace(/^data:image\/\w+;base64,/, '');
    content.push({
      type: 'image',
      source: { type: 'base64', media_type: mimeType || 'image/png', data: clean },
    });
  }
  content.push({ type: 'text', text: prompt });
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      max_tokens: 2048,
      system: system || undefined,
      messages: [{ role: 'user', content }],
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || `Anthropic HTTP ${res.status}`);
  return (data.content?.map((c) => c.text || '').join('') || '').trim();
}

async function callOpenAiCompatible({ baseUrl, apiKey, model, prompt, system, imageBase64, mimeType }) {
  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  if (imageBase64) {
    const clean = imageBase64.replace(/^data:image\/\w+;base64,/, '');
    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: prompt },
        { type: 'image_url', image_url: { url: `data:${mimeType || 'image/png'};base64,${clean}` } },
      ],
    });
  } else {
    messages.push({ role: 'user', content: prompt });
  }
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const res = await fetch(`${cleanBase}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ model, messages }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || `API HTTP ${res.status}`);
  return (data.choices?.[0]?.message?.content || '').trim();
}

async function callOllama({ baseUrl, model, prompt, system, imageBase64 }) {
  const cleanBase = (baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const body = {
    model,
    prompt: system ? `${system}\n\n${prompt}` : prompt,
    stream: false,
  };
  if (imageBase64) {
    body.images = [imageBase64.replace(/^data:image\/\w+;base64,/, '')];
  }
  const res = await fetch(`${cleanBase}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `Ollama HTTP ${res.status}`);
  return (data.response || '').trim();
}

async function generateText({ prompt, system = '', provider = 'auto', model = '', imageBase64 = '', mimeType = 'image/png' }) {
  const settings = loadSettings();
  const meta = pickProvider(settings, provider, Boolean(imageBase64));
  if (!meta) {
    throw new Error('Chưa cấu hình API Key cho AI provider nào (hỗ trợ Gemini, OpenAI, Claude, DeepSeek, Groq, OpenRouter, Ollama...). Vào Thiết lập chung để thêm.');
  }
  const useModel = model || (settings.activeAiProvider === meta.id && settings.activeAiModel) || meta.defaultModel;
  const apiKey = resolveKey(settings, meta.id);

  let text = '';
  if (meta.kind === 'gemini') {
    text = await callGemini({ apiKey, model: useModel, prompt, system, imageBase64, mimeType });
  } else if (meta.kind === 'anthropic') {
    text = await callAnthropic({ apiKey, model: useModel, prompt, system, imageBase64, mimeType });
  } else if (meta.kind === 'ollama') {
    text = await callOllama({ baseUrl: settings.ollamaBaseUrl, model: useModel, prompt, system, imageBase64 });
  } else if (meta.kind === 'lmstudio') {
    text = await callOpenAiCompatible({ baseUrl: settings.lmStudioBaseUrl, apiKey: 'lm-studio', model: useModel, prompt, system, imageBase64, mimeType });
  } else if (meta.kind === 'custom') {
    if (!settings.customBaseUrl) throw new Error('Chưa cấu hình Custom Base URL trong Thiết lập chung.');
    text = await callOpenAiCompatible({ baseUrl: settings.customBaseUrl, apiKey, model: useModel, prompt, system, imageBase64, mimeType });
  } else {
    text = await callOpenAiCompatible({ baseUrl: meta.baseUrl, apiKey, model: useModel, prompt, system, imageBase64, mimeType });
  }
  return { text, provider: meta.id, model: useModel };
}

function mapLangCode(lang) {
  const l = String(lang || 'vi').toLowerCase();
  if (l.includes('viet') || l === 'vi') return 'vi';
  if (l.includes('eng') || l === 'en') return 'en';
  if (l.includes('zh') || l.includes('chin') || l.includes('trung')) return 'zh-CN';
  if (l.includes('ja') || l.includes('jap') || l.includes('nhật')) return 'ja';
  if (l.includes('ko') || l.includes('kor') || l.includes('hàn')) return 'ko';
  if (l.includes('th') || l.includes('thai')) return 'th';
  if (l.includes('fr')) return 'fr';
  return 'vi';
}

async function myMemoryTranslate(text, targetLang = 'vi', sourceLang = 'auto') {
  const tl = mapLangCode(targetLang).split('-')[0];
  const sl = sourceLang && sourceLang !== 'auto' ? mapLangCode(sourceLang).split('-')[0] : 'en';
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text.slice(0, 480))}&langpair=${encodeURIComponent(`${sl}|${tl}`)}`;
  const res = await fetch(url, { headers: { 'User-Agent': 'N3ONStudio/2.0' } });
  if (!res.ok) throw new Error(`MyMemory HTTP ${res.status}`);
  const data = await res.json();
  const translated = data?.responseData?.translatedText;
  if (!translated) throw new Error('MyMemory empty response');
  return translated;
}

async function freeGoogleTranslate(text, targetLang = 'vi', sourceLang = 'auto') {
  const tl = mapLangCode(targetLang);
  const sl = sourceLang && sourceLang !== 'auto' ? mapLangCode(sourceLang) : 'auto';
  const lines = String(text || '').split(/\r?\n/);
  const chunks = [];
  let cur = [];
  let curLen = 0;
  for (const line of lines) {
    if (curLen + line.length + 1 > 1400 && cur.length > 0) {
      chunks.push(cur.join('\n'));
      cur = [line];
      curLen = line.length;
    } else {
      cur.push(line);
      curLen += line.length + 1;
    }
  }
  if (cur.length > 0) chunks.push(cur.join('\n'));

  const out = [];
  for (const ch of chunks) {
    if (!ch.trim()) {
      out.push(ch);
      continue;
    }
    let translated = null;
    const endpoints = [
      `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(sl)}&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(ch)}`,
      `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=${encodeURIComponent(sl)}&tl=${encodeURIComponent(tl)}&q=${encodeURIComponent(ch)}`,
    ];
    for (const url of endpoints) {
      try {
        const res = await fetch(url, {
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36' },
        });
        if (!res.ok) continue;
        const data = await res.json();
        if (Array.isArray(data?.[0]) && Array.isArray(data[0][0])) {
          translated = data[0].map((seg) => seg?.[0] || '').join('');
          break;
        } else if (Array.isArray(data) && typeof data[0] === 'string') {
          translated = data.join('\n');
          break;
        } else if (Array.isArray(data?.[0]) && typeof data[0][0] === 'string') {
          translated = data[0][0];
          break;
        }
      } catch {
        // try next endpoint
      }
    }
    if (!translated) {
      // Fallback to MyMemory free translation API line-by-line
      const subLines = ch.split('\n');
      const mmOut = [];
      for (const slLine of subLines) {
        if (!slLine.trim()) {
          mmOut.push(slLine);
          continue;
        }
        mmOut.push(await myMemoryTranslate(slLine, targetLang, sourceLang));
      }
      translated = mmOut.join('\n');
    }
    out.push(translated);
  }
  return out.join('\n');
}

async function translateBatchLines(lines, targetLang = 'Vietnamese', provider = 'auto', sourceLang = 'auto') {
  if (!Array.isArray(lines) || lines.length === 0) return { lines: [], provider: 'none' };
  const settings = loadSettings();

  if (provider !== 'google-translate') {
    const meta = pickProvider(settings, provider, false);
    if (meta) {
      const numbered = lines.map((t, i) => `[${i}] ${t}`).join('\n');
      const prompt = `Translate each numbered line below into ${targetLang}. Keep natural conversational tone. Return ONLY a JSON array of translated strings in the exact same order and length (${lines.length} items). No markdown fences.\n\n${numbered}`;
      try {
        const res = await generateText({ prompt, provider: meta.id });
        const cleaned = res.text.replace(/```json|```/g, '').trim();
        const parsed = JSON.parse(cleaned);
        if (Array.isArray(parsed) && parsed.length === lines.length) {
          return { lines: parsed.map(String), provider: meta.id };
        }
      } catch {
        // fallback to Google Translate below
      }
    }
  }

  // Free Google Translate preserving line count via separator
  const joined = lines.map((l) => String(l || '').replace(/\r?\n/g, ' ')).join('\n');
  const translated = await freeGoogleTranslate(joined, targetLang, sourceLang);
  const split = translated.split(/\r?\n/);
  const result = lines.map((orig, i) => (split[i] !== undefined ? split[i].trim() : orig));
  return { lines: result, provider: 'google-translate' };
}

module.exports = {
  AI_PROVIDERS,
  listProviders,
  generateText,
  freeGoogleTranslate,
  translateBatchLines,
  resolveKey,
  mapLangCode,
};
