const { loadSettings } = require('./config');
const { glossaryPrompt, protectTerms, enforceTargets } = require('./glossary');
const { recordUsage, estimateTokens } = require('./usage');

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
  const um = data.usageMetadata || null;
  return {
    text: (data.candidates?.[0]?.content?.parts?.[0]?.text || '').trim(),
    usage: um
      ? { inputTokens: um.promptTokenCount, outputTokens: (um.candidatesTokenCount || 0) + (um.thoughtsTokenCount || 0) }
      : null,
  };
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
  const u = data.usage || null;
  return {
    text: (data.content?.map((c) => c.text || '').join('') || '').trim(),
    // Cache writes/reads are input tokens too (billed at different rates; counted at the base rate here).
    usage: u
      ? { inputTokens: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0), outputTokens: u.output_tokens }
      : null,
  };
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
  const u = data.usage || null;
  return {
    text: (data.choices?.[0]?.message?.content || '').trim(),
    usage: u && (u.prompt_tokens !== undefined || u.completion_tokens !== undefined)
      ? { inputTokens: u.prompt_tokens, outputTokens: u.completion_tokens }
      : null,
  };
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
  return {
    text: (data.response || '').trim(),
    usage: data.prompt_eval_count !== undefined || data.eval_count !== undefined
      ? { inputTokens: data.prompt_eval_count, outputTokens: data.eval_count }
      : null,
  };
}

async function generateText({ prompt, system = '', provider = 'auto', model = '', imageBase64 = '', mimeType = 'image/png' }) {
  const settings = loadSettings();
  const meta = pickProvider(settings, provider, Boolean(imageBase64));
  if (!meta) {
    throw new Error('Chưa cấu hình API Key cho AI provider nào (hỗ trợ Gemini, OpenAI, Claude, DeepSeek, Groq, OpenRouter, Ollama...). Vào Thiết lập chung để thêm.');
  }
  const useModel = model || (settings.activeAiProvider === meta.id && settings.activeAiModel) || meta.defaultModel;
  const apiKey = resolveKey(settings, meta.id);

  let result;
  if (meta.kind === 'gemini') {
    result = await callGemini({ apiKey, model: useModel, prompt, system, imageBase64, mimeType });
  } else if (meta.kind === 'anthropic') {
    result = await callAnthropic({ apiKey, model: useModel, prompt, system, imageBase64, mimeType });
  } else if (meta.kind === 'ollama') {
    result = await callOllama({ baseUrl: settings.ollamaBaseUrl, model: useModel, prompt, system, imageBase64 });
  } else if (meta.kind === 'lmstudio') {
    result = await callOpenAiCompatible({ baseUrl: settings.lmStudioBaseUrl, apiKey: 'lm-studio', model: useModel, prompt, system, imageBase64, mimeType });
  } else if (meta.kind === 'custom') {
    if (!settings.customBaseUrl) throw new Error('Chưa cấu hình Custom Base URL trong Thiết lập chung.');
    result = await callOpenAiCompatible({ baseUrl: settings.customBaseUrl, apiKey, model: useModel, prompt, system, imageBase64, mimeType });
  } else {
    result = await callOpenAiCompatible({ baseUrl: meta.baseUrl, apiKey, model: useModel, prompt, system, imageBase64, mimeType });
  }
  const text = result.text;
  const reported = result.usage;
  const usage = reported
    ? { inputTokens: Number(reported.inputTokens) || 0, outputTokens: Number(reported.outputTokens) || 0, estimated: false }
    : { inputTokens: estimateTokens(`${system}${prompt}`), outputTokens: estimateTokens(text), estimated: true };
  recordUsage({ provider: meta.id, model: useModel, kind: imageBase64 ? 'vision' : 'llm', ...usage });
  return { text, provider: meta.id, model: useModel, usage };
}

function mapLangCode(lang) {
  const l = String(lang || 'vi').toLowerCase();
  if (l.includes('viet') || l === 'vi') return 'vi';
  if (l.includes('eng') || l === 'en') return 'en';
  if (/spanish|español|espanol|tây ban nha|mexic|latin|^es(-|$)/.test(l)) return 'es';
  if (/portug|bồ đào nha|brazil|brasil|^pt(-|$)/.test(l)) return 'pt';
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

const LLM_BATCH_LINES = 40;

async function llmTranslateChunk(chunk, targetLang, providerId, scope, contextBefore) {
  const numbered = chunk.map((t, i) => `[${i}] ${t}`).join('\n');
  const ctx = contextBefore.length
    ? `\nPrevious lines (context only, do NOT translate or return them):\n${contextBefore.join('\n')}\n`
    : '';
  const prompt =
    `Translate each numbered line below into ${targetLang}. Keep natural conversational tone and keep character names consistent. ` +
    `Return ONLY a JSON array of translated strings in the exact same order and length (${chunk.length} items). No markdown fences.` +
    glossaryPrompt(chunk.join('\n'), scope) +
    ctx +
    `\n\n${numbered}`;
  const res = await generateText({ prompt, provider: providerId });
  const cleaned = res.text.replace(/```json|```/g, '').trim();
  const start = cleaned.indexOf('[');
  const end = cleaned.lastIndexOf(']');
  const parsed = JSON.parse(start >= 0 && end > start ? cleaned.slice(start, end + 1) : cleaned);
  if (!Array.isArray(parsed) || parsed.length !== chunk.length) {
    throw new Error(`LLM trả về ${Array.isArray(parsed) ? parsed.length : 0}/${chunk.length} dòng`);
  }
  return { lines: parsed.map(String), provider: res.provider };
}

async function googleTranslateLines(lines, targetLang, sourceLang, scope) {
  const guarded = protectTerms(lines.map((l) => String(l || '').replace(/\r?\n/g, ' ')), scope);
  const translated = await freeGoogleTranslate(guarded.lines.join('\n'), targetLang, sourceLang);
  const split = guarded.restore(translated.split(/\r?\n/));
  return lines.map((orig, i) => (split[i] !== undefined ? split[i].trim() : orig));
}

/**
 * Translate lines keeping the exact count. LLM providers get batches of 40 lines with the
 * glossary + a little preceding context; any batch that fails falls back to Google Translate
 * (with glossary terms protected) so long SRT files never fail as a whole.
 */
async function translateBatchLines(lines, targetLang = 'Vietnamese', provider = 'auto', sourceLang = 'auto', opts = {}) {
  if (!Array.isArray(lines) || lines.length === 0) return { lines: [], provider: 'none' };
  const scope = opts.scope || 'all';
  const settings = loadSettings();
  const meta = provider !== 'google-translate' ? pickProvider(settings, provider, false) : null;

  const out = new Array(lines.length);
  const usedProviders = new Set();
  for (let i = 0; i < lines.length; i += LLM_BATCH_LINES) {
    const chunk = lines.slice(i, i + LLM_BATCH_LINES).map((l) => String(l ?? ''));
    let done = null;
    if (meta) {
      try {
        const res = await llmTranslateChunk(chunk, targetLang, meta.id, scope, lines.slice(Math.max(0, i - 3), i));
        done = res.lines;
        usedProviders.add(res.provider);
      } catch {
        // fall back to Google for this chunk only
      }
    }
    if (!done) {
      done = await googleTranslateLines(chunk, targetLang, sourceLang, scope);
      usedProviders.add('google-translate');
    }
    for (let j = 0; j < chunk.length; j++) out[i + j] = done[j];
  }
  const final = enforceTargets(out, lines, scope);
  return { lines: final, provider: Array.from(usedProviders).join(' + ') || 'none' };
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
