// One place that knows the studio's output languages: how users / LLMs name them, the code each
// translator needs, and which neural voices can speak them. Translation, TTS, Review and AI dubbing
// all resolve languages through here, so choosing "Tây Ban Nha" never ends up read by a Vietnamese voice.

const LANGUAGES = [
  {
    key: 'vi', label: 'Tiếng Việt', llmName: 'Vietnamese', translateCode: 'vi',
    match: /viet|việt|^vi(-|$)/,
    voices: { female: 'vi-VN-HoaiMyNeural', male: 'vi-VN-NamMinhNeural' },
  },
  {
    key: 'en', label: 'English', llmName: 'English', translateCode: 'en',
    match: /english|tiếng anh|^anh$|^en(-|$)/,
    voices: { female: 'en-US-JennyNeural', male: 'en-US-GuyNeural' },
  },
  {
    key: 'es-MX', label: 'Español (Latinoamérica)', llmName: 'Spanish (Latin America)', translateCode: 'es',
    match: /mexic|latin|latam|mỹ latinh|^es-(mx|419|us)/,
    voices: { female: 'es-MX-DaliaNeural', male: 'es-MX-JorgeNeural' },
  },
  {
    key: 'es', label: 'Español (España)', llmName: 'Spanish (Spain)', translateCode: 'es',
    match: /spanish|español|espanol|tây ban nha|^es(-|$)/,
    voices: { female: 'es-ES-ElviraNeural', male: 'es-ES-AlvaroNeural' },
  },
  {
    key: 'pt-BR', label: 'Português (Brasil)', llmName: 'Brazilian Portuguese', translateCode: 'pt',
    match: /portug|bồ đào nha|brazil|brasil|^pt(-|$)/,
    voices: { female: 'pt-BR-FranciscaNeural', male: 'pt-BR-AntonioNeural' },
  },
  {
    key: 'zh', label: '中文', llmName: 'Simplified Chinese', translateCode: 'zh-CN',
    match: /chinese|trung|中文|汉语|^zh/,
    voices: { female: 'zh-CN-XiaoxiaoNeural', male: 'zh-CN-YunxiNeural' },
  },
  {
    key: 'ja', label: '日本語', llmName: 'Japanese', translateCode: 'ja',
    match: /japan|nhật|nhat|日本|^ja(-|$)/,
    voices: { female: 'ja-JP-NanamiNeural', male: 'ja-JP-KeitaNeural' },
  },
  {
    key: 'ko', label: '한국어', llmName: 'Korean', translateCode: 'ko',
    match: /korea|hàn|한국|^ko(-|$)/,
    voices: { female: 'ko-KR-SunHiNeural', male: 'ko-KR-InJoonNeural' },
  },
];

/** Language entry for a free-form name / code ("Tiếng Tây Ban Nha", "Spanish", "pt-BR"…). Defaults to Vietnamese. */
function findLanguage(nameOrCode) {
  const t = String(nameOrCode || '').trim().toLowerCase();
  if (!t) return LANGUAGES[0];
  return LANGUAGES.find((l) => l.match.test(t)) || LANGUAGES[0];
}

/** Locale prefix of an Edge voice id ("es-MX-DaliaNeural" -> "es-mx"). */
function edgeVoiceLocale(voice) {
  const m = String(voice || '').match(/^([a-z]{2,3})-([A-Za-z]{2,4})-/);
  return m ? `${m[1]}-${m[2]}`.toLowerCase() : '';
}

/** Language key a voice speaks, or '' when unknown / multilingual (clone, ElevenLabs, OpenAI…). */
function voiceLanguageKey(voice, catalog) {
  const v = String(voice || '');
  const capcut = (catalog?.capcut || []).find((p) => p.id === v);
  const base = capcut ? capcut.baseVoice : v;
  const loc = edgeVoiceLocale(base);
  if (loc) {
    if (loc === 'es-mx' || loc === 'es-us') return 'es-MX';
    if (loc.startsWith('es-')) return 'es';
    if (loc.startsWith('pt-')) return 'pt-BR';
    return loc.split('-')[0];
  }
  const google = (catalog?.google || []).find((g) => g.id === v);
  if (google) return findLanguage(google.id).key;
  return '';
}

function sameLanguage(a, b) {
  if (a === b) return true;
  // Spain / Latin-America Spanish voices are close enough when the user picked one explicitly.
  return a.startsWith('es') && b.startsWith('es');
}

/** Gender of a known neural voice ('female' | 'male' | 'unknown'). */
function voiceGender(voice, catalog) {
  const v = String(voice || '');
  const capcut = (catalog?.capcut || []).find((p) => p.id === v);
  const base = capcut ? capcut.baseVoice : v;
  for (const l of LANGUAGES) {
    if (l.voices.female === base) return 'female';
    if (l.voices.male === base) return 'male';
  }
  if (/HoaiMy|Jenny|Aria|Xiaoxiao|Nanami|SunHi|Elvira|Dalia|Francisca/.test(base)) return 'female';
  if (/NamMinh|Guy|Yunxi|Keita|InJoon|Alvaro|Jorge|Antonio/.test(base)) return 'male';
  return 'unknown';
}

/** Default Edge voice for a language and gender. */
function voiceForLanguage(nameOrCode, gender = 'female') {
  const lang = findLanguage(nameOrCode);
  return gender === 'male' ? lang.voices.male : lang.voices.female;
}

/**
 * Make sure the voice can speak the target language. Clone profiles and multilingual engines
 * (ElevenLabs, OpenAI) are kept; a voice tied to another language (e.g. the default Vietnamese
 * CapCut voice with Spanish text) is swapped for the target language's Edge voice of the same gender.
 */
function resolveVoiceForLanguage({ targetLang, voice, provider, voiceProfileId, catalog }) {
  if (voiceProfileId || provider === 'clone' || provider === 'elevenlabs' || provider === 'openai') {
    return { voice, provider, changed: false };
  }
  if (!targetLang) return { voice, provider, changed: false };
  const want = findLanguage(targetLang).key;
  const have = voiceLanguageKey(voice, catalog);
  if (have && sameLanguage(have, want)) return { voice, provider, changed: false };
  if (!have && provider === 'local') return { voice, provider, changed: false };
  const gender = voiceGender(voice, catalog);
  return {
    voice: voiceForLanguage(want, gender === 'male' ? 'male' : 'female'),
    provider: 'edge',
    changed: true,
  };
}

/** Options for language pickers in the UI. */
function languageOptions() {
  return LANGUAGES.map((l) => ({ key: l.key, label: l.label, llmName: l.llmName }));
}

module.exports = {
  LANGUAGES,
  findLanguage,
  voiceForLanguage,
  voiceLanguageKey,
  voiceGender,
  resolveVoiceForLanguage,
  languageOptions,
};
