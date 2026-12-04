import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Zap,
  ShieldCheck,
  Sparkles,
  Check,
  Copy,
  Square,
  Trash2,
  FolderOpen,
  CheckCircle2,
  Sliders,
  Upload,
  BookMarked,
} from 'lucide-react';
import { api, DownloadedFile } from '../api';
import { DubSyncReport, FactoryOutputItem, FactoryRun, shortsApi, ShortsPlatform } from '../api/shorts';
import { automationExtra, PublishAccount } from '../api/automationExtra';
import { GlossaryPanel } from './GlossaryPanel';
import { copyText, fmtTime, VideoPicker } from './ShortsShared';

const SERIES_PREFS_KEY = 'n3on_factory_series_v1';
function loadSeriesPrefs() {
  try {
    const raw = localStorage.getItem(SERIES_PREFS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function CopyBtn({ text, label = 'Sao chép' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="btn"
      style={{ padding: '4px 9px', fontSize: 11.5 }}
      onClick={() => {
        copyText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      }}
    >
      {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? 'Đã chép' : label}
    </button>
  );
}

const STEPS = [
  { idx: 1, label: '1. Cắt cao trào & Bóc thoại' },
  { idx: 2, label: '2. Dịch & Lồng tiếng AI' },
  { idx: 3, label: '3. Bộ Kit 15 Bước A–Z' },
  { idx: 4, label: '4. Dựng Anti-Reup + Thumbnail' },
  { idx: 5, label: '5. Thành phẩm / Đăng kênh' },
];

function AudioReportBox({ report, onSeek }: { report: DubSyncReport; onSeek: (sec: number) => void }) {
  const bad = report.needsReview;
  const KIND_COLOR: Record<string, string> = { missing: '#f87171', overlap: '#fb923c', voice_switch: '#facc15', fast: '#93c5fd' };
  return (
    <div
      style={{
        padding: '9px 11px',
        borderRadius: 8,
        fontSize: 12,
        border: bad ? '1px solid rgba(248,113,113,0.55)' : '1px solid rgba(52,211,153,0.45)',
        background: bad ? 'rgba(248,113,113,0.08)' : 'rgba(52,211,153,0.08)',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
      }}
    >
      <strong style={{ color: bad ? '#fca5a5' : '#34d399' }}>
        {bad ? '⚠ CẦN NGHE KIỂM TRA TIẾNG TRƯỚC KHI ĐĂNG' : '✓ Tiếng lồng đạt chuẩn'}
      </strong>
      <div>{report.summary}</div>
      {report.totalLines > 0 && (
        <div className="muted" style={{ fontSize: 11.5 }}>
          {report.totalLines} câu • mất tiếng {report.missingLines} • chồng tiếng {report.overlapLines} • đổi giọng Google {report.googleFallbackLines} • đọc nhanh {report.fastLines}
          {report.shortenedLines ? ` • AI đã rút gọn ${report.shortenedLines} câu` : ''}
          {report.backgroundSeparated === true ? ' • tách nhạc nền OK' : report.backgroundSeparated === false ? ' • tách nhạc nền LỖI' : ''}
        </div>
      )}
      {report.issues.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, maxHeight: 120, overflowY: 'auto' }}>
          {report.issues.map((it) => (
            <button
              key={`${it.line}-${it.kind}`}
              className="btn"
              style={{ padding: '2px 7px', fontSize: 11, borderColor: KIND_COLOR[it.kind] || 'var(--border)' }}
              title={`Câu ${it.line}: ${it.detail}`}
              onClick={() => onSeek(it.startSec)}
            >
              ▶ {it.time} • {it.detail}
            </button>
          ))}
        </div>
      )}
      {report.issues.length > 0 && (
        <div className="muted" style={{ fontSize: 10.5 }}>
          Bấm mốc để tua video tới câu đó. Mốc tính theo đoạn gốc; Anti-Reup tăng tốc nhẹ nên thực tế có thể sớm hơn ~3–8%.
        </div>
      )}
    </div>
  );
}

function FactoryOutputCard({ item }: { item: FactoryOutputItem }) {
  const [openKit, setOpenKit] = useState(true);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const { kit } = item;
  const seek = (sec: number) => {
    const v = videoRef.current;
    if (!v) return;
    // Anti-Reup speeds output up a little; estimate the position from the length ratio.
    const srcLen = Math.max(1, item.end - item.start);
    const ratio = v.duration && Number.isFinite(v.duration) ? v.duration / srcLen : 1;
    v.currentTime = Math.max(0, sec * ratio - 1);
    void v.play();
  };

  return (
    <div className="card" style={{ border: '1px solid rgba(168,85,247,0.45)', display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <span className="pill live">Thành phẩm #{item.clipIndex}</span>
          <strong style={{ fontSize: 13.5 }}>{item.videoName}</strong>
          <span className="muted" style={{ fontSize: 12 }}>
            ({fmtTime(item.start)} → {fmtTime(item.end)})
          </span>
          {item.antiReupLevel && (
            <span className="pill" style={{ background: 'rgba(124,58,237,0.22)', color: '#d8b4fe' }}>
              🛡️ Anti-Reup {item.antiReupLevel.toUpperCase()}
            </span>
          )}
          {item.dubProvider && <span className="pill">🎙️ {item.dubProvider}</span>}
          {item.needsReview && (
            <span className="pill" style={{ background: 'rgba(248,113,113,0.2)', color: '#fca5a5' }}>
              ⚠ CẦN KIỂM TRA
            </span>
          )}
        </div>
        <div className="row" style={{ gap: 6 }}>
          <button className="btn" onClick={() => api.openFolder(item.videoPath)}>
            <FolderOpen size={13} /> Mở thư mục chứa file
          </button>
          <button className="btn btn-purple" onClick={() => setOpenKit((v) => !v)}>
            <Sparkles size={13} /> {openKit ? 'Thu gọn 15 Bước' : 'Mở Bộ Kit 15 Bước'}
          </button>
        </div>
      </div>

      {/* Video + Thumbnail Preview Side by Side */}
      <div className="split-2" style={{ gridTemplateColumns: item.thumbnailPath ? '1fr 1fr' : '1fr', gap: 12, alignItems: 'start' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div className="field-label" style={{ margin: 0 }}>Video thành phẩm (Đã lồng tiếng + Đốt Sub + Anti-Reup + Đổi tên SEO)</div>
          <video
            ref={videoRef}
            src={api.mediaUrl(item.videoPath)}
            controls
            preload="metadata"
            style={{ width: '100%', maxHeight: 360, background: '#000', borderRadius: 8, border: '1px solid var(--border)' }}
          />
        </div>
        {item.thumbnailPath && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="field-label" style={{ margin: 0 }}>Bước 2 • Ảnh bìa Thumbnail tự động</span>
              <button className="btn" style={{ padding: '3px 8px', fontSize: 11.5 }} onClick={() => api.openFolder(item.thumbnailPath)}>
                <FolderOpen size={12} /> Mở ảnh
              </button>
            </div>
            <img
              src={api.mediaUrl(item.thumbnailPath)}
              alt="Thumbnail"
              style={{ width: '100%', maxHeight: 360, objectFit: 'contain', background: '#0b0e15', borderRadius: 8, border: '1px solid var(--border)' }}
            />
          </div>
        )}
      </div>

      {item.audioReport && <AudioReportBox report={item.audioReport} onSeek={seek} />}

      {item.publish && (
        <div className="info-callout" style={{ borderColor: 'rgba(52,211,153,0.45)', fontSize: 12.5 }}>
          <Upload size={13} style={{ verticalAlign: 'middle', marginRight: 6 }} />
          Đã đưa vào hàng đợi đăng tự động (Job <code>{item.publish.jobId}</code> • trạng thái: <b>{item.publish.status}</b>
          {item.publish.scheduledFor ? ` • hẹn đăng: ${new Date(item.publish.scheduledFor).toLocaleString('vi-VN')}` : ''}).
        </div>
      )}

      {/* Full 15-Step YouTube A-Z Package */}
      {openKit && kit && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 8, borderTop: '1px solid var(--border)' }}>
          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
            <strong style={{ fontSize: 13, color: '#c084fc' }}>📦 Trọn Bộ Kit Xuất Bản 15 Bước YouTube A–Z ({(kit.language || 'es').toUpperCase()})</strong>
            {kit.primaryKeyword && (
              <span className="pill" style={{ cursor: 'pointer' }} onClick={() => copyText(kit.primaryKeyword || '')} title="Click để chép từ khóa chính">
                🔑 Từ khóa chính: {kit.primaryKeyword}
              </span>
            )}
          </div>

          <div>
            <div className="field-label">Bước 3 • 5 Tiêu đề chuẩn CTR</div>
            <div className="list">
              {kit.titles.map((t, i) => (
                <div key={i} className="list-item" style={{ padding: '6px 10px' }}>
                  <span style={{ fontSize: 12.5 }}>
                    <b>#{i + 1}</b> {t}
                  </span>
                  <CopyBtn text={t} />
                </div>
              ))}
            </div>
          </div>

          <div>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="field-label" style={{ margin: 0 }}>Bước 6, 8 & 11 • Mô tả chuẩn SEO (đã gắn sẵn Chapters 00:00 & Hashtag)</span>
              <CopyBtn text={kit.description} label="Sao chép Mô tả" />
            </div>
            <pre
              style={{
                margin: '6px 0 0',
                padding: '9px 11px',
                borderRadius: 8,
                background: 'rgba(255,255,255,0.03)',
                border: '1px solid var(--border)',
                fontSize: 12,
                whiteSpace: 'pre-wrap',
                maxHeight: 160,
                overflowY: 'auto',
              }}
            >
              {kit.description}
            </pre>
          </div>

          {kit.endScreenScript && (
            <div className="info-callout" style={{ fontSize: 12.5 }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <strong>Bước 7 • Câu chốt 15s cuối kéo bấm Màn hình kết thúc (End Screen)</strong>
                <CopyBtn text={kit.endScreenScript} />
              </div>
              <div style={{ marginTop: 4 }}>{kit.endScreenScript}</div>
            </div>
          )}

          {kit.pinnedComments && kit.pinnedComments.length > 0 && (
            <div>
              <div className="field-label">Bước 9 • Bình luận ghim Seeding kích tranh luận</div>
              <div className="list">
                {kit.pinnedComments.map((c, i) => (
                  <div key={i} className="list-item" style={{ padding: '6px 10px' }}>
                    <span style={{ fontSize: 12 }}>{c}</span>
                    <CopyBtn text={c} />
                  </div>
                ))}
              </div>
            </div>
          )}

          {kit.communityPost && (
            <div className="info-callout" style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12 }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <strong>Bước 10 • Bài đăng Tab Cộng đồng + Poll bình chọn</strong>
                <CopyBtn
                  text={`${kit.communityPost.text}\n\n📊 ${kit.communityPost.pollQuestion}\n${kit.communityPost.pollOptions.map((o, idx) => `${idx + 1}. ${o}`).join('\n')}`}
                  label="Chép bài Cộng đồng"
                />
              </div>
              <div>{kit.communityPost.text}</div>
              <div style={{ color: '#a78bfa', fontWeight: 600 }}>📊 {kit.communityPost.pollQuestion}</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                {kit.communityPost.pollOptions.map((opt, idx) => (
                  <div key={idx} className="list-item" style={{ padding: '4px 8px', fontSize: 11.5 }}>
                    <span>
                      {idx + 1}. {opt}
                    </span>
                    <CopyBtn text={opt} />
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="split-2" style={{ gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="field-label" style={{ margin: 0 }}>Bước 11 • Hashtag ({kit.hashtags.length})</span>
                <CopyBtn text={kit.hashtags.join(' ')} />
              </div>
              <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>{kit.hashtags.join(' ')}</div>
            </div>
            <div>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="field-label" style={{ margin: 0 }}>Bước 12 • Thẻ Tag ({kit.tags.length})</span>
                <CopyBtn text={kit.tags.join(', ')} />
              </div>
              <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>{kit.tags.join(', ')}</div>
            </div>
          </div>

          {kit.publishGuide && (
            <div className="muted" style={{ fontSize: 11.5, padding: '8px 10px', borderRadius: 8, background: 'rgba(52,211,153,0.08)', border: '1px solid rgba(52,211,153,0.28)' }}>
              <strong style={{ color: '#34d399' }}>Bước 14–15 • Khung giờ vàng ({kit.publishGuide.audioLanguage}):</strong> {kit.publishGuide.goldenHoursVn} • Chế độ khuyên dùng: <b>{kit.publishGuide.recommendedPrivacy}</b>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function OneClickFactoryPanel({
  videos,
  reloadVideos,
  filePath,
  setFilePath,
}: {
  videos: DownloadedFile[];
  reloadVideos: () => void;
  filePath: string;
  setFilePath: (p: string) => void;
}) {
  const savedSeries = loadSeriesPrefs();
  // Core 1-click settings (sensible defaults pre-configured for Spanish Tier-2 Reup!)
  const [cutMode, setCutMode] = useState<'top_shorts' | 'full_video'>('top_shorts');
  const [topCount, setTopCount] = useState(1);
  const [minLen, setMinLen] = useState(25);
  const [maxLen, setMaxLen] = useState(58);
  const [resolution, setResolution] = useState<'1080x1920' | '1920x1080'>('1080x1920');
  const [targetLang, setTargetLang] = useState('Spanish (Latin America)');
  const [voice, setVoice] = useState('capcut-es-recap');
  const [extraContext, setExtraContext] = useState('');

  // Series (1 episode per run): remembered across episodes + auto-increments episodeNumber on completion!
  const [seriesName, setSeriesName] = useState<string>(String(savedSeries.seriesName || ''));
  const [episodeNumber, setEpisodeNumber] = useState<number>(Math.max(1, Number(savedSeries.episodeNumber) || 1));
  const [trimIntroSec, setTrimIntroSec] = useState<number>(Math.max(0, Number(savedSeries.trimIntroSec) || 0));
  const [trimOutroSec, setTrimOutroSec] = useState<number>(Math.max(0, Number(savedSeries.trimOutroSec) || 0));
  const [playlistId, setPlaylistId] = useState<string>(String(savedSeries.playlistId || ''));
  const [glossaryOpen, setGlossaryOpen] = useState(false);
  const lastBumpedRunRef = useRef<string>('');

  // Advanced / Editor + Anti-Reup Pro + Publish options (enabled by default!)
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [aspectFill, setAspectFill] = useState<'blur_bg' | 'fill' | 'fit'>('blur_bg');
  const [multiSpeaker, setMultiSpeaker] = useState(true);
  const [keepBackground, setKeepBackground] = useState(true);
  const [burnSubtitles, setBurnSubtitles] = useState(true);
  const [cheSub, setCheSub] = useState(true);
  const [overlayHookTitle, setOverlayHookTitle] = useState(true);
  const [watermarkText, setWatermarkText] = useState('');
  const [filterPreset, setFilterPreset] = useState('cinema');
  const [antiReup, setAntiReup] = useState(true);
  const [antiReupLevel, setAntiReupLevel] = useState<'light' | 'standard' | 'aggressive'>('standard');
  const [antiReupAudio, setAntiReupAudio] = useState(true);
  const [antiReupCut, setAntiReupCut] = useState(false);
  const [autoRenameSeo, setAutoRenameSeo] = useState(true);
  const [autoThumbnail, setAutoThumbnail] = useState(true);

  const [accounts, setAccounts] = useState<PublishAccount[]>([]);
  const [publishAccountId, setPublishAccountId] = useState('');
  const [publishPrivacy, setPublishPrivacy] = useState<'unlisted' | 'private' | 'public'>('unlisted');
  const [publishAfterMinutes, setPublishAfterMinutes] = useState(0);

  const [runs, setRuns] = useState<FactoryRun[]>([]);
  const [activeId, setActiveId] = useState('');
  const [activeRun, setActiveRun] = useState<FactoryRun | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const loadRuns = useCallback(() => {
    shortsApi
      .listFactoryRuns()
      .then((r) => {
        setRuns(r.runs);
        setActiveId((cur) => cur || r.runs[0]?.id || '');
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadRuns();
    automationExtra
      .listPublishAccounts()
      .then((r) => setAccounts(r.accounts))
      .catch(() => {});
  }, [loadRuns]);

  useEffect(() => {
    if (!activeId) {
      setActiveRun(null);
      return;
    }
    shortsApi
      .getFactoryRun(activeId)
      .then((r) => setActiveRun(r.run))
      .catch(() => setActiveRun(null));
  }, [activeId]);

  useEffect(() => {
    try {
      localStorage.setItem(
        SERIES_PREFS_KEY,
        JSON.stringify({ seriesName, episodeNumber, trimIntroSec, trimOutroSec, playlistId })
      );
    } catch {
      /* ignore */
    }
  }, [seriesName, episodeNumber, trimIntroSec, trimOutroSec, playlistId]);

  const anyRunning = Boolean(activeRun?.status === 'running' || runs.some((r) => r.status === 'running'));
  useEffect(() => {
    if (!anyRunning) return;
    const t = setInterval(() => {
      loadRuns();
      if (activeId) {
        shortsApi
          .getFactoryRun(activeId)
          .then((r) => {
            setActiveRun(r.run);
            if (r.run.status === 'done') {
              reloadVideos();
              if (
                r.run.options.cutMode === 'full_video' &&
                Number(r.run.options.episodeNumber) > 0 &&
                lastBumpedRunRef.current !== r.run.id
              ) {
                lastBumpedRunRef.current = r.run.id;
                setEpisodeNumber(Number(r.run.options.episodeNumber) + 1);
              }
            }
          })
          .catch(() => {});
      }
    }, 1200);
    return () => clearInterval(t);
  }, [anyRunning, activeId, loadRuns, reloadVideos]);

  const handleLangChange = (next: string) => {
    setTargetLang(next);
    if (next === 'Spanish (Latin America)') setVoice('capcut-es-recap');
    else if (next === 'Spanish (Spain)') setVoice('es-ES-AlvaroNeural');
    else if (next === 'Brazilian Portuguese') setVoice('capcut-pt-recap');
    else if (next === 'English') setVoice('capcut-en-recap');
    else if (next === 'Tiếng Việt') setVoice('capcut-hoatngon');
  };

  const handleStart = async () => {
    if (!filePath) {
      setErr('Đẩy 1 file video vào hoặc chọn từ thư viện trước khi chạy.');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const pickedAcc = accounts.find((a) => a.id === publishAccountId);
      const res = await shortsApi.startFactory({
        filePath,
        cutMode,
        topCount,
        minLen,
        maxLen,
        resolution,
        aspectFill,
        targetLang,
        voice,
        multiSpeaker,
        keepBackground,
        burnSubtitles,
        cheSub,
        overlayHookTitle,
        watermarkText,
        filterPreset,
        antiReup,
        antiReupLevel,
        antiReupAudio,
        antiReupCut,
        seriesName: cutMode === 'full_video' ? seriesName.trim() : '',
        episodeNumber: cutMode === 'full_video' && seriesName.trim() ? episodeNumber : 0,
        trimIntroSec: cutMode === 'full_video' ? trimIntroSec : 0,
        trimOutroSec: cutMode === 'full_video' ? trimOutroSec : 0,
        extraContext,
        autoRenameSeo,
        autoThumbnail,
        publishAccountId: publishAccountId || undefined,
        publishPlatform: (pickedAcc?.platform as ShortsPlatform) || 'youtube',
        publishPrivacy,
        publishAfterMinutes,
        playlistId: cutMode === 'full_video' && playlistId.trim() ? playlistId.trim() : undefined,
      });
      setActiveId(res.run.id);
      setActiveRun(res.run);
      loadRuns();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Không khởi chạy được dây chuyền 1-Click.');
    } finally {
      setBusy(false);
    }
  };

  const handleControl = async (id: string, action: 'cancel' | 'remove') => {
    try {
      await shortsApi.controlFactoryRun(id, action);
      if (action === 'remove' && id === activeId) {
        setActiveId('');
        setActiveRun(null);
      }
      loadRuns();
    } catch {
      // ignore
    }
  };

  return (
    <div className="split-2" style={{ gridTemplateColumns: 'minmax(330px, 0.92fr) 1.55fr', alignItems: 'start' }}>
      {/* Left Column: 1-Click Input & Preset Controls */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12, border: '1px solid rgba(168,85,247,0.35)' }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h2 className="card-title" style={{ margin: 0 }}>
              ⚡ Đẩy 1 Video → Ra Trọn Gói Reup
            </h2>
            <span className="pill live">All-in-One</span>
          </div>

          <VideoPicker value={filePath} onChange={setFilePath} videos={videos} onReload={reloadVideos} />

          <div className="field">
            <label>Kiểu đầu ra</label>
            <div className="segmented-2">
              <button
                className={cutMode === 'top_shorts' ? 'active' : ''}
                onClick={() => {
                  setCutMode('top_shorts');
                  setResolution('1080x1920');
                  setAntiReupLevel('standard');
                  setAntiReupCut(false);
                  setMultiSpeaker(true);
                }}
              >
                ✂️ Tự cắt Shorts cao trào (9:16)
              </button>
              <button
                className={cutMode === 'full_video' ? 'active' : ''}
                onClick={() => {
                  setCutMode('full_video');
                  setResolution('1920x1080');
                  setAntiReup(true);
                  setAntiReupLevel('aggressive');
                  setAntiReupCut(true);
                  setMultiSpeaker(false);
                }}
              >
                🎬 Phim Bộ / Full Video
              </button>
            </div>
          </div>

          {cutMode === 'top_shorts' ? (
            <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr 1fr' }}>
              <div className="field">
                <label>Số video xuất ra</label>
                <input className="input" type="number" min={1} max={10} value={topCount} onChange={(e) => setTopCount(Math.max(1, Number(e.target.value) || 1))} />
              </div>
              <div className="field">
                <label>Ngắn nhất (s)</label>
                <input className="input" type="number" min={10} max={180} value={minLen} onChange={(e) => setMinLen(Number(e.target.value) || 25)} />
              </div>
              <div className="field">
                <label>Dài nhất (s)</label>
                <input className="input" type="number" min={15} max={300} value={maxLen} onChange={(e) => setMaxLen(Number(e.target.value) || 58)} />
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="form-grid" style={{ gridTemplateColumns: '1.8fr 0.7fr' }}>
                <div className="field">
                  <label>Tên bộ phim (đồng bộ Tiêu đề, SEO & Thumbnail)</label>
                  <input
                    className="input"
                    placeholder="VD: Cultivo Inmortal"
                    value={seriesName}
                    onChange={(e) => setSeriesName(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>Tập số</label>
                  <input
                    className="input"
                    type="number"
                    min={1}
                    max={9999}
                    value={episodeNumber}
                    onChange={(e) => setEpisodeNumber(Math.max(1, Number(e.target.value) || 1))}
                  />
                </div>
              </div>

              <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
                <div className="field">
                  <label>Cắt bỏ Opening đầu (giây)</label>
                  <input
                    className="input"
                    type="number"
                    min={0}
                    max={600}
                    placeholder="0 (VD: 90)"
                    value={trimIntroSec}
                    onChange={(e) => setTrimIntroSec(Math.max(0, Number(e.target.value) || 0))}
                  />
                </div>
                <div className="field">
                  <label>Cắt bỏ Ending cuối (giây)</label>
                  <input
                    className="input"
                    type="number"
                    min={0}
                    max={600}
                    placeholder="0 (VD: 85)"
                    value={trimOutroSec}
                    onChange={(e) => setTrimOutroSec(Math.max(0, Number(e.target.value) || 0))}
                  />
                </div>
              </div>

              <div className="field">
                <label>Khung hình Phim Bộ / Full Video</label>
                <select className="select" value={resolution} onChange={(e) => setResolution(e.target.value as '1080x1920' | '1920x1080')}>
                  <option value="1920x1080">Ngang 16:9 (1920×1080 • YouTube Video dài — khuyên dùng)</option>
                  <option value="1080x1920">Dọc 9:16 (1080×1920 • Shorts / TikTok / Reels)</option>
                </select>
                <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>
                  Phim Bộ: khóa 1 giọng chủ đạo xuyên suốt, cắt nhạc Opening/Ending trước khi lồng tiếng, tự nhảy Tập +1 sau mỗi lần chạy xong.
                </div>
              </div>

              <div className="row" style={{ justifyContent: 'space-between', gap: 6 }}>
                <button className={`btn ${glossaryOpen ? 'btn-active-tab' : ''}`} style={{ fontSize: 12 }} onClick={() => setGlossaryOpen((v) => !v)}>
                  <BookMarked size={13} /> {glossaryOpen ? 'Ẩn Từ điển tên nhân vật' : 'Từ điển tên nhân vật (Glossary)'}
                </button>
                <span className="muted" style={{ fontSize: 11 }}>Khóa tên nhân vật / tông môn không nhảy giữa các tập</span>
              </div>

              {glossaryOpen && (
                <div style={{ maxHeight: 280, overflowY: 'auto' }}>
                  <GlossaryPanel scope="subtitle" compact onClose={() => setGlossaryOpen(false)} />
                </div>
              )}
            </div>
          )}

          <div className="form-grid" style={{ gridTemplateColumns: '1.15fr 1fr' }}>
            <div className="field">
              <label>Ngôn ngữ Lồng tiếng & Bộ Kit 15 Bước</label>
              <select className="select" value={targetLang} onChange={(e) => handleLangChange(e.target.value)}>
                <option value="Spanish (Latin America)">Español (ES Mỹ Latin • Khuyên dùng)</option>
                <option value="Brazilian Portuguese">Português (PT-BR Brazil • Tier-2)</option>
                <option value="Spanish (Spain)">Español (Tây Ban Nha)</option>
                <option value="English">English (US / UK)</option>
                <option value="Tiếng Việt">Tiếng Việt</option>
                <option value="keep">Giữ nguyên âm gốc (chỉ lách Reup + SEO)</option>
              </select>
            </div>
            {targetLang !== 'keep' && (
              <div className="field">
                <label>Giọng đọc</label>
                <select className="select" value={voice} onChange={(e) => setVoice(e.target.value)}>
                  <option value="capcut-es-recap">Narrador Resumen Rápido (es-MX)</option>
                  <option value="capcut-es-drama">Narradora Drama (es-MX)</option>
                  <option value="es-ES-AlvaroNeural">Álvaro Documental (es-ES)</option>
                  <option value="capcut-pt-recap">Narrador Resumo Rápido (pt-BR)</option>
                  <option value="capcut-pt-drama">Narradora Drama (pt-BR)</option>
                  <option value="capcut-en-recap">Movie Recap Narrator (en-US)</option>
                  <option value="capcut-hoatngon">Cô Gái Hoạt Ngôn (vi-VN)</option>
                  <option value="capcut-namreview">Nam Review Phim (vi-VN)</option>
                </select>
              </div>
            )}
          </div>

          <div className="field">
            <label>Gợi ý ngữ cảnh thêm (không bắt buộc — giúp đặt tiêu đề/SEO sát ngách hơn)</label>
            <input
              className="input"
              placeholder="VD: Donghua tu tiên nghịch tập, main Lâm Phong thức tỉnh..."
              value={extraContext}
              onChange={(e) => setExtraContext(e.target.value)}
            />
          </div>

          {/* Summary Badges of Active Automated Layers */}
          <div
            style={{
              padding: '8px 10px',
              borderRadius: 8,
              background: 'rgba(124,58,237,0.1)',
              border: '1px solid rgba(168,85,247,0.3)',
              fontSize: 11.5,
              lineHeight: 1.5,
            }}
          >
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
              <strong style={{ color: '#d8b4fe' }}>
                <ShieldCheck size={13} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                Đã bật tự động:
              </strong>
              <button className="btn" style={{ padding: '2px 8px', fontSize: 11 }} onClick={() => setShowAdvanced((v) => !v)}>
                <Sliders size={11} /> {showAdvanced ? 'Ẩn tùy chỉnh sâu' : 'Tùy chỉnh sâu'}
              </button>
            </div>
            <div className="muted">
              {[
                antiReup ? `Anti-Reup Pro (${antiReupLevel})` : null,
                cheSub ? 'Che Sub gốc' : null,
                burnSubtitles ? 'Đốt Sub vàng' : null,
                overlayHookTitle ? 'Dán Hook đầu video' : null,
                autoRenameSeo ? 'Đổi tên file SEO' : null,
                autoThumbnail ? 'Vẽ Thumbnail' : null,
                '15 Bước YouTube A–Z',
              ]
                .filter(Boolean)
                .join(' • ')}
            </div>
          </div>

          {showAdvanced && (
            <div className="card" style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 8, background: 'rgba(255,255,255,0.02)' }}>
              <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
                <div className="field">
                  <label>Cấp độ Anti-Reup Pro</label>
                  <select
                    className="select"
                    value={antiReup ? antiReupLevel : 'off'}
                    onChange={(e) => {
                      if (e.target.value === 'off') setAntiReup(false);
                      else {
                        setAntiReup(true);
                        const lv = e.target.value as 'light' | 'standard' | 'aggressive';
                        setAntiReupLevel(lv);
                        if (lv === 'aggressive') setAntiReupCut(true);
                      }
                    }}
                  >
                    <option value="light">Nhẹ (Zoom thở + Xoay vi mô)</option>
                    <option value="standard">Tiêu chuẩn (+ Lật gương + Đổi vân tay âm)</option>
                    <option value="aggressive">Mạnh (+ Viền tối + Cắt nhịp vi mô)</option>
                    <option value="off">Tắt Anti-Reup</option>
                  </select>
                </div>
                <div className="field">
                  <label>Khung dọc 9:16 & Màu</label>
                  <select className="select" value={aspectFill} onChange={(e) => setAspectFill(e.target.value as 'blur_bg' | 'fill' | 'fit')}>
                    <option value="blur_bg">Nền mờ (Giữ trọn cảnh ngang)</option>
                    <option value="fill">Phóng to lấp đầy 9:16</option>
                    <option value="fit">Viền đen</option>
                  </select>
                </div>
              </div>

              <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
                <div className="field">
                  <label>Tone màu Bàn dựng</label>
                  <select className="select" value={filterPreset} onChange={(e) => setFilterPreset(e.target.value)}>
                    <option value="cinema">Cinema (Điện ảnh)</option>
                    <option value="vivid">Vivid (Rực rỡ bắt mắt)</option>
                    <option value="warm">Warm (Ấm)</option>
                    <option value="cool">Cool (Lạnh)</option>
                    <option value="none">Màu gốc</option>
                  </select>
                </div>
                <div className="field">
                  <label>Watermark chữ kênh (tùy chọn)</label>
                  <input className="input" placeholder="@TenKenhCuaBan" value={watermarkText} onChange={(e) => setWatermarkText(e.target.value)} />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, fontSize: 12 }}>
                <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                  <input type="checkbox" checked={cheSub} onChange={(e) => setCheSub(e.target.checked)} /> Che Sub cứng gốc
                </label>
                <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                  <input type="checkbox" checked={burnSubtitles} onChange={(e) => setBurnSubtitles(e.target.checked)} /> Đốt phụ đề nổi
                </label>
                <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                  <input type="checkbox" checked={overlayHookTitle} onChange={(e) => setOverlayHookTitle(e.target.checked)} /> {cutMode === 'full_video' ? 'Dán Tiêu đề Hook 6s đầu' : 'Dán Tiêu đề Hook lên đỉnh'}
                </label>
                <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                  <input type="checkbox" checked={multiSpeaker} onChange={(e) => setMultiSpeaker(e.target.checked)} /> Đa giọng nam/nữ tự động
                </label>
                <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                  <input type="checkbox" checked={keepBackground} onChange={(e) => setKeepBackground(e.target.checked)} /> Giữ nhạc nền gốc
                </label>
                <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                  <input type="checkbox" checked={antiReupAudio} onChange={(e) => setAntiReupAudio(e.target.checked)} /> Đổi vân tay âm thanh
                </label>
                <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                  <input type="checkbox" checked={autoRenameSeo} onChange={(e) => setAutoRenameSeo(e.target.checked)} /> Bước 13: Đổi tên file SEO
                </label>
                <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                  <input type="checkbox" checked={autoThumbnail} onChange={(e) => setAutoThumbnail(e.target.checked)} /> Bước 2: Vẽ ảnh Thumbnail
                </label>
              </div>

              <div style={{ borderTop: '1px solid var(--border)', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div className="field">
                  <label>Bước 14–15 • Tự động đẩy lên kênh sau khi xuất (tùy chọn)</label>
                  <select className="select" value={publishAccountId} onChange={(e) => setPublishAccountId(e.target.value)}>
                    <option value="">Chỉ xuất trọn gói ra ổ cứng (không tự đăng)</option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        Đăng thẳng lên {a.platform.toUpperCase()}: {a.name}
                      </option>
                    ))}
                  </select>
                </div>
                {publishAccountId && (
                  <>
                    <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
                      <div className="field">
                        <label>Chế độ đăng</label>
                        <select className="select" value={publishPrivacy} onChange={(e) => setPublishPrivacy(e.target.value as 'unlisted' | 'private' | 'public')}>
                          <option value="unlisted">Không công khai (Chuẩn kiểm duyệt VP9)</option>
                          <option value="private">Riêng tư</option>
                          <option value="public">Công khai ngay</option>
                        </select>
                      </div>
                      <div className="field">
                        <label>Hẹn giờ đăng sau (phút)</label>
                        <input className="input" type="number" min={0} value={publishAfterMinutes} onChange={(e) => setPublishAfterMinutes(Math.max(0, Number(e.target.value) || 0))} />
                      </div>
                    </div>
                    {cutMode === 'full_video' && (
                      <div className="field">
                        <label>YouTube Playlist ID (tự thêm tập vào danh sách phát bộ phim)</label>
                        <input
                          className="input"
                          placeholder="VD: PLxxxxxxxxxxxxxxxxxxxx (lấy sau ?list= trên URL YouTube)"
                          value={playlistId}
                          onChange={(e) => setPlaylistId(e.target.value)}
                        />
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          )}

          <button
            className="btn btn-lavender"
            style={{ padding: '11px 16px', fontSize: 13.5, fontWeight: 700, justifyContent: 'center' }}
            disabled={busy || !filePath || activeRun?.status === 'running'}
            onClick={handleStart}
          >
            <Zap size={16} /> {activeRun?.status === 'running' ? 'Đang sản xuất trọn gói...' : '⚡ Sản Xuất Trọn Gói 1-Click'}
          </button>
          {err && <div className="err-text">{err}</div>}
        </div>

        {/* Recent Factory Runs */}
        <div className="card" style={{ maxHeight: 280, overflowY: 'auto' }}>
          <h2 className="card-title">Lịch sử Xưởng 1-Click ({runs.length})</h2>
          <div className="list">
            {runs.map((r) => (
              <div
                key={r.id}
                className="list-item"
                style={{ cursor: 'pointer', borderColor: r.id === activeId ? '#a855f7' : undefined }}
                onClick={() => setActiveId(r.id)}
              >
                <div style={{ minWidth: 0 }}>
                  <strong style={{ fontSize: 12.5 }}>{r.title}</strong>
                  <div className="muted" style={{ fontSize: 11 }}>
                    {r.status === 'done'
                      ? `✓ ${r.outputs.length} thành phẩm${r.outputs.some((x) => x.needsReview) ? ' • ⚠ cần kiểm tra tiếng' : ''}`
                      : r.stage}
                  </div>
                </div>
                <div className="row" style={{ gap: 4 }} onClick={(e) => e.stopPropagation()}>
                  {r.status === 'running' && (
                    <button className="btn icon-btn danger" title="Dừng" onClick={() => handleControl(r.id, 'cancel')}>
                      <Square size={12} />
                    </button>
                  )}
                  <button className="btn icon-btn danger" title="Xóa" onClick={() => handleControl(r.id, 'remove')}>
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            ))}
            {runs.length === 0 && <div className="muted">Chưa có mẻ sản xuất nào.</div>}
          </div>
        </div>
      </div>

      {/* Right Column: Live 5-Step Pipeline & Complete Output Cards */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {!activeRun && (
          <div className="card" style={{ minHeight: 420, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <div className="muted" style={{ textAlign: 'center', maxWidth: 480, lineHeight: 1.65 }}>
              <Zap size={34} color="#a855f7" style={{ marginBottom: 8 }} />
              <div style={{ fontSize: 14.5, color: 'var(--text)', fontWeight: 700, marginBottom: 6 }}>
                Dây chuyền 1-Click: Bỏ 1 Video gốc → Nhận trọn gói lên kênh
              </div>
              <div>
                Không cần nhảy qua lại giữa Cắt Shorts, Bàn dựng hay SEO nữa. Chỉ cần kéo thả 1 video vào bên trái và bấm{' '}
                <b>Sản Xuất Trọn Gói 1-Click</b>, hệ thống tự cắt đoạn cao trào, dịch & lồng tiếng Tây Ban Nha / Bồ Đào Nha, che sub cũ, đóng Anti-Reup Pro, đổi tên file SEO, vẽ Thumbnail và xuất sẵn toàn bộ 15 Bước YouTube A–Z tại đây.
              </div>
            </div>
          </div>
        )}

        {activeRun && (
          <>
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <div>
                  <h2 className="card-title" style={{ margin: 0 }}>
                    Tiến độ dây chuyền — {activeRun.title}
                  </h2>
                  <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>{activeRun.stage}</div>
                </div>
                {activeRun.status === 'running' && (
                  <button className="btn danger" onClick={() => handleControl(activeRun.id, 'cancel')}>
                    <Square size={13} /> Dừng dây chuyền
                  </button>
                )}
              </div>

              {/* 5-Stage Visual Stepper */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 6 }}>
                {STEPS.map((s) => {
                  const done = activeRun.status === 'done' || activeRun.stepIndex > s.idx;
                  const current = activeRun.status === 'running' && activeRun.stepIndex === s.idx;
                  return (
                    <div
                      key={s.idx}
                      style={{
                        padding: '7px 8px',
                        borderRadius: 8,
                        fontSize: 11,
                        fontWeight: current || done ? 700 : 500,
                        border: current ? '1px solid #a855f7' : done ? '1px solid rgba(52,211,153,0.45)' : '1px solid var(--border)',
                        background: current ? 'rgba(168,85,247,0.18)' : done ? 'rgba(52,211,153,0.1)' : 'rgba(255,255,255,0.02)',
                        color: done ? '#34d399' : current ? '#e9d5ff' : 'var(--muted)',
                      }}
                    >
                      {done && <CheckCircle2 size={11} style={{ verticalAlign: 'middle', marginRight: 4 }} />}
                      {s.label}
                    </div>
                  );
                })}
              </div>

              <div className="progress-bar">
                <div className="progress-fill" style={{ width: `${activeRun.progress}%` }} />
              </div>

              {activeRun.error && <div className="err-text">{activeRun.error}</div>}

              <details open={activeRun.status !== 'done'}>
                <summary className="muted" style={{ cursor: 'pointer', fontSize: 12 }}>
                  Nhật ký xử lý trực tiếp ({activeRun.logs.length} dòng)
                </summary>
                <div
                  className="info-callout"
                  style={{ marginTop: 6, fontFamily: 'Consolas, monospace', fontSize: 11.5, maxHeight: 160, overflowY: 'auto', whiteSpace: 'pre-wrap' }}
                >
                  {activeRun.logs.join('\n')}
                </div>
              </details>
            </div>

            {activeRun.outputs.map((out) => (
              <FactoryOutputCard key={out.clipIndex} item={out} />
            ))}
          </>
        )}
      </div>
    </div>
  );
}
