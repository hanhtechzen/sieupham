import { useEffect, useMemo, useRef, useState } from 'react';
import { Files, FolderOpen, RotateCcw, Square, Upload, X } from 'lucide-react';
import { api, DownloadedFile } from '../api';
import { editorExtraApi, EditorPreset, PresetValues, RenderJob } from '../api/editorExtra';

interface Props {
  open: boolean;
  /** Candidate videos (downloads + video exports). */
  videos: DownloadedFile[];
  /** Export look of the editor right now (for "Cấu hình hiện tại"). */
  currentValues: PresetValues;
  /** Pre-selected video (usually the one open in the editor). */
  defaultSelected?: string;
  onClose: () => void;
  onQueued?: (msg: string) => void;
}

const CURRENT = '__current__';
const ACTIVE = new Set(['queued', 'running']);

function statusLabel(j: RenderJob | undefined) {
  if (!j) return '—';
  switch (j.status) {
    case 'queued': return 'Đang chờ';
    case 'running': return `${j.progress ?? 0}%${j.speed ? ` • ${j.speed}` : ''}`;
    case 'done': return 'Xong';
    case 'cancelled': return 'Đã huỷ';
    default: return 'Lỗi';
  }
}

export function BatchExportModal({ open, videos, currentValues, defaultSelected, onClose, onQueued }: Props) {
  const [presets, setPresets] = useState<EditorPreset[]>([]);
  const [presetId, setPresetId] = useState<string>(CURRENT);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [suffix, setSuffix] = useState('');
  const [perSuffix, setPerSuffix] = useState<Record<string, string>>({});
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [batch, setBatch] = useState<{ jobIds: string[]; errors: Array<{ inputPath: string; error: string }> } | null>(null);
  const [jobs, setJobs] = useState<RenderJob[]>([]);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (!open) return;
    editorExtraApi.listPresets().then((r) => setPresets(r.presets)).catch(() => {});
    if (!batch && defaultSelected && videos.some((v) => v.path === defaultSelected)) {
      setSelected((prev) => (prev.size ? prev : new Set([defaultSelected])));
    }
  }, [open]);

  const batchJobs = useMemo(() => {
    if (!batch) return [] as RenderJob[];
    const byId = new Map(jobs.map((j) => [j.id, j]));
    return batch.jobIds.map((id) => byId.get(id)).filter(Boolean) as RenderJob[];
  }, [batch, jobs]);
  const anyActive = batchJobs.some((j) => ACTIVE.has(j.status));

  // Poll /api/editor/jobs while this batch still has queued/running renders.
  useEffect(() => {
    if (!open || !batch) return;
    const tick = () => editorExtraApi.renderJobs().then((r) => setJobs(r.jobs)).catch(() => {});
    tick();
    if (!anyActive && batchJobs.length > 0) return;
    pollRef.current = setInterval(tick, 1500);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
      pollRef.current = null;
    };
  }, [open, batch, anyActive]);

  if (!open) return null;

  const filtered = videos.filter((v) => v.name.toLowerCase().includes(search.toLowerCase()));
  const toggle = (p: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });

  const handleStart = async () => {
    if (selected.size === 0) {
      setErr('Chọn ít nhất 1 video.');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const items = videos
        .filter((v) => selected.has(v.path))
        .map((v) => ({ inputPath: v.path, outputSuffix: perSuffix[v.path]?.trim() || undefined }));
      const res = await editorExtraApi.batchExport({
        items,
        presetId: presetId === CURRENT ? undefined : presetId,
        values: presetId === CURRENT ? currentValues : undefined,
        outputSuffix: suffix.trim() || undefined,
      });
      setBatch({ jobIds: res.jobs.map((j) => j.id), errors: res.errors });
      setJobs(res.jobs);
      const presetName = presetId === CURRENT ? 'cấu hình hiện tại' : presets.find((p) => p.id === presetId)?.name || presetId;
      onQueued?.(`Đã xếp hàng ${res.jobs.length} video xuất theo "${presetName}"${res.errors.length ? ` (${res.errors.length} lỗi)` : ''}.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Không tạo được lượt xuất hàng loạt.');
    } finally {
      setBusy(false);
    }
  };

  const control = async (action: 'cancel' | 'retry', filter: (j: RenderJob) => boolean) => {
    for (const j of batchJobs.filter(filter)) {
      await editorExtraApi.controlRender(j.id, action).catch(() => {});
    }
    const r = await editorExtraApi.renderJobs().catch(() => null);
    if (r) setJobs(r.jobs);
  };

  const doneCount = batchJobs.filter((j) => j.status === 'done').length;
  const failedCount = batchJobs.filter((j) => j.status === 'error' || j.status === 'cancelled').length;
  const overall = batchJobs.length
    ? Math.round(batchJobs.reduce((s, j) => s + (j.status === 'done' ? 100 : ACTIVE.has(j.status) ? j.progress || 0 : 100), 0) / batchJobs.length)
    : 0;

  return (
    <div className="modal-backdrop" onClick={() => !busy && onClose()}>
      <div className="modal-box" style={{ width: 'min(760px, 96vw)', gap: 12 }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div className="row" style={{ gap: 10 }}>
            <div className="hero-icon purple"><Files size={18} /></div>
            <div>
              <h2 className="card-title" style={{ margin: 0 }}>Xuất hàng loạt</h2>
              <div className="muted" style={{ fontSize: 11.5 }}>Áp cùng một mẫu xuất cho nhiều video — mỗi video là một lượt render trong hàng đợi.</div>
            </div>
          </div>
          <button className="btn icon-btn" onClick={onClose}><X size={15} /></button>
        </div>

        {!batch ? (
          <>
            <div className="split-2" style={{ gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div className="field">
                <label>Mẫu xuất</label>
                <select className="select" value={presetId} onChange={(e) => setPresetId(e.target.value)}>
                  <option value={CURRENT}>Cấu hình hiện tại của trình chỉnh sửa</option>
                  {presets.map((p) => (
                    <option key={p.id} value={p.id}>{p.builtIn ? `★ ${p.name}` : p.name}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Hậu tố tên file (tuỳ chọn)</label>
                <input className="input" placeholder="VD: _tiktok → video_tiktok.mp4" value={suffix} maxLength={40} onChange={(e) => setSuffix(e.target.value)} />
              </div>
            </div>
            <div className="muted" style={{ fontSize: 11 }}>
              Chỉ áp khung hình, màu, hiệu ứng, watermark, che sub, kiểu chữ & âm lượng. Giọng lồng, phụ đề và điểm cắt của dự án hiện tại không được áp sang video khác.
            </div>

            <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
              <input className="input grow" placeholder="Tìm video..." value={search} onChange={(e) => setSearch(e.target.value)} />
              <button className="btn" onClick={() => setSelected(new Set(filtered.map((v) => v.path)))}>Chọn tất cả</button>
              <button className="btn" onClick={() => setSelected(new Set())}>Bỏ chọn</button>
            </div>

            <div style={{ maxHeight: '42vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
              {filtered.map((v) => {
                const on = selected.has(v.path);
                return (
                  <div key={v.path} className={`bin-card ${on ? 'active' : ''}`} style={{ alignItems: 'center' }} onClick={() => toggle(v.path)}>
                    <input type="checkbox" checked={on} onChange={() => toggle(v.path)} onClick={(e) => e.stopPropagation()} />
                    <img className="bin-thumb-img" src={api.editorThumbUrl(v.path)} alt="" loading="lazy" />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="bin-name" title={v.path}>{v.name}</div>
                      <div className="muted" style={{ fontSize: 10.5 }}>{(v.size / (1024 * 1024)).toFixed(1)} MB</div>
                    </div>
                    {on && (
                      <input
                        className="input"
                        style={{ width: 130 }}
                        placeholder={suffix || 'Hậu tố riêng'}
                        value={perSuffix[v.path] || ''}
                        maxLength={40}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => setPerSuffix((prev) => ({ ...prev, [v.path]: e.target.value }))}
                      />
                    )}
                  </div>
                );
              })}
              {filtered.length === 0 && <div className="muted" style={{ fontSize: 12, textAlign: 'center', padding: 14 }}>Không có video nào.</div>}
            </div>

            {err && <div className="err-text" style={{ margin: 0 }}>{err}</div>}

            <div className="row" style={{ justifyContent: 'space-between', borderTop: '1px solid var(--border)', paddingTop: 8 }}>
              <span className="muted" style={{ fontSize: 12 }}>Đã chọn {selected.size} video • render tối đa 2 video cùng lúc</span>
              <div className="row">
                <button className="btn" onClick={onClose}>Huỷ</button>
                <button className="btn btn-export" disabled={busy || selected.size === 0} onClick={handleStart}>
                  <Upload size={14} /> {busy ? 'Đang xếp hàng...' : `Xuất ${selected.size} video`}
                </button>
              </div>
            </div>
          </>
        ) : (
          <>
            <div>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
                <span className="muted" style={{ fontSize: 12 }}>
                  Xong {doneCount}/{batchJobs.length}{failedCount ? ` • ${failedCount} lỗi/huỷ` : ''}{anyActive ? ' • đang render...' : ''}
                </span>
                <strong style={{ fontSize: 16 }}>{overall}%</strong>
              </div>
              <div className="progress-bar" style={{ height: 9 }}>
                <div className="progress-fill" style={{ width: `${overall}%`, background: !anyActive && failedCount === 0 ? '#10b981' : undefined }} />
              </div>
            </div>

            <div style={{ maxHeight: '46vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
              {batchJobs.map((j) => (
                <div key={j.id} className="card" style={{ padding: '7px 10px' }}>
                  <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'nowrap', gap: 8 }}>
                    <span className="bin-name" title={j.outputPath} style={{ flex: 1, minWidth: 0 }}>{j.outputName}</span>
                    <span
                      className="muted"
                      style={{ fontSize: 11.5, color: j.status === 'error' ? 'var(--err)' : j.status === 'done' ? 'var(--ok)' : undefined }}
                    >
                      {statusLabel(j)}
                    </span>
                  </div>
                  {ACTIVE.has(j.status) && (
                    <div className="progress-bar" style={{ height: 5, margin: '4px 0 0' }}>
                      <div className="progress-fill" style={{ width: `${j.progress || 0}%` }} />
                    </div>
                  )}
                  {j.status === 'error' && j.error && <div className="err-text" style={{ margin: '3px 0 0', fontSize: 11 }}>{j.error.slice(0, 180)}</div>}
                </div>
              ))}
              {batch.errors.map((e) => (
                <div key={e.inputPath} className="card" style={{ padding: '7px 10px' }}>
                  <span className="bin-name">{e.inputPath.split(/[\\/]/).pop()}</span>
                  <div className="err-text" style={{ margin: '3px 0 0', fontSize: 11 }}>Không xếp hàng được: {e.error}</div>
                </div>
              ))}
            </div>

            <div className="row" style={{ justifyContent: 'space-between', borderTop: '1px solid var(--border)', paddingTop: 8 }}>
              <div className="row" style={{ gap: 6 }}>
                <button className="btn" onClick={() => api.openFolder(batchJobs[0]?.outputPath)} disabled={!batchJobs.length}>
                  <FolderOpen size={14} /> Mở thư mục xuất
                </button>
                {anyActive && (
                  <button className="btn danger" onClick={() => control('cancel', (j) => ACTIVE.has(j.status))}>
                    <Square size={13} /> Huỷ phần còn lại
                  </button>
                )}
                {!anyActive && failedCount > 0 && (
                  <button className="btn" onClick={() => control('retry', (j) => j.status === 'error' || j.status === 'cancelled')}>
                    <RotateCcw size={13} /> Thử lại {failedCount} video lỗi
                  </button>
                )}
              </div>
              <div className="row" style={{ gap: 6 }}>
                {!anyActive && (
                  <button
                    className="btn"
                    onClick={() => {
                      setBatch(null);
                      setJobs([]);
                    }}
                  >
                    Lượt mới
                  </button>
                )}
                <button className="btn btn-purple" onClick={onClose}>{anyActive ? 'Ẩn xuống nền' : 'Đóng'}</button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
