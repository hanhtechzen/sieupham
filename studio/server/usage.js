/**
 * AI usage & cost tracking.
 *
 * recordUsage() aggregates calls per local day / provider / model / kind into
 * <DATA_DIR>/ai-usage.json (debounced writes, flushed on shutdown). Costs are computed at read
 * time from a default price table plus user overrides, so fixing a price re-prices history.
 */
const fs = require('fs');
const path = require('path');
const { DATA_DIR, ensureDir } = require('./config');
const { onShutdown } = require('./jobstore');

const USAGE_FILE = path.join(DATA_DIR, 'ai-usage.json');
const WRITE_DEBOUNCE_MS = 1500;
const MAX_DAYS_KEPT = 400;
const KINDS = ['llm', 'tts', 'stt', 'vision'];

/**
 * Default prices (USD). LLM/vision: per 1M input / output tokens. TTS: per 1k characters.
 * STT: per audio minute. `model` is a lowercase prefix (longest match wins); '*' = provider fallback.
 * These are public list prices at the time of writing — users can override any of them.
 */
const DEFAULT_PRICES = [
  // Google Gemini
  { provider: 'gemini', model: 'gemini-2.5-pro', input: 1.25, output: 10 },
  { provider: 'gemini', model: 'gemini-2.5-flash-lite', input: 0.1, output: 0.4 },
  { provider: 'gemini', model: 'gemini-2.5-flash', input: 0.3, output: 2.5 },
  { provider: 'gemini', model: 'gemini-2.0-flash-lite', input: 0.075, output: 0.3 },
  { provider: 'gemini', model: 'gemini-2.0-flash', input: 0.1, output: 0.4 },
  { provider: 'gemini', model: 'gemini-1.5-pro', input: 1.25, output: 5 },
  { provider: 'gemini', model: 'gemini-1.5-flash', input: 0.075, output: 0.3 },
  { provider: 'gemini', model: '*', input: 0.1, output: 0.4 },
  // OpenAI
  { provider: 'openai', model: 'gpt-4o-mini-tts', kind: 'tts', perKChars: 0.012 },
  { provider: 'openai', model: 'tts-1-hd', kind: 'tts', perKChars: 0.03 },
  { provider: 'openai', model: 'tts-1', kind: 'tts', perKChars: 0.015 },
  { provider: 'openai', model: '*', kind: 'tts', perKChars: 0.015 },
  { provider: 'openai', model: 'gpt-4o-mini-transcribe', kind: 'stt', perMinute: 0.003 },
  { provider: 'openai', model: 'gpt-4o-transcribe', kind: 'stt', perMinute: 0.006 },
  { provider: 'openai', model: 'whisper-1', kind: 'stt', perMinute: 0.006 },
  { provider: 'openai', model: '*', kind: 'stt', perMinute: 0.006 },
  { provider: 'openai', model: 'gpt-4o-mini', input: 0.15, output: 0.6 },
  { provider: 'openai', model: 'gpt-4o', input: 2.5, output: 10 },
  { provider: 'openai', model: 'gpt-4.1-nano', input: 0.1, output: 0.4 },
  { provider: 'openai', model: 'gpt-4.1-mini', input: 0.4, output: 1.6 },
  { provider: 'openai', model: 'gpt-4.1', input: 2, output: 8 },
  { provider: 'openai', model: 'gpt-5-nano', input: 0.05, output: 0.4 },
  { provider: 'openai', model: 'gpt-5-mini', input: 0.25, output: 2 },
  { provider: 'openai', model: 'gpt-5', input: 1.25, output: 10 },
  { provider: 'openai', model: 'o4-mini', input: 1.1, output: 4.4 },
  { provider: 'openai', model: 'o3-mini', input: 1.1, output: 4.4 },
  { provider: 'openai', model: 'o3', input: 2, output: 8 },
  { provider: 'openai', model: '*', input: 0.15, output: 0.6 },
  // Anthropic
  { provider: 'anthropic', model: 'claude-3-haiku', input: 0.25, output: 1.25 },
  { provider: 'anthropic', model: 'claude-3-5-haiku', input: 0.8, output: 4 },
  { provider: 'anthropic', model: 'claude-haiku-4-5', input: 1, output: 5 },
  { provider: 'anthropic', model: 'claude-haiku-5-5', input: 0.1, output: 0.5 },
  { provider: 'anthropic', model: 'claude-3-5-sonnet', input: 3, output: 15 },
  { provider: 'anthropic', model: 'claude-3-7-sonnet', input: 3, output: 15 },
  { provider: 'anthropic', model: 'claude-sonnet-4', input: 3, output: 15 },
  { provider: 'anthropic', model: 'claude-sonnet-5', input: 2, output: 10 },
  { provider: 'anthropic', model: 'claude-3-opus', input: 15, output: 75 },
  { provider: 'anthropic', model: 'claude-opus-4', input: 15, output: 75 },
  { provider: 'anthropic', model: 'claude-opus-4-5', input: 5, output: 25 },
  { provider: 'anthropic', model: 'claude-opus-4-6', input: 5, output: 25 },
  { provider: 'anthropic', model: 'claude-opus-4-7', input: 5, output: 25 },
  { provider: 'anthropic', model: 'claude-opus-4-8', input: 5, output: 25 },
  { provider: 'anthropic', model: 'claude-opus-5', input: 5, output: 25 },
  { provider: 'anthropic', model: 'claude-opus-5-5', input: 4, output: 20 },
  { provider: 'anthropic', model: 'claude-fable-5', input: 10, output: 50 },
  { provider: 'anthropic', model: 'claude-fable-5-2', input: 8, output: 40 },
  { provider: 'anthropic', model: '*', input: 3, output: 15 },
  // OpenAI-compatible clouds
  { provider: 'deepseek', model: 'deepseek-reasoner', input: 0.55, output: 2.19 },
  { provider: 'deepseek', model: '*', input: 0.27, output: 1.1 },
  { provider: 'groq', model: 'llama-3.1-8b', input: 0.05, output: 0.08 },
  { provider: 'groq', model: '*', input: 0.59, output: 0.79 },
  { provider: 'qwen', model: 'qwen-turbo', input: 0.05, output: 0.2 },
  { provider: 'qwen', model: 'qwen-max', input: 1.6, output: 6.4 },
  { provider: 'qwen', model: '*', input: 0.4, output: 1.2 },
  { provider: 'moonshot', model: 'kimi-k2', input: 0.6, output: 2.5 },
  { provider: 'moonshot', model: '*', input: 1.65, output: 1.65 },
  { provider: 'xai', model: 'grok-3-mini', input: 0.3, output: 0.5 },
  { provider: 'xai', model: 'grok-3', input: 3, output: 15 },
  { provider: 'xai', model: 'grok-4', input: 3, output: 15 },
  { provider: 'xai', model: '*', input: 2, output: 10 },
  { provider: 'mistral', model: 'mistral-medium', input: 0.4, output: 2 },
  { provider: 'mistral', model: 'mistral-large', input: 2, output: 6 },
  { provider: 'mistral', model: '*', input: 0.2, output: 0.6 },
  { provider: 'siliconflow', model: 'qwen/qwen2.5-7b-instruct', input: 0, output: 0 },
  // Local / free
  { provider: 'ollama', model: '*', input: 0, output: 0, perKChars: 0, perMinute: 0 },
  { provider: 'lmstudio', model: '*', input: 0, output: 0, perKChars: 0, perMinute: 0 },
  { provider: 'local', model: '*', input: 0, output: 0, perKChars: 0, perMinute: 0 },
  { provider: 'google-translate', model: '*', input: 0, output: 0 },
  { provider: 'edge', model: '*', kind: 'tts', perKChars: 0 },
  { provider: 'capcut', model: '*', kind: 'tts', perKChars: 0 },
  { provider: 'sapi', model: '*', kind: 'tts', perKChars: 0 },
  { provider: 'whisper-local', model: '*', kind: 'stt', perMinute: 0 },
  // ElevenLabs (TTS / voice clone)
  { provider: 'elevenlabs', model: '*', kind: 'tts', perKChars: 0.3 },
];

// OpenRouter model ids are "<vendor>/<model>": price them like the vendor's own API.
const OPENROUTER_VENDORS = { google: 'gemini', openai: 'openai', anthropic: 'anthropic', deepseek: 'deepseek', 'x-ai': 'xai', mistralai: 'mistral', qwen: 'qwen', moonshotai: 'moonshot' };

let state = null;
let writeTimer = null;

function emptyState() {
  return { version: 1, days: {}, prices: {}, monthlyBudgetUsd: 0 };
}

function loadState() {
  if (state) return state;
  try {
    const raw = JSON.parse(fs.readFileSync(USAGE_FILE, 'utf8'));
    state = {
      ...emptyState(),
      ...raw,
      days: raw && typeof raw.days === 'object' && raw.days ? raw.days : {},
      prices: raw && typeof raw.prices === 'object' && raw.prices ? raw.prices : {},
    };
  } catch {
    state = emptyState();
  }
  return state;
}

function flushUsage() {
  if (writeTimer) {
    clearTimeout(writeTimer);
    writeTimer = null;
  }
  if (!state) return;
  try {
    ensureDir(DATA_DIR);
    const tmp = `${USAGE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, USAGE_FILE);
  } catch (err) {
    console.error(`[usage] Không ghi được ai-usage.json: ${err.message}`);
  }
}

function scheduleWrite() {
  if (writeTimer) return;
  writeTimer = setTimeout(() => {
    writeTimer = null;
    flushUsage();
  }, WRITE_DEBOUNCE_MS);
  if (typeof writeTimer.unref === 'function') writeTimer.unref();
}

onShutdown(flushUsage);
process.on('exit', () => {
  if (writeTimer) flushUsage();
});

function localDateKey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function pruneOldDays(s) {
  const keys = Object.keys(s.days).sort();
  while (keys.length > MAX_DAYS_KEPT) delete s.days[keys.shift()];
}

/**
 * Record one AI call (or a batch of them via `requests`).
 * @param {{ provider: string, model?: string, kind?: 'llm'|'tts'|'stt'|'vision', inputTokens?: number,
 *   outputTokens?: number, characters?: number, seconds?: number, estimated?: boolean, requests?: number, at?: Date }} u
 */
function recordUsage(u = {}) {
  try {
    const provider = String(u.provider || '').trim();
    if (!provider) return;
    const model = String(u.model || '').trim() || '-';
    const kind = KINDS.includes(u.kind) ? u.kind : 'llm';
    const s = loadState();
    const day = localDateKey(u.at instanceof Date ? u.at : new Date());
    const bucket = (s.days[day] = s.days[day] || {});
    const key = `${provider}|${model}|${kind}`;
    const row = (bucket[key] = bucket[key] || {
      provider, model, kind, requests: 0, inputTokens: 0, outputTokens: 0, characters: 0, seconds: 0, estimatedRequests: 0,
    });
    const reqs = Math.max(1, Math.round(Number(u.requests) || 1));
    row.requests += reqs;
    row.inputTokens += Math.round(num(u.inputTokens));
    row.outputTokens += Math.round(num(u.outputTokens));
    row.characters += Math.round(num(u.characters));
    row.seconds = Number((row.seconds + num(u.seconds)).toFixed(2));
    if (u.estimated) row.estimatedRequests += reqs;
    pruneOldDays(s);
    scheduleWrite();
  } catch (err) {
    // Usage tracking must never break the AI call that reports it.
    console.error(`[usage] recordUsage lỗi: ${err.message}`);
  }
}

function findDefaultPrice(provider, model, kind) {
  const m = String(model || '').toLowerCase();
  const wantKind = kind === 'vision' ? 'llm' : kind;
  const candidates = DEFAULT_PRICES.filter((p) => p.provider === provider && (p.kind || 'llm') === wantKind);
  let best = null;
  for (const p of candidates) {
    if (p.model === '*') continue;
    if (m.startsWith(p.model) && (!best || p.model.length > best.model.length)) best = p;
  }
  if (best) return best;
  // Local providers price every kind at 0 through their '*' row.
  return candidates.find((p) => p.model === '*') ||
    DEFAULT_PRICES.find((p) => p.provider === provider && p.model === '*' && !p.kind && ['ollama', 'lmstudio', 'local'].includes(provider)) ||
    null;
}

/** Effective price for a row: user override (provider/model, then provider/*) > default table. */
function priceFor(provider, model, kind) {
  const s = loadState();
  const over = s.prices[`${provider}/${model}`] || s.prices[`${provider}/*`];
  if (over) return { ...over, source: 'override' };
  let def = findDefaultPrice(provider, model, kind);
  if (!def && provider === 'openrouter' && String(model).includes('/')) {
    const [vendor, ...rest] = String(model).split('/');
    const mapped = OPENROUTER_VENDORS[vendor.toLowerCase()];
    if (mapped) def = findDefaultPrice(mapped, rest.join('/').replace(/\./g, '-'), kind);
  }
  if (!def) return null;
  const { provider: _p, model: _m, kind: _k, ...prices } = def;
  return { ...prices, source: 'default' };
}

function costOf(row, price) {
  if (!price) return 0;
  return (
    (row.inputTokens / 1e6) * (Number(price.input) || 0) +
    (row.outputTokens / 1e6) * (Number(price.output) || 0) +
    (row.characters / 1000) * (Number(price.perKChars) || 0) +
    (row.seconds / 60) * (Number(price.perMinute) || 0)
  );
}

function round6(n) {
  return Number(n.toFixed(6));
}

/**
 * Aggregated usage for the last `days` days (today included).
 */
function getUsageSummary({ days = 30 } = {}) {
  const s = loadState();
  const span = Math.max(1, Math.min(MAX_DAYS_KEPT, Math.round(Number(days) || 30)));
  const today = new Date();
  const dayKeys = [];
  for (let i = span - 1; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    dayKeys.push(localDateKey(d));
  }
  const monthPrefix = localDateKey(today).slice(0, 7);

  const perDay = [];
  const perRow = new Map();
  const totals = { requests: 0, inputTokens: 0, outputTokens: 0, characters: 0, seconds: 0, costUsd: 0, estimatedRequests: 0 };
  const priceCache = new Map();
  const price = (r) => {
    const k = `${r.provider}|${r.model}|${r.kind}`;
    if (!priceCache.has(k)) priceCache.set(k, priceFor(r.provider, r.model, r.kind));
    return priceCache.get(k);
  };

  for (const day of dayKeys) {
    const bucket = s.days[day] || {};
    const d = { date: day, requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
    for (const r of Object.values(bucket)) {
      const c = costOf(r, price(r));
      d.requests += r.requests;
      d.inputTokens += r.inputTokens;
      d.outputTokens += r.outputTokens;
      d.costUsd += c;
      const k = `${r.provider}|${r.model}|${r.kind}`;
      const agg = perRow.get(k) || { provider: r.provider, model: r.model, kind: r.kind, requests: 0, inputTokens: 0, outputTokens: 0, characters: 0, seconds: 0, estimatedRequests: 0, costUsd: 0 };
      agg.requests += r.requests;
      agg.inputTokens += r.inputTokens;
      agg.outputTokens += r.outputTokens;
      agg.characters += r.characters;
      agg.seconds += r.seconds;
      agg.estimatedRequests += r.estimatedRequests || 0;
      agg.costUsd += c;
      perRow.set(k, agg);
      totals.requests += r.requests;
      totals.inputTokens += r.inputTokens;
      totals.outputTokens += r.outputTokens;
      totals.characters += r.characters;
      totals.seconds += r.seconds;
      totals.estimatedRequests += r.estimatedRequests || 0;
      totals.costUsd += c;
    }
    d.costUsd = round6(d.costUsd);
    perDay.push(d);
  }

  // Month-to-date is independent of the requested window (budget warning).
  let monthCost = 0;
  for (const [day, bucket] of Object.entries(s.days)) {
    if (!day.startsWith(monthPrefix)) continue;
    for (const r of Object.values(bucket)) monthCost += costOf(r, price(r));
  }
  const budget = Number(s.monthlyBudgetUsd) || 0;

  const rows = Array.from(perRow.values())
    .map((r) => {
      const p = price(r);
      return { ...r, seconds: Number(r.seconds.toFixed(2)), costUsd: round6(r.costUsd), price: p, priced: Boolean(p) };
    })
    .sort((a, b) => b.costUsd - a.costUsd || b.requests - a.requests);

  const providerTotals = new Map();
  for (const r of rows) {
    const t = providerTotals.get(r.provider) || { provider: r.provider, requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
    t.requests += r.requests;
    t.inputTokens += r.inputTokens;
    t.outputTokens += r.outputTokens;
    t.costUsd = round6(t.costUsd + r.costUsd);
    providerTotals.set(r.provider, t);
  }

  return {
    days: span,
    from: dayKeys[0],
    to: dayKeys[dayKeys.length - 1],
    totals: { ...totals, seconds: Number(totals.seconds.toFixed(2)), costUsd: round6(totals.costUsd) },
    perDay,
    perProvider: Array.from(providerTotals.values()).sort((a, b) => b.costUsd - a.costUsd),
    perModel: rows,
    month: {
      month: monthPrefix,
      costUsd: round6(monthCost),
      budgetUsd: budget,
      pct: budget > 0 ? Math.round((monthCost / budget) * 1000) / 10 : 0,
      overBudget: budget > 0 && monthCost >= budget,
      nearBudget: budget > 0 && monthCost >= budget * 0.8,
    },
    prices: { overrides: { ...s.prices } },
  };
}

function cleanPrice(p) {
  const out = {};
  for (const k of ['input', 'output', 'perKChars', 'perMinute']) {
    if (p && p[k] !== undefined && p[k] !== null && p[k] !== '') {
      const n = Number(p[k]);
      if (!Number.isFinite(n) || n < 0) throw new Error(`Giá "${k}" không hợp lệ.`);
      out[k] = n;
    }
  }
  return out;
}

/**
 * Update price overrides and/or the monthly budget.
 * body: { prices?: { 'provider/model' | 'provider/*': { input?, output?, perKChars?, perMinute? } | null }, monthlyBudgetUsd?: number }
 */
function updatePrices(body = {}) {
  const s = loadState();
  if (body.prices && typeof body.prices === 'object') {
    for (const [key, val] of Object.entries(body.prices)) {
      if (!/^[\w.\-:]+\/.+$/.test(key)) throw new Error(`Khoá giá "${key}" phải có dạng nhà_cung_cấp/model.`);
      if (val === null) {
        delete s.prices[key];
        continue;
      }
      const cleaned = cleanPrice(val);
      if (Object.keys(cleaned).length === 0) delete s.prices[key];
      else s.prices[key] = cleaned;
    }
  }
  if (body.monthlyBudgetUsd !== undefined) {
    const b = Number(body.monthlyBudgetUsd);
    if (!Number.isFinite(b) || b < 0) throw new Error('Ngân sách tháng không hợp lệ.');
    s.monthlyBudgetUsd = b;
  }
  flushUsage();
  return { prices: { ...s.prices }, monthlyBudgetUsd: s.monthlyBudgetUsd };
}

/** Clears recorded usage (price overrides and budget are kept). */
function resetUsage() {
  const s = loadState();
  s.days = {};
  flushUsage();
  return { ok: true };
}

/** Rough token estimate when an API does not report usage (≈ 4 chars per token). */
function estimateTokens(text) {
  return Math.ceil(String(text || '').length / 4);
}

module.exports = {
  USAGE_FILE,
  DEFAULT_PRICES,
  recordUsage,
  getUsageSummary,
  updatePrices,
  resetUsage,
  priceFor,
  estimateTokens,
  flushUsage,
};
