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

function SuggestionPanel({
  filePath,
  onTitles,
  onRenamedFile,
}: {
  filePath: string;
  onTitles: (titles: string[]) => void;
  onRenamedFile?: (newPath: string) => void;
}) {
  const [platform, setPlatform] = useState<ShortsPlatform>('youtube');
  const [language, setLanguage] = useState('es');
  const [extraContext, setExtraContext] = useState('');
  const [transcribe, setTranscribe] = useState(false);
  const [busy, setBusy] = useState(false);
  const [renamingSeo, setRenamingSeo] = useState(false);
  const [seoRenameMsg, setSeoRenameMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<MetadataSuggestion | null>(null);
  const [description, setDescription] = useState('');
  const [seoFilenameEdit, setSeoFilenameEdit] = useState('');

  const run = async () => {
    if (!filePath && !extraContext.trim()) {
      setErr('Chọn video hoặc nhập mô tả nội dung.');
      return;
    }
    setBusy(true);
    setErr(null);
    setSeoRenameMsg(null);
    try {
      const r = await shortsApi.suggestMetadata({ filePath: filePath || undefined, platform, language, extraContext, transcribe });
      setResult(r);
      setDescription(r.description);
      setSeoFilenameEdit(r.seoFilename || '');
      onTitles(r.titles);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Không tạo được gợi ý.');
    } finally {
      setBusy(false);
    }
  };

  const handleRenameSeo = async () => {
    if (!filePath || !seoFilenameEdit.trim()) return;
    setRenamingSeo(true);
    setErr(null);
    try {
      const res = await shortsApi.renameSeoFile(filePath, seoFilenameEdit.trim());
      setSeoFilenameEdit(res.name);
      setSeoRenameMsg(res.unchanged ? `Tên file đã chuẩn: ${res.name}` : `Đã đổi tên file thật thành: ${res.name}`);
      if (!res.unchanged) onRenamedFile?.(res.path);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Không đổi được tên file SEO.');
    } finally {
      setRenamingSeo(false);
    }
  };

  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <h2 className="card-title">Bộ Kit Xuất Bản 15 Bước YouTube A–Z</h2>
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
          <label>Thị trường / Ngôn ngữ đầu ra</label>
          <select className="select" value={language} onChange={(e) => setLanguage(e.target.value)}>
            <option value="es">Español (ES • Mỹ Latin / TBN — Khuyên dùng)</option>
            <option value="pt">Português (PT-BR • Brazil Tier-2)</option>
            <option value="en">English (US / UK Tier-1)</option>
            <option value="vi">Tiếng Việt (VN)</option>
            <option value="ja">日本語 (Nhật Bản)</option>
            <option value="ko">한국어 (Hàn Quốc)</option>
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
        <label>Thông tin thêm (chủ đề, nhân vật, từ khoá ngách...)</label>
        <textarea
          className="input"
          rows={3}
          style={{ resize: 'vertical' }}
          placeholder="VD: Donghua tu tiên nghịch tập, nhân vật Lâm Phong bị cả tông môn coi thường rồi thức tỉnh sức mạnh..."
          value={extraContext}
          onChange={(e) => setExtraContext(e.target.value)}
        />
      </div>
      <div className="row">
        <button className="btn primary" disabled={busy} onClick={run}>
          <Sparkles size={14} /> {busy ? 'Đang dựng trọn bộ 15 bước...' : 'Tạo trọn gói 15 Bước A–Z'}
        </button>
      </div>
      {err && <div className="err-text">{err}</div>}

      {result && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {result.aiUsed ? (
            <div className="ok-text" style={{ marginTop: 0 }}>
              Tạo bởi AI ({result.provider}
              {result.model ? ` / ${result.model}` : ''}){result.transcriptUsed ? ' • có dùng lời thoại' : ' • không có lời thoại'}
            </div>
          ) : (
            <div className="info-callout" style={{ borderColor: 'rgba(251,191,36,0.5)', fontSize: 12.5 }}>
              <div className="row" style={{ gap: 6, color: '#fbbf24', fontWeight: 600 }}>
                <AlertTriangle size={14} /> Gợi ý tự động theo mẫu ngôn ngữ ({language.toUpperCase()}) — chưa cắm API Key LLM
              </div>
              <div className="muted" style={{ marginTop: 4 }}>
                {result.aiError ? `Lý do: ${result.aiError}. ` : ''}Đã dựng sẵn khung 15 bước từ từ khoá{result.transcriptUsed ? ', lời thoại' : ''} và thông tin thêm.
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

          {/* Bước 5 & 13: Từ khóa SEO chính + Đổi tên file SEO thô */}
          <div className="card" style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
              <span className="field-label" style={{ margin: 0 }}>Bước 5 & 13 • Từ khóa hạt nhân & SEO Tên file thô</span>
              {result.primaryKeyword && (
                <span className="pill" style={{ cursor: 'pointer' }} title="Click để sao chép từ khóa chính" onClick={() => copyText(result.primaryKeyword || '')}>
                  🔑 {result.primaryKeyword}
                </span>
              )}
            </div>
            <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
              <input
                className="input grow"
                value={seoFilenameEdit}
                onChange={(e) => setSeoFilenameEdit(e.target.value)}
                placeholder="resumen-donghua-ep1.mp4"
              />
              <CopyButton text={seoFilenameEdit} label="Sao chép tên file SEO" />
              {filePath && (
                <button className="btn btn-purple" style={{ whiteSpace: 'nowrap' }} disabled={renamingSeo || !seoFilenameEdit.trim()} onClick={handleRenameSeo}>
                  {renamingSeo ? 'Đang đổi...' : 'Đổi tên file thật'}
                </button>
              )}
            </div>
            {seoRenameMsg && <div className="ok-text" style={{ margin: 0, fontSize: 11.5 }}>{seoRenameMsg}</div>}
          </div>

          {/* Bước 3: 5 phương án tiêu đề */}
          <div>
            <div className="field-label">Bước 3 • 5 phương án Tiêu đề chuẩn CTR</div>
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

          {/* Bước 6 & 8: Mô tả (gắn sẵn Hook 2 dòng đầu + Chapters 00:00 + Hashtag) */}
          <div>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <div className="field-label" style={{ margin: 0 }}>Bước 6 & 8 • Mô tả chuẩn SEO (đã nhúng sẵn Chapters 00:00 & Hashtag)</div>
              <CopyButton text={description} />
            </div>
            <textarea className="input" rows={8} style={{ width: '100%', resize: 'vertical', marginTop: 6 }} value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>

          {result.chaptersText && (
            <div>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <div className="field-label" style={{ margin: 0 }}>Bước 8 • Phân đoạn Timestamp (00:00 Chapters riêng)</div>
                <CopyButton text={result.chaptersText} label="Sao chép Chapters" />
              </div>
              <pre className="muted" style={{ margin: '6px 0 0', padding: '8px 10px', borderRadius: 8, background: 'rgba(255,255,255,0.03)', fontSize: 12, whiteSpace: 'pre-wrap' }}>
                {result.chaptersText}
              </pre>
            </div>
          )}

          {/* Bước 7: Kịch bản Outro 15s kéo sang End Screen */}
          {result.endScreenScript && (
            <div className="card" style={{ padding: '10px 12px' }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <div className="field-label" style={{ margin: 0 }}>Bước 7 • Lời dẫn 15s cuối giữ chân bấm Màn hình kết thúc (End Screen)</div>
                <CopyButton text={result.endScreenScript} />
              </div>
              <div style={{ fontSize: 12.5, marginTop: 6, lineHeight: 1.5 }}>{result.endScreenScript}</div>
            </div>
          )}

          {/* Bước 9: 3 mẫu bình luận ghim Seeding */}
          {result.pinnedComments && result.pinnedComments.length > 0 && (
            <div>
              <div className="field-label">Bước 9 • Bình luận ghim & Seeding mồi tranh luận</div>
              <div className="list">
                {result.pinnedComments.map((c, idx) => (
                  <div key={idx} className="list-item" style={{ padding: '7px 10px' }}>
                    <span style={{ fontSize: 12.5 }}>{c}</span>
                    <CopyButton text={c} />
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Bước 10: Bài đăng Tab Cộng đồng + Poll */}
          {result.communityPost && (
            <div className="card" style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <div className="field-label" style={{ margin: 0 }}>Bước 10 • Bài đăng Tab Cộng đồng + Poll bình chọn</div>
                <CopyButton
                  text={`${result.communityPost.text}\n\n📊 ${result.communityPost.pollQuestion}\n${result.communityPost.pollOptions.map((o, i) => `${i + 1}. ${o}`).join('\n')}`}
                  label="Sao chép trọn bài Cộng đồng"
                />
              </div>
              <div style={{ fontSize: 12.5 }}>{result.communityPost.text}</div>
              <div style={{ fontSize: 12, fontWeight: 600, color: '#a78bfa' }}>📊 {result.communityPost.pollQuestion}</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                {result.communityPost.pollOptions.map((opt, idx) => (
                  <div key={idx} className="list-item" style={{ padding: '5px 8px', fontSize: 12 }}>
                    <span>{idx + 1}. {opt}</span>
                    <CopyButton text={opt} />
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Bước 11 & 12: Hashtags & Thẻ Tag */}
          <div>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <div className="field-label" style={{ margin: 0 }}>Bước 11 • Hashtag ({result.hashtags.length} — chuẩn 3–5 thẻ)</div>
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
              <div className="field-label" style={{ margin: 0 }}>Bước 12 • Thẻ Tag ({result.tags.length} — giới hạn 500 ký tự)</div>
              <CopyButton text={result.tags.join(', ')} label="Sao chép tất cả tag" />
            </div>
            <div className="muted" style={{ fontSize: 12.5, marginTop: 6 }}>{result.tags.join(', ')}</div>
          </div>

          {/* Bước 14 & 15: Giờ vàng & Checklist Upload/Đăng */}
          {result.publishGuide && (
            <div className="card" style={{ padding: '10px 12px', borderColor: 'rgba(52,211,153,0.35)', display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div className="field-label" style={{ margin: 0, color: '#34d399' }}>
                Bước 14 & 15 • Giờ vàng đăng bài & Kỹ thuật Upload ({result.publishGuide.audioLanguage})
              </div>
              <div style={{ fontSize: 12 }}>
                <strong>Khung giờ vàng (theo giờ VN):</strong> {result.publishGuide.goldenHoursVn}
              </div>
              <div className="muted" style={{ fontSize: 11.5 }}>
                Chế độ khuyên dùng: <b>{result.publishGuide.recommendedPrivacy}</b> • Mã ngôn ngữ API: <code>{result.publishGuide.audioLanguage}</code>
              </div>
              <ul style={{ margin: '4px 0 0', paddingLeft: 18, fontSize: 12, lineHeight: 1.6 }}>
                {result.publishGuide.checklist.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </div>
          )}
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
        <SuggestionPanel
          filePath={filePath}
          onTitles={setTitles}
          onRenamedFile={(np) => {
            setFilePath(np);
            reloadVideos();
          }}
        />
        <ThumbnailPanel filePath={filePath} titleSuggestions={titles} />
      </div>
    </div>
  );
}
