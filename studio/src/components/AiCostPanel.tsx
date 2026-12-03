import { CSSProperties, useEffect, useState } from 'react';
import { AlertTriangle, Pencil, RefreshCw, RotateCcw, Save, Trash2, X } from 'lucide-react';
import { usageApi, UsageModelRow, UsagePrice, UsageSummary } from '../api/usage';

const KIND_LABEL: Record<UsageModelRow['kind'], string> = { llm: 'Văn bản', vision: 'Ảnh', tts: 'TTS', stt: 'STT' };

function fmtUsd(n: number) {
  if (!n) return '$0';
  return n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`;
}

function fmtNum(n: number) {
  return Math.round(n).toLocaleString('vi-VN');
}

function usedAmount(r: UsageModelRow) {
  if (r.kind === 'tts') return `${fmtNum(r.characters)} ký tự`;
  if (r.kind === 'stt') return `${(r.seconds / 60).toFixed(1)} phút`;
  return `${fmtNum(r.inputTokens)} / ${fmtNum(r.outputTokens)}`;
}

function priceText(r: UsageModelRow) {
  const p = r.price;
  if (!p) return 'Chưa có giá';
  if (r.kind === 'tts') return `$${p.perKChars ?? 0}/1k ký tự`;
  if (r.kind === 'stt') return `$${p.perMinute ?? 0}/phút`;
  return `$${p.input ?? 0} / $${p.output ?? 0} mỗi 1M`;
}

const cell: CSSProperties = { padding: '6px 8px', borderBottom: '1px solid var(--border)', fontSize: 12, whiteSpace: 'nowrap' };

export function AiCostPanel() {
  const [days, setDays] = useState(30);
  const [data, setData] = useState<UsageSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [budget, setBudget] = useState('');
  const [editKey, setEditKey] = useState<string | null>(null);
  const [editPrice, setEditPrice] = useState<Record<string, string>>({});

  const load = async (d = days) => {
    setLoading(true);
    try {
      const res = await usageApi.summary(d);
      setData(res);
      setBudget(res.month.budgetUsd ? String(res.month.budgetUsd) : '');
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Không tải được thống kê chi phí.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load(days);
  }, [days]);

  const run = async (fn: () => Promise<void>) => {
    setErr(null);
    setNote(null);
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Thao tác thất bại.');
    }
  };

  const saveBudget = () =>
    run(async () => {
      const v = budget.trim() === '' ? 0 : Number(budget.replace(',', '.'));
      if (!Number.isFinite(v) || v < 0) throw new Error('Ngân sách phải là số USD ≥ 0.');
      await usageApi.updatePrices({ monthlyBudgetUsd: v });
      setNote(v ? `Đã đặt ngân sách tháng ${fmtUsd(v)}.` : 'Đã tắt cảnh báo ngân sách.');
      await load();
    });

  const startEdit = (r: UsageModelRow) => {
    setEditKey(`${r.provider}/${r.model}`);
    const p: UsagePrice = r.price || {};
    setEditPrice({
      input: p.input !== undefined ? String(p.input) : '',
      output: p.output !== undefined ? String(p.output) : '',
      perKChars: p.perKChars !== undefined ? String(p.perKChars) : '',
      perMinute: p.perMinute !== undefined ? String(p.perMinute) : '',
    });
  };

  const savePrice = (r: UsageModelRow) =>
    run(async () => {
      const fields = r.kind === 'tts' ? ['perKChars'] : r.kind === 'stt' ? ['perMinute'] : ['input', 'output'];
      const price: UsagePrice = {};
      for (const f of fields) {
        const raw = (editPrice[f] || '').trim().replace(',', '.');
        if (raw === '') continue;
        const n = Number(raw);
        if (!Number.isFinite(n) || n < 0) throw new Error('Giá phải là số ≥ 0.');
        (price as Record<string, number>)[f] = n;
      }
      await usageApi.updatePrices({ prices: { [`${r.provider}/${r.model}`]: price } });
      setEditKey(null);
      setNote(`Đã lưu giá riêng cho ${r.provider}/${r.model}.`);
      await load();
    });

  const resetPrice = (r: UsageModelRow) =>
    run(async () => {
      await usageApi.updatePrices({ prices: { [`${r.provider}/${r.model}`]: null } });
      setEditKey(null);
      setNote(`Đã trả ${r.provider}/${r.model} về giá mặc định.`);
      await load();
    });

  const resetUsage = () =>
    run(async () => {
      if (!window.confirm('Xoá toàn bộ thống kê sử dụng AI? (giữ nguyên giá tuỳ chỉnh & ngân sách)')) return;
      await usageApi.reset();
      setNote('Đã xoá thống kê sử dụng.');
      await load();
    });

  const maxDay = data ? Math.max(...data.perDay.map((d) => d.costUsd), 0) : 0;
  const maxReq = data ? Math.max(...data.perDay.map((d) => d.requests), 0) : 0;
  const byCost = maxDay > 0;

  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div>
          <h2 className="card-title" style={{ margin: 0 }}>Chi phí AI</h2>
          <div className="muted" style={{ fontSize: 12 }}>
            Ước tính từ số token / ký tự / phút mà mỗi nhà cung cấp báo về. Giá mặc định là giá niêm yết công khai, có thể sửa theo hợp đồng của bạn.
          </div>
        </div>
        <div className="row" style={{ gap: 6 }}>
          <select className="select" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            <option value={7}>7 ngày</option>
            <option value={30}>30 ngày</option>
            <option value={90}>90 ngày</option>
          </select>
          <button className="btn icon-btn" title="Tải lại" disabled={loading} onClick={() => load()}><RefreshCw size={13} /></button>
        </div>
      </div>

      {err && <div className="err-text" style={{ margin: 0 }}>{err}</div>}
      {note && <div className="ok-text" style={{ margin: 0 }}>{note}</div>}

      {data && (
        <>
          {data.month.budgetUsd > 0 && data.month.nearBudget && (
            <div
              className="card"
              style={{
                padding: '9px 12px',
                display: 'flex',
                gap: 8,
                alignItems: 'center',
                borderColor: data.month.overBudget ? 'var(--err)' : 'var(--warn)',
                color: data.month.overBudget ? 'var(--err)' : 'var(--warn)',
              }}
            >
              <AlertTriangle size={16} />
              <span style={{ fontSize: 12.5 }}>
                {data.month.overBudget ? 'Đã vượt' : 'Sắp chạm'} ngân sách tháng {data.month.month}: {fmtUsd(data.month.costUsd)} / {fmtUsd(data.month.budgetUsd)} ({data.month.pct}%).
              </span>
            </div>
          )}

          <div className="dl-stat-grid">
            <div className="dl-stat-box"><strong>{fmtUsd(data.totals.costUsd)}</strong><span className="muted">Chi phí {data.days} ngày</span></div>
            <div className="dl-stat-box">
              <strong>{fmtUsd(data.month.costUsd)}</strong>
              <span className="muted">Tháng này{data.month.budgetUsd ? ` / ${fmtUsd(data.month.budgetUsd)}` : ''}</span>
            </div>
            <div className="dl-stat-box">
              <strong>{fmtNum(data.totals.requests)}</strong>
              <span className="muted">Lượt gọi{data.totals.estimatedRequests ? ` (${fmtNum(data.totals.estimatedRequests)} ước tính)` : ''}</span>
            </div>
            <div className="dl-stat-box">
              <strong>{fmtNum(data.totals.inputTokens + data.totals.outputTokens)}</strong>
              <span className="muted">Token vào + ra</span>
            </div>
          </div>

          <div className="card" style={{ padding: '10px 12px' }}>
            <div className="muted" style={{ fontSize: 11.5, marginBottom: 6 }}>{byCost ? 'Chi phí theo ngày' : 'Lượt gọi theo ngày'}</div>
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 2, height: 90 }}>
              {data.perDay.map((d) => {
                const v = byCost ? d.costUsd / maxDay : maxReq > 0 ? d.requests / maxReq : 0;
                return (
                  <div
                    key={d.date}
                    title={`${d.date}: ${fmtUsd(d.costUsd)} • ${d.requests} lượt • ${fmtNum(d.inputTokens + d.outputTokens)} token`}
                    style={{
                      flex: 1,
                      minWidth: 2,
                      height: `${Math.max(v > 0 ? 4 : 1, Math.round(v * 100))}%`,
                      background: v > 0 ? 'var(--accent, #7c3aed)' : 'var(--border)',
                      borderRadius: '3px 3px 0 0',
                    }}
                  />
                );
              })}
            </div>
            <div className="row" style={{ justifyContent: 'space-between', fontSize: 10.5 }}>
              <span className="muted">{data.from}</span>
              <span className="muted">{data.to}</span>
            </div>
          </div>

          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr className="muted" style={{ textAlign: 'left' }}>
                  <th style={cell}>Nhà cung cấp / Model</th>
                  <th style={cell}>Loại</th>
                  <th style={{ ...cell, textAlign: 'right' }}>Lượt</th>
                  <th style={{ ...cell, textAlign: 'right' }}>Vào / ra (token)</th>
                  <th style={{ ...cell, textAlign: 'right' }}>Chi phí</th>
                  <th style={cell}>Đơn giá</th>
                </tr>
              </thead>
              <tbody>
                {data.perModel.map((r) => {
                  const key = `${r.provider}/${r.model}`;
                  const editing = editKey === key;
                  const priceFields = r.kind === 'tts' ? ['perKChars'] : r.kind === 'stt' ? ['perMinute'] : ['input', 'output'];
                  const fieldLabel: Record<string, string> = { input: 'Vào $/1M', output: 'Ra $/1M', perKChars: '$/1k ký tự', perMinute: '$/phút' };
                  return (
                    <tr key={`${key}|${r.kind}`}>
                      <td style={cell}>
                        <strong>{r.provider}</strong> <span className="muted">{r.model}</span>
                      </td>
                      <td style={cell}>{KIND_LABEL[r.kind] || r.kind}</td>
                      <td style={{ ...cell, textAlign: 'right' }} title={r.estimatedRequests ? `${r.estimatedRequests} lượt không có số token thật — ước tính theo số ký tự` : undefined}>
                        {fmtNum(r.requests)}{r.estimatedRequests ? '*' : ''}
                      </td>
                      <td style={{ ...cell, textAlign: 'right' }}>{usedAmount(r)}</td>
                      <td style={{ ...cell, textAlign: 'right', fontWeight: 600 }}>{r.priced ? fmtUsd(r.costUsd) : '—'}</td>
                      <td style={cell}>
                        {editing ? (
                          <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                            {priceFields.map((f) => (
                              <input
                                key={f}
                                className="input"
                                style={{ width: 82, padding: '3px 6px' }}
                                placeholder={fieldLabel[f]}
                                title={fieldLabel[f]}
                                value={editPrice[f] || ''}
                                onChange={(e) => setEditPrice((prev) => ({ ...prev, [f]: e.target.value }))}
                              />
                            ))}
                            <button className="btn icon-btn" title="Lưu giá" onClick={() => savePrice(r)}><Save size={12} /></button>
                            <button className="btn icon-btn" title="Huỷ" onClick={() => setEditKey(null)}><X size={12} /></button>
                          </div>
                        ) : (
                          <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                            <span className={r.price?.source === 'override' ? '' : 'muted'}>{priceText(r)}</span>
                            <button className="btn icon-btn" title="Sửa giá" onClick={() => startEdit(r)}><Pencil size={11} /></button>
                            {r.price?.source === 'override' && (
                              <button className="btn icon-btn" title="Về giá mặc định" onClick={() => resetPrice(r)}><RotateCcw size={11} /></button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {data.perModel.length === 0 && (
                  <tr>
                    <td style={{ ...cell, textAlign: 'center' }} colSpan={6} className="muted">
                      Chưa có lượt gọi AI nào trong {data.days} ngày qua.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            {data.totals.estimatedRequests > 0 && (
              <div className="muted" style={{ fontSize: 10.5, marginTop: 4 }}>* Một số lượt gọi không trả về số token, được ước tính ≈ 4 ký tự / token.</div>
            )}
          </div>

          <div className="row" style={{ justifyContent: 'space-between', borderTop: '1px solid var(--border)', paddingTop: 10 }}>
            <div className="row" style={{ gap: 6 }}>
              <label className="muted" style={{ fontSize: 12 }}>Ngân sách tháng (USD)</label>
              <input
                className="input"
                style={{ width: 110 }}
                placeholder="0 = tắt"
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && saveBudget()}
              />
              <button className="btn" onClick={saveBudget}><Save size={13} /> Lưu</button>
            </div>
            <button className="btn danger" onClick={resetUsage}><Trash2 size={13} /> Xoá thống kê</button>
          </div>
        </>
      )}
    </>
  );
}
