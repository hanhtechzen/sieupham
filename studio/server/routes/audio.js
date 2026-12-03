// Audio tools: vocal/background separation, speaker detection, karaoke captions.
const fs = require('fs');
const { separateAudio, separationCapabilities } = require('../audio_separation');
const { detectSpeakers } = require('../diarize');
const { createKaraokeSubtitle } = require('../karaoke');
const { probeLocalAiCapabilities } = require('../voiceover');

module.exports = (app) => {
  // What would run right now, so the UI can tell the user which tier they get.
  app.get('/api/audio/capabilities', async (_req, res) => {
    try {
      const sep = await separationCapabilities();
      const caps = await probeLocalAiCapabilities();
      const diarization = caps.resemblyzer
        ? 'resemblyzer'
        : caps.speechbrain
          ? 'speechbrain'
          : caps.numpy
            ? 'mfcc-pitch-kmeans'
            : sep.ffmpeg
              ? 'pitch-gender-split'
              : 'none';
      res.json({
        ffmpeg: sep.ffmpeg,
        separation: sep.tier,
        diarization,
        wordTimestamps: caps.faster_whisper ? 'faster-whisper' : 'openai-api-or-approximate',
        modules: {
          demucs: Boolean(caps.demucs),
          numpy: Boolean(caps.numpy),
          resemblyzer: Boolean(caps.resemblyzer),
          speechbrain: Boolean(caps.speechbrain),
          faster_whisper: Boolean(caps.faster_whisper),
        },
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // { filePath, outputDir?, useDemucs? } -> { backgroundPath, vocalsPath?, provider, approximate, message?, notes }
  app.post('/api/audio/separate', async (req, res) => {
    try {
      const { filePath, outputDir, useDemucs } = req.body || {};
      res.json(await separateAudio({ filePath, outputDir, useDemucs: useDemucs !== false }));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // { filePath, srt? | cues?[{startSec,endSec}], maxSpeakers? } -> { labels, speakers, provider, notes }
  app.post('/api/audio/diarize', async (req, res) => {
    try {
      const { filePath, srt, cues, maxSpeakers } = req.body || {};
      let list = Array.isArray(cues) ? cues : [];
      if (!list.length && srt) {
        const { parseSrtCues } = require('../karaoke');
        list = parseSrtCues(srt).map((c) => ({ startSec: c.start, endSec: c.end, text: c.text }));
      }
      if (!filePath || !fs.existsSync(filePath)) throw new Error('Tệp media không tồn tại.');
      res.json(await detectSpeakers({ mediaPath: filePath, cues: list, maxSpeakers }));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // { filePath | srt | words, style: 'karaoke'|'pop', fontName, fontSize, primaryColor, highlightColor,
  //   outlineColor, maxWordsPerLine, marginV, aspect: '16:9'|'9:16', uppercase, karaokeMode: 'fill'|'instant' }
  // -> { path, name, style, timing: 'whisper'|'words'|'approximate', note?, lineCount, wordCount }
  app.post('/api/subtitles/karaoke', async (req, res) => {
    try {
      res.json(await createKaraokeSubtitle(req.body || {}));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
};
