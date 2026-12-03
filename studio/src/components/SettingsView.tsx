import { useEffect, useState } from 'react';
import { Save, FolderOpen, Trash2, Cpu, RefreshCw, Volume2, Subtitles, Sparkles, Sliders, Bot, CheckCircle2, X, Zap, Wallet, ShieldCheck, Undo2 } from 'lucide-react';
import { api, AiProviderInfo, HealthResponse, StorageSummary, StudioSettings } from '../api';
import { SettingsWithSecrets, providerSecretPath } from '../api/settingsExtra';
import { AiCostPanel } from './AiCostPanel';

type SettingsSection = 'ai' | 'cost' | 'voice' | 'dub' | 'sub' | 'system' | 'storage';

// Legacy flat key mirrored with aiKeys.<provider> (cleared together).
const LEGACY_SECRET: Record<string, string> = { openai: 'openaiApiKey', gemini: 'geminiApiKey', elevenlabs: 'elevenLabsApiKey' };

function fmtMb(bytes: number) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * API key field: never shows a stored key (the server only sends '••••abcd' hints). Typing
 * replaces the key; "Xoá" marks it for deletion on the next save.
 */
function SecretKeyInput({
  value,
  hint,
  cleared,
  placeholder,
  onChange,
  onClear,
  onUndoClear,
}: {
  value: string;
  hint?: string;
  cleared: boolean;
  placeholder: string;
  onChange: (v: string) => void;
  onClear: () => void;
  onUndoClear: () => void;
}) {
  const stored = Boolean(hint) && !cleared;
  return (
    <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
      <input
        className="input grow"
        type="password"
        autoComplete="off"
        placeholder={cleared ? 'Sẽ xoá khi bấm Lưu cài đặt' : stored ? `Đã lưu (${hint}) — dán key mới để thay` : placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {stored && !value && (
        <button className="btn danger" title="Xoá khoá đã lưu" onClick={onClear}>
          <Trash2 size={13} /> Xoá
        </button>
      )}
      {cleared && (
        <button className="btn" title="Giữ lại khoá đã lưu" onClick={onUndoClear}>
          <Undo2 size={13} /> Giữ lại
        </button>
      )}
    </div>
  );
}

export function SettingsView({ onSaved }: { onSaved: () => void }) {
  const [section, setSection] = useState<SettingsSection>('ai');
  const [form, setForm] = useState<SettingsWithSecrets | null>(null);
  const [clearSecrets, setClearSecrets] = useState<string[]>([]);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [providers, setProviders] = useState<AiProviderInfo[]>([]);
  const [storage, setStorage] = useState<StorageSummary | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  // Provider Config Modal (matches 02:32-02:38 in video!)
  const [editProv, setEditProv] = useState<AiProviderInfo | null>(null);
  const [testBusy, setTestBusy] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);

  const loadAll = async () => {
    try {
      const [s, h, p, st] = await Promise.all([api.getSettings(), api.health(), api.aiProviders(), api.storageSummary()]);
      setForm(s);
      setHealth(h);
      setProviders(p.providers);
      setStorage(st);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  if (!form) return <div className="muted">Đang tải cấu hình...</div>;

  const update = <K extends keyof StudioSettings>(key: K, value: StudioSettings[K]) => {
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const updateKey = (provId: string, val: string) => {
    setForm((prev) => {
      if (!prev) return prev;
      const nextKeys = { ...(prev.aiKeys || {}), [provId]: val };
      const patch: Partial<StudioSettings> = { aiKeys: nextKeys };
      if (provId === 'openai') patch.openaiApiKey = val;
      if (provId === 'gemini') patch.geminiApiKey = val;
      if (provId === 'elevenlabs') patch.elevenLabsApiKey = val;
      return { ...prev, ...patch };
    });
    // Typing a new key cancels a pending deletion of the old one.
    if (val) setClearSecrets((prev) => prev.filter((p) => p !== providerSecretPath(provId) && p !== LEGACY_SECRET[provId]));
  };

  const secretHint = (provId: string) => form.secretHints?.[providerSecretPath(provId)] || (LEGACY_SECRET[provId] ? form.secretHints?.[LEGACY_SECRET[provId]] : undefined);
  const isCleared = (provId: string) => clearSecrets.includes(providerSecretPath(provId));
  const clearKey = (provId: string) => {
    updateKey(provId, '');
    setClearSecrets((prev) => Array.from(new Set([...prev, providerSecretPath(provId), ...(LEGACY_SECRET[provId] ? [LEGACY_SECRET[provId]] : [])])));
  };
  const undoClearKey = (provId: string) =>
    setClearSecrets((prev) => prev.filter((p) => p !== providerSecretPath(provId) && p !== LEGACY_SECRET[provId]));
  const keyInputProps = (provId: string, placeholder: string) => ({
    value: form.aiKeys?.[provId] || '',
    hint: secretHint(provId),
    cleared: isCleared(provId),
    placeholder,
    onChange: (v: string) => updateKey(provId, v),
    onClear: () => clearKey(provId),
    onUndoClear: () => undoClearKey(provId),
  });

  /** Form payload: masked/empty secrets are ignored server-side; `clearSecrets` deletes keys explicitly. */
  const buildPayload = (extra: Partial<StudioSettings> = {}): SettingsWithSecrets => {
    const { secretHints: _h, secretStorage: _s, ...rest } = form;
    return { ...rest, ...extra, clearSecrets };
  };

  const handleSave = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const saved = await api.saveSettings(buildPayload());
      setForm(saved);
      setClearSecrets([]);
      setMessage('Đã lưu cấu hình thành công.');
      onSaved();
      loadAll();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Lỗi lưu cấu hình.');
    } finally {
      setSaving(false);
    }
  };

  const handleTestAndUseProvider = async (prov: AiProviderInfo) => {
    setTestBusy(true);
    setTestResult(null);
    try {
      // Save first so the server tests with the key just typed (stored keys stay server-side).
      const saved = await api.saveSettings(buildPayload({ activeAiProvider: prov.id }));
      setForm(saved);
      setClearSecrets([]);
      const res = await api.testAiProvider(prov.id, saved.activeAiModel || '');
      setTestResult(`✓ Kết nối thành công (${res.latencyMs}ms): "${res.reply || 'OK'}" — đã đặt làm nguồn mặc định!`);
      update('activeAiProvider', prov.id);
      onSaved();
      loadAll();
    } catch (e) {
      setTestResult(`✗ Thất bại: ${e instanceof Error ? e.message : 'Lỗi kết nối'}`);
    } finally {
      setTestBusy(false);
    }
  };

  const handleCleanup = async (cleanExports = false) => {
    const res = await api.runCleanup({ cleanCache: true, cleanTemp: true, cleanPartial: true, cleanExports });
    setStorage(res.summary);
    setMessage(`Đã dọn ${res.removedFiles} tệp rác, giải phóng ${fmtMb(res.freedBytes)}.`);
  };

  const localAi = health?.localAi || {};

  const SECTIONS: Array<{ id: SettingsSection; label: string; desc: string; icon: typeof Cpu }> = [
    { id: 'ai', label: 'Cấu hình AI', desc: `${providers.length} nhà cung cấp`, icon: Cpu },
    { id: 'cost', label: 'Chi phí AI', desc: 'Token, lượt gọi & ngân sách', icon: Wallet },
    { id: 'voice', label: 'Giọng đọc', desc: 'Cục bộ & Trực tuyến', icon: Volume2 },
    { id: 'dub', label: 'Lồng tiếng & Review', desc: 'Phong cách dịch AI', icon: Sparkles },
    { id: 'sub', label: 'Phụ đề & STT', desc: 'Whisper & M2M100', icon: Subtitles },
    { id: 'system', label: 'Hệ thống & Mạng', desc: 'Binary, Cookies, Theme', icon: Sliders },
    { id: 'storage', label: 'Tài nguyên & Rác', desc: storage ? fmtMb(storage.totalBytes) : 'Dung lượng', icon: Trash2 },
  ];

  return (
    <div className="module-fill">
      <div className="page-header">
        <div>
          <h1 className="page-title">Thiết lập chung • N3ON Studio</h1>
          <p className="page-desc">Quản lý nguồn AI, giọng đọc, nhận dạng giọng nói offline & tài nguyên máy.</p>
        </div>
        <button className="btn primary" onClick={handleSave} disabled={saving}>
          <Save size={15} /> {saving ? 'Đang lưu...' : 'Lưu cài đặt'}
        </button>
      </div>

      {message && <div className="ok-text">{message}</div>}

      <div className="split-2" style={{ gridTemplateColumns: '220px 1fr', flex: 1, minHeight: 0 }}>
        {/* Left Settings Sub-Sidebar (matches 02:16-02:58 in video!) */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {SECTIONS.map((sec) => {
            const Icon = sec.icon;
            return (
              <button key={sec.id} className={`nav-item ${section === sec.id ? 'active' : ''}`} style={{ padding: '9px 10px' }} onClick={() => setSection(sec.id)}>
                <span className="nav-left">
                  <Icon size={15} color={section === sec.id ? '#a5b4fc' : '#8a9bb5'} />
                  <span>
                    <div style={{ fontWeight: 600 }}>{sec.label}</div>
                    <div className="muted" style={{ fontSize: 10.5 }}>{sec.desc}</div>
                  </span>
                </span>
              </button>
            );
          })}
        </div>

        {/* Right Section Content */}
        <div className="card" style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {section === 'ai' && (
            <>
              <div>
                <h2 className="card-title" style={{ marginBottom: 4 }}>Cấu hình AI ({providers.length} nguồn)</h2>
                <div className="muted" style={{ fontSize: 12 }}>
                  Click vào từng thẻ nhà cung cấp để dán API Key, chỉnh Model và bấm <b>Kiểm tra và dùng nguồn</b>. Không có key vẫn chạy ngon với Google Dịch miễn phí.
                </div>
              </div>

              <div className="provider-cards-grid">
                {providers.map((p) => {
                  const isActive = form.activeAiProvider === p.id;
                  return (
                    <button
                      key={p.id}
                      className={`provider-card ${isActive ? 'active' : ''}`}
                      onClick={() => {
                        setEditProv(p);
                        setTestResult(null);
                      }}
                    >
                      <div className="row" style={{ justifyContent: 'space-between', width: '100%' }}>
                        <strong>{p.label}</strong>
                        {p.configured && <CheckCircle2 size={14} color="#34d399" />}
                      </div>
                      <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>
                        {p.free ? 'Miễn phí' : p.local ? 'Chạy Local' : 'API Key'} • {p.defaultModel}
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="field" style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
                <label>ElevenLabs API Key (dùng riêng cho TTS & Instant Voice Clone)</label>
                <SecretKeyInput {...keyInputProps('elevenlabs', 'xi-...')} />
              </div>

              {form.secretStorage && (
                <div className="row" style={{ gap: 6, fontSize: 11.5 }}>
                  <ShieldCheck size={14} color={form.secretStorage.protected ? '#34d399' : '#fbbf24'} />
                  <span className="muted">
                    {form.secretStorage.protected
                      ? 'Khoá API được mã hoá AES-256 trên máy, khoá chính bảo vệ bằng Windows DPAPI (chỉ tài khoản Windows này giải mã được). Giao diện không bao giờ nhận lại khoá gốc.'
                      : form.secretStorage.warning || 'Khoá API được mã hoá AES-256 trên máy.'}
                  </span>
                </div>
              )}
            </>
          )}

          {section === 'cost' && <AiCostPanel />}

          {section === 'voice' && (
            <>
              <h2 className="card-title">Giọng đọc (TTS Cục bộ & Trực tuyến)</h2>
              <div className="form-grid">
                <div className="card" style={{ background: '#0f131d' }}>
                  <strong>Trực tuyến (Khuyên dùng)</strong>
                  <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
                    • CapCut Style Neural (Cô Gái Hoạt Ngôn, Nam Review)<br />
                    • Microsoft Edge Neural TTS (30+ giọng miễn phí)<br />
                    • Google TTS • OpenAI TTS • ElevenLabs
                  </div>
                </div>
                <div className="card" style={{ background: '#0f131d' }}>
                  <strong>Cục bộ trên máy (Offline)</strong>
                  <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
                    • VieNeu-TTS v3 Turbo: {localAi.vieneu ? '✓ Đã cài' : '○ Chưa cài gói Python'}<br />
                    • Chatterbox Voice Clone: {localAi.chatterbox ? '✓ Đã cài' : '○ Dùng 11Labs / DSP'}<br />
                    • Windows SAPI: ✓ Sẵn sàng 100%
                  </div>
                </div>
              </div>
            </>
          )}

          {section === 'dub' && (
            <>
              <h2 className="card-title">Lồng tiếng AI & Review phim</h2>
              <div className="muted" style={{ fontSize: 12.5, lineHeight: 1.6 }}>
                • <b>Lồng tiếng AI</b>: Tự tách lời thoại gốc bằng <code>faster-whisper-small</code> ngay trên máy → dịch sát nghĩa giữ đúng mốc thời gian → tạo từng đoạn giọng lồng khớp thời điểm → chèn Layer Phụ đề (tím) + Layer Audio (xanh) vào Edit Video.<br />
                • <b>Review phim</b>: Tóm tắt nội dung & sáng tác lời dẫn kể chuyện cuốn hút theo nhân vật chính + bối cảnh bạn nhập.
              </div>
              <div className="field">
                <label>Nhà cung cấp AI ưu tiên cho Lồng tiếng / Review</label>
                <select className="select" value={form.activeAiProvider} onChange={(e) => update('activeAiProvider', e.target.value)}>
                  <option value="auto">Tự động (AI đã có key → Google Dịch miễn phí)</option>
                  {providers.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
              </div>
            </>
          )}

          {section === 'sub' && (
            <>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <h2 className="card-title" style={{ margin: 0 }}>Nhận dạng giọng nói (STT) & Phụ đề Offline</h2>
                <button className="btn" onClick={loadAll}><RefreshCw size={13} /> Kiểm tra lại</button>
              </div>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <span className="pill">faster-whisper: {localAi.faster_whisper ? '✓ Offline OK' : '✗ Thiếu'}</span>
                <span className="pill">ctranslate2: {localAi.ctranslate2 ? '✓ Offline OK' : '✗ Thiếu'}</span>
                <span className="pill">sentencepiece (M2M100): {localAi.sentencepiece ? '✓ Offline OK' : '✗ Thiếu'}</span>
                <span className="pill">RapidOCR + OpenCV: {localAi.rapidocr && localAi.cv2 ? '✓ Offline OK' : '✗ Thiếu'}</span>
                <span className="pill">Edge TTS Python: {localAi.edge_tts ? '✓ OK' : '○ Node fallback'}</span>
              </div>
              <div className="field">
                <label>Thư mục model Whisper / M2M100 local</label>
                <input className="input" value={form.sttModelsDir || ''} onChange={(e) => update('sttModelsDir', e.target.value)} />
              </div>
            </>
          )}

          {section === 'system' && (
            <>
              <h2 className="card-title">Binary, Mạng & Giao diện</h2>
              <div className="form-grid">
                <div className="field">
                  <label>Đường dẫn yt-dlp</label>
                  <input className="input" value={form.ytDlpPath} onChange={(e) => update('ytDlpPath', e.target.value)} />
                </div>
                <div className="field">
                  <label>Đường dẫn ffmpeg</label>
                  <input className="input" value={form.ffmpegPath} onChange={(e) => update('ffmpegPath', e.target.value)} />
                </div>
                <div className="field">
                  <label>Python 3.12 Worker</label>
                  <input className="input" value={form.pythonPath} onChange={(e) => update('pythonPath', e.target.value)} />
                </div>
                <div className="field">
                  <label>Giao diện (Theme)</label>
                  <select className="select" value={form.theme} onChange={(e) => update('theme', e.target.value as StudioSettings['theme'])}>
                    <option value="dark">Dark Studio</option>
                    <option value="midnight">Midnight OLED</option>
                    <option value="light">Light Clean</option>
                  </select>
                </div>
                <div className="field">
                  <label>Cookies trình duyệt (yt-dlp)</label>
                  <select className="select" value={form.cookiesFromBrowser || ''} onChange={(e) => update('cookiesFromBrowser', e.target.value)}>
                    <option value="">Không dùng</option>
                    <option value="chrome">Chrome</option>
                    <option value="edge">Edge</option>
                    <option value="firefox">Firefox</option>
                  </select>
                </div>
                <div className="field">
                  <label>Proxy URL</label>
                  <input className="input" placeholder="http://127.0.0.1:7890" value={form.proxyUrl || ''} onChange={(e) => update('proxyUrl', e.target.value)} />
                </div>
                <div className="field" style={{ gridColumn: '1 / -1' }}>
                  <label>Thư mục lưu file tải về</label>
                  <div className="row">
                    <input className="input grow" value={form.downloadDir} onChange={(e) => update('downloadDir', e.target.value)} />
                    <button className="btn" onClick={() => api.openFolder(form.downloadDir)}><FolderOpen size={14} /> Mở</button>
                  </div>
                </div>
              </div>
            </>
          )}

          {section === 'storage' && storage && (
            <>
              <h2 className="card-title">Tài nguyên & Dọn rác ổ đĩa</h2>
              <div className="dl-stat-grid">
                <div className="dl-stat-box"><strong>{fmtMb(storage.downloads.bytes)}</strong><span className="muted">Video tải ({storage.downloads.files})</span></div>
                <div className="dl-stat-box"><strong>{fmtMb(storage.exports.bytes)}</strong><span className="muted">Exports ({storage.exports.files})</span></div>
                <div className="dl-stat-box"><strong>{fmtMb(storage.cache.bytes)}</strong><span className="muted">Cache/Tạm ({storage.cache.files})</span></div>
              </div>
              <div className="row">
                <button className="btn" onClick={() => handleCleanup(false)}><Trash2 size={14} /> Dọn cache & tệp tạm</button>
                <button className="btn danger" onClick={() => handleCleanup(true)}><Trash2 size={14} /> Dọn cả Exports</button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Provider Detail Modal with Live Connection Test (matches 02:32-02:38 in video!) */}
      {editProv && (
        <div className="modal-backdrop" onClick={() => setEditProv(null)}>
          <div className="modal-box" style={{ width: 'min(520px, 94vw)', gap: 12 }} onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <div className="row" style={{ gap: 8 }}>
                <Bot size={18} color="#a78bfa" />
                <strong>{editProv.label}</strong>
              </div>
              <button className="btn icon-btn" onClick={() => setEditProv(null)}><X size={15} /></button>
            </div>

            {editProv.id === 'ollama' && (
              <div className="field">
                <label>URL điểm cuối Ollama</label>
                <input className="input" value={form.ollamaBaseUrl || ''} onChange={(e) => update('ollamaBaseUrl', e.target.value)} />
              </div>
            )}
            {editProv.id === 'lmstudio' && (
              <div className="field">
                <label>URL điểm cuối LM Studio</label>
                <input className="input" value={form.lmStudioBaseUrl || ''} onChange={(e) => update('lmStudioBaseUrl', e.target.value)} />
              </div>
            )}
            {editProv.id === 'custom' && (
              <div className="field">
                <label>URL điểm cuối (OpenAI-compatible)</label>
                <input className="input" placeholder="https://api.example.com/v1" value={form.customBaseUrl || ''} onChange={(e) => update('customBaseUrl', e.target.value)} />
              </div>
            )}
            {!editProv.free && !editProv.local && (
              <div className="field">
                <label>Khóa API</label>
                <SecretKeyInput {...keyInputProps(editProv.id, 'Dán API key vào đây...')} />
              </div>
            )}
            {!editProv.free && (
              <div className="field">
                <label>Model (mặc định: {editProv.defaultModel})</label>
                <input className="input" placeholder={editProv.defaultModel} value={form.activeAiModel || ''} onChange={(e) => update('activeAiModel', e.target.value)} />
              </div>
            )}

            {testResult && (
              <div className={testResult.startsWith('✓') ? 'ok-text' : 'err-text'} style={{ margin: 0 }}>
                {testResult}
              </div>
            )}

            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 6 }}>
              <button className="btn" onClick={() => setEditProv(null)}>Hủy</button>
              <button className="btn btn-lavender" disabled={testBusy} onClick={() => handleTestAndUseProvider(editProv)}>
                <Zap size={14} /> {testBusy ? 'Đang kiểm tra...' : 'Kiểm tra và dùng nguồn'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
