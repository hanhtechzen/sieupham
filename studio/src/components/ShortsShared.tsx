import { useState } from 'react';
import { FolderOpen, Upload } from 'lucide-react';
import { api, DownloadedFile } from '../api';

export function fmtTime(sec: number) {
  const s = Math.max(0, sec || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const rs = r.toFixed(1).padStart(4, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${rs}` : `${m}:${rs}`;
}

export function VideoPicker({
  value,
  onChange,
  videos,
  onReload,
}: {
  value: string;
  onChange: (p: string) => void;
  videos: DownloadedFile[];
  onReload: () => void;
}) {
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [uploadErr, setUploadErr] = useState<string | null>(null);

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    setUploadErr(null);
    try {
      const imported = await api.importLocalMedia(file);
      onReload();
      onChange(imported.path);
    } catch (e) {
      setUploadErr(e instanceof Error ? e.message : 'Không nạp được file video.');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        void handleFile(e.dataTransfer.files?.[0]);
      }}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        padding: dragOver ? 8 : 0,
        borderRadius: 8,
        border: dragOver ? '1px dashed #a855f7' : 'none',
        background: dragOver ? 'rgba(168,85,247,0.08)' : 'transparent',
      }}
    >
      <div className="row" style={{ justifyContent: 'space-between', gap: 6 }}>
        <span className="field-label" style={{ margin: 0 }}>Video nguồn (Kéo thả hoặc chọn file)</span>
        <label className="btn btn-purple" style={{ padding: '4px 10px', fontSize: 12, cursor: uploading ? 'wait' : 'pointer' }}>
          <Upload size={13} /> {uploading ? 'Đang đẩy vào...' : 'Đẩy video từ máy'}
          <input
            type="file"
            accept="video/*,.mp4,.mkv,.mov,.webm"
            style={{ display: 'none' }}
            disabled={uploading}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              void handleFile(f);
            }}
          />
        </label>
      </div>
      <div className="row" style={{ gap: 6 }}>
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
      {uploadErr && <div className="err-text" style={{ margin: 0, fontSize: 12 }}>{uploadErr}</div>}
      {value && (
        <img
          key={value}
          src={api.editorThumbUrl(value)}
          alt=""
          style={{ width: '100%', maxHeight: 150, objectFit: 'contain', background: '#0b0e15', borderRadius: 8, border: '1px solid var(--border)' }}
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
