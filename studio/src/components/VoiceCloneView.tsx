import { useEffect, useRef, useState } from 'react';
import { AudioLines, Upload, Mic, Play, Plus, Trash2, Settings, Square, Volume2 } from 'lucide-react';
import { api, VoiceProfile } from '../api';

export function VoiceCloneView({ onOpenSettings }: { onOpenSettings: () => void }) {
  const [profiles, setProfiles] = useState<VoiceProfile[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState('');

  const [name, setName] = useState('');
  const [gender, setGender] = useState<'female' | 'male'>('female');
  const [pitchShift, setPitchShift] = useState(0);
  const [refText, setRefText] = useState('');
  const [sampleBase64, setSampleBase64] = useState<string | null>(null);
  const [sampleUrl, setSampleUrl] = useState<string | null>(null);
  const [sampleFilename, setSampleFilename] = useState('');
  const [recording, setRecording] = useState(false);

  // Live Clone Synthesis Test & GPU Installer
  const [testText, setTestText] = useState('Xin chào Operator, đây là bản đọc thử từ hồ sơ giọng clone của bạn.');
  const [synthUrl, setSynthUrl] = useState<string | null>(null);
  const [synthBusy, setSynthBusy] = useState(false);
  const [status, setStatus] = useState('Sẵn sàng tạo hoặc chạy thử hồ sơ giọng clone.');
  const [gpuState, setGpuState] = useState<{ status: string; logs: string[]; error?: string | null }>({ status: 'idle', logs: [] });
  const [hasTorch, setHasTorch] = useState(false);

  const mediaRecRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  const loadProfiles = async () => {
    try {
      const [res, h, g] = await Promise.all([
        api.listVoices(),
        api.health().catch(() => null),
        api.getGpuCloneInstallStatus().catch(() => ({ status: 'idle', logs: [] })),
      ]);
      setProfiles(res.voices);
      if (h?.localAi?.torch) setHasTorch(true);
      setGpuState(g);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadProfiles();
  }, []);

  useEffect(() => {
    if (gpuState.status !== 'running') return;
    const t = setInterval(async () => {
      try {
        const g = await api.getGpuCloneInstallStatus();
        setGpuState(g);
        if (g.status === 'done') loadProfiles();
      } catch { /* ignore */ }
    }, 2500);
    return () => clearInterval(t);
  }, [gpuState.status]);

  const handleInstallGpuClone = async () => {
    try {
      const st = await api.startGpuCloneInstall();
      setGpuState(st);
      setStatus('Đang cài PyTorch CUDA (RTX GPU) + VieNeu vào .tools/py-ai...');
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Lỗi khởi chạy bộ cài GPU.');
    }
  };

  const handleFile = (file: File | undefined) => {
    if (!file) return;
    setSampleFilename(file.name);
    setSampleUrl(URL.createObjectURL(file));
    const reader = new FileReader();
    reader.onload = () => setSampleBase64(String(reader.result));
    reader.readAsDataURL(file);
    setStatus(`Đã nạp mẫu giọng: ${file.name}`);
  };

  const toggleRecord = async () => {
    if (recording && mediaRecRef.current) {
      mediaRecRef.current.stop();
      setRecording(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      chunksRef.current = [];
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      rec.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: 'audio/webm' });
        setSampleFilename('mic_sample.webm');
        setSampleUrl(URL.createObjectURL(blob));
        const reader = new FileReader();
        reader.onload = () => setSampleBase64(String(reader.result));
        reader.readAsDataURL(blob);
        stream.getTracks().forEach((t) => t.stop());
        setStatus('Đã thu xong mẫu giọng từ micro.');
      };
      rec.start();
      mediaRecRef.current = rec;
      setRecording(true);
      setStatus('Đang thu âm từ micro... Bấm lại để dừng.');
    } catch {
      setStatus('Không truy cập được micro (hãy cấp quyền micro hoặc chọn tệp có sẵn).');
    }
  };

  const handleSave = async () => {
    if (!name.trim()) {
      setStatus('Vui lòng nhập tên hồ sơ giọng.');
      return;
    }
    try {
      const created = await api.createVoice({
        name: name.trim(),
        sampleBase64: sampleBase64 || undefined,
        filename: sampleFilename || 'sample.wav',
        gender,
        pitchShift,
        refText,
      });
      setName('');
      setRefText('');
      setSampleBase64(null);
      setSampleUrl(null);
      setSampleFilename('');
      setSelectedId(created.id);
      setStatus(`Đã lưu hồ sơ "${created.name}". Hồ sơ đã sẵn dùng ngay trong TTS, Review phim & Auto!`);
      loadProfiles();
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Lỗi lưu hồ sơ giọng.');
    }
  };

  const handleDelete = async () => {
    if (!selectedId) return;
    await api.deleteVoice(selectedId);
    setSelectedId(null);
    setStatus('Đã xóa hồ sơ giọng.');
    loadProfiles();
  };

  const handleTestClone = async () => {
    if (!selectedId) {
      setStatus('Hãy chọn 1 hồ sơ giọng đã lưu bên trái (hoặc lưu hồ sơ mới trước) để chạy tổng hợp thử.');
      return;
    }
    setSynthBusy(true);
    setStatus('Đang tổng hợp giọng nói từ hồ sơ clone...');
    try {
      const res = await api.generateTts({
        text: testText,
        provider: 'clone',
        voiceProfileId: selectedId,
      });
      setSynthUrl(api.mediaUrl(res.path));
      setStatus(`Tổng hợp clone thành công (${res.provider}) → ${res.path}`);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Lỗi tổng hợp clone.');
    } finally {
      setSynthBusy(false);
    }
  };

  const filtered = profiles.filter((p) => p.name.toLowerCase().includes(query.toLowerCase()));
  const selectedProfile = profiles.find((p) => p.id === selectedId);

  return (
    <div className="module-fill">
      <div className="module-breadcrumb">Giọng clone</div>

      <div className="card" style={{ padding: '14px 18px' }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div className="row" style={{ gap: 12 }}>
            <div className="hero-icon purple"><AudioLines size={20} /></div>
            <div>
              <h1 className="page-title" style={{ fontSize: 18 }}>Giọng clone (Dùng chung toàn Studio)</h1>
              <p className="page-desc">Hỗ trợ VieNeu/Chatterbox local, ElevenLabs Instant Voice Clone, và Neural-DSP fallback.</p>
            </div>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button
              className={`btn ${hasTorch ? '' : 'btn-purple'}`}
              disabled={gpuState.status === 'running'}
              onClick={handleInstallGpuClone}
            >
              {gpuState.status === 'running'
                ? 'Đang cài PyTorch CUDA...'
                : hasTorch
                  ? '✓ GPU CUDA sẵn sàng'
                  : 'Cài Voice Clone GPU (RTX CUDA)'}
            </button>
            <button className="btn" onClick={onOpenSettings}>
              <Settings size={14} /> Cấu hình ElevenLabs / Local AI
            </button>
          </div>
        </div>
        {gpuState.logs.length > 0 && (
          <pre style={{ marginTop: 10, marginBottom: 0, padding: '8px 10px', borderRadius: 7, background: '#0c1018', fontSize: 11, maxHeight: 100, overflowY: 'auto', color: '#94a3b8' }}>
            {gpuState.logs.slice(-8).join('\n')}
          </pre>
        )}
      </div>

      <div className="split-2" style={{ gridTemplateColumns: '260px 1fr', flex: 1, minHeight: 0 }}>
        {/* Left: Hồ sơ giọng */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <strong>Hồ sơ giọng</strong>
            <span className="pill">{profiles.length}</span>
          </div>
          <input className="input" placeholder="Tìm giọng đã lưu..." value={query} onChange={(e) => setQuery(e.target.value)} />
          <div className="list" style={{ flex: 1, overflowY: 'auto' }}>
            {filtered.map((p) => (
              <button
                key={p.id}
                className={`nav-item ${selectedId === p.id ? 'active' : ''}`}
                onClick={() => {
                  setSelectedId(p.id);
                  if (p.samplePath) setSampleUrl(api.mediaUrl(p.samplePath));
                }}
              >
                <span>★ {p.name}</span>
              </button>
            ))}
            {filtered.length === 0 && (
              <div className="muted" style={{ fontSize: 12, marginTop: 'auto' }}>
                Giọng của bạn sẽ xuất hiện ở đây sau khi lưu hồ sơ.
              </div>
            )}
          </div>
          <button
            className="btn btn-lavender"
            style={{ width: '100%', justifyContent: 'center' }}
            onClick={() => {
              setSelectedId(null);
              setName('');
              setSampleUrl(null);
            }}
          >
            <Plus size={14} /> Hồ sơ mới
          </button>
          <button className="btn" style={{ width: '100%', justifyContent: 'center' }} disabled={!selectedId} onClick={handleDelete}>
            <Trash2 size={14} /> Xóa hồ sơ đã chọn
          </button>
        </div>

        {/* Right: Thiết kế & Chạy thử giọng clone */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14, overflowY: 'auto' }}>
          <div>
            <div className="sidebar-section-label" style={{ padding: 0, marginBottom: 8 }}>01 MẪU GIỌNG</div>
            <div className="dropzone">
              <div style={{ fontWeight: 700, fontSize: 14 }}>Nạp 5–15 giây giọng nói rõ (WAV, MP3, M4A, FLAC)</div>
              <div className="row" style={{ justifyContent: 'center', marginTop: 10 }}>
                <label className="btn">
                  <Upload size={14} /> Chọn tệp
                  <input type="file" accept="audio/*" hidden onChange={(e) => handleFile(e.target.files?.[0])} />
                </label>
                <button className={`btn ${recording ? 'danger' : ''}`} onClick={toggleRecord}>
                  {recording ? <Square size={14} /> : <Mic size={14} />}
                  {recording ? 'Dừng thu âm' : 'Thu âm micro'}
                </button>
              </div>
              {sampleFilename && <div className="ok-text">Mẫu đang chọn: {sampleFilename}</div>}
            </div>
          </div>

          <div className="form-grid">
            <div className="field">
              <label>02 TÊN HỒ SƠ</label>
              <input className="input" placeholder="Ví dụ: Giọng review của tôi" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="field">
              <label>Âm sắc nền (Nam / Nữ)</label>
              <select className="select" value={gender} onChange={(e) => setGender(e.target.value as 'female' | 'male')}>
                <option value="female">Giọng Nữ</option>
                <option value="male">Giọng Nam</option>
              </select>
            </div>
            <div className="field">
              <label>Dịch cao độ DSP ({pitchShift} bán cung)</label>
              <input type="range" min={-5} max={5} step={0.5} value={pitchShift} onChange={(e) => setPitchShift(Number(e.target.value))} />
            </div>
            <div className="field">
              <label>Nội dung câu nói trong file mẫu (cho VieNeu zero-shot)</label>
              <input className="input" placeholder="Tùy chọn: gõ lại câu nói trong đoạn mẫu..." value={refText} onChange={(e) => setRefText(e.target.value)} />
            </div>
          </div>

          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="btn btn-lavender" onClick={handleSave} disabled={!name.trim()}>
              <Plus size={14} /> Lưu hồ sơ giọng
            </button>
          </div>

          {(sampleUrl || selectedProfile?.samplePath) && (
            <div>
              <div className="field-label">Mẫu giọng gốc</div>
              <audio key={sampleUrl || selectedProfile?.samplePath} controls src={sampleUrl || api.mediaUrl(selectedProfile!.samplePath)} style={{ width: '100%' }} />
            </div>
          )}

          {/* Live Clone Test */}
          <div className="info-callout" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div className="sidebar-section-label" style={{ padding: 0 }}>03 TEST TỔNG HỢP BẰNG HỒ SƠ ĐANG CHỌN {selectedProfile ? `(${selectedProfile.name})` : ''}</div>
            <div className="row">
              <input className="input grow" value={testText} onChange={(e) => setTestText(e.target.value)} />
              <button className="btn btn-purple" disabled={!selectedId || synthBusy} onClick={handleTestClone}>
                <Volume2 size={14} /> {synthBusy ? 'Đang đọc...' : 'Đọc thử clone'}
              </button>
            </div>
            {synthUrl && (
              <div className="row">
                <Play size={13} />
                <audio key={synthUrl} controls src={synthUrl} style={{ flex: 1 }} />
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="muted" style={{ fontSize: 12 }}>{status}</div>
    </div>
  );
}
