import { useEffect, useState } from 'react';
import { Volume2, FileText, Type, Play, SlidersHorizontal, ListChecks, Plus } from 'lucide-react';
import { api, TtsQueueItem, VoiceProfile } from '../api';

type EngineId = 'edge' | 'capcut' | 'google' | 'local' | 'clone';

const ENGINE_META: Array<{ id: EngineId; label: string; desc: string }> = [
  { id: 'edge', label: 'Edge TTS', desc: 'Edge Neural TTS thật (msedge-tts) — đa ngôn ngữ, miễn phí, hỗ trợ chỉnh tốc độ & cao độ.' },
  { id: 'capcut', label: 'CapCut Style', desc: 'Bộ giọng review phim / kể chuyện nhịp nhanh neural với prosody tinh chỉnh sẵn.' },
  { id: 'google', label: 'Google TTS', desc: 'Google TTS nhanh, ổn định cho Tiếng Việt / Anh / Trung / Nhật / Hàn.' },
  { id: 'local', label: 'Cục bộ / API', desc: 'VieNeu-TTS ONNX offline, Windows SAPI offline, OpenAI TTS, hoặc ElevenLabs.' },
  { id: 'clone', label: 'Giọng Clone', desc: 'Dùng trực tiếp hồ sơ giọng bạn đã tạo ở tab Giọng clone (VieNeu / Chatterbox / ElevenLabs / DSP).' },
];

export function TtsView() {
  const [inputMode, setInputMode] = useState<'srt' | 'text'>('text');
  const [text, setText] = useState('');
  const [engine, setEngine] = useState<EngineId>('edge');
  const [catalog, setCatalog] = useState<Record<string, Array<{ id: string; label: string }>>>({});
  const [cloneProfiles, setCloneProfiles] = useState<VoiceProfile[]>([]);
  const [voice, setVoice] = useState('vi-VN-HoaiMyNeural');
  const [showTune, setShowTune] = useState(false);
  const [rate, setRate] = useState(0);
  const [pitch, setPitch] = useState(0);
  const [queue, setQueue] = useState<TtsQueueItem[]>([]);
  const [queueOpen, setQueueOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [audioPath, setAudioPath] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState('Sẵn sàng.');
  const [err, setErr] = useState<string | null>(null);

  const loadData = async () => {
    try {
      const [cat, q] = await Promise.all([api.voiceCatalog(), api.listTtsQueue()]);
      setCatalog(cat.catalog);
      setCloneProfiles(cat.cloneProfiles);
      setQueue(q.queue);
      const total =
        Object.values(cat.catalog).reduce((a, b) => a + b.length, 0) + cat.cloneProfiles.length;
      setStatusMsg(`Đã nạp ${total} giọng đọc thật (${cat.cloneProfiles.length} hồ sơ clone).`);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  useEffect(() => {
    if (!queue.some((j) => j.status === 'pending' || j.status === 'running')) return;
    const t = setInterval(() => api.listTtsQueue().then((r) => setQueue(r.queue)).catch(() => {}), 1500);
    return () => clearInterval(t);
  }, [queue]);

  const activeVoices =
    engine === 'clone'
      ? cloneProfiles.map((p) => ({ id: p.id, label: `★ ${p.name}` }))
      : catalog[engine] || [];

  const handleEngineChange = (next: EngineId) => {
    setEngine(next);
    const list = next === 'clone' ? cloneProfiles.map((p) => ({ id: p.id })) : catalog[next] || [];
    if (list[0]) setVoice(list[0].id);
    else setVoice('');
  };

  const handleImportSrt = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setInputMode('srt');
      setText(String(reader.result || ''));
    };
    reader.readAsText(file);
  };

  const cleanInputText = (raw: string) =>
    inputMode === 'srt'
      ? raw
          .split(/\r?\n/)
          .filter((line) => !/^\d+$/.test(line.trim()) && !line.includes('-->'))
          .join(' ')
          .trim()
      : raw.trim();

  const resolveProvider = () => {
    if (engine === 'clone') return 'clone';
    if (engine === 'local' && voice.startsWith('openai-')) return 'openai';
    if (engine === 'local' && voice === 'elevenlabs') return 'elevenlabs';
    return engine;
  };

  const runTts = async (sampleOnly = false) => {
    const content = sampleOnly
      ? 'Xin chào Operator, đây là giọng đọc neural thật từ N3ON Studio.'
      : cleanInputText(text);
    if (!content) {
      setErr('Vui lòng nhập văn bản cần chuyển thành giọng nói.');
      return;
    }
    if (engine === 'clone' && !voice) {
      setErr('Chưa có hồ sơ giọng clone. Hãy tạo ở tab Giọng clone trước.');
      return;
    }
    setBusy(true);
    setErr(null);
    setStatusMsg(sampleOnly ? 'Đang tạo câu nghe thử...' : 'Đang tổng hợp giọng đọc...');
    try {
      const res = await api.generateTts({
        text: content,
        provider: resolveProvider(),
        voice,
        rate,
        pitch,
        voiceProfileId: engine === 'clone' ? voice : undefined,
      });
      setAudioPath(res.path);
      setStatusMsg(`Hoàn tất (${res.provider}): ${res.path}`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Lỗi tạo giọng đọc.');
      setStatusMsg('Tạo giọng đọc thất bại.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddQueue = async () => {
    const content = cleanInputText(text);
    if (!content) {
      setErr('Vui lòng nhập nội dung trước khi thêm hàng đợi.');
      return;
    }
    setErr(null);
    try {
      await api.enqueueTts([
        {
          text: content,
          provider: resolveProvider(),
          voice,
          rate,
          pitch,
          voiceProfileId: engine === 'clone' ? voice : '',
        },
      ]);
      const q = await api.listTtsQueue();
      setQueue(q.queue);
      setQueueOpen(true);
      setStatusMsg('Đã thêm vào hàng đợi xử lý nền.');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Không thể thêm hàng đợi.');
    }
  };

  const activeMeta = ENGINE_META.find((e) => e.id === engine) || ENGINE_META[0];
  const runningCount = queue.filter((j) => j.status === 'running' || j.status === 'pending').length;

  return (
    <div className="module-fill">
      <div className="module-breadcrumb">TTS</div>

      <div className="page-header">
        <div className="row" style={{ gap: 12 }}>
          <div className="hero-icon orange"><Volume2 size={20} /></div>
          <div>
            <h1 className="page-title">Tạo giọng đọc Neural</h1>
            <p className="page-desc">Edge TTS thật, CapCut Style, VieNeu/SAPI cục bộ, OpenAI, ElevenLabs & Giọng Clone.</p>
          </div>
        </div>
        <button className="queue-pill" style={{ cursor: 'pointer', color: 'inherit' }} onClick={() => setQueueOpen((v) => !v)}>
          <ListChecks size={15} />
          <div style={{ textAlign: 'left' }}>
            <div style={{ fontWeight: 700, fontSize: 12 }}>Hàng đợi TTS</div>
            <div className="muted" style={{ fontSize: 11 }}>{runningCount} đang chạy • {queue.length} mục</div>
          </div>
        </button>
      </div>

      {queueOpen && (
        <div className="card" style={{ maxHeight: 200, overflowY: 'auto' }}>
          <h2 className="card-title">Hàng đợi TTS ({queue.length})</h2>
          <div className="list">
            {queue.map((item) => (
              <div key={item.id} className="list-item">
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 12.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {item.text.slice(0, 80)}
                  </div>
                  <div className="muted" style={{ fontSize: 11 }}>{item.usedProvider || item.provider} • {item.status} {item.error ? `• ${item.error}` : ''}</div>
                </div>
                {item.outputPath && (
                  <button className="btn" onClick={() => setAudioPath(item.outputPath)}>
                    <Play size={13} /> Nghe
                  </button>
                )}
              </div>
            ))}
            {queue.length === 0 && <div className="muted">Hàng đợi trống.</div>}
          </div>
        </div>
      )}

      <div className="split-2" style={{ gridTemplateColumns: '1.6fr 1fr', flex: 1, minHeight: 0 }}>
        {/* Left: Nội dung */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="row" style={{ gap: 8 }}>
            <label className={`btn ${inputMode === 'srt' ? 'btn-active-tab' : ''}`}>
              <FileText size={14} /> Nhập SRT
              <input type="file" accept=".srt,.txt" hidden onChange={(e) => handleImportSrt(e.target.files?.[0])} />
            </label>
            <button className={`btn ${inputMode === 'text' ? 'btn-active-tab' : ''}`} onClick={() => setInputMode('text')}>
              <Type size={14} /> Văn bản thường
            </button>
          </div>
          <textarea
            className="input"
            style={{ flex: 1, width: '100%', resize: 'none', minHeight: 260, lineHeight: 1.6 }}
            placeholder="Nhập văn bản cần chuyển thành giọng nói..."
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="muted" style={{ textAlign: 'right', fontSize: 11.5 }}>{text.length} ký tự</div>
        </div>

        {/* Right: Thiết lập giọng */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <div className="field-label">Engine</div>
            <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
              {ENGINE_META.map((eng) => (
                <button
                  key={eng.id}
                  className={`btn ${engine === eng.id ? 'btn-active-tab' : ''}`}
                  style={{ padding: '6px 10px', fontSize: 12 }}
                  onClick={() => handleEngineChange(eng.id)}
                >
                  {eng.label}
                </button>
              ))}
            </div>
            <div className="muted" style={{ fontSize: 11.5, marginTop: 8 }}>{activeMeta.desc}</div>
          </div>

          <div>
            <div className="field-label">Giọng đọc</div>
            <div className="row">
              <select className="select grow" value={voice} onChange={(e) => setVoice(e.target.value)}>
                {activeVoices.map((v) => (
                  <option key={v.id} value={v.id}>{v.label}</option>
                ))}
                {activeVoices.length === 0 && <option value="">Chưa có giọng nào</option>}
              </select>
              <button className="btn" onClick={loadData}>Tải lại</button>
            </div>
          </div>

          <div>
            <button className="btn" style={{ width: '100%', justifyContent: 'center' }} onClick={() => setShowTune((s) => !s)}>
              <SlidersHorizontal size={14} /> Tinh chỉnh tốc độ & cao độ
            </button>
            {showTune && (
              <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <span className="muted">Tốc độ ({rate >= 0 ? `+${rate * 10}%` : `${rate * 10}%`})</span>
                  <input type="range" min={-5} max={8} value={rate} onChange={(e) => setRate(Number(e.target.value))} />
                </div>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <span className="muted">Cao độ ({pitch >= 0 ? `+${pitch * 3}Hz` : `${pitch * 3}Hz`})</span>
                  <input type="range" min={-10} max={10} value={pitch} onChange={(e) => setPitch(Number(e.target.value))} />
                </div>
              </div>
            )}
          </div>

          {audioPath && (
            <div style={{ marginTop: 'auto' }}>
              <div className="field-label">Nghe lại tệp vừa tạo</div>
              <audio key={audioPath} controls src={api.mediaUrl(audioPath)} style={{ width: '100%' }} />
            </div>
          )}
          {err && <div className="err-text">{err}</div>}
        </div>
      </div>

      {/* Bottom Action Bar */}
      <div className="bottom-action-bar">
        <span className="muted" style={{ fontSize: 12 }}>{statusMsg}</span>
        <div className="row">
          <button className="btn" disabled={busy} onClick={() => runTts(true)}>
            <Play size={14} /> Nghe thử mẫu
          </button>
          <button className="btn" disabled={busy} onClick={handleAddQueue}>
            <Plus size={14} /> Thêm hàng đợi
          </button>
          <button className="btn btn-lavender" disabled={busy} onClick={() => runTts(false)}>
            <Volume2 size={14} /> {busy ? 'Đang xử lý...' : 'Tạo tệp ngay'}
          </button>
        </div>
      </div>
    </div>
  );
}
