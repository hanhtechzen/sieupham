import { useEffect, useState } from 'react';
import { CalendarClock, FolderOpen, Play, Power, Trash2, Pencil, Plus, X } from 'lucide-react';
import { automationExtra, Schedule, ScheduleInput, ScheduleKind } from '../api/automationExtra';

const WEEKDAYS = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
const KIND_LABEL: Record<ScheduleKind, string> = {
  interval: 'Lặp lại mỗi N phút',
  daily: 'Hằng ngày',
  weekly: 'Hằng tuần',
  watch: 'Theo dõi thư mục',
};

const EMPTY: ScheduleInput = {
  name: '',
  workflowId: '',
  kind: 'daily',
  intervalMinutes: 60,
  time: '08:00',
  weekdays: [1, 2, 3, 4, 5],
  folder: '',
  includeExisting: false,
  allowOverlap: false,
  enabled: true,
};

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString('vi-VN', { hour12: false }) : '—');

function describe(s: Schedule) {
  if (s.kind === 'interval') return `Mỗi ${s.intervalMinutes} phút`;
  if (s.kind === 'daily') return `Hằng ngày lúc ${s.time}`;
  if (s.kind === 'weekly') return `${s.weekdays.map((d) => WEEKDAYS[d]).join(', ')} lúc ${s.time}`;
  return `Thư mục: ${s.folder}`;
}

interface Props {
  workflows: Array<{ id: string; name: string }>;
  onRunStarted?: (runId: string) => void;
}

export function SchedulesPanel({ workflows, onRunStarted }: Props) {
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [form, setForm] = useState<ScheduleInput | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      setSchedules((await automationExtra.listSchedules()).schedules);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Không tải được lịch chạy.');
    }
  };

  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);

  const openNew = () => {
    setEditingId(null);
    setForm({ ...EMPTY, workflowId: workflows[0]?.id || '' });
    setMsg('');
  };

  const openEdit = (s: Schedule) => {
    setEditingId(s.id);
    setForm({
      name: s.name,
      workflowId: s.workflowId,
      kind: s.kind,
      intervalMinutes: s.intervalMinutes,
      time: s.time,
      weekdays: s.weekdays,
      folder: s.folder,
      includeExisting: s.includeExisting,
      allowOverlap: s.allowOverlap,
      enabled: s.enabled,
    });
    setMsg('');
  };

  const set = <K extends keyof ScheduleInput>(k: K, v: ScheduleInput[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));

  const pickFolder = async () => {
    const dir = await window.studioDesktop?.selectFolder?.();
    if (dir) set('folder', dir);
  };

  const submit = async () => {
    if (!form) return;
    setBusy(true);
    try {
      if (editingId) await automationExtra.updateSchedule(editingId, form);
      else await automationExtra.createSchedule(form);
      setForm(null);
      setEditingId(null);
      setMsg(editingId ? 'Đã cập nhật lịch chạy.' : 'Đã tạo lịch chạy mới.');
      load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Lưu lịch thất bại.');
    } finally {
      setBusy(false);
    }
  };

  const act = async (fn: () => Promise<Schedule | { ok: boolean }>, okMsg?: string) => {
    try {
      const res = await fn();
      const m = (res as Schedule).message;
      setMsg(m || okMsg || '');
      load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Thao tác thất bại.');
    }
  };

  const runNow = async (s: Schedule) => {
    try {
      const res = await automationExtra.runScheduleNow(s.id);
      setMsg(res.message || '');
      if (s.kind !== 'watch' && res.lastRunId && onRunStarted) onRunStarted(res.lastRunId);
      load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Không chạy được.');
    }
  };

  const wfName = (id: string) => workflows.find((w) => w.id === id)?.name || '(quy trình đã bị xóa)';

  return (
    <div className="card" style={{ maxHeight: 360, overflowY: 'auto' }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2 className="card-title" style={{ margin: 0 }}><CalendarClock size={15} /> Lịch chạy tự động ({schedules.length})</h2>
        <button className="btn btn-purple" onClick={openNew} disabled={workflows.length === 0}><Plus size={13} /> Thêm lịch</button>
      </div>
      {workflows.length === 0 && <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>Hãy bấm "Lưu" để lưu quy trình trước — lịch chạy chỉ gắn với quy trình đã lưu.</div>}
      {msg && <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>{msg}</div>}

      {form && (
        <div className="card" style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <strong>{editingId ? 'Sửa lịch chạy' : 'Lịch chạy mới'}</strong>
            <button className="btn icon-btn" onClick={() => setForm(null)}><X size={13} /></button>
          </div>
          <div className="form-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 8 }}>
            <div className="field">
              <label>Quy trình</label>
              <select className="select" value={form.workflowId} onChange={(e) => set('workflowId', e.target.value)}>
                {workflows.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </select>
            </div>
            <div className="field">
              <label>Tên lịch (để trống = tên quy trình)</label>
              <input className="input" value={form.name || ''} onChange={(e) => set('name', e.target.value)} />
            </div>
            <div className="field">
              <label>Kiểu lịch</label>
              <select className="select" value={form.kind} onChange={(e) => set('kind', e.target.value as ScheduleKind)}>
                {(Object.keys(KIND_LABEL) as ScheduleKind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
              </select>
            </div>
            {form.kind === 'interval' && (
              <div className="field">
                <label>Chu kỳ (phút)</label>
                <input className="input" type="number" min={1} max={10080} value={form.intervalMinutes} onChange={(e) => set('intervalMinutes', Number(e.target.value))} />
              </div>
            )}
            {(form.kind === 'daily' || form.kind === 'weekly') && (
              <div className="field">
                <label>Giờ chạy (giờ máy)</label>
                <input className="input" type="time" value={form.time} onChange={(e) => set('time', e.target.value)} />
              </div>
            )}
          </div>
          {form.kind === 'weekly' && (
            <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
              {WEEKDAYS.map((label, d) => {
                const on = (form.weekdays || []).includes(d);
                return (
                  <button
                    key={d}
                    className={`btn ${on ? 'btn-purple' : ''}`}
                    onClick={() => set('weekdays', on ? (form.weekdays || []).filter((x) => x !== d) : [...(form.weekdays || []), d])}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}
          {form.kind === 'watch' && (
            <>
              <div className="field">
                <label>Thư mục cần theo dõi (video mp4 / mkv / webm / mov mới sẽ chạy quy trình)</label>
                <div className="row">
                  <input className="input grow" placeholder="D:\\Video\\Inbox" value={form.folder || ''} onChange={(e) => set('folder', e.target.value)} />
                  {window.studioDesktop?.selectFolder && <button className="btn" onClick={pickFolder}><FolderOpen size={13} /> Chọn</button>}
                </div>
              </div>
              <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
                <input type="checkbox" checked={Boolean(form.includeExisting)} onChange={(e) => set('includeExisting', e.target.checked)} />
                Xử lý cả các video đã có sẵn trong thư mục
              </label>
              <div className="muted" style={{ fontSize: 11.5 }}>
                Tệp mới được coi là xong khi dung lượng đứng yên ~10 giây. Video sẽ được nạp vào node "Video đầu vào" đầu tiên của quy trình.
              </div>
            </>
          )}
          <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
            <input type="checkbox" checked={Boolean(form.allowOverlap)} onChange={(e) => set('allowOverlap', e.target.checked)} />
            Cho phép chạy chồng (không chờ lượt trước chạy xong)
          </label>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="btn" onClick={() => setForm(null)}>Hủy</button>
            <button className="btn btn-purple" disabled={busy || !form.workflowId} onClick={submit}>{editingId ? 'Lưu thay đổi' : 'Tạo lịch'}</button>
          </div>
        </div>
      )}

      <div className="list" style={{ marginTop: 8 }}>
        {schedules.map((s) => (
          <div key={s.id} className="list-item" style={{ alignItems: 'flex-start' }}>
            <div style={{ minWidth: 0 }}>
              <strong>{s.name}</strong>{' '}
              <span className="pill" style={{ background: s.enabled ? '#166534' : '#374151', color: '#fff' }}>{s.enabled ? 'Đang bật' : 'Đã tắt'}</span>{' '}
              {s.running && <span className="pill">Đang chạy</span>}
              <div className="muted" style={{ fontSize: 11.5 }}>
                {KIND_LABEL[s.kind]} • {describe(s)} • Quy trình: {wfName(s.workflowId)}{s.allowOverlap ? ' • cho chạy chồng' : ''}
              </div>
              <div className="muted" style={{ fontSize: 11.5 }}>
                {s.kind !== 'watch' && <>Lần tới: <strong style={{ color: 'var(--text)' }}>{fmt(s.nextRunAt)}</strong> • </>}
                Lần cuối: {fmt(s.lastRunAt)}{s.lastRunStatus ? ` (${s.lastRunStatus})` : ''} • Đã chạy {s.runCount || 0} lần
                {s.kind === 'watch' && <> • Đã xử lý {s.processedCount} tệp</>}
              </div>
              {s.kind === 'watch' && s.pendingFiles.length > 0 && (
                <div className="muted" style={{ fontSize: 11.5 }}>Đang chờ ổn định: {s.pendingFiles.join(', ')}</div>
              )}
              {s.kind === 'watch' && s.recentFiles.length > 0 && (
                <div className="muted" style={{ fontSize: 11.5 }}>Gần đây: {s.recentFiles.slice(0, 3).map((f) => f.path.split(/[\\/]/).pop()).join(', ')}</div>
              )}
              {s.lastError && <div className="err-text" style={{ fontSize: 11.5 }}>{s.lastError}</div>}
            </div>
            <div className="row" style={{ gap: 4, flexShrink: 0 }}>
              <button className="btn" title="Chạy ngay" onClick={() => runNow(s)}><Play size={12} /></button>
              <button className="btn" title={s.enabled ? 'Tắt' : 'Bật'} onClick={() => act(() => automationExtra.toggleSchedule(s.id), s.enabled ? 'Đã tắt lịch.' : 'Đã bật lịch.')}><Power size={12} /></button>
              <button className="btn" title="Sửa" onClick={() => openEdit(s)}><Pencil size={12} /></button>
              <button
                className="btn danger"
                title="Xóa"
                onClick={() => {
                  if (window.confirm(`Xóa lịch "${s.name}"?`)) act(() => automationExtra.deleteSchedule(s.id), 'Đã xóa lịch.');
                }}
              >
                <Trash2 size={12} />
              </button>
            </div>
          </div>
        ))}
        {schedules.length === 0 && <div className="muted">Chưa có lịch chạy nào.</div>}
      </div>
    </div>
  );
}
