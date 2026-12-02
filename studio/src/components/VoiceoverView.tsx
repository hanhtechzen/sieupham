import { useEffect, useState } from 'react';
import { Mic, Languages, Save, FileAudio } from 'lucide-react';
import { api, DownloadedFile } from '../api';

const SAMPLE_SRT = `1
00:00:00,000 --> 00:00:03,000
Welcome to N3ON Studio.

2
00:00:03,200 --> 00:00:06,500
Create, translate, and render videos in one place.`;

export function VoiceoverView() {
  const [text, setText] = useState('Xin chào Operator, đây là bản lồng tiếng thử nghiệm từ N3ON Studio.');
  const [provider, setProvider] = useState<'local' | 'openai' | 'elevenlabs'>('local');
  const [voice, setVoice] = useState('alloy');
  const [rate, setRate] = useState(0);
  const [ttsPath, setTtsPath] = useState<string | null>(null);
  const [ttsResult, setTtsResult] = useState<string | null>(null);
  const [ttsBusy, setTtsBusy] = useState(false);

  const [mediaFiles, setMediaFiles] = useState<DownloadedFile[]>([]);
  const [transcribeFile, setTranscribeFile] = useState('');
  const [srtName, setSrtName] = useState('subtitle_vi.srt');
  const [srtContent, setSrtContent] = useState(SAMPLE_SRT);
  const [targetLang, setTargetLang] = useState('Vietnamese');
  const [srtMsg, setSrtMsg] = useState<string | null>(null);
  const [srtBusy, setSrtBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api.listFiles().then((r) => {
      setMediaFiles(r.files);
      if (r.files.length > 0) setTranscribeFile(r.files[0].path);
    }).catch(() => {});
  }, []);

  const handleGenerateTts = async () => {
    setErr(null);
    setTtsResult(null);
    setTtsBusy(true);
    try {
      const res = await api.generateTts({ text, provider, voice, rate });
      setTtsPath(res.path);
      setTtsResult(`Đã tạo file (${res.provider}): ${res.path}`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Lỗi tạo voiceover.');
    } finally {
      setTtsBusy(false);
    }
  };

  const handleTranscribe = async () => {
    if (!transcribeFile) return;
    setErr(null);
    setSrtMsg(null);
    setSrtBusy(true);
    try {
      const res = await api.transcribeMedia(transcribeFile);
      setSrtContent(res.srt);
      setSrtMsg(`Đã tách phụ đề tự động bằng ${res.provider}.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Lỗi tách phụ đề.');
    } finally {
      setSrtBusy(false);
    }
  };

  const handleTranslateSrt = async () => {
    setErr(null);
    setSrtMsg(null);
    setSrtBusy(true);
    try {
      const res = await api.translateSrt({ content: srtContent, targetLang });
      setSrtContent(res.translated);
      setSrtMsg(`Đã dịch phụ đề bằng ${res.provider}.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Lỗi dịch phụ đề.');
    } finally {
      setSrtBusy(false);
    }
  };

  const handleSaveSrt = async () => {
    setErr(null);
    setSrtMsg(null);
    try {
      const res = await api.saveSrt({ filename: srtName, content: srtContent });
      setSrtMsg(`Đã lưu ${res.name} vào ${res.path} (có thể chọn ngay trong Video Editor).`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Lỗi lưu file .srt.');
    }
  };

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">AI Voiceover & Subtitles</h1>
          <p className="page-desc">Tạo giọng đọc AI (Windows SAPI offline / OpenAI / ElevenLabs), nghe thử ngay, tách & dịch phụ đề .srt.</p>
        </div>
      </div>

      {err && <div className="err-text">{err}</div>}

      <div className="card">
        <h2 className="card-title">1. Tạo Voiceover (Text-to-Speech)</h2>
        <div className="row" style={{ marginBottom: 10 }}>
          <select className="select" value={provider} onChange={(e) => setProvider(e.target.value as 'local' | 'openai' | 'elevenlabs')}>
            <option value="local">Windows SAPI (Miễn phí, offline)</option>
            <option value="openai">OpenAI TTS (cần OpenAI Key)</option>
            <option value="elevenlabs">ElevenLabs (cần ElevenLabs Key)</option>
          </select>
          {provider === 'openai' && (
            <select className="select" value={voice} onChange={(e) => setVoice(e.target.value)}>
              <option value="alloy">alloy</option>
              <option value="echo">echo</option>
              <option value="fable">fable</option>
              <option value="onyx">onyx</option>
              <option value="nova">nova</option>
              <option value="shimmer">shimmer</option>
            </select>
          )}
          {provider === 'elevenlabs' && (
            <input
              className="input"
              placeholder="Voice ID (mặc định: Rachel)"
              value={voice === 'alloy' ? '21m00Tcm4TlvDq8ikWAM' : voice}
              onChange={(e) => setVoice(e.target.value)}
            />
          )}
          {provider === 'local' && (
            <div className="row">
              <span className="muted">Tốc độ (-5..5):</span>
              <input
                className="input"
                type="number"
                min={-5}
                max={5}
                style={{ width: 70 }}
                value={rate}
                onChange={(e) => setRate(Number(e.target.value))}
              />
            </div>
          )}
        </div>
        <textarea
          className="input"
          rows={4}
          style={{ width: '100%', resize: 'vertical', marginBottom: 10 }}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button className="btn primary" onClick={handleGenerateTts} disabled={ttsBusy}>
          <Mic size={15} /> {ttsBusy ? 'Đang tạo giọng đọc...' : 'Tạo Voiceover'}
        </button>
        {ttsResult && <div className="ok-text">{ttsResult}</div>}
        {ttsPath && (
          <div style={{ marginTop: 12 }}>
            <audio key={ttsPath} controls src={api.mediaUrl(ttsPath)} style={{ width: '100%' }} />
          </div>
        )}
      </div>

      <div className="card">
        <h2 className="card-title">2. Tách giọng (Whisper), Biên tập & Dịch phụ đề (.srt)</h2>
        <div className="row" style={{ marginBottom: 10 }}>
          <select className="select grow" value={transcribeFile} onChange={(e) => setTranscribeFile(e.target.value)}>
            <option value="">-- Chọn video/audio để tách phụ đề --</option>
            {mediaFiles.map((f) => (
              <option key={f.path} value={f.path}>
                {f.name}
              </option>
            ))}
          </select>
          <button className="btn" onClick={handleTranscribe} disabled={!transcribeFile || srtBusy}>
            <FileAudio size={15} /> Tách phụ đề (Whisper)
          </button>
        </div>

        <div className="row" style={{ marginBottom: 10 }}>
          <input className="input" value={srtName} onChange={(e) => setSrtName(e.target.value)} />
          <select className="select" value={targetLang} onChange={(e) => setTargetLang(e.target.value)}>
            <option value="Vietnamese">Dịch sang Tiếng Việt</option>
            <option value="English">Dịch sang Tiếng Anh</option>
            <option value="Japanese">Dịch sang Tiếng Nhật</option>
          </select>
          <button className="btn" onClick={handleTranslateSrt} disabled={srtBusy}>
            <Languages size={15} /> {srtBusy ? 'Đang xử lý...' : 'Dịch AI'}
          </button>
          <button className="btn primary" onClick={handleSaveSrt}>
            <Save size={15} /> Lưu .srt vào Exports
          </button>
        </div>
        <textarea
          className="input"
          rows={9}
          style={{ width: '100%', fontFamily: 'Consolas, monospace', resize: 'vertical' }}
          value={srtContent}
          onChange={(e) => setSrtContent(e.target.value)}
        />
        {srtMsg && <div className="ok-text">{srtMsg}</div>}
      </div>
    </>
  );
}
