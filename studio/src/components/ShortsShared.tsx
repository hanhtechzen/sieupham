import { FolderOpen } from 'lucide-react';
import { api, DownloadedFile } from '../api';

export function fmtTime(sec: number) {
  const s = Math.max(0, sec || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const rs = r.toFixed(1).padStart(4, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${rs}` : `${m}:${rs}`;
}

export function VideoPicker({ value, onChange, videos, onReload }: { value: string; onChange: (p: string) => void; videos: DownloadedFile[]; onReload: () => void }) {
  return (
    <div>
      <div className="field-label">Video nguồn</div>
      <div className="row">
        <select className="select grow" value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">Chọn video trong thư viện...</option>
          {videos.map((f) => (
            <option key={f.path} value={f.path}>
              {f.name}
            </option>
          ))}
        </select>
        <button className="btn" onClick={onReload} title="Làm mới danh sách">
          <FolderOpen size={14} /> Làm mới
        </button>
      </div>
      {value && (
        <img
          key={value}
          src={api.editorThumbUrl(value)}
          alt=""
          style={{ marginTop: 8, width: '100%', maxHeight: 150, objectFit: 'contain', background: '#0b0e15', borderRadius: 8, border: '1px solid var(--border)' }}
          onError={(e) => {
            (e.target as HTMLImageElement).style.display = 'none';
          }}
        />
      )}
    </div>
  );
}

export function copyText(text: string) {
  try {
    void navigator.clipboard?.writeText(text);
  } catch {
    /* clipboard unavailable */
  }
}
