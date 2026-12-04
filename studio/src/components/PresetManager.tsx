import { useEffect, useState } from 'react';
import { BookmarkPlus, Check, LayoutTemplate, Lock, Pencil, RefreshCw, Save, Trash2, X } from 'lucide-react';
import { editorExtraApi, EditorPreset, PresetValues } from '../api/editorExtra';

interface Props {
  open: boolean;
  /** Export look of the editor right now (already picked from docState). */
  currentValues: PresetValues;
  onClose: () => void;
  /** Must route through applyDocState so applying a preset is one undoable step. */
  onApply: (preset: EditorPreset) => void;
  onMessage?: (msg: string) => void;
}

const RES_LABEL: Record<string, string> = {
  '1920x1080': '16:9 • 1920×1080',
  '1080x1920': '9:16 • 1080×1920',
  '1280x720': '16:9 • 1280×720',
  '1080x1080': '1:1 • 1080×1080',
};
const FILL_LABEL: Record<string, string> = { fit: 'Vừa khung', fill: 'Lấp đầy', blur_bg: 'Nền mờ' };

function summary(v: PresetValues) {
  const parts: string[] = [];
  if (typeof v.resolution === 'string') parts.push(RES_LABEL[v.resolution] || v.resolution);
  if (typeof v.aspectFill === 'string') parts.push(FILL_LABEL[v.aspectFill] || v.aspectFill);
  if (typeof v.filterPreset === 'string' && v.filterPreset !== 'none') parts.push(`Lọc: ${v.filterPreset}`);
  if (typeof v.effectPreset === 'string' && v.effectPreset !== 'none') parts.push(`Hiệu ứng: ${v.effectPreset}`);
  if (v.cheSubOn === true) parts.push('Che sub');
  const wm = v.wmConfig as { enabled?: boolean; text?: string } | undefined;
  if (wm?.enabled && wm.text) parts.push(`WM "${wm.text}"`);
  if (v.antiReup === true) parts.push(`Anti-Reup (${String(v.antiReupLevel || 'standard')})`);
  if (typeof v.speed === 'number' && v.speed !== 1) parts.push(`${v.speed}x`);
  return parts.join(' • ') || 'Không có thông số';
}

export function PresetManager({ open, currentValues, onClose, onApply, onMessage }: Props) {
  const [presets, setPresets] = useState<EditorPreset[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      setPresets((await editorExtraApi.listPresets()).presets);
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Không tải được danh sách mẫu xuất.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) load();
  }, [open]);

  if (!open) return null;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Thao tác thất bại.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveNew = () =>
    run(async () => {
      const name = newName.trim();
      if (!name) throw new Error('Nhập tên cho mẫu xuất mới.');
      const created = await editorExtraApi.createPreset(name, currentValues);
      setNewName('');
      await load();
      onMessage?.(`Đã lưu mẫu xuất "${created.name}".`);
    });

  const handleOverwrite = (p: EditorPreset) =>
    run(async () => {
      if (!window.confirm(`Ghi đè mẫu "${p.name}" bằng cấu hình hiện tại?`)) return;
      await editorExtraApi.updatePreset(p.id, { values: currentValues });
      await load();
      onMessage?.(`Đã cập nhật mẫu xuất "${p.name}".`);
    });

  const handleRename = (p: EditorPreset) =>
    run(async () => {
      const name = renameValue.trim();
      if (!name || name === p.name) {
        setRenamingId(null);
        return;
      }
      await editorExtraApi.updatePreset(p.id, { name });
      setRenamingId(null);
      await load();
      onMessage?.(`Đã đổi tên mẫu thành "${name}".`);
    });

  const handleDelete = (p: EditorPreset) =>
    run(async () => {
      if (!window.confirm(`Xoá mẫu xuất "${p.name}"?`)) return;
      await editorExtraApi.deletePreset(p.id);
      await load();
      onMessage?.(`Đã xoá mẫu xuất "${p.name}".`);
    });

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" style={{ width: 'min(640px, 95vw)', gap: 12 }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div className="row" style={{ gap: 10 }}>
            <div className="hero-icon purple"><LayoutTemplate size={18} /></div>
            <div>
              <h2 className="card-title" style={{ margin: 0 }}>Mẫu xuất video</h2>
              <div className="muted" style={{ fontSize: 11.5 }}>
                Khung hình, màu, hiệu ứng, watermark, che sub, kiểu phụ đề & âm lượng — không gồm video hay phụ đề cụ thể.
              </div>
            </div>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <button className="btn icon-btn" title="Tải lại" onClick={load} disabled={loading}><RefreshCw size={14} /></button>
            <button className="btn icon-btn" onClick={onClose}><X size={15} /></button>
          </div>
        </div>

        <div className="card" style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div className="muted" style={{ fontSize: 11.5 }}>Cấu hình hiện tại: {summary(currentValues)}</div>
          <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
            <input
              className="input grow"
              placeholder="Tên mẫu mới, VD: Kênh review TikTok"
              value={newName}
              maxLength={80}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleSaveNew()}
            />
            <button className="btn btn-lavender" disabled={busy || !newName.trim()} onClick={handleSaveNew}>
              <BookmarkPlus size={14} /> Lưu thành mẫu
            </button>
          </div>
        </div>

        {err && <div className="err-text" style={{ margin: 0 }}>{err}</div>}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: '52vh', overflowY: 'auto' }}>
          {loading && presets.length === 0 && <div className="muted" style={{ fontSize: 12 }}>Đang tải...</div>}
          {presets.map((p) => (
            <div key={p.id} className="card" style={{ padding: '9px 12px', display: 'flex', gap: 10, alignItems: 'center' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                {renamingId === p.id ? (
                  <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                    <input
                      className="input grow"
                      autoFocus
                      value={renameValue}
                      maxLength={80}
                      onChange={(e) => setRenameValue(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleRename(p);
                        if (e.key === 'Escape') setRenamingId(null);
                      }}
                    />
                    <button className="btn icon-btn" title="Lưu tên" disabled={busy} onClick={() => handleRename(p)}><Check size={13} /></button>
                    <button className="btn icon-btn" title="Huỷ" onClick={() => setRenamingId(null)}><X size={13} /></button>
                  </div>
                ) : (
                  <div className="row" style={{ gap: 6 }}>
                    <strong style={{ fontSize: 13 }}>{p.name}</strong>
                    {p.builtIn && <span className="pill" title="Mẫu có sẵn, chỉ đọc"><Lock size={10} /> Có sẵn</span>}
                  </div>
                )}
                <div className="muted" style={{ fontSize: 11, marginTop: 3 }}>{p.description || summary(p.values)}</div>
              </div>
              <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                <button
                  className="btn btn-purple"
                  style={{ padding: '5px 10px', fontSize: 12 }}
                  onClick={() => {
                    onApply(p);
                    onClose();
                  }}
                >
                  Áp dụng
                </button>
                {!p.builtIn && (
                  <>
                    <button className="btn icon-btn" title="Ghi đè bằng cấu hình hiện tại" disabled={busy} onClick={() => handleOverwrite(p)}><Save size={13} /></button>
                    <button
                      className="btn icon-btn"
                      title="Đổi tên"
                      disabled={busy}
                      onClick={() => {
                        setRenamingId(p.id);
                        setRenameValue(p.name);
                      }}
                    >
                      <Pencil size={13} />
                    </button>
                    <button className="btn icon-btn" title="Xoá mẫu" disabled={busy} onClick={() => handleDelete(p)}><Trash2 size={13} /></button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
        <div className="muted" style={{ fontSize: 11 }}>Áp dụng mẫu có thể hoàn tác bằng Ctrl+Z.</div>
      </div>
    </div>
  );
}
