import { useEffect, useState } from 'react';
import {
  Film,
  BookOpen,
  Download,
  ImageDown,
  Volume2,
  Mic,
  Subtitles,
  Workflow,
  AudioLines,
  RefreshCw,
  Headphones,
  Trash2,
  User,
  ListChecks,
  Clapperboard,
} from 'lucide-react';
import { api, SystemStats } from '../api';

export type ModuleId =
  | 'projects'
  | 'editor'
  | 'library'
  | 'comics'
  | 'downloader'
  | 'manga_dl'
  | 'tts'
  | 'stt'
  | 'subtitles'
  | 'automation'
  | 'voice_clone'
  | 'tasks'
  | 'shorts'
  | 'settings';

interface Props {
  active: ModuleId;
  onSelect: (id: ModuleId) => void;
  onOpenMcp?: () => void;
}

const NAV_ITEMS: Array<{ id: ModuleId; label: string; icon: typeof Film; color: string }> = [
  { id: 'projects', label: 'Edit Video', icon: Film, color: '#a855f7' },
  { id: 'comics', label: 'Dịch truyện', icon: BookOpen, color: '#22c55e' },
  { id: 'shorts', label: 'Shorts & Tiêu đề', icon: Clapperboard, color: '#ec4899' },
  { id: 'downloader', label: 'Tải video', icon: Download, color: '#3b82f6' },
  { id: 'manga_dl', label: 'Tải manga', icon: ImageDown, color: '#06b6d4' },
  { id: 'tts', label: 'TTS', icon: Volume2, color: '#f97316' },
  { id: 'stt', label: 'STT', icon: Mic, color: '#0ea5e9' },
  { id: 'subtitles', label: 'Phụ đề', icon: Subtitles, color: '#94a3b8' },
  { id: 'automation', label: 'Auto', icon: Workflow, color: '#c084fc' },
  { id: 'voice_clone', label: 'Giọng clone', icon: AudioLines, color: '#818cf8' },
  { id: 'tasks', label: 'Tác vụ', icon: ListChecks, color: '#f472b6' },
];

export function Sidebar({ active, onSelect, onOpenMcp }: Props) {
  const [stats, setStats] = useState<SystemStats>({ cpu: 5, gpu: 0, ram: 45 });
  const [toast, setToast] = useState<string | null>(null);
  const [taskBadge, setTaskBadge] = useState<{ active: number; error: number }>({ active: 0, error: 0 });

  useEffect(() => {
    const load = () => {
      api.systemStats().then(setStats).catch(() => {});
      api
        .listTasks()
        .then(({ tasks }) =>
          setTaskBadge({
            active: tasks.filter((t) => t.status === 'running' || t.status === 'queued' || t.status === 'paused').length,
            error: tasks.filter((t) => t.status === 'error').length,
          })
        )
        .catch(() => {});
    };
    load();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, []);

  const handleQuickClean = async () => {
    try {
      const res = await api.runCleanup({ cleanCache: true, cleanTemp: true, cleanPartial: true });
      setToast(`Dọn ${res.removedFiles} tệp (${(res.freedBytes / 1048576).toFixed(1)} MB)`);
      setTimeout(() => setToast(null), 3500);
    } catch {
      setToast('Lỗi dọn rác');
    }
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-section-label">CHỨC NĂNG</div>

      <div className="sidebar-nav">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = active === item.id || (item.id === 'projects' && active === 'editor');
          return (
            <button
              key={item.id}
              className={`nav-item ${isActive ? 'active' : ''}`}
              onClick={() => onSelect(item.id)}
            >
              <span className="nav-left">
                <span className="nav-icon-badge" style={{ background: `${item.color}22`, color: item.color }}>
                  <Icon size={14} />
                </span>
                <span>{item.label}</span>
              </span>
              {item.id === 'tasks' && (taskBadge.active > 0 || taskBadge.error > 0) && (
                <span
                  title={`${taskBadge.active} đang chạy/chờ • ${taskBadge.error} lỗi`}
                  style={{
                    fontSize: 10.5,
                    fontWeight: 700,
                    padding: '1px 7px',
                    borderRadius: 999,
                    background: taskBadge.error > 0 ? 'rgba(248,113,113,0.2)' : 'rgba(56,189,248,0.2)',
                    color: taskBadge.error > 0 ? '#f87171' : '#38bdf8',
                  }}
                >
                  {taskBadge.active > 0 ? taskBadge.active : `!${taskBadge.error}`}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="usage-box">
        <div className="sidebar-section-label" style={{ padding: 0, marginBottom: 6 }}>
          MỨC SỬ DỤNG {stats.gpuAvailable ? '• RTX' : ''}
        </div>
        <div className="usage-row">
          <span>CPU</span>
          <div className="usage-bar"><div style={{ width: `${stats.cpu}%`, background: '#f59e0b' }} /></div>
          <span className="usage-val" style={{ color: '#f59e0b' }}>{stats.cpu}%</span>
        </div>
        <div
          className="usage-row"
          title={stats.gpuName ? `${stats.gpuName} • VRAM ${stats.vramUsedMb}/${stats.vramTotalMb} MB` : 'GPU telemetry'}
        >
          <span>GPU</span>
          <div className="usage-bar"><div style={{ width: `${stats.gpu}%`, background: '#a78bfa' }} /></div>
          <span className="usage-val" style={{ color: '#a78bfa' }}>{stats.gpu}%</span>
        </div>
        <div className="usage-row" title={stats.ramTotalGb ? `${stats.ramUsedGb} / ${stats.ramTotalGb} GB` : 'RAM'}>
          <span>RAM</span>
          <div className="usage-bar"><div style={{ width: `${stats.ram}%`, background: '#2dd4bf' }} /></div>
          <span className="usage-val" style={{ color: '#2dd4bf' }}>{stats.ram}%</span>
        </div>
      </div>

      <div className="system-box">
        <div className="sidebar-section-label" style={{ padding: 0, marginBottom: 6 }}>HỆ THỐNG</div>
        <button className="sys-btn" onClick={() => { setToast('N3ON Studio v2.0.0 — Mới nhất'); setTimeout(() => setToast(null), 3000); }}>
          <RefreshCw size={13} color="#f59e0b" /> Phiên bản v2.0
        </button>
        <button className="sys-btn" onClick={() => (onOpenMcp ? onOpenMcp() : onSelect('automation'))}>
          <Headphones size={13} color="#2dd4bf" /> Trợ lý MCP
        </button>
        <button className="sys-btn" onClick={handleQuickClean}>
          <Trash2 size={13} color="#f87171" /> Dọn rác nhanh
        </button>
        <button className="sys-btn" onClick={() => onSelect('settings')}>
          <User size={13} color="#818cf8" /> Thiết lập AI
        </button>
        {toast && <div style={{ fontSize: 11, color: '#2dd4bf', padding: '4px 6px' }}>{toast}</div>}
      </div>
    </aside>
  );
}
