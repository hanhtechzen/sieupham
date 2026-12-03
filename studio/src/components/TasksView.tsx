import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ListChecks,
  Download,
  Film,
  Volume2,
  Mic,
  ImageDown,
  Workflow,
  RotateCcw,
  XCircle,
  Trash2,
  FolderOpen,
  Pause,
  Play,
  ChevronDown,
  ChevronRight,
  Eraser,
  BookOpen,
  Scissors,
  Send,
} from 'lucide-react';
import { api, StudioTask } from '../api';

type KindFilter = 'all' | StudioTask['kind'];
type StatusFilter = 'all' | 'active' | 'error' | 'done';

const KIND_META: Record<StudioTask['kind'], { label: string; icon: typeof Film; color: string }> = {
  download: { label: 'Tải video', icon: Download, color: '#3b82f6' },
  render: { label: 'Xuất video', icon: Film, color: '#a855f7' },
  tts: { label: 'TTS', icon: Volume2, color: '#f97316' },
  stt: { label: 'STT', icon: Mic, color: '#0ea5e9' },
  manga: { label: 'Manga', icon: ImageDown, color: '#06b6d4' },
  workflow: { label: 'Auto', icon: Workflow, color: '#c084fc' },
  comics: { label: 'Dịch truyện', icon: BookOpen, color: '#22c55e' },
  shorts: { label: 'Shorts', icon: Scissors, color: '#ec4899' },
  publish: { label: 'Đăng bài', icon: Send, color: '#eab308' },
};

const STATUS_META: Record<StudioTask['status'], { label: string; color: string }> = {
  queued: { label: 'Đang chờ', color: '#94a3b8' },
  running: { label: 'Đang chạy', color: '#38bdf8' },
  paused: { label: 'Tạm dừng', color: '#f59e0b' },
  done: { label: 'Hoàn tất', color: '#34d399' },
  error: { label: 'Lỗi', color: '#f87171' },
  cancelled: { label: 'Đã huỷ', color: '#64748b' },
};

function timeAgo(iso: string | null) {
  if (!iso) return '';
  const diff = Math.max(0, Date.now() - new Date(iso).getTime()) / 1000;
  if (diff < 60) return `${Math.round(diff)} giây trước`;
  if (diff < 3600) return `${Math.round(diff / 60)} phút trước`;
  if (diff < 86400) return `${Math.round(diff / 3600)} giờ trước`;
  return new Date(iso).toLocaleString('vi-VN');
}

/** One place to watch every background job in the studio, with cancel / retry / remove. */
export function TasksView() {
  const [tasks, setTasks] = useState<StudioTask[]>([]);
  const [kind, setKind] = useState<KindFilter>('all');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = async () => {
    try {
      const r = await api.listTasks();
      setTasks(r.tasks);
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Không tải được danh sách tác vụ.');
    }
  };

  // Poll fast while something is running, slowly otherwise.
  const hasActive = tasks.some((t) => t.status === 'running' || t.status === 'queued');
  useEffect(() => {
    load();
  }, []);
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(load, hasActive ? 1500 : 6000);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [tasks, hasActive]);

  const act = async (t: StudioTask, action: 'cancel' | 'retry' | 'remove' | 'pause' | 'resume') => {
    setBusy(`${t.kind}:${t.id}`);
    setMsg(null);
    try {
      await api.controlTask(t.kind, t.id, action);
      const labels = { cancel: 'Đã huỷ', retry: 'Đã đưa lại vào hàng đợi', remove: 'Đã xoá khỏi danh sách', pause: 'Đã tạm dừng', resume: 'Đã chạy tiếp' };
      setMsg(`${labels[action]}: ${t.title}`);
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Thao tác thất bại.');
    } finally {
      setBusy(null);
    }
  };

  const retryAllFailed = async () => {
    const failed = tasks.filter((t) => t.status === 'error');
    for (const t of failed) {
      await api.controlTask(t.kind, t.id, 'retry').catch(() => {});
    }
    setMsg(`Đã thử lại ${failed.length} tác vụ lỗi.`);
    load();
  };

  const clearFinished = async () => {
    try {
      const r = await api.clearFinishedTasks();
      setMsg(`Đã dọn ${r.removed} tác vụ đã xong / đã huỷ.`);
      load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Không dọn được.');
    }
  };

  const counts = useMemo(() => {
    const c = { running: 0, queued: 0, error: 0, done: 0 };
    for (const t of tasks) {
      if (t.status === 'running' || t.status === 'paused') c.running++;
      else if (t.status === 'queued') c.queued++;
      else if (t.status === 'error') c.error++;
      else if (t.status === 'done') c.done++;
    }
    return c;
  }, [tasks]);

  const kindCounts = useMemo(() => {
    const c: Partial<Record<StudioTask['kind'], number>> = {};
    for (const t of tasks) c[t.kind] = (c[t.kind] || 0) + 1;
    return c;
  }, [tasks]);

  const shown = tasks.filter((t) => {
    if (kind !== 'all' && t.kind !== kind) return false;
    if (status === 'active') return t.status === 'running' || t.status === 'queued' || t.status === 'paused';
    if (status === 'error') return t.status === 'error';
    if (status === 'done') return t.status === 'done' || t.status === 'cancelled';
    return true;
  });

  return (
    <div className="module-fill">
      <div className="module-breadcrumb">Tác vụ</div>
      <div className="page-header">
        <div className="row" style={{ gap: 12 }}>
          <div className="hero-icon purple"><ListChecks size={20} /></div>
          <div>
            <h1 className="page-title">Bảng theo dõi tác vụ</h1>
            <p className="page-desc">
              Mọi hàng đợi của Studio ở một chỗ. Tác vụ được lưu lại và tự chạy tiếp khi mở lại app.
            </p>
          </div>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <button className="btn" onClick={retryAllFailed} disabled={counts.error === 0}><RotateCcw size={13} /> Thử lại tất cả lỗi</button>
          <button className="btn" onClick={clearFinished}><Eraser size={13} /> Dọn mục đã xong</button>
        </div>
      </div>

      <div className="row" style={{ gap: 10 }}>
        {[
          { key: 'active' as StatusFilter, label: 'Đang chạy', value: counts.running, color: '#38bdf8' },
          { key: 'active' as StatusFilter, label: 'Đang chờ', value: counts.queued, color: '#94a3b8' },
          { key: 'error' as StatusFilter, label: 'Lỗi', value: counts.error, color: '#f87171' },
          { key: 'done' as StatusFilter, label: 'Hoàn tất', value: counts.done, color: '#34d399' },
        ].map((s) => (
          <button
            key={s.label}
            className="card"
            onClick={() => setStatus(status === s.key ? 'all' : s.key)}
            style={{ flex: '1 1 140px', textAlign: 'left', cursor: 'pointer', padding: '10px 14px', margin: 0, borderColor: status === s.key ? s.color : undefined }}
          >
            <div className="muted" style={{ fontSize: 11.5 }}>{s.label}</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: s.color }}>{s.value}</div>
          </button>
        ))}
      </div>

      <div className="row" style={{ gap: 6 }}>
        <button className={`btn ${kind === 'all' ? 'btn-active-tab' : ''}`} onClick={() => setKind('all')}>Tất cả ({tasks.length})</button>
        {(Object.keys(KIND_META) as StudioTask['kind'][]).map((k) => {
          const M = KIND_META[k];
          const Icon = M.icon;
          return (
            <button key={k} className={`btn ${kind === k ? 'btn-active-tab' : ''}`} onClick={() => setKind(k)}>
              <Icon size={13} color={M.color} /> {M.label} ({kindCounts[k] || 0})
            </button>
          );
        })}
      </div>

      {err && <div style={{ color: 'var(--err)', fontSize: 12.5 }}>{err}</div>}
      {msg && !err && <div style={{ color: 'var(--ok)', fontSize: 12.5 }}>{msg}</div>}

      <div className="card" style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
        {shown.length === 0 && <div className="muted">Không có tác vụ nào khớp bộ lọc.</div>}
        {shown.map((t) => {
          const K = KIND_META[t.kind];
          const S = STATUS_META[t.status] || STATUS_META.queued;
          const Icon = K.icon;
          const key = `${t.kind}:${t.id}`;
          const open = Boolean(expanded[key]);
          const active = t.status === 'running' || t.status === 'queued' || t.status === 'paused';
          return (
            <div key={key} className="list-item" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>
              <div className="row" style={{ gap: 10, flexWrap: 'nowrap' }}>
                <button className="btn icon-btn" style={{ padding: 4 }} onClick={() => setExpanded((p) => ({ ...p, [key]: !open }))} title="Chi tiết">
                  {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                </button>
                <span className="nav-icon-badge" style={{ background: `${K.color}22`, color: K.color }}><Icon size={14} /></span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={t.title}>{t.title}</div>
                  <div className="muted" style={{ fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {K.label}{t.detail ? ` • ${t.detail}` : ''} • {timeAgo(t.createdAt)}
                    {t.attempts ? ` • thử lại ${t.attempts} lần` : ''}
                  </div>
                </div>
                <span style={{ fontSize: 11.5, fontWeight: 600, color: S.color, whiteSpace: 'nowrap' }}>{S.label}</span>
                <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                  {t.kind === 'workflow' && t.status === 'running' && (
                    <button className="btn icon-btn" disabled={busy === key} onClick={() => act(t, 'pause')} title="Tạm dừng"><Pause size={12} /></button>
                  )}
                  {t.kind === 'workflow' && t.status === 'paused' && (
                    <button className="btn icon-btn" disabled={busy === key} onClick={() => act(t, 'resume')} title="Chạy tiếp"><Play size={12} /></button>
                  )}
                  {active && (
                    <button className="btn icon-btn" disabled={busy === key} onClick={() => act(t, 'cancel')} title="Huỷ"><XCircle size={12} /></button>
                  )}
                  {(t.status === 'error' || t.status === 'cancelled') && (
                    <button className="btn icon-btn" disabled={busy === key} onClick={() => act(t, 'retry')} title={t.kind === 'workflow' ? 'Chạy tiếp từ bước lỗi' : 'Thử lại'}><RotateCcw size={12} /></button>
                  )}
                  {t.outputPath && t.status === 'done' && (
                    <button className="btn icon-btn" onClick={() => api.openFolder(t.outputPath)} title="Mở thư mục"><FolderOpen size={12} /></button>
                  )}
                  {!active && (
                    <button className="btn icon-btn" disabled={busy === key} onClick={() => act(t, 'remove')} title="Xoá khỏi danh sách"><Trash2 size={12} /></button>
                  )}
                </div>
              </div>
              {(t.status === 'running' || t.status === 'paused' || (t.progress > 0 && t.status !== 'done')) && (
                <div className="progress-bar" style={{ margin: '2px 0 0' }}>
                  <div className="progress-fill" style={{ width: `${Math.max(2, Math.min(100, t.progress))}%` }} />
                </div>
              )}
              {t.error && <div style={{ color: 'var(--err)', fontSize: 11.5, wordBreak: 'break-word' }}>{t.error}</div>}
              {open && (
                <div style={{ fontFamily: 'Consolas, monospace', fontSize: 11, background: 'rgba(15,19,29,0.6)', borderRadius: 6, padding: 8, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
                  {t.outputPath && <div>Đầu ra: {t.outputPath}</div>}
                  {t.finishedAt && <div>Kết thúc: {new Date(t.finishedAt).toLocaleString('vi-VN')}</div>}
                  {t.logs.length > 0 ? t.logs.join('\n') : <span className="muted">Không có nhật ký.</span>}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
