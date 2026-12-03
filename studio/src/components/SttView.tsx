import { useEffect, useRef, useState } from 'react';
import { Mic, FolderOpen, Play, VolumeX, ListChecks, Copy, Plus, BookMarked, Music } from 'lucide-react';
import { api, DownloadedFile, SttQueueItem } from '../api';
import { audioApi, AudioCapabilities, SeparationResult } from '../api/audio';
import { GlossaryPanel } from './GlossaryPanel';

const SEPARATION_LABEL: Record<AudioCapabilities['separation'], string> = {
  demucs: 'Demucs AI (chất lượng cao)',
  'ffmpeg-center-cancel': 'FFmpeg khử kênh giữa (gần đúng, cần stereo)',
  none: 'Chưa khả dụng — cần FFmpeg hoặc Demucs',
};

export function SttView() {
  const [files, setFiles] = useState<DownloadedFile[]>([]);
  const [sourcePath, setSourcePath] = useState('');
  const [model, setModel] = useState<'small' | 'base' | 'medium'>('small');
  const [sttMode, setSttMode] = useState<'auto' | 'local' | 'online'>('auto');
  const [srcLang, setSrcLang] = useState('auto');
  const [targetLang, setTargetLang] = useState('Vietnamese');
  const [translateMode, setTranslateMode] = useState<'online' | 'local'>('online');
  const [provider, setProvider] = useState('auto');
  const [transcript, setTranscript] = useState('');
  const [status, setStatus] = useState('Chưa có kết quả');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [queue, setQueue] = useState<SttQueueItem[]>([]);
  const [queueOpen, setQueueOpen] = useState(false);
  const [glossaryOpen, setGlossaryOpen] = useState(false);
  const [audioCaps, setAudioCaps] = useState<AudioCapabilities | null>(null);
  const [sepBusy, setSepBusy] = useState(false);
  const [sepResult, setSepResult] = useState<SeparationResult | null>(null);
  const [sepErr, setSepErr] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const loadAll = () => {
    api.listFiles().then((r) => {
      setFiles(r.files);
      if (!sourcePath && r.files.length > 0) setSourcePath(r.files[0].path);
    }).catch(() => {});
    api.listSttQueue().then((r) => setQueue(r.queue)).catch(() => {});
  };

  useEffect(() => {
    loadAll();
    audioApi.capabilities().then(setAudioCaps).catch(() => setAudioCaps(null));
  }, []);

  useEffect(() => {
    if (!queue.some((j) => j.status === 'pending' || j.status === 'running')) return;
    const t = setInterval(() => api.listSttQueue().then((r) => setQueue(r.queue)).catch(() => {}), 2000);
    return () => clearInterval(t);
  }, [queue]);

  const handleTranscribe = async () => {
    if (!sourcePath) {
      setErr('Vui lòng chọn tệp video hoặc âm thanh nguồn.');
      return;
    }
    setBusy(true);
    setErr(null);
    setStatus(`Đang nhận dạng giọng nói (${sttMode} / ${model})...`);
    try {
      const res = await api.transcribeMedia(sourcePath, { model, language: srcLang, mode: sttMode });
      let output = res.srt;
      let trNote = '';
      if (targetLang !== 'none') {
        setStatus(`Đang dịch phụ đề (${translateMode})...`);
        const tr = await api.translateSrt({
          content: output,
          targetLang,
          mode: translateMode,
          provider,
          sourceLang: srcLang,
        });
        output = tr.translated;
        trNote = ` + dịch ${tr.provider}`;
      }
      setTranscript(output);
      const saved = await api.saveSrt({ filename: `stt_${Date.now().toString().slice(-5)}.srt`, content: output });
      setStatus(`Xong (${res.provider}${trNote}) → ${saved.name}`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Lỗi nhận dạng giọng nói.');
      setStatus('Thất bại');
    } finally {
      setBusy(false);
    }
  };

  const handleAddQueue = async () => {
    if (!sourcePath) {
      setErr('Chưa chọn tệp nguồn.');
      return;
    }
    setErr(null);
    try {
      await api.enqueueStt({
        filePath: sourcePath,
        model,
        language: srcLang,
        targetLang,
        translateMode,
        provider,
      });
      const r = await api.listSttQueue();
      setQueue(r.queue);
      setQueueOpen(true);
      setStatus('Đã đẩy tác vụ STT vào hàng đợi chạy nền.');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Không thể thêm vào hàng đợi.');
    }
  };

  const handleSeparate = async () => {
    if (!sourcePath) {
      setSepErr('Vui lòng chọn tệp video hoặc âm thanh nguồn.');
      return;
    }
    setSepBusy(true);
    setSepErr(null);
    setSepResult(null);
    try {
      const res = await audioApi.separate(sourcePath);
      setSepResult(res);
      if (!res.backgroundPath) setSepErr(res.message || 'Không tách được nhạc nền.');
    } catch (e) {
      setSepErr(e instanceof Error ? e.message : 'Lỗi tách giọng / nhạc nền.');
    } finally {
      setSepBusy(false);
    }
  };

  const togglePlay = () => {
    if (!audioRef.current) return;
    if (audioRef.current.paused) audioRef.current.play();
    else audioRef.current.pause();
  };

  const runningCount = queue.filter((j) => j.status === 'pending' || j.status === 'running').length;

  return (
    <div className="module-fill">
      <div className="module-breadcrumb">STT</div>

      <div className="page-header">
        <div className="row" style={{ gap: 12 }}>
          <div className="hero-icon cyan"><Mic size={20} /></div>
          <div>
            <h1 className="page-title">Nhận dạng giọng nói (Local Whisper / API)</h1>
            <p className="page-desc">Tách lời thoại thành SRT (faster-whisper offline hoặc OpenAI Whisper) + dịch M2M100 / Multi-AI / Free Translate.</p>
          </div>
        </div>
        <button className="queue-pill" style={{ cursor: 'pointer', color: 'inherit' }} onClick={() => setQueueOpen((v) => !v)}>
          <ListChecks size={15} />
          <div style={{ textAlign: 'left' }}>
            <div style={{ fontWeight: 700, fontSize: 12 }}>Hàng đợi STT</div>
            <div className="muted" style={{ fontSize: 11 }}>{runningCount} đang chạy • {queue.length} mục</div>
          </div>
        </button>
      </div>

      {queueOpen && (
        <div className="card" style={{ maxHeight: 190, overflowY: 'auto' }}>
          <h2 className="card-title">Hàng đợi nhận dạng ({queue.length})</h2>
          <div className="list">
            {queue.map((j) => (
              <div key={j.id} className="list-item">
                <div>
                  <strong>{j.filePath.split(/[\\/]/).pop()}</strong>
                  <div className="muted" style={{ fontSize: 11 }}>{j.status} • {j.usedProvider || j.model} {j.error ? `• ${j.error}` : ''}</div>
                </div>
                {j.srt && (
                  <button className="btn" onClick={() => setTranscript(j.srt)}>Xem SRT</button>
                )}
              </div>
            ))}
            {queue.length === 0 && <div className="muted">Chưa có tác vụ nào.</div>}
          </div>
        </div>
      )}

      <div className="split-2" style={{ gridTemplateColumns: '1fr 1.2fr', flex: 1, minHeight: 0 }}>
        {/* Left Config */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12, overflowY: 'auto', minHeight: 0 }}>
          <div>
            <div className="field-label">Tệp nguồn</div>
            <div className="row">
              <select className="select grow" value={sourcePath} onChange={(e) => setSourcePath(e.target.value)}>
                <option value="">Chọn video hoặc âm thanh...</option>
                {files.map((f) => (
                  <option key={f.path} value={f.path}>{f.name}</option>
                ))}
              </select>
              <button className="btn" onClick={loadAll}><FolderOpen size={14} /> Làm mới</button>
            </div>
          </div>

          <div>
            <div className="row" style={{ marginBottom: 6 }}>
              <button className="btn" onClick={togglePlay} disabled={!sourcePath}><Play size={14} /> Phát</button>
              <button
                className="btn"
                onClick={() => {
                  setMuted((m) => !m);
                  if (audioRef.current) audioRef.current.muted = !muted;
                }}
              >
                <VolumeX size={14} /> {muted ? 'Bật tiếng' : 'Tắt tiếng'}
              </button>
            </div>
            {sourcePath && (
              <audio ref={audioRef} key={sourcePath} controls src={api.mediaUrl(sourcePath)} style={{ width: '100%', height: 34 }} />
            )}
          </div>

          <div>
            <div className="field-label">Chế độ nhận dạng</div>
            <div className="segmented-3">
              <button className={sttMode === 'auto' ? 'active' : ''} onClick={() => setSttMode('auto')}>Tự động</button>
              <button className={sttMode === 'local' ? 'active' : ''} onClick={() => setSttMode('local')}>Offline (faster-whisper)</button>
              <button className={sttMode === 'online' ? 'active' : ''} onClick={() => setSttMode('online')}>OpenAI API</button>
            </div>
          </div>

          <div>
            <div className="field-label">Model Whisper</div>
            <div className="segmented-3">
              <button className={model === 'small' ? 'active' : ''} onClick={() => setModel('small')}>Whisper Small</button>
              <button className={model === 'base' ? 'active' : ''} onClick={() => setModel('base')}>Whisper Base</button>
              <button className={model === 'medium' ? 'active' : ''} onClick={() => setModel('medium')}>Whisper Medium</button>
            </div>
          </div>

          <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <div className="field">
              <label>Ngôn ngữ gốc</label>
              <select className="select" value={srcLang} onChange={(e) => setSrcLang(e.target.value)}>
                <option value="auto">Tự nhận dạng</option>
                <option value="zh">Tiếng Trung</option>
                <option value="en">Tiếng Anh</option>
                <option value="vi">Tiếng Việt</option>
                <option value="ja">Tiếng Nhật</option>
                <option value="ko">Tiếng Hàn</option>
              </select>
            </div>
            <div className="field">
              <label>Ngôn ngữ dịch</label>
              <select className="select" value={targetLang} onChange={(e) => setTargetLang(e.target.value)}>
                <option value="Vietnamese">Tiếng Việt</option>
                <option value="English">Tiếng Anh</option>
                <option value="Spanish (Latin America)">Tây Ban Nha (Mỹ Latinh)</option>
                <option value="Spanish (Spain)">Tây Ban Nha (TBN)</option>
                <option value="Brazilian Portuguese">Bồ Đào Nha (Brasil)</option>
                <option value="none">Không dịch</option>
              </select>
            </div>
          </div>

          <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <div className="field">
              <label>Chế độ dịch</label>
              <div className="segmented-2">
                <button className={translateMode === 'online' ? 'active' : ''} onClick={() => setTranslateMode('online')}>Trực tuyến</button>
                <button className={translateMode === 'local' ? 'active' : ''} onClick={() => setTranslateMode('local')}>Cục bộ (M2M100)</button>
              </div>
            </div>
            <div className="field">
              <label>Nguồn dịch</label>
              <select className="select" value={provider} onChange={(e) => setProvider(e.target.value)}>
                <option value="auto">Tự động (AI → Free Translate)</option>
                <option value="google-translate">Google Translate (Miễn phí)</option>
                <option value="gemini">Gemini</option>
                <option value="openai">OpenAI</option>
                <option value="deepseek">DeepSeek</option>
                <option value="groq">Groq</option>
                <option value="ollama">Ollama Local</option>
              </select>
            </div>
          </div>

          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="muted" style={{ fontSize: 11.5 }}>Tên nhân vật, địa danh được dịch thống nhất theo bảng thuật ngữ.</span>
            <button className={`btn ${glossaryOpen ? 'btn-active-tab' : ''}`} onClick={() => setGlossaryOpen((v) => !v)}>
              <BookMarked size={14} /> Bảng thuật ngữ
            </button>
          </div>
          {glossaryOpen && <GlossaryPanel scope="subtitle" compact onClose={() => setGlossaryOpen(false)} />}
          {err && <div className="err-text">{err}</div>}

          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <div className="field-label" style={{ margin: 0 }}>Tách giọng / nhạc nền</div>
              {audioCaps && <span className="pill">{SEPARATION_LABEL[audioCaps.separation]}</span>}
            </div>
            <div className="muted" style={{ fontSize: 11.5 }}>
              Tách lời thoại khỏi nhạc nền + hiệu ứng để lồng tiếng mà vẫn giữ nguyên nhạc gốc.
            </div>
            <button className="btn btn-purple" disabled={sepBusy || !sourcePath} onClick={handleSeparate}>
              <Music size={14} /> {sepBusy ? 'Đang tách (có thể mất vài phút)...' : 'Tách giọng / nhạc nền'}
            </button>
            {sepErr && <div className="err-text">{sepErr}</div>}
            {sepResult?.backgroundPath && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div className="ok-text" style={{ margin: 0 }}>
                  Xong ({sepResult.provider}){sepResult.approximate ? ' — kết quả gần đúng' : ''}
                </div>
                <div className="field-label" style={{ margin: 0 }}>Nhạc nền</div>
                <audio controls src={api.mediaUrl(sepResult.backgroundPath)} style={{ width: '100%', height: 34 }} />
                <div className="muted" style={{ fontSize: 11, wordBreak: 'break-all' }}>{sepResult.backgroundPath}</div>
                {sepResult.vocalsPath && (
                  <>
                    <div className="field-label" style={{ margin: 0 }}>Giọng nói</div>
                    <audio controls src={api.mediaUrl(sepResult.vocalsPath)} style={{ width: '100%', height: 34 }} />
                    <div className="muted" style={{ fontSize: 11, wordBreak: 'break-all' }}>{sepResult.vocalsPath}</div>
                  </>
                )}
              </div>
            )}
            {sepResult && sepResult.notes.length > 0 && (
              <ul className="muted" style={{ fontSize: 11, margin: 0, paddingLeft: 16 }}>
                {sepResult.notes.map((n) => <li key={n}>{n}</li>)}
              </ul>
            )}
          </div>
        </div>

        {/* Right Output */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="sidebar-section-label" style={{ padding: 0 }}>VĂN BẢN / SRT NHẬN DẠNG</span>
            <span className="muted" style={{ fontSize: 12 }}>{status}</span>
          </div>
          <textarea
            className="input"
            style={{ flex: 1, width: '100%', resize: 'none', minHeight: 320, fontFamily: 'Consolas, monospace' }}
            placeholder="Bản chép lời SRT sẽ xuất hiện ở đây. Bạn có thể chỉnh sửa trước khi lưu."
            value={transcript}
            onChange={(e) => setTranscript(e.target.value)}
          />
          <div className="row">
            <button className="btn btn-lavender" disabled={busy} onClick={handleTranscribe}>
              <Play size={14} /> {busy ? 'Đang nhận dạng...' : 'Nhận dạng & lưu SRT'}
            </button>
            <button className="btn" disabled={busy} onClick={handleAddQueue}>
              <Plus size={14} /> Thêm hàng đợi
            </button>
            <button
              className="btn"
              disabled={!transcript}
              onClick={() => {
                navigator.clipboard?.writeText(transcript);
                setStatus('Đã sao chép vào clipboard.');
              }}
            >
              <Copy size={14} /> Sao chép
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
