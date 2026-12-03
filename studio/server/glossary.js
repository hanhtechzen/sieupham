// Shared terminology glossary (character names, places, recurring terms) used by every
// translator in the studio: subtitle / SRT translation, AI dubbing and comic translation.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA_DIR, ensureDir } = require('./config');

const GLOSSARY_FILE = path.join(DATA_DIR, 'glossary.json');
const SCOPES = ['all', 'subtitle', 'comics'];

function readGlossary() {
  try {
    if (!fs.existsSync(GLOSSARY_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(GLOSSARY_FILE, 'utf8'));
    return Array.isArray(parsed?.entries) ? parsed.entries : [];
  } catch {
    return [];
  }
}

function writeGlossary(entries) {
  ensureDir(DATA_DIR);
  const tmp = `${GLOSSARY_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, entries }, null, 2), 'utf8');
  fs.renameSync(tmp, GLOSSARY_FILE);
}

function cleanEntry(e) {
  const source = String(e?.source || '').trim().slice(0, 200);
  const target = String(e?.target || '').trim().slice(0, 200);
  if (!source || !target) throw new Error('Thuật ngữ cần có cả từ gốc và bản dịch.');
  return {
    id: e?.id || `gl_${crypto.randomBytes(4).toString('hex')}`,
    source,
    target,
    note: String(e?.note || '').trim().slice(0, 300),
    scope: SCOPES.includes(e?.scope) ? e.scope : 'all',
    caseSensitive: Boolean(e?.caseSensitive),
    updatedAt: new Date().toISOString(),
  };
}

function upsertEntry(raw) {
  const entry = cleanEntry(raw);
  const all = readGlossary();
  const idx = all.findIndex((x) => x.id === entry.id);
  if (idx >= 0) all[idx] = entry;
  else all.unshift(entry);
  writeGlossary(all);
  return entry;
}

function deleteEntry(id) {
  const all = readGlossary();
  const next = all.filter((x) => x.id !== id);
  writeGlossary(next);
  return next.length !== all.length;
}

/** Replace the whole glossary (import). Accepts entries array or "source = target" lines. */
function importEntries(input, { replace = false } = {}) {
  let rows = [];
  if (Array.isArray(input)) rows = input;
  else {
    rows = String(input || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
      .map((l) => {
        const m = l.split(/\s*(?:=>|->|=|\t|\|)\s*/);
        return { source: m[0], target: m[1], note: m[2] || '' };
      });
  }
  const cleaned = [];
  for (const r of rows) {
    try {
      cleaned.push(cleanEntry({ ...r, id: undefined }));
    } catch {
      // skip invalid rows
    }
  }
  const base = replace ? [] : readGlossary();
  const bySource = new Map(base.map((e) => [e.source.toLowerCase() + '|' + e.scope, e]));
  for (const e of cleaned) bySource.set(e.source.toLowerCase() + '|' + e.scope, e);
  const merged = Array.from(bySource.values());
  writeGlossary(merged);
  return { imported: cleaned.length, total: merged.length };
}

function entriesFor(scope = 'all') {
  return readGlossary().filter((e) => e.scope === 'all' || scope === 'all' || e.scope === scope);
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Only the terms that actually occur in the given text (keeps LLM prompts short). */
function relevantEntries(text, scope = 'all') {
  const hay = String(text || '');
  const lower = hay.toLowerCase();
  return entriesFor(scope).filter((e) => (e.caseSensitive ? hay.includes(e.source) : lower.includes(e.source.toLowerCase())));
}

/** Instruction block appended to LLM translation prompts. Empty string when nothing applies. */
function glossaryPrompt(text, scope = 'all') {
  const rel = relevantEntries(text, scope);
  if (!rel.length) return '';
  const lines = rel.slice(0, 80).map((e) => `- "${e.source}" => "${e.target}"${e.note ? ` (${e.note})` : ''}`);
  return `\nMANDATORY GLOSSARY — always translate these terms exactly like this, keep names consistent:\n${lines.join('\n')}\n`;
}

/**
 * For machine translators without prompts (Google / MyMemory / M2M100): swap each glossary
 * term for an opaque token before translating, then put the target term back afterwards.
 */
function protectTerms(lines, scope = 'all') {
  const rel = relevantEntries(lines.join('\n'), scope).sort((a, b) => b.source.length - a.source.length);
  if (!rel.length) return { lines, restore: (out) => out, count: 0 };
  const tokens = rel.map((e, i) => ({ token: `ZXQ${i}Q`, entry: e }));
  const protectedLines = lines.map((line) => {
    let out = String(line || '');
    for (const { token, entry } of tokens) {
      out = out.replace(new RegExp(escapeRe(entry.source), entry.caseSensitive ? 'g' : 'gi'), token);
    }
    return out;
  });
  const restore = (outLines) =>
    outLines.map((line) => {
      let out = String(line || '');
      for (const { token, entry } of tokens) {
        // Translators sometimes insert spaces or change case inside the token.
        out = out.replace(new RegExp(token.split('').join('\\s*'), 'gi'), entry.target);
      }
      return out;
    });
  return { lines: protectedLines, restore, count: rel.length };
}

/** Final pass: make sure untranslated source terms that slipped through become the target term. */
function enforceTargets(lines, sourceLines, scope = 'all') {
  const rel = relevantEntries(sourceLines.join('\n'), scope);
  if (!rel.length) return lines;
  return lines.map((line) => {
    let out = String(line || '');
    for (const e of rel) {
      if (e.source.toLowerCase() === e.target.toLowerCase()) continue;
      out = out.replace(new RegExp(escapeRe(e.source), e.caseSensitive ? 'g' : 'gi'), e.target);
    }
    return out;
  });
}

module.exports = {
  readGlossary,
  upsertEntry,
  deleteEntry,
  importEntries,
  entriesFor,
  relevantEntries,
  glossaryPrompt,
  protectTerms,
  enforceTargets,
  GLOSSARY_SCOPES: SCOPES,
};
