import { useEffect, useState } from 'react';
import { Sparkles, Copy, Check, Image as ImageIcon, Wand2, AlertTriangle } from 'lucide-react';
import { api, DownloadedFile } from '../api';
import { shortsApi, MetadataSuggestion, ShortsPlatform, ThumbnailFrame, ThumbnailRenderPayload, ThumbnailResult, ThumbnailSize } from '../api/shorts';
import { copyText, VideoPicker } from './ShortsShared';

function CopyButton({ text, label = 'Sao chép' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="btn icon-btn"
      title={label}
      disabled={!text}
      onClick={() => {
        copyText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
    >
      {done ? <Check size={13} /> : <Copy size={13} />}
    </button>
  );
}

const PLATFORM_LABEL: Record<ShortsPlatform, string> = { youtube: 'YouTube', tiktok: 'TikTok', facebook: 'Facebook' };

function SuggestionPanel({ filePath, onTitles }: { filePath: string; onTitles: (titles: string[]) => void }) {
  const [platform, setPlatform] = useState<ShortsPlatform>('youtube');
  const [language, setLanguage] = useState('vi');
  const [extraContext, setExtraContext] = useState('');
  const [transcribe, setTranscribe] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<MetadataSuggestion | null>(null);
  const [description, setDescription] = useState('');

  const run = async () => {
    if (!filePath && !extraContext.trim()) {
      setErr('Chọn video hoặc nhập mô tả nội dung.');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const r = await shortsApi.suggestMetadata({ filePath: filePath || undefined, platform, language, extraContext, transcribe });
      setResult(r);
      setDescription(r.description);
      onTitles(r.titles);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Không tạo được gợi ý.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <h2 className="card-title">Tiêu đề, mô tả & hashtag</h2>
      <div>
        <div className="field-label">Nền tảng</div>
        <div className="segmented-3">
          {(Object.keys(PLATFORM_LABEL) as ShortsPlatform[]).map((p) => (
            <button key={p} className={platform === p ? 'active' : ''} onClick={() => setPlatform(p)}>
              {PLATFORM_LABEL[p]}
            </button>
          ))}
        </div>
      </div>
      <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <div className="field">
          <label>Ngôn ngữ</label>
          <select className="select" value={language} onChange={(e) => setLanguage(e.target.value)}>
            <option value="vi">Tiếng Việt</option>
            <option value="en">Tiếng Anh</option>
          </select>
        </div>
        <div className="field">
          <label>Lời thoại</label>
          <label className="row" style={{ cursor: 'pointer', fontSize: 12.5 }}>
            <input type="checkbox" checked={transcribe} onChange={(e) => setTranscribe(e.target.checked)} />
            Nhận dạng nếu chưa có (chậm)
          </label>
        </div>
      </div>
      <div className="field">
        <label>Thông tin thêm (chủ đề, đối tượng, từ khoá muốn nhắm...)</label>
        <textarea
          className="input"
          rows={3}
          style={{ resize: 'vertical' }}
          placeholder="VD: Review phim kinh dị Thái Lan, khán giả 18-30, nhấn mạnh plot twist cuối phim"
          value={extraContext}
          onChange={(e) => setExtraContext(e.target.value)}
        />
      </div>
      <div className="row">
        <button className="btn primary" disabled={busy} onClick={run}>
          <Sparkles size={14} /> {busy ? 'Đang tạo gợi ý...' : 'Gợi ý bằng AI'}
        </button>
      </div>
      {err && <div className="err-text">{err}</div>}

      {result && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {result.aiUsed ? (
            <div className="ok-text" style={{ marginTop: 0 }}>
              Tạo bởi AI ({result.provider}
              {result.model ? ` / ${result.model}` : ''}){result.transcriptUsed ? ' • có dùng lời thoại' : ' • không có lời thoại'}
            </div>
          ) : (
            <div className="info-callout" style={{ borderColor: 'rgba(251,191,36,0.5)', fontSize: 12.5 }}>
              <div className="row" style={{ gap: 6, color: '#fbbf24', fontWeight: 600 }}>
                <AlertTriangle size={14} /> Gợi ý tự động — không dùng AI
              </div>
              <div className="muted" style={{ marginTop: 4 }}>
                {result.aiError ? `Lý do: ${result.aiError}. ` : ''}Kết quả được ghép từ từ khoá trong tên file{result.transcriptUsed ? ', lời thoại' : ''} và thông tin thêm — nên chỉnh lại trước khi đăng.
              </div>
            </div>
          )}
          {result.notes
            .filter((n) => !n.includes('KHÔNG dùng AI'))
            .map((n) => (
              <div key={n} className="muted" style={{ fontSize: 12 }}>
                {n}
              </div>
            ))}

          <div>
            <div className="field-label">5 phương án tiêu đề</div>
            <div className="list">
              {result.titles.map((t, i) => (
                <div key={i} className="list-item" style={{ padding: '7px 10px' }}>
                  <span style={{ fontSize: 13 }}>
                    <span className="muted">{i + 1}.</span> {t} <span className="muted" style={{ fontSize: 11 }}>({t.length})</span>
                  </span>
                  <CopyButton text={t} />
                </div>
              ))}
            </div>
          </div>

          <div>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <div className="field-label" style={{ margin: 0 }}>Mô tả</div>
              <CopyButton text={description} />
            </div>
            <textarea className="input" rows={7} style={{ width: '100%', resize: 'vertical', marginTop: 6 }} value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>

          <div>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <div className="field-label" style={{ margin: 0 }}>Hashtag ({result.hashtags.length})</div>
              <CopyButton text={result.hashtags.join(' ')} label="Sao chép tất cả hashtag" />
            </div>
            <div className="row" style={{ gap: 6, marginTop: 6 }}>
              {result.hashtags.map((h) => (
                <span key={h} className="pill" style={{ cursor: 'pointer' }} title="Bấm để sao chép" onClick={() => copyText(h)}>
                  {h}
                </span>
              ))}
            </div>
          </div>

          <div>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <div className="field-label" style={{ margin: 0 }}>Tags / từ khoá ({result.tags.length})</div>
              <CopyButton text={result.tags.join(', ')} label="Sao chép tất cả tag" />
            </div>
            <div className="muted" style={{ fontSize: 12.5, marginTop: 6 }}>{result.tags.join(', ')}</div>
          </div>
        </div>
      )}
    </div>
  );
}

const DEFAULT_STYLE: Omit<ThumbnailRenderPayload, 'framePath' | 'title'> = {
  subtitle: '',
  style: 'gradient',
  size: '1280x720',
  textColor: '#ffffff',
  strokeColor: '#000000',
  subtitleColor: '#ffd60a',
  position: 'bottom',
  font: 'segoe-black',
  fontScale: 1,
  fit: 'crop',
};

function ThumbnailPanel({ filePath, titleSuggestions }: { filePath: string; titleSuggestions: string[] }) {
  const [count, setCount] = useState(8);
  const [frames, setFrames] = useState<ThumbnailFrame[]>([]);
  const [usedScenes, setUsedScenes] = useState(false);
  const [framePath, setFramePath] = useState('');
  const [title, setTitle] = useState('');
  const [opts, setOpts] = useState(DEFAULT_STYLE);
  const [busy, setBusy] = useState<'' | 'frames' | 'render'>('');
  const [err, setErr] = useState<string | null>(null);
  const [results, setResults] = useState<ThumbnailResult[]>([]);

  // Pre-fill with the first suggestion each time a new set of suggestions arrives.
  useEffect(() => {
    if (titleSuggestions[0]) setTitle(titleSuggestions[0]);
  }, [titleSuggestions]);

  useEffect(() => {
    setFrames([]);
    setFramePath('');
  }, [filePath]);

  const set = <K extends keyof typeof opts>(k: K, v: (typeof opts)[K]) => setOpts((o) => ({ ...o, [k]: v }));

  const loadFrames = async () => {
    if (!filePath) {
      setErr('Chọn video trước.');
      return;
    }
    setBusy('frames');
    setErr(null);
    try {
      const r = await shortsApi.thumbnailCandidates(filePath, count);
      setFrames(r.frames);
      setUsedScenes(r.usedSceneTimes);
      setFramePath(r.frames[0]?.path || '');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Không lấy được khung hình.');
    } finally {
      setBusy('');
    }
  };

  const render = async () => {
    if (!framePath) {
      setErr('Chọn một khung hình.');
      return;
    }
    setBusy('render');
    setErr(null);
    try {
      const r = await shortsApi.renderThumbnail({ ...opts, framePath, title });
      setResults((prev) => [r, ...prev].slice(0, 12));
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Không tạo được thumbnail.');
    } finally {
      setBusy('');
    }
  };

  const portrait = opts.size === '1080x1920';
  const latest = results[0];

  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <h2 className="card-title">Thumbnail</h2>
      <div className="row">
        <span className="muted" style={{ fontSize: 12.5 }}>Số khung gợi ý</span>
        <select className="select" value={count} onChange={(e) => setCount(Number(e.target.value))}>
          {[4, 6, 8, 12, 16].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
        <button className="btn" disabled={busy !== '' || !filePath} onClick={loadFrames}>
          <ImageIcon size={14} /> {busy === 'frames' ? 'Đang trích khung hình...' : 'Lấy khung hình gợi ý'}
        </button>
      </div>
      {frames.length > 0 && (
        <>
          <div className="muted" style={{ fontSize: 11.5 }}>
            {usedScenes ? 'Ưu tiên khung ngay sau điểm chuyển cảnh (từ lần phân tích Auto Shorts).' : 'Khung hình rải đều theo thời lượng — chạy Auto Shorts trước để ưu tiên điểm chuyển cảnh.'}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 8 }}>
            {frames.map((f) => (
              <button
                key={f.path}
                onClick={() => setFramePath(f.path)}
                style={{
                  padding: 0,
                  border: `2px solid ${f.path === framePath ? '#818cf8' : 'var(--border)'}`,
                  borderRadius: 8,
                  overflow: 'hidden',
                  background: '#000',
                  cursor: 'pointer',
                  position: 'relative',
                }}
              >
                <img src={api.mediaUrl(f.path)} alt={f.label} style={{ width: '100%', aspectRatio: '16 / 9', objectFit: 'cover', display: 'block' }} />
                <span className="pill" style={{ position: 'absolute', left: 4, bottom: 4, background: 'rgba(0,0,0,0.65)' }}>
                  {f.label}
                </span>
              </button>
            ))}
          </div>
        </>
      )}

      {frames.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="field">
            <label>Chữ chính</label>
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="VD: KHÔNG AI NGỜ KẾT CỤC NÀY" />
            {titleSuggestions.length > 0 && (
              <div className="row" style={{ gap: 4 }}>
                {titleSuggestions.slice(0, 5).map((t) => (
                  <span key={t} className="pill" style={{ cursor: 'pointer' }} onClick={() => setTitle(t)} title="Dùng tiêu đề này">
                    {t.length > 32 ? `${t.slice(0, 31)}…` : t}
                  </span>
                ))}
              </div>
            )}
          </div>
          <div className="field">
            <label>Chữ phụ (tuỳ chọn)</label>
            <input className="input" value={opts.subtitle} onChange={(e) => set('subtitle', e.target.value)} placeholder="VD: Tập 3 • Phần cuối" />
          </div>
          <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <div className="field">
              <label>Kích thước</label>
              <select className="select" value={opts.size} onChange={(e) => set('size', e.target.value as ThumbnailSize)}>
                <option value="1280x720">1280×720 (YouTube)</option>
                <option value="1920x1080">1920×1080 (Full HD)</option>
                <option value="1080x1920">1080×1920 (Shorts / TikTok)</option>
                <option value="1080x1080">1080×1080 (Vuông)</option>
              </select>
            </div>
            <div className="field">
              <label>Font chữ</label>
              <select className="select" value={opts.font} onChange={(e) => set('font', e.target.value)}>
                <option value="segoe-black">Segoe UI Black</option>
                <option value="segoe-bold">Segoe UI Bold</option>
                <option value="arial-bold">Arial Bold</option>
                <option value="tahoma-bold">Tahoma Bold</option>
                <option value="impact">Impact (thiếu dấu tiếng Việt)</option>
              </select>
            </div>
          </div>
          <div>
            <div className="field-label">Kiểu nền chữ</div>
            <div className="segmented-3">
              <button className={opts.style === 'gradient' ? 'active' : ''} onClick={() => set('style', 'gradient')}>Dải tối mờ dần</button>
              <button className={opts.style === 'box' ? 'active' : ''} onClick={() => set('style', 'box')}>Hộp tối</button>
              <button className={opts.style === 'outline' ? 'active' : ''} onClick={() => set('style', 'outline')}>Chỉ viền chữ</button>
            </div>
          </div>
          <div>
            <div className="field-label">Vị trí chữ</div>
            <div className="segmented-3">
              <button className={opts.position === 'top' ? 'active' : ''} onClick={() => set('position', 'top')}>Trên</button>
              <button className={opts.position === 'center' ? 'active' : ''} onClick={() => set('position', 'center')}>Giữa</button>
              <button className={opts.position === 'bottom' ? 'active' : ''} onClick={() => set('position', 'bottom')}>Dưới</button>
            </div>
          </div>
          <div className="row" style={{ gap: 14 }}>
            <label className="row" style={{ fontSize: 12.5 }}>
              Màu chữ <input type="color" value={opts.textColor} onChange={(e) => set('textColor', e.target.value)} />
            </label>
            <label className="row" style={{ fontSize: 12.5 }}>
              Viền <input type="color" value={opts.strokeColor} onChange={(e) => set('strokeColor', e.target.value)} />
            </label>
            <label className="row" style={{ fontSize: 12.5 }}>
              Chữ phụ <input type="color" value={opts.subtitleColor} onChange={(e) => set('subtitleColor', e.target.value)} />
            </label>
          </div>
          <div className="row">
            <span className="muted" style={{ fontSize: 12.5 }}>Cỡ chữ</span>
            <input type="range" min={0.6} max={1.6} step={0.05} value={opts.fontScale} onChange={(e) => set('fontScale', Number(e.target.value))} style={{ flex: 1 }} />
            <span className="muted" style={{ fontSize: 12, width: 40 }}>{Math.round((opts.fontScale || 1) * 100)}%</span>
          </div>
          {portrait && (
            <label className="row" style={{ cursor: 'pointer', fontSize: 12.5 }}>
              <input type="checkbox" checked={opts.fit === 'blur'} onChange={(e) => set('fit', e.target.checked ? 'blur' : 'crop')} />
              Giữ trọn khung ngang trên nền mờ (không cắt hai bên)
            </label>
          )}
          <div className="row">
            <button className="btn btn-purple" disabled={busy !== '' || !framePath} onClick={render}>
              <Wand2 size={14} /> {busy === 'render' ? 'Đang tạo...' : 'Tạo thumbnail'}
            </button>
          </div>
        </div>
      )}
      {err && <div className="err-text">{err}</div>}

      {latest && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div className="field-label" style={{ margin: 0 }}>
            Kết quả ({latest.width}×{latest.height}, font {latest.font})
          </div>
          <img
            key={latest.path}
            src={api.mediaUrl(latest.path)}
            alt={latest.name}
            style={{ width: '100%', maxWidth: latest.height > latest.width ? 300 : '100%', borderRadius: 8, border: '1px solid var(--border)' }}
          />
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="muted" style={{ fontSize: 11.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '85%' }} title={latest.path}>
              {latest.path}
            </span>
            <CopyButton text={latest.path} label="Sao chép đường dẫn" />
          </div>
          {results.length > 1 && (
            <div className="row" style={{ gap: 6 }}>
              {results.slice(1).map((r) => (
                <img key={r.path} src={api.mediaUrl(r.path)} alt={r.name} title={r.path} style={{ height: 60, borderRadius: 6, border: '1px solid var(--border)' }} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function ShortsMetadataPanel({ videos, reloadVideos, filePath, setFilePath }: { videos: DownloadedFile[]; reloadVideos: () => void; filePath: string; setFilePath: (p: string) => void }) {
  const [titles, setTitles] = useState<string[]>([]);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="card">
        <VideoPicker value={filePath} onChange={setFilePath} videos={videos} onReload={reloadVideos} />
      </div>
      <div className="split-2" style={{ gridTemplateColumns: '1fr 1.15fr', alignItems: 'start' }}>
        <SuggestionPanel filePath={filePath} onTitles={setTitles} />
        <ThumbnailPanel filePath={filePath} titleSuggestions={titles} />
      </div>
    </div>
  );
}
