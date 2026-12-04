import { useCallback, useEffect, useMemo, useState } from 'react';
import { Scissors, Play, Square, RotateCcw, Trash2, Film, Sparkles, Image as ImageIcon, Clock, Zap, ShieldCheck } from 'lucide-react';
import { api, DownloadedFile } from '../api';
import { shortsApi, ShortsCandidate, ShortsJobDetail, ShortsJobSummary } from '../api/shorts';
import { ShortsMetadataPanel } from './ShortsMetadataPanel';
import { OneClickFactoryPanel } from './OneClickFactoryPanel';
import { fmtTime, VideoPicker } from './ShortsShared';

const STATUS_LABEL: Record<string, string> = {
  queued: 'Đang chờ',
  running: 'Đang chạy',
  done: 'Xong',
  error: 'Lỗi',
  cancelled: 'Đã huỷ',
  removed: 'Đã xoá khỏi hàng đợi',
};

const STATUS_COLOR: Record<string, string> = {
  queued: 'var(--muted)',
  running: '#38bdf8',
  done: 'var(--ok)',
  error: 'var(--err)',
  cancelled: 'var(--muted)',
  removed: 'var(--muted)',
};

const COMPONENT_LABEL: Record<string, string> = {
  energy: 'Âm lượng',
  peaks: 'Cao trào',
  hook: 'Mở đầu',
  scenes: 'Chuyển cảnh',
  speech: 'Lời thoại',
  clean: 'Điểm cắt',
};

function useVideoList() {
  const [videos, setVideos] = useState<DownloadedFile[]>([]);
  const [loading, setLoading] = useState(false);
  const reload = useCallback(() => {
    setLoading(true);
    api
      .listLibraryAssets()
      .then((r) => setVideos(r.videos))
      .catch(() => setVideos([]))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => {
    reload();
  }, [reload]);
  return { videos, loading, reload };
}

function StatusText({ status }: { status: string }) {
  return <span style={{ color: STATUS_COLOR[status] || 'var(--muted)', fontWeight: 600 }}>{STATUS_LABEL[status] || status}</span>;
}

/** Loudness curve with scene cuts and candidate clips marked on the video timeline. */
function TimelineStrip({ job, selected, onPick }: { job: ShortsJobDetail; selected: Set<string>; onPick: (id: string) => void }) {
  const duration = job.analysis?.duration || 1;
  const W = 1000;
  const H = 70;
  const curve = job.curve || [];
  const points = curve.map((v, i) => `${((i + 0.5) / Math.max(1, curve.length)) * W},${H - 6 - v * (H - 16)}`).join(' ');
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ width: '100%', height: 70, background: '#0b0e15', borderRadius: 8, border: '1px solid var(--border)' }}>
      {job.candidates.map((c) => (
        <rect
          key={c.id}
          x={(c.start / duration) * W}
          y={0}
          width={Math.max(2, ((c.end - c.start) / duration) * W)}
          height={H}
          fill={selected.has(c.id) ? 'rgba(129,140,248,0.35)' : 'rgba(56,189,248,0.14)'}
          stroke={selected.has(c.id) ? '#818cf8' : 'none'}
          style={{ cursor: 'pointer' }}
          onClick={() => onPick(c.id)}
        >
          <title>{`#${c.rank} ${fmtTime(c.start)} → ${fmtTime(c.end)} • ${c.score} điểm`}</title>
        </rect>
      ))}
      {(job.sceneTimes || []).slice(0, 1500).map((t, i) => (
        <line key={i} x1={(t / duration) * W} x2={(t / duration) * W} y1={H - 8} y2={H} stroke="rgba(251,191,36,0.55)" strokeWidth={1} />
      ))}
      {points && <polyline points={points} fill="none" stroke="#34d399" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />}
    </svg>
  );
}

interface ClipEdit {
  start: number;
  end: number;
  title: string;
}

function CandidateCard({
  c,
  filePath,
  checked,
  onToggle,
  edit,
  onEdit,
  maxDuration,
}: {
  c: ShortsCandidate;
  filePath: string;
  checked: boolean;
  onToggle: () => void;
  edit: ClipEdit;
  onEdit: (e: ClipEdit) => void;
  maxDuration: number;
}) {
  const [preview, setPreview] = useState(false);
  const [showText, setShowText] = useState(false);
  const changed = Math.abs(edit.start - c.start) > 0.01 || Math.abs(edit.end - c.end) > 0.01;
  return (
    <div className="list-item" style={{ flexDirection: 'column', alignItems: 'stretch', borderColor: checked ? '#818cf8' : undefined }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <label className="row" style={{ cursor: 'pointer', gap: 8 }}>
          <input type="checkbox" checked={checked} onChange={onToggle} />
          <strong>#{c.rank}</strong>
          <span className="muted" style={{ fontSize: 12 }}>
            {fmtTime(edit.start)} → {fmtTime(edit.end)} • {(edit.end - edit.start).toFixed(1)}s
          </span>
        </label>
        <div className="row" style={{ gap: 6 }}>
          {c.aiScore !== null && (
            <span className="pill" title="Điểm AI">
              AI {Math.round(c.aiScore)}
            </span>
          )}
          <span className="pill live" title={`Heuristic ${c.heuristicScore}`}>
            {Math.round(c.score)} điểm
          </span>
        </div>
      </div>

      <div className="row" style={{ gap: 4 }}>
        {Object.entries(c.components).map(([k, v]) => (
          <span key={k} className="pill" title={`${COMPONENT_LABEL[k] || k}: ${Math.round(v * 100)}/100`} style={{ opacity: 0.55 + v * 0.45 }}>
            {COMPONENT_LABEL[k] || k} {Math.round(v * 100)}
          </span>
        ))}
      </div>
      <div className="muted" style={{ fontSize: 12 }}>
        {c.reasons.join(' • ')}
        {c.aiReason ? <div style={{ color: '#c4b5fd', marginTop: 2 }}>AI: {c.aiReason}</div> : null}
      </div>

      <div className="row">
        <input
          className="input grow"
          placeholder={c.transcript ? 'Tiêu đề hook (tuỳ chọn, chèn lên đầu video)' : 'Tiêu đề hook (tuỳ chọn)'}
          value={edit.title}
          onChange={(e) => onEdit({ ...edit, title: e.target.value })}
        />
      </div>
      <div className="row" style={{ fontSize: 12 }}>
        <span className="muted">Bắt đầu</span>
        <input
          className="input"
          type="number"
          step={0.5}
          min={0}
          max={maxDuration}
          style={{ width: 90 }}
          value={edit.start}
          onChange={(e) => onEdit({ ...edit, start: Math.max(0, Number(e.target.value) || 0) })}
        />
        <span className="muted">Kết thúc</span>
        <input
          className="input"
          type="number"
          step={0.5}
          min={0}
          max={maxDuration}
          style={{ width: 90 }}
          value={edit.end}
          onChange={(e) => onEdit({ ...edit, end: Math.min(maxDuration, Number(e.target.value) || 0) })}
        />
        {changed && (
          <button className="btn" onClick={() => onEdit({ ...edit, start: c.start, end: c.end })}>
            <RotateCcw size={13} /> Gốc
          </button>
        )}
        <button className="btn" onClick={() => setPreview((v) => !v)}>
          <Play size={13} /> {preview ? 'Ẩn xem thử' : 'Xem thử'}
        </button>
        {c.transcript && (
          <button className="btn" onClick={() => setShowText((v) => !v)}>
            {showText ? 'Ẩn lời thoại' : 'Lời thoại'}
          </button>
        )}
      </div>
      {showText && c.transcript && (
        <div className="info-callout" style={{ fontSize: 12, lineHeight: 1.5, maxHeight: 140, overflowY: 'auto' }}>
          {c.transcript}
        </div>
      )}
      {preview && (
        <video
          key={`${edit.start}-${edit.end}`}
          src={`${api.mediaUrl(filePath)}#t=${edit.start.toFixed(2)},${edit.end.toFixed(2)}`}
          controls
          autoPlay
          style={{ width: '100%', maxHeight: 320, background: '#000', borderRadius: 8 }}
        />
      )}
    </div>
  );
}

function AutoShortsPanel({ videos, reloadVideos, filePath, setFilePath }: { videos: DownloadedFile[]; reloadVideos: () => void; filePath: string; setFilePath: (p: string) => void }) {
  const [minLen, setMinLen] = useState(20);
  const [maxLen, setMaxLen] = useState(60);
  const [maxClips, setMaxClips] = useState(8);
  const [sceneThreshold, setSceneThreshold] = useState(0.3);
  const [transcribe, setTranscribe] = useState(true);
  const [sttModel, setSttModel] = useState('small');
  const [sttLanguage, setSttLanguage] = useState('auto');
  const [useAi, setUseAi] = useState(true);
  const [language, setLanguage] = useState('vi');

  const [jobs, setJobs] = useState<ShortsJobSummary[]>([]);
  const [activeId, setActiveId] = useState('');
  const [job, setJob] = useState<ShortsJobDetail | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [edits, setEdits] = useState<Record<string, ClipEdit>>({});
  const [aspectFill, setAspectFill] = useState<'blur_bg' | 'fill' | 'fit'>('blur_bg');
  const [burnSubtitles, setBurnSubtitles] = useState(true);
  const [overlayTitle, setOverlayTitle] = useState(true);
  const [cheSub, setCheSub] = useState(true);
  const [antiReup, setAntiReup] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const loadJobs = useCallback(() => {
    shortsApi
      .listJobs()
      .then((r) => {
        setJobs(r.jobs);
        setActiveId((cur) => cur || r.jobs[0]?.id || '');
      })
      .catch(() => {});
  }, []);

  const loadJob = useCallback((id: string) => {
    if (!id) {
      setJob(null);
      return;
    }
    shortsApi
      .getJob(id)
      .then((r) => setJob(r.job))
      .catch(() => setJob(null));
  }, []);

  useEffect(() => {
    loadJobs();
  }, [loadJobs]);

  useEffect(() => {
    loadJob(activeId);
  }, [activeId, loadJob]);

  // Reset clip selection / edits when switching to another analysis or when it finishes.
  const candidateKey = job ? `${job.id}:${job.status}:${job.candidates.length}` : '';
  useEffect(() => {
    if (!job) return;
    const e: Record<string, ClipEdit> = {};
    for (const c of job.candidates) e[c.id] = { start: c.start, end: c.end, title: c.title || '' };
    setEdits(e);
    setSelected(new Set(job.candidates.slice(0, 3).map((c) => c.id)));
  }, [candidateKey]);

  const anyActive = jobs.some((j) => j.status === 'queued' || j.status === 'running');
  const exportsActive = Boolean(job?.exports.some((x) => x.status === 'queued' || x.status === 'running'));
  const jobActive = job?.status === 'queued' || job?.status === 'running';

  useEffect(() => {
    if (!anyActive && !jobActive && !exportsActive) return;
    const t = setInterval(() => {
      loadJobs();
      if (activeId) loadJob(activeId);
    }, 1500);
    return () => clearInterval(t);
  }, [anyActive, jobActive, exportsActive, activeId, loadJobs, loadJob]);

  const startAnalysis = async () => {
    if (!filePath) {
      setErr('Vui lòng chọn video nguồn.');
      return;
    }
    if (maxLen <= minLen) {
      setErr('Độ dài tối đa phải lớn hơn độ dài tối thiểu.');
      return;
    }
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const r = await shortsApi.analyze({ filePath, minLen, maxLen, maxClips, sceneThreshold, transcribe, sttModel, sttLanguage, useAi, language });
      setActiveId(r.job.id);
      setJob(r.job);
      loadJobs();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Không bắt đầu được phân tích.');
    } finally {
      setBusy(false);
    }
  };

  const control = async (id: string, action: 'cancel' | 'retry' | 'remove') => {
    setErr(null);
    try {
      await shortsApi.control(id, action);
      if (action === 'remove' && id === activeId) {
        setActiveId('');
        setJob(null);
      }
      loadJobs();
      if (action !== 'remove') loadJob(id);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Thao tác thất bại.');
    }
  };

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const doExport = async () => {
    if (!job) return;
    const ids = job.candidates.filter((c) => selected.has(c.id)).map((c) => c.id);
    if (!ids.length) {
      setErr('Chọn ít nhất một đoạn để xuất.');
      return;
    }
    for (const id of ids) {
      const e = edits[id];
      if (e && e.end - e.start < 1) {
        setErr(`Đoạn ${id} có thời gian không hợp lệ (kết thúc phải sau bắt đầu ít nhất 1 giây).`);
        return;
      }
    }
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const r = await shortsApi.exportClips({
        jobId: job.id,
        clips: ids.map((id) => ({ id, start: edits[id]?.start, end: edits[id]?.end, title: edits[id]?.title ?? '' })),
        aspectFill,
        burnSubtitles,
        overlayTitle,
        cheSub,
        antiReup,
        antiReupLevel: 'standard',
      });
      setMsg(
        `Đã gửi ${r.exports.length} clip vào hàng đợi render 9:16${burnSubtitles && !r.subtitles ? ' (không có lời thoại nên không chèn phụ đề)' : ''}. Theo dõi tiến độ bên dưới hoặc ở bảng Tác vụ.`
      );
      loadJob(job.id);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Xuất clip thất bại.');
    } finally {
      setBusy(false);
    }
  };

  const sortedCandidates = useMemo(() => (job ? [...job.candidates].sort((a, b) => a.rank - b.rank) : []), [job]);
  const hasTranscript = Boolean(job?.analysis?.hasTranscript);

  return (
    <div className="split-2" style={{ gridTemplateColumns: 'minmax(300px, 0.85fr) 1.6fr', alignItems: 'start' }}>
      {/* Left: source + options + history */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h2 className="card-title">1. Video & tuỳ chọn</h2>
          <VideoPicker value={filePath} onChange={setFilePath} videos={videos} onReload={reloadVideos} />

          <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr 1fr' }}>
            <div className="field">
              <label>Tối thiểu (giây)</label>
              <input className="input" type="number" min={5} max={300} value={minLen} onChange={(e) => setMinLen(Number(e.target.value) || 0)} />
            </div>
            <div className="field">
              <label>Tối đa (giây)</label>
              <input className="input" type="number" min={6} max={600} value={maxLen} onChange={(e) => setMaxLen(Number(e.target.value) || 0)} />
            </div>
            <div className="field">
              <label>Số clip tối đa</label>
              <input className="input" type="number" min={1} max={30} value={maxClips} onChange={(e) => setMaxClips(Number(e.target.value) || 1)} />
            </div>
          </div>

          <div>
            <div className="field-label">Độ nhạy chuyển cảnh</div>
            <div className="segmented-3">
              <button className={sceneThreshold === 0.2 ? 'active' : ''} onClick={() => setSceneThreshold(0.2)}>Cao</button>
              <button className={sceneThreshold === 0.3 ? 'active' : ''} onClick={() => setSceneThreshold(0.3)}>Vừa</button>
              <button className={sceneThreshold === 0.45 ? 'active' : ''} onClick={() => setSceneThreshold(0.45)}>Thấp</button>
            </div>
          </div>

          <label className="row" style={{ cursor: 'pointer' }}>
            <input type="checkbox" checked={transcribe} onChange={(e) => setTranscribe(e.target.checked)} />
            <span>Nhận dạng lời thoại (Whisper) để chấm điểm, chèn phụ đề và cho AI đặt tiêu đề</span>
          </label>
          {transcribe && (
            <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
              <div className="field">
                <label>Model Whisper</label>
                <select className="select" value={sttModel} onChange={(e) => setSttModel(e.target.value)}>
                  <option value="base">Base (nhanh)</option>
                  <option value="small">Small (cân bằng)</option>
                  <option value="medium">Medium (chính xác)</option>
                </select>
              </div>
              <div className="field">
                <label>Ngôn ngữ nói</label>
                <select className="select" value={sttLanguage} onChange={(e) => setSttLanguage(e.target.value)}>
                  <option value="auto">Tự nhận dạng</option>
                  <option value="vi">Tiếng Việt</option>
                  <option value="en">Tiếng Anh</option>
                  <option value="zh">Tiếng Trung</option>
                  <option value="ja">Tiếng Nhật</option>
                  <option value="ko">Tiếng Hàn</option>
                </select>
              </div>
            </div>
          )}
          <label className="row" style={{ cursor: 'pointer' }}>
            <input type="checkbox" checked={useAi} onChange={(e) => setUseAi(e.target.checked)} />
            <span>Dùng AI xếp hạng & gợi ý tiêu đề hook (cần lời thoại + API Key)</span>
          </label>
          {useAi && (
            <div className="field">
              <label>Ngôn ngữ tiêu đề</label>
              <select className="select" value={language} onChange={(e) => setLanguage(e.target.value)}>
                <option value="vi">Tiếng Việt</option>
                <option value="en">Tiếng Anh</option>
              </select>
            </div>
          )}

          <button className="btn primary" disabled={busy || !filePath} onClick={startAnalysis}>
            <Scissors size={14} /> {busy ? 'Đang gửi...' : 'Phân tích & tìm đoạn hay'}
          </button>
          {err && <div className="err-text">{err}</div>}
          {msg && <div className="ok-text">{msg}</div>}
        </div>

        <div className="card" style={{ maxHeight: 320, overflowY: 'auto' }}>
          <h2 className="card-title">Lịch sử phân tích ({jobs.length})</h2>
          <div className="list">
            {jobs.map((j) => (
              <div
                key={j.id}
                className="list-item"
                style={{ cursor: 'pointer', flexDirection: 'column', alignItems: 'stretch', borderColor: j.id === activeId ? '#818cf8' : undefined }}
                onClick={() => setActiveId(j.id)}
              >
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <strong style={{ fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '70%' }} title={j.filePath}>
                    {j.title}
                  </strong>
                  <StatusText status={j.status} />
                </div>
                {(j.status === 'running' || j.status === 'queued') && (
                  <div className="progress-bar">
                    <div className="progress-fill" style={{ width: `${j.progress}%` }} />
                  </div>
                )}
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <span className="muted" style={{ fontSize: 11 }}>
                    {new Date(j.createdAt).toLocaleString('vi-VN')} {j.candidateCount ? `• ${j.candidateCount} đoạn` : ''}
                  </span>
                  <div className="row" style={{ gap: 4 }} onClick={(e) => e.stopPropagation()}>
                    {(j.status === 'running' || j.status === 'queued') && (
                      <button className="btn icon-btn" title="Huỷ" onClick={() => control(j.id, 'cancel')}>
                        <Square size={12} />
                      </button>
                    )}
                    {(j.status === 'error' || j.status === 'cancelled' || j.status === 'done') && (
                      <button className="btn icon-btn" title="Phân tích lại" onClick={() => control(j.id, 'retry')}>
                        <RotateCcw size={12} />
                      </button>
                    )}
                    <button className="btn icon-btn danger" title="Xoá" onClick={() => control(j.id, 'remove')}>
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              </div>
            ))}
            {jobs.length === 0 && <div className="muted">Chưa có phiên phân tích nào.</div>}
          </div>
        </div>
      </div>

      {/* Right: progress / candidates / export */}
      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12, minHeight: 420 }}>
        {!job && (
          <div className="muted" style={{ margin: 'auto', textAlign: 'center', maxWidth: 440, lineHeight: 1.6 }}>
            <Film size={30} style={{ opacity: 0.5 }} />
            <div>
              Chọn một video dài rồi bấm <b>Phân tích</b>. Hệ thống dò điểm chuyển cảnh, độ lớn âm thanh, khoảng lặng (và lời thoại nếu bật) để đề xuất các đoạn 9:16 hấp dẫn nhất.
            </div>
          </div>
        )}

        {job && (
          <>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <div style={{ minWidth: 0 }}>
                <h2 className="card-title" style={{ marginBottom: 2 }}>
                  2. Kết quả — {job.title}
                </h2>
                <div className="muted" style={{ fontSize: 12 }}>
                  <StatusText status={job.status} /> {job.stage && job.status !== 'done' ? `• ${job.stage}` : ''}
                </div>
              </div>
              {(job.status === 'running' || job.status === 'queued') && (
                <button className="btn danger" onClick={() => control(job.id, 'cancel')}>
                  <Square size={13} /> Huỷ
                </button>
              )}
            </div>

            {(job.status === 'running' || job.status === 'queued') && (
              <div>
                <div className="progress-bar">
                  <div className="progress-fill" style={{ width: `${job.progress}%` }} />
                </div>
                <div className="muted" style={{ fontSize: 12 }}>{job.progress}%</div>
              </div>
            )}

            {job.status === 'error' && <div className="err-text" style={{ fontSize: 13 }}>{job.error}</div>}

            {job.status !== 'done' && (
              <div className="info-callout" style={{ fontFamily: 'Consolas, monospace', fontSize: 11.5, maxHeight: 180, overflowY: 'auto', whiteSpace: 'pre-wrap' }}>
                {job.logs.join('\n') || 'Đang chờ...'}
              </div>
            )}

            {job.status === 'done' && job.analysis && (
              <>
                <div className="row" style={{ gap: 6 }}>
                  <span className="pill">
                    <Clock size={11} /> {fmtTime(job.analysis.duration)}
                  </span>
                  <span className="pill">{job.analysis.sceneCount ?? 0} chuyển cảnh</span>
                  <span className="pill">{job.analysis.silenceCount ?? 0} khoảng lặng</span>
                  <span className="pill">{hasTranscript ? `${job.analysis.cueCount} câu thoại` : 'Không có lời thoại'}</span>
                  <span className={`pill ${job.analysis.aiUsed ? 'live' : ''}`} title={job.analysis.aiError || ''}>
                    <Sparkles size={11} /> {job.analysis.aiUsed ? `AI: ${job.analysis.aiProvider}` : 'Chấm điểm heuristic'}
                  </span>
                </div>
                {job.analysis.aiError && <div className="muted" style={{ fontSize: 12 }}>AI không dùng được: {job.analysis.aiError}</div>}
                <div>
                  <TimelineStrip job={job} selected={selected} onPick={toggle} />
                  <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>
                    Đường xanh lá: độ lớn âm thanh • vạch vàng: chuyển cảnh • ô xanh: đoạn đề xuất (bấm để chọn)
                  </div>
                </div>

                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <span className="field-label" style={{ margin: 0 }}>
                    {sortedCandidates.length} đoạn đề xuất • đã chọn {selected.size}
                  </span>
                  <div className="row" style={{ gap: 6 }}>
                    <button className="btn" onClick={() => setSelected(new Set(sortedCandidates.map((c) => c.id)))}>Chọn hết</button>
                    <button className="btn" onClick={() => setSelected(new Set())}>Bỏ chọn</button>
                  </div>
                </div>

                <div className="list" style={{ maxHeight: 560, overflowY: 'auto', paddingRight: 4 }}>
                  {sortedCandidates.map((c) => (
                    <CandidateCard
                      key={c.id}
                      c={c}
                      filePath={job.filePath}
                      checked={selected.has(c.id)}
                      onToggle={() => toggle(c.id)}
                      edit={edits[c.id] || { start: c.start, end: c.end, title: c.title }}
                      onEdit={(e) => setEdits((prev) => ({ ...prev, [c.id]: e }))}
                      maxDuration={job.analysis?.duration || c.end}
                    />
                  ))}
                </div>

                <div className="info-callout" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div className="field-label" style={{ margin: 0 }}>3. Xuất clip dọc 1080×1920</div>
                  <div className="segmented-3">
                    <button className={aspectFill === 'blur_bg' ? 'active' : ''} onClick={() => setAspectFill('blur_bg')}>Nền mờ (giữ khung)</button>
                    <button className={aspectFill === 'fill' ? 'active' : ''} onClick={() => setAspectFill('fill')}>Phóng to lấp đầy</button>
                    <button className={aspectFill === 'fit' ? 'active' : ''} onClick={() => setAspectFill('fit')}>Viền đen</button>
                  </div>
                  <div className="row" style={{ gap: 16 }}>
                    <label className="row" style={{ cursor: hasTranscript ? 'pointer' : 'not-allowed', opacity: hasTranscript ? 1 : 0.5 }}>
                      <input type="checkbox" disabled={!hasTranscript} checked={hasTranscript && burnSubtitles} onChange={(e) => setBurnSubtitles(e.target.checked)} />
                      Chèn phụ đề {hasTranscript ? '' : '(cần lời thoại)'}
                    </label>
                    <label className="row" style={{ cursor: 'pointer' }}>
                      <input type="checkbox" checked={overlayTitle} onChange={(e) => setOverlayTitle(e.target.checked)} />
                      Chèn tiêu đề hook lên đầu video
                    </label>
                    <label className="row" style={{ cursor: 'pointer' }}>
                      <input type="checkbox" checked={cheSub} onChange={(e) => setCheSub(e.target.checked)} />
                      Che Sub gốc
                    </label>
                    <label className="row" style={{ cursor: 'pointer', fontWeight: 600 }}>
                      <input type="checkbox" checked={antiReup} onChange={(e) => setAntiReup(e.target.checked)} />
                      <ShieldCheck size={13} color="#a78bfa" /> Anti-Reup Pro
                    </label>
                  </div>
                  <div className="row">
                    <button className="btn btn-export" disabled={busy || selected.size === 0} onClick={doExport}>
                      <Scissors size={14} /> {busy ? 'Đang gửi...' : `Xuất ${selected.size} clip`}
                    </button>
                  </div>
                  {err && <div className="err-text">{err}</div>}
                  {msg && <div className="ok-text">{msg}</div>}
                </div>
              </>
            )}

            {job.exports.length > 0 && (
              <div>
                <div className="field-label">Clip đã xuất ({job.exports.length})</div>
                <div className="list">
                  {job.exports.map((x) => (
                    <div key={x.editorJobId} className="list-item" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                      <div className="row" style={{ justifyContent: 'space-between' }}>
                        <span style={{ fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '65%' }} title={x.outputPath}>
                          <b>{x.clipId}</b> • {fmtTime(x.start)} → {fmtTime(x.end)} {x.title ? `• ${x.title}` : ''}
                        </span>
                        <StatusText status={x.status} />
                      </div>
                      {(x.status === 'running' || x.status === 'queued') && (
                        <div className="progress-bar">
                          <div className="progress-fill" style={{ width: `${x.progress}%` }} />
                        </div>
                      )}
                      {x.error && <div className="err-text">{x.error}</div>}
                      {x.status === 'done' && (
                        <video src={api.mediaUrl(x.outputPath)} controls preload="metadata" style={{ width: 200, maxHeight: 340, background: '#000', borderRadius: 8, alignSelf: 'flex-start' }} />
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function ShortsView() {
  const [tab, setTab] = useState<'factory' | 'shorts' | 'meta'>('factory');
  const { videos, reload } = useVideoList();
  const [filePath, setFilePath] = useState('');

  useEffect(() => {
    if (!filePath && videos.length > 0) setFilePath(videos[0].path);
  }, [videos, filePath]);

  return (
    <div className="module-fill">
      <div className="module-breadcrumb">Auto Shorts • Xưởng 1-Click All-in-One</div>
      <div className="page-header">
        <div className="row" style={{ gap: 12 }}>
          <div className="hero-icon orange">
            <Zap size={20} />
          </div>
          <div>
            <h1 className="page-title">Xưởng 1-Click Shorts, Anti-Reup & Bộ Kit 15 Bước A–Z</h1>
            <p className="page-desc">
              Đẩy 1 video vào → tự cắt đoạn cao trào 9:16, lồng tiếng ES / PT-BR, che sub gốc, đóng Anti-Reup Pro, đổi tên file SEO, vẽ Thumbnail và xuất trọn bộ 15 Bước YouTube A–Z.
            </p>
          </div>
        </div>
      </div>

      <div className="row" style={{ gap: 6 }}>
        <button className={`btn ${tab === 'factory' ? 'btn-active-tab' : ''}`} onClick={() => setTab('factory')}>
          <Zap size={14} /> Xưởng 1-Click All-in-One
        </button>
        <button className={`btn ${tab === 'shorts' ? 'btn-active-tab' : ''}`} onClick={() => setTab('shorts')}>
          <Scissors size={14} /> Tự cắt Shorts (Chọn tay)
        </button>
        <button className={`btn ${tab === 'meta' ? 'btn-active-tab' : ''}`} onClick={() => setTab('meta')}>
          <ImageIcon size={14} /> Bộ Kit 15 Bước & Thumbnail lẻ
        </button>
      </div>

      {tab === 'factory' ? (
        <OneClickFactoryPanel videos={videos} reloadVideos={reload} filePath={filePath} setFilePath={setFilePath} />
      ) : tab === 'shorts' ? (
        <AutoShortsPanel videos={videos} reloadVideos={reload} filePath={filePath} setFilePath={setFilePath} />
      ) : (
        <ShortsMetadataPanel videos={videos} reloadVideos={reload} filePath={filePath} setFilePath={setFilePath} />
      )}
    </div>
  );
}
