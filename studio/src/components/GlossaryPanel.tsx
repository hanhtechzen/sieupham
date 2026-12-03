import { useEffect, useState } from 'react';
import { BookMarked, Plus, Trash2, Upload, X } from 'lucide-react';
import { api, GlossaryEntry } from '../api';

interface Props {
  /** Which translator this panel is shown in; new entries default to that scope. */
  scope?: 'all' | 'subtitle' | 'comics';
  onClose?: () => void;
  compact?: boolean;
}

const SCOPE_LABEL: Record<GlossaryEntry['scope'], string> = {
  all: 'Mọi nơi',
  subtitle: 'Phụ đề / Lồng tiếng',
  comics: 'Dịch truyện',
};

/**
 * Shared terminology table (character names, places, recurring terms). Every translator in the
 * studio (SRT, dubbing, comics) applies these entries so names stay consistent across episodes.
 */
export function GlossaryPanel({ scope = 'all', onClose, compact = false }: Props) {
  const [entries, setEntries] = useState<GlossaryEntry[]>([]);
  const [source, setSource] = useState('');
  const [target, setTarget] = useState('');
  const [note, setNote] = useState('');
  const [entryScope, setEntryScope] = useState<GlossaryEntry['scope']>(scope);
  const [filter, setFilter] = useState('');
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = () =>
    api
      .listGlossary()
      .then((r) => setEntries(r.entries))
      .catch((e) => setErr(e instanceof Error ? e.message : 'Không tải được bảng thuật ngữ.'));

  useEffect(() => {
    load();
  }, []);

  const add = async () => {
    if (!source.trim() || !target.trim()) {
      setErr('Nhập cả từ gốc và bản dịch.');
      return;
    }
    setErr(null);
    try {
      await api.saveGlossaryEntry({ source: source.trim(), target: target.trim(), note: note.trim(), scope: entryScope });
      setSource('');
      setTarget('');
      setNote('');
      setMsg('Đã thêm thuật ngữ.');
      load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Lỗi lưu thuật ngữ.');
    }
  };

  const remove = async (id: string) => {
    await api.deleteGlossaryEntry(id).catch(() => {});
    load();
  };

  const importBulk = async () => {
    if (!bulkText.trim()) return;
    try {
      const r = await api.importGlossary(bulkText);
      setMsg(`Đã nhập ${r.imported} dòng (tổng ${r.total}).`);
      setBulkText('');
      setBulkOpen(false);
      load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Lỗi nhập hàng loạt.');
    }
  };

  const q = filter.trim().toLowerCase();
  const shown = entries.filter(
    (e) => !q || e.source.toLowerCase().includes(q) || e.target.toLowerCase().includes(q) || e.note.toLowerCase().includes(q)
  );

  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8, flexShrink: 0 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2 className="card-title" style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
          <BookMarked size={15} /> Bảng thuật ngữ ({entries.length})
        </h2>
        <div className="row" style={{ gap: 6 }}>
          <button className="btn" onClick={() => setBulkOpen((v) => !v)} title="Dán nhiều dòng dạng: từ gốc = bản dịch">
            <Upload size={13} /> Nhập nhanh
          </button>
          {onClose && (
            <button className="btn icon-btn" onClick={onClose} title="Đóng">
              <X size={13} />
            </button>
          )}
        </div>
      </div>
      {!compact && (
        <div className="muted" style={{ fontSize: 11.5 }}>
          Tên nhân vật, địa danh, chiêu thức… được dịch thống nhất ở mọi bộ dịch (AI, Google, M2M100 offline).
        </div>
      )}

      {bulkOpen && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <textarea
            className="input"
            rows={5}
            placeholder={'Mỗi dòng một thuật ngữ, ví dụ:\n萧炎 = Tiêu Viêm\nLin Feng = Lâm Phong | nhân vật chính'}
            value={bulkText}
            onChange={(e) => setBulkText(e.target.value)}
            style={{ fontFamily: 'Consolas, monospace', fontSize: 12 }}
          />
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="btn primary" onClick={importBulk}>Nhập</button>
          </div>
        </div>
      )}

      <div className="row" style={{ gap: 6 }}>
        <input className="input grow" placeholder="Từ gốc (vd: 萧炎)" value={source} onChange={(e) => setSource(e.target.value)} />
        <input className="input grow" placeholder="Dịch thành (vd: Tiêu Viêm)" value={target} onChange={(e) => setTarget(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
      </div>
      <div className="row" style={{ gap: 6 }}>
        <input className="input grow" placeholder="Ghi chú (tuỳ chọn)" value={note} onChange={(e) => setNote(e.target.value)} />
        <select className="select" value={entryScope} onChange={(e) => setEntryScope(e.target.value as GlossaryEntry['scope'])}>
          {(Object.keys(SCOPE_LABEL) as GlossaryEntry['scope'][]).map((k) => (
            <option key={k} value={k}>{SCOPE_LABEL[k]}</option>
          ))}
        </select>
        <button className="btn btn-purple" onClick={add}><Plus size={13} /> Thêm</button>
      </div>
      {err && <div style={{ color: 'var(--err)', fontSize: 12 }}>{err}</div>}
      {msg && !err && <div style={{ color: 'var(--ok)', fontSize: 12 }}>{msg}</div>}

      {entries.length > 6 && (
        <input className="input" placeholder="Lọc thuật ngữ…" value={filter} onChange={(e) => setFilter(e.target.value)} />
      )}
      <div style={{ overflowY: 'auto', maxHeight: compact ? 180 : 320, display: 'flex', flexDirection: 'column', gap: 4 }}>
        {shown.map((e) => (
          <div key={e.id} className="row" style={{ gap: 8, padding: '5px 6px', borderRadius: 6, background: 'rgba(148,163,184,0.06)', flexWrap: 'nowrap' }}>
            <span style={{ flex: '1 1 0', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={e.source}>{e.source}</span>
            <span className="muted">→</span>
            <strong style={{ flex: '1 1 0', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={e.note || e.target}>{e.target}</strong>
            <span className="muted" style={{ fontSize: 10.5, whiteSpace: 'nowrap' }}>{SCOPE_LABEL[e.scope]}</span>
            <button className="btn icon-btn" onClick={() => remove(e.id)} title="Xoá"><Trash2 size={12} /></button>
          </div>
        ))}
        {shown.length === 0 && <div className="muted" style={{ fontSize: 12 }}>Chưa có thuật ngữ nào.</div>}
      </div>
    </div>
  );
}
