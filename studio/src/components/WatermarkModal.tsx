import { useEffect, useRef, useState } from 'react';
import { ShieldCheck, Eraser, X, Plus, Trash2 } from 'lucide-react';
import { api } from '../api';

export interface WatermarkConfig {
  enabled: boolean;
  text: string;
  preset: string;
  font: string;
  bold: boolean;
  italic: boolean;
  fontSize: number;
  opacity: number;
  color: string;
  outlineOn: boolean;
  outlineColor: string;
  outlineWidth: number;
  bgOn: boolean;
  bgColor: string;
  bgOpacity: number;
  x: number; // 0..100
  y: number; // 0..100
  motion: 'static' | 'marquee' | 'bounce' | 'pulse';
  speed: number;
}

export interface RemoveWatermarkBox {
  id: string;
  x: number; // %
  y: number; // %
  w: number; // %
  h: number; // %
  mode: 'blur' | 'mosaic' | 'solid';
  strength: number;
}

export const DEFAULT_WATERMARK_CONFIG: WatermarkConfig = {
  enabled: true,
  text: '',
  preset: 'custom',
  font: 'Segoe UI',
  bold: true,
  italic: false,
  fontSize: 34,
  opacity: 42,
  color: '#ffffff',
  outlineOn: true,
  outlineColor: '#000000',
  outlineWidth: 2,
  bgOn: false,
  bgColor: '#0f172a',
  bgOpacity: 55,
  x: 80,
  y: 14,
  motion: 'static',
  speed: 1.0,
};

const WM_PRESETS: Array<{ id: string; label: string; patch: Partial<WatermarkConfig> }> = [
  { id: 'custom', label: 'Tùy chỉnh hiện tại', patch: {} },
  { id: 'white_outline', label: 'Chữ trắng viền đen', patch: { color: '#ffffff', outlineOn: true, outlineColor: '#000000', outlineWidth: 2, bgOn: false, opacity: 70 } },
  { id: 'neon_cyan', label: 'Neon Cyan nổi bật', patch: { color: '#38bdf8', outlineOn: true, outlineColor: '#082f49', outlineWidth: 3, bgOn: false, opacity: 82 } },
  { id: 'gold_brand', label: 'Vàng Kim thương hiệu', patch: { color: '#fbbf24', outlineOn: true, outlineColor: '#451a03', outlineWidth: 2, bgOn: false, opacity: 78 } },
  { id: 'dark_badge', label: 'Hộp mờ chuyên nghiệp', patch: { color: '#f8fafc', outlineOn: false, bgOn: true, bgColor: '#0f172a', bgOpacity: 65, opacity: 90 } },
  { id: 'subtle_ghost', label: 'Mờ chìm chống reup', patch: { color: '#ffffff', outlineOn: false, bgOn: false, opacity: 32, bold: true } },
];

interface Props {
  open: boolean;
  videoPath: string;
  currentTime: number;
  initialConfig: WatermarkConfig;
  initialRemoveOn: boolean;
  initialRemoveBoxes: RemoveWatermarkBox[];
  onClose: () => void;
  onApply: (payload: {
    config: WatermarkConfig;
    removeOn: boolean;
    removeBoxes: RemoveWatermarkBox[];
  }) => void;
}

export function WatermarkModal({
  open,
  videoPath,
  currentTime,
  initialConfig,
  initialRemoveOn,
  initialRemoveBoxes,
  onClose,
  onApply,
}: Props) {
  const [mainTab, setMainTab] = useState<'create' | 'remove'>('create');
  const [subTab, setSubTab] = useState<'text' | 'color' | 'motion'>('text');
  const [cfg, setCfg] = useState<WatermarkConfig>(initialConfig);
  const [removeOn, setRemoveOn] = useState(initialRemoveOn);
  const [boxes, setBoxes] = useState<RemoveWatermarkBox[]>(
    initialRemoveBoxes.length > 0
      ? initialRemoveBoxes
      : [{ id: 'rm_1', x: 74, y: 4, w: 22, h: 10, mode: 'blur', strength: 14 }]
  );
  const [selectedBoxId, setSelectedBoxId] = useState<string>(initialRemoveBoxes[0]?.id || 'rm_1');

  const previewRef = useRef<HTMLDivElement | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const drawStartRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!open) return;
    setCfg(initialConfig);
    setRemoveOn(initialRemoveOn);
    const initBoxes =
      initialRemoveBoxes.length > 0
        ? initialRemoveBoxes
        : [{ id: 'rm_1', x: 74, y: 4, w: 22, h: 10, mode: 'blur' as const, strength: 14 }];
    setBoxes(initBoxes);
    setSelectedBoxId(initBoxes[0].id);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [open, onClose]);

  if (!open) return null;

  const activeBox = boxes.find((b) => b.id === selectedBoxId) || boxes[0];
  const updateBox = (patch: Partial<RemoveWatermarkBox>) => {
    if (!activeBox) return;
    setBoxes((prev) => prev.map((b) => (b.id === activeBox.id ? { ...b, ...patch } : b)));
  };

  const handlePlaceWatermark = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!previewRef.current) return;
    const rect = previewRef.current.getBoundingClientRect();
    const x = Math.round(Math.max(4, Math.min(96, ((e.clientX - rect.left) / rect.width) * 100)));
    const y = Math.round(Math.max(4, Math.min(96, ((e.clientY - rect.top) / rect.height) * 100)));
    setCfg((p) => ({ ...p, x, y }));
  };

  const handleDrawDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (mainTab !== 'remove' || !previewRef.current) return;
    const rect = previewRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(98, ((e.clientX - rect.left) / rect.width) * 100));
    const y = Math.max(0, Math.min(98, ((e.clientY - rect.top) / rect.height) * 100));
    drawStartRef.current = { x, y };
    setRemoveOn(true);
    updateBox({ x: Math.round(x), y: Math.round(y), w: 6, h: 6 });
  };

  const handleDrawMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!drawStartRef.current || !previewRef.current) return;
    const rect = previewRef.current.getBoundingClientRect();
    const curX = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
    const curY = Math.max(0, Math.min(100, ((e.clientY - rect.top) / rect.height) * 100));
    const sx = drawStartRef.current.x;
    const sy = drawStartRef.current.y;
    const x = Math.min(sx, curX);
    const y = Math.min(sy, curY);
    const w = Math.max(4, Math.abs(curX - sx));
    const h = Math.max(4, Math.abs(curY - sy));
    updateBox({ x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) });
  };

  const handleDrawUp = () => {
    drawStartRef.current = null;
  };

  const animClass =
    cfg.motion === 'marquee'
      ? 'wm-anim-marquee'
      : cfg.motion === 'bounce'
        ? 'wm-anim-bounce'
        : cfg.motion === 'pulse'
          ? 'wm-anim-pulse'
          : '';

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="wm-modal-shell" onClick={(e) => e.stopPropagation()}>
        {/* Window Title Bar */}
        <div className="wm-titlebar">
          <div className="row" style={{ gap: 8 }}>
            <span className="brand-badge-sm" style={{ width: 20, height: 20, fontSize: 10 }}>N3</span>
            <strong style={{ fontSize: 12.5 }}>Watermark - N3ON Studio</strong>
          </div>
          <button className="btn icon-btn" onClick={onClose}><X size={15} /></button>
        </div>

        {/* Top 2 Main Tabs: Tạo watermark | Xóa watermark */}
        <div className="wm-main-tabs">
          <button className={`wm-main-tab ${mainTab === 'create' ? 'active' : ''}`} onClick={() => setMainTab('create')}>
            Tạo watermark
          </button>
          <button className={`wm-main-tab ${mainTab === 'remove' ? 'active' : ''}`} onClick={() => setMainTab('remove')}>
            Xóa watermark
          </button>
        </div>

        <div className="wm-body-wrap">
          {/* Hero Banner */}
          <div className="wm-hero-card">
            <div className={`hero-icon ${mainTab === 'create' ? 'teal' : 'purple'}`}>
              {mainTab === 'create' ? <ShieldCheck size={20} /> : <Eraser size={20} />}
            </div>
            <div>
              <h2 className="card-title" style={{ margin: 0, fontSize: 17 }}>
                {mainTab === 'create' ? 'Tạo watermark' : 'Xóa watermark'}
              </h2>
              <div className="muted" style={{ fontSize: 12 }}>
                {mainTab === 'create'
                  ? 'Thêm dấu nhận diện và xem trước trên khung hình video.'
                  : 'Khoanh vùng logo hoặc chữ gốc trên khung hình để làm mờ / khảm khi xuất video.'}
              </div>
            </div>
          </div>

          {/* 2-Column Workspace: Left Xem trước | Right Thiết lập */}
          <div className="wm-2col">
            {/* Left: Xem trước */}
            <div className="wm-panel">
              <strong style={{ fontSize: 13.5, marginBottom: 8, display: 'block' }}>Xem trước</strong>
              <div
                ref={previewRef}
                className="wm-preview-stage"
                style={{ cursor: mainTab === 'create' ? 'crosshair' : 'crosshair' }}
                onClick={mainTab === 'create' ? handlePlaceWatermark : undefined}
                onMouseDown={mainTab === 'remove' ? handleDrawDown : undefined}
                onMouseMove={mainTab === 'remove' ? handleDrawMove : undefined}
                onMouseUp={handleDrawUp}
                onMouseLeave={handleDrawUp}
              >
                {videoPath ? (
                  <video
                    ref={previewVideoRef}
                    src={api.mediaUrl(videoPath)}
                    muted
                    preload="auto"
                    onLoadedMetadata={(e) => {
                      e.currentTarget.currentTime = Math.max(0.6, currentTime);
                    }}
                    style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain', pointerEvents: 'none', display: 'block' }}
                  />
                ) : (
                  <div className="muted" style={{ fontSize: 12 }}>Chưa có video trong trình phát</div>
                )}

                {/* Safe-area dashed frame like Rinachi */}
                <div className="wm-safe-guide" />

                {/* Live Remove Watermark Boxes — respects removeOn checkbox immediately! */}
                {removeOn &&
                  boxes.map((b, idx) => (
                    <div
                      key={b.id}
                      className={`wm-remove-box ${b.id === activeBox?.id && mainTab === 'remove' ? 'selected' : ''}`}
                      style={{
                        left: `${b.x}%`,
                        top: `${b.y}%`,
                        width: `${b.w}%`,
                        height: `${b.h}%`,
                        backdropFilter: b.mode === 'blur' ? `blur(${Math.max(4, Math.round(b.strength * 0.8))}px)` : b.mode === 'mosaic' ? 'blur(6px) contrast(1.4)' : undefined,
                        background:
                          b.mode === 'solid'
                            ? 'rgba(0,0,0,0.92)'
                            : b.mode === 'mosaic'
                              ? 'repeating-linear-gradient(45deg, rgba(15,23,42,0.55) 0 4px, rgba(51,65,85,0.55) 4px 8px)'
                              : 'rgba(15,23,42,0.22)',
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedBoxId(b.id);
                      }}
                    >
                      {mainTab === 'remove' && <span className="wm-box-tag">Vùng {idx + 1}</span>}
                    </div>
                  ))}

                {/* Live Created Watermark Preview */}
                {cfg.enabled && cfg.text.trim() && (
                  <div
                    className={`wm-live-text ${animClass}`}
                    style={{
                      left: `${cfg.x}%`,
                      top: `${cfg.y}%`,
                      fontFamily: cfg.font,
                      fontWeight: cfg.bold ? 800 : 400,
                      fontStyle: cfg.italic ? 'italic' : 'normal',
                      fontSize: `${Math.max(12, Math.round(cfg.fontSize * 0.56))}px`,
                      opacity: cfg.opacity / 100,
                      color: cfg.color,
                      background: cfg.bgOn ? `${cfg.bgColor}${Math.round((cfg.bgOpacity / 100) * 255).toString(16).padStart(2, '0')}` : 'transparent',
                      padding: cfg.bgOn ? '4px 10px' : '2px 4px',
                      borderRadius: cfg.bgOn ? 6 : 0,
                      textShadow: cfg.outlineOn
                        ? `0 0 ${cfg.outlineWidth + 1}px ${cfg.outlineColor}, 1px 1px 0 ${cfg.outlineColor}, -1px -1px 0 ${cfg.outlineColor}`
                        : 'none',
                      animationDuration: `${Math.max(1.2, 6 / Math.max(0.3, cfg.speed)).toFixed(1)}s`,
                    }}
                  >
                    {cfg.text}
                  </div>
                )}
              </div>
              <div className="muted" style={{ fontSize: 11.5, marginTop: 8 }}>
                {mainTab === 'create'
                  ? 'Khung hình hiện tại. Nhấp vào vị trí muốn đặt watermark.'
                  : 'Kéo chuột khoanh trực tiếp lên logo/watermark gốc cần làm mờ hoặc xóa.'}
              </div>
            </div>

            {/* Right: Thiết lập */}
            <div className="wm-panel" style={{ gap: 10 }}>
              {mainTab === 'create' ? (
                <>
                  <strong style={{ fontSize: 13.5 }}>Thiết lập watermark</strong>
                  <div className="segmented" style={{ alignSelf: 'flex-start' }}>
                    <button className={subTab === 'text' ? 'active' : ''} onClick={() => setSubTab('text')}>Chữ</button>
                    <button className={subTab === 'color' ? 'active' : ''} onClick={() => setSubTab('color')}>Màu và nền</button>
                    <button className={subTab === 'motion' ? 'active' : ''} onClick={() => setSubTab('motion')}>Chuyển động</button>
                  </div>

                  {subTab === 'text' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <label className="row" style={{ gap: 7, fontSize: 12.5 }}>
                        <input type="checkbox" checked={cfg.enabled} onChange={(e) => setCfg((p) => ({ ...p, enabled: e.target.checked }))} />
                        Hiển thị watermark
                      </label>

                      <div className="wm-form-row">
                        <span>Nội dung</span>
                        <input
                          className="input"
                          placeholder="Tên thương hiệu hoặc kênh"
                          value={cfg.text}
                          onChange={(e) => setCfg((p) => ({ ...p, text: e.target.value, enabled: Boolean(e.target.value.trim()) }))}
                        />
                      </div>

                      <div className="wm-form-row">
                        <span>Mẫu chữ</span>
                        <select
                          className="select"
                          value={cfg.preset}
                          onChange={(e) => {
                            const found = WM_PRESETS.find((x) => x.id === e.target.value);
                            setCfg((p) => ({ ...p, preset: e.target.value, ...(found?.patch || {}) }));
                          }}
                        >
                          {WM_PRESETS.map((pr) => <option key={pr.id} value={pr.id}>{pr.label}</option>)}
                        </select>
                      </div>

                      <div className="wm-form-row">
                        <span>Phông chữ</span>
                        <select className="select" value={cfg.font} onChange={(e) => setCfg((p) => ({ ...p, font: e.target.value }))}>
                          <option value="Segoe UI">Segoe UI</option>
                          <option value="Arial">Arial</option>
                          <option value="Tahoma">Tahoma</option>
                          <option value="Impact">Impact</option>
                          <option value="Georgia">Georgia</option>
                          <option value="Consolas">Consolas</option>
                        </select>
                      </div>

                      <div className="wm-form-row">
                        <span>Kiểu chữ</span>
                        <div className="row" style={{ gap: 18 }}>
                          <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
                            <input type="checkbox" checked={cfg.bold} onChange={(e) => setCfg((p) => ({ ...p, bold: e.target.checked }))} /> Đậm
                          </label>
                          <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
                            <input type="checkbox" checked={cfg.italic} onChange={(e) => setCfg((p) => ({ ...p, italic: e.target.checked }))} /> Nghiêng
                          </label>
                        </div>
                      </div>

                      <div className="wm-form-row">
                        <span>Cỡ chữ</span>
                        <div className="row" style={{ gap: 6 }}>
                          <input
                            type="number"
                            className="input grow"
                            min={14}
                            max={120}
                            value={cfg.fontSize}
                            onChange={(e) => setCfg((p) => ({ ...p, fontSize: Number(e.target.value) || 34 }))}
                          />
                          <span className="muted" style={{ fontSize: 12 }}>px</span>
                        </div>
                      </div>

                      <div className="wm-form-row">
                        <span>Độ hiện rõ</span>
                        <div className="row" style={{ gap: 6 }}>
                          <input
                            type="number"
                            className="input grow"
                            min={5}
                            max={100}
                            value={cfg.opacity}
                            onChange={(e) => setCfg((p) => ({ ...p, opacity: Math.max(5, Math.min(100, Number(e.target.value) || 42)) }))}
                          />
                          <span className="muted" style={{ fontSize: 12 }}>%</span>
                        </div>
                      </div>
                    </div>
                  )}

                  {subTab === 'color' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <div className="wm-form-row">
                        <span>Màu chữ</span>
                        <div className="row" style={{ gap: 8 }}>
                          <input type="color" value={cfg.color} onChange={(e) => setCfg((p) => ({ ...p, color: e.target.value }))} style={{ width: 36, height: 30, padding: 0, border: 'none' }} />
                          <input className="input grow" value={cfg.color.toUpperCase()} onChange={(e) => setCfg((p) => ({ ...p, color: e.target.value }))} />
                        </div>
                      </div>

                      <label className="row" style={{ gap: 7, fontSize: 12.5 }}>
                        <input type="checkbox" checked={cfg.outlineOn} onChange={(e) => setCfg((p) => ({ ...p, outlineOn: e.target.checked }))} />
                        Viền chữ ({cfg.outlineWidth}px)
                      </label>
                      {cfg.outlineOn && (
                        <div className="wm-form-row">
                          <span>Màu / dày</span>
                          <div className="row" style={{ gap: 8 }}>
                            <input type="color" value={cfg.outlineColor} onChange={(e) => setCfg((p) => ({ ...p, outlineColor: e.target.value }))} style={{ width: 32, height: 28, padding: 0, border: 'none' }} />
                            <input type="range" min={1} max={6} value={cfg.outlineWidth} onChange={(e) => setCfg((p) => ({ ...p, outlineWidth: Number(e.target.value) }))} style={{ flex: 1 }} />
                          </div>
                        </div>
                      )}

                      <label className="row" style={{ gap: 7, fontSize: 12.5 }}>
                        <input type="checkbox" checked={cfg.bgOn} onChange={(e) => setCfg((p) => ({ ...p, bgOn: e.target.checked }))} />
                        Bật nền hộp sau chữ ({cfg.bgOpacity}%)
                      </label>
                      {cfg.bgOn && (
                        <div className="wm-form-row">
                          <span>Màu / mờ</span>
                          <div className="row" style={{ gap: 8 }}>
                            <input type="color" value={cfg.bgColor} onChange={(e) => setCfg((p) => ({ ...p, bgColor: e.target.value }))} style={{ width: 32, height: 28, padding: 0, border: 'none' }} />
                            <input type="range" min={15} max={100} value={cfg.bgOpacity} onChange={(e) => setCfg((p) => ({ ...p, bgOpacity: Number(e.target.value) }))} style={{ flex: 1 }} />
                          </div>
                        </div>
                      )}

                      <div className="field" style={{ marginTop: 4 }}>
                        <label>Vị trí nhanh ({cfg.x}%, {cfg.y}%)</label>
                        <div className="wm-anchor-grid">
                          {[
                            { l: '↖ Trên trái', x: 14, y: 12 },
                            { l: '↑ Giữa trên', x: 50, y: 12 },
                            { l: '↗ Trên phải', x: 84, y: 12 },
                            { l: '← Trái giữa', x: 14, y: 50 },
                            { l: '• Chính giữa', x: 50, y: 50 },
                            { l: '→ Phải giữa', x: 84, y: 50 },
                            { l: '↙ Dưới trái', x: 14, y: 86 },
                            { l: '↓ Giữa dưới', x: 50, y: 86 },
                            { l: '↘ Dưới phải', x: 84, y: 86 },
                          ].map((pos) => (
                            <button
                              key={pos.l}
                              className="btn"
                              style={{ padding: '4px 6px', fontSize: 10.5, justifyContent: 'center' }}
                              onClick={() => setCfg((p) => ({ ...p, x: pos.x, y: pos.y }))}
                            >
                              {pos.l}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}

                  {subTab === 'motion' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <div className="field">
                        <label>Hiệu ứng chuyển động watermark</label>
                        <select
                          className="select"
                          value={cfg.motion}
                          onChange={(e) => setCfg((p) => ({ ...p, motion: e.target.value as WatermarkConfig['motion'] }))}
                        >
                          <option value="static">Đứng yên (Tĩnh tại vị trí đã chọn)</option>
                          <option value="marquee">Chạy ngang liên tục (Marquee)</option>
                          <option value="bounce">Trôi nổi nảy 4 góc (Chống reup cực mạnh)</option>
                          <option value="pulse">Nhấp nháy độ mờ nhẹ (Pulse)</option>
                        </select>
                      </div>
                      <div className="field">
                        <label>Tốc độ chuyển động ({cfg.speed.toFixed(1)}x)</label>
                        <input type="range" min={0.4} max={3.0} step={0.1} value={cfg.speed} onChange={(e) => setCfg((p) => ({ ...p, speed: Number(e.target.value) }))} />
                      </div>
                      <div className="muted" style={{ fontSize: 11.5, lineHeight: 1.5 }}>
                        Khi bấm <b>Xuất video</b>, FFmpeg sẽ tự render chính xác công thức chuyển động (chạy ngang / trôi nổi / nhấp nháy) lên toàn bộ khung hình.
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <strong style={{ fontSize: 13.5 }}>Thiết lập xóa watermark</strong>
                    <button
                      className="btn"
                      style={{ padding: '3px 8px', fontSize: 11 }}
                      onClick={() => {
                        const nb: RemoveWatermarkBox = { id: `rm_${Date.now()}`, x: 4, y: 4, w: 20, h: 10, mode: 'blur', strength: 14 };
                        setBoxes((p) => [...p, nb]);
                        setSelectedBoxId(nb.id);
                        setRemoveOn(true);
                      }}
                    >
                      <Plus size={12} /> Thêm vùng
                    </button>
                  </div>

                  <label className="row" style={{ gap: 7, fontSize: 12.5 }}>
                    <input type="checkbox" checked={removeOn} onChange={(e) => setRemoveOn(e.target.checked)} />
                    Bật xóa watermark ({boxes.length} vùng)
                  </label>

                  {boxes.length > 1 && (
                    <div className="row" style={{ gap: 5, flexWrap: 'wrap' }}>
                      {boxes.map((b, i) => (
                        <button
                          key={b.id}
                          className={`btn ${b.id === activeBox?.id ? 'btn-active-tab' : ''}`}
                          style={{ padding: '3px 8px', fontSize: 11 }}
                          onClick={() => setSelectedBoxId(b.id)}
                        >
                          Vùng {i + 1}
                        </button>
                      ))}
                    </div>
                  )}

                  {activeBox && (
                    <>
                      <div className="wm-form-row">
                        <span>Chế độ xóa</span>
                        <select className="select" value={activeBox.mode} onChange={(e) => updateBox({ mode: e.target.value as RemoveWatermarkBox['mode'] })}>
                          <option value="blur">Làm mờ mịn (Boxblur)</option>
                          <option value="mosaic">Khảm điểm ảnh (Mosaic)</option>
                          <option value="solid">Che phủ nền đen</option>
                        </select>
                      </div>

                      {activeBox.mode === 'blur' && (
                        <div className="field">
                          <label>Cường độ làm mờ ({activeBox.strength})</label>
                          <input type="range" min={6} max={28} value={activeBox.strength} onChange={(e) => updateBox({ strength: Number(e.target.value) })} />
                        </div>
                      )}

                      <div className="row" style={{ gap: 6 }}>
                        <div className="field grow">
                          <label>X ({activeBox.x}%)</label>
                          <input type="range" min={0} max={94} value={activeBox.x} onChange={(e) => updateBox({ x: Number(e.target.value) })} />
                        </div>
                        <div className="field grow">
                          <label>Y ({activeBox.y}%)</label>
                          <input type="range" min={0} max={94} value={activeBox.y} onChange={(e) => updateBox({ y: Number(e.target.value) })} />
                        </div>
                      </div>

                      <div className="row" style={{ gap: 6 }}>
                        <div className="field grow">
                          <label>Rộng ({activeBox.w}%)</label>
                          <input type="range" min={4} max={80} value={activeBox.w} onChange={(e) => updateBox({ w: Number(e.target.value) })} />
                        </div>
                        <div className="field grow">
                          <label>Cao ({activeBox.h}%)</label>
                          <input type="range" min={4} max={50} value={activeBox.h} onChange={(e) => updateBox({ h: Number(e.target.value) })} />
                        </div>
                      </div>

                      <div className="row" style={{ gap: 5 }}>
                        <button className="btn" style={{ padding: '4px 7px', fontSize: 10.5 }} onClick={() => updateBox({ x: 3, y: 4, w: 22, h: 10 })}>Trên trái</button>
                        <button className="btn" style={{ padding: '4px 7px', fontSize: 10.5 }} onClick={() => updateBox({ x: 75, y: 4, w: 22, h: 10 })}>Trên phải</button>
                        <button className="btn" style={{ padding: '4px 7px', fontSize: 10.5 }} onClick={() => updateBox({ x: 3, y: 85, w: 24, h: 11 })}>Dưới trái</button>
                        <button className="btn" style={{ padding: '4px 7px', fontSize: 10.5 }} onClick={() => updateBox({ x: 73, y: 85, w: 24, h: 11 })}>Dưới phải</button>
                      </div>

                      {boxes.length > 1 && (
                        <button
                          className="btn danger"
                          style={{ justifyContent: 'center', marginTop: 4 }}
                          onClick={() => {
                            const next = boxes.filter((b) => b.id !== activeBox.id);
                            setBoxes(next);
                            setSelectedBoxId(next[0]?.id || '');
                          }}
                        >
                          <Trash2 size={12} /> Xóa vùng này
                        </button>
                      )}
                    </>
                  )}
                </>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="wm-footer">
          <span className="muted" style={{ fontSize: 12 }}>
            {mainTab === 'create'
              ? cfg.text.trim()
                ? `Watermark "${cfg.text.trim()}" đang sẵn sàng áp dụng.`
                : 'Nhập nội dung để bật watermark.'
              : removeOn
                ? `Đang bật xóa ${boxes.length} vùng watermark gốc.`
                : 'Kéo khoanh vùng hoặc tick "Bật xóa watermark" để áp dụng.'}
          </span>
          <div className="row" style={{ gap: 8 }}>
            <button
              className="btn danger"
              onClick={() => {
                onApply({
                  config: { ...cfg, enabled: false },
                  removeOn: false,
                  removeBoxes: boxes,
                });
                onClose();
              }}
            >
              Tắt watermark
            </button>
            <button className="btn" onClick={onClose}>Hủy</button>
            <button
              className="btn btn-lavender"
              onClick={() => {
                onApply({
                  config: { ...cfg, enabled: cfg.enabled && Boolean(cfg.text.trim()) },
                  removeOn,
                  removeBoxes: boxes,
                });
                onClose();
              }}
            >
              {mainTab === 'create' ? 'Áp dụng watermark' : 'Áp dụng xóa watermark'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
