import { useEffect, useRef, useState } from 'react';
import { Upload, Sparkles, Plus, Download, Trash2, FolderOpen, Layers, Eye } from 'lucide-react';
import { api, ComicBubble, LocalMangaSeries } from '../api';

interface PageEntry {
  name: string;
  src: string; // data URL or /api/media?path=...
  filePath?: string;
  cleanedSrc?: string | null;
  bubbles: ComicBubble[];
}

function wrapTextLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = w;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

export function ComicsView({ initialFolder = '' }: { initialFolder?: string }) {
  const [pages, setPages] = useState<PageEntry[]>([]);
  const [pageIdx, setPageIdx] = useState(0);
  const [library, setLibrary] = useState<LocalMangaSeries[]>([]);
  const [folderInput, setFolderInput] = useState(initialFolder);

  const [engine, setEngine] = useState<'auto' | 'local' | 'vision'>('auto');
  const [targetLang, setTargetLang] = useState('Vietnamese');
  const [useCleaned, setUseCleaned] = useState(true);
  const [drawBox, setDrawBox] = useState(false);
  const [fontSize, setFontSize] = useState(18);
  const [fontFamily, setFontFamily] = useState('Segoe UI');
  const [textColor, setTextColor] = useState('#0f172a');
  const [strokeWidth, setStrokeWidth] = useState(3);

  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const activePage = pages[pageIdx] || null;

  useEffect(() => {
    api.mangaLibrary().then((r) => setLibrary(r.series)).catch(() => {});
  }, []);

  useEffect(() => {
    if (initialFolder) {
      setFolderInput(initialFolder);
      loadLocalFolder(initialFolder);
    }
  }, [initialFolder]);

  const loadLocalFolder = async (dirPath: string) => {
    if (!dirPath.trim()) return;
    setErr(null);
    try {
      const res = await api.comicsFolder(dirPath.trim());
      if (res.images.length === 0) {
        setErr('Thư mục không có ảnh PNG/JPG/WEBP nào.');
        return;
      }
      setPages(
        res.images.map((im) => ({
          name: im.name,
          src: api.mediaUrl(im.path),
          filePath: im.path,
          cleanedSrc: null,
          bubbles: [],
        }))
      );
      setPageIdx(0);
      setMsg(`Đã nạp ${res.images.length} trang từ thư mục.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Không mở được thư mục.');
    }
  };

  const handleFilesUpload = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    Promise.all(
      files.map(
        (file) =>
          new Promise<PageEntry>((resolve) => {
            const reader = new FileReader();
            reader.onload = () =>
              resolve({
                name: file.name,
                src: String(reader.result),
                cleanedSrc: null,
                bubbles: [],
              });
            reader.readAsDataURL(file);
          })
      )
    ).then((loaded) => {
      setPages(loaded);
      setPageIdx(0);
      setMsg(`Đã nạp ${loaded.length} trang truyện.`);
      setErr(null);
    });
  };

  // Render active page + typeset bubbles onto Canvas
  useEffect(() => {
    if (!activePage || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      canvas.width = img.width;
      canvas.height = img.height;
      ctx.drawImage(img, 0, 0);

      activePage.bubbles.forEach((b) => {
        const cx = (b.x / 100) * img.width;
        const cy = (b.y / 100) * img.height;
        const maxW = Math.max(90, ((b.w || 22) / 100) * img.width);
        const text = b.translated || b.original;

        ctx.font = `700 ${fontSize}px "${fontFamily}", sans-serif`;
        const lines = wrapTextLines(ctx, text, maxW);
        const lineH = Math.round(fontSize * 1.25);
        const totalH = lines.length * lineH;

        const maxLineW = Math.max(...lines.map((l) => ctx.measureText(l).width), 60);
        const boxW = maxLineW + 18;
        const boxH = totalH + 14;

        if (drawBox || !activePage.cleanedSrc) {
          ctx.fillStyle = 'rgba(255,255,255,0.95)';
          ctx.beginPath();
          ctx.roundRect(cx - boxW / 2, cy - boxH / 2, boxW, boxH, 8);
          ctx.fill();
        }

        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const startY = cy - totalH / 2 + lineH / 2;
        lines.forEach((line, li) => {
          const ly = startY + li * lineH;
          if (strokeWidth > 0) {
            ctx.lineWidth = strokeWidth;
            ctx.strokeStyle = '#ffffff';
            ctx.lineJoin = 'round';
            ctx.strokeText(line, cx, ly);
          }
          ctx.fillStyle = textColor;
          ctx.fillText(line, cx, ly);
        });
      });
    };
    img.src = useCleaned && activePage.cleanedSrc ? activePage.cleanedSrc : activePage.src;
  }, [activePage, useCleaned, drawBox, fontSize, fontFamily, textColor, strokeWidth]);

  const updateCurrentPage = (updater: (p: PageEntry) => PageEntry) => {
    setPages((prev) => prev.map((p, idx) => (idx === pageIdx ? updater(p) : p)));
  };

  const runOcrOnIndex = async (idx: number) => {
    const p = pages[idx];
    if (!p) return;
    const payload = p.filePath
      ? { filePath: p.filePath, targetLang, engine }
      : { imageBase64: p.src, mimeType: 'image/png', targetLang, engine };
    const res = await api.comicsOcr(payload);
    setPages((prev) =>
      prev.map((pg, i) =>
        i === idx
          ? { ...pg, bubbles: res.bubbles, cleanedSrc: res.cleanedImageBase64 || pg.cleanedSrc }
          : pg
      )
    );
    return res;
  };

  const handleOcrCurrent = async () => {
    if (!activePage) return;
    setBusy(true);
    setErr(null);
    setMsg('Đang chạy OCR + Xóa chữ gốc (OpenCV Inpaint) + Dịch...');
    try {
      const res = await runOcrOnIndex(pageIdx);
      setMsg(`Hoàn tất (${res?.provider}): nhận diện ${res?.bubbles.length || 0} khung thoại.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Lỗi OCR.');
    } finally {
      setBusy(false);
    }
  };

  const handleBatchOcrAll = async () => {
    if (pages.length === 0) return;
    setBusy(true);
    setErr(null);
    try {
      for (let i = 0; i < pages.length; i++) {
        setPageIdx(i);
        setMsg(`Đang dịch hàng loạt trang ${i + 1} / ${pages.length}...`);
        await runOcrOnIndex(i);
      }
      setMsg(`Đã OCR + Inpaint + Dịch xong toàn bộ ${pages.length} trang!`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Lỗi dịch hàng loạt.');
    } finally {
      setBusy(false);
    }
  };

  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!canvasRef.current || !activePage) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const xPct = ((e.clientX - rect.left) / rect.width) * 100;
    const yPct = ((e.clientY - rect.top) / rect.height) * 100;

    // Check if clicking near an existing bubble to drag it
    const hit = activePage.bubbles.findIndex((b) => Math.abs(b.x - xPct) < 8 && Math.abs(b.y - yPct) < 6);
    if (hit >= 0) {
      setDragIdx(hit);
    } else {
      updateCurrentPage((p) => ({
        ...p,
        bubbles: [...p.bubbles, { original: '', translated: 'Lời thoại mới', x: Math.round(xPct), y: Math.round(yPct), w: 22, h: 10 }],
      }));
    }
  };

  const handleCanvasMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (dragIdx === null || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const xPct = Math.max(2, Math.min(98, ((e.clientX - rect.left) / rect.width) * 100));
    const yPct = Math.max(2, Math.min(98, ((e.clientY - rect.top) / rect.height) * 100));
    updateCurrentPage((p) => ({
      ...p,
      bubbles: p.bubbles.map((b, i) => (i === dragIdx ? { ...b, x: Math.round(xPct * 10) / 10, y: Math.round(yPct * 10) / 10 } : b)),
    }));
  };

  const handleExportCurrent = async () => {
    if (!canvasRef.current || !activePage) return;
    setErr(null);
    try {
      const dataUrl = canvasRef.current.toDataURL('image/png');
      const outName = activePage.name.replace(/\.[^.]+$/, '') + '_vi.png';
      const res = await api.comicsExport({ imageBase64: dataUrl, filename: outName });
      setMsg(`Đã xuất ảnh đã dịch: ${res.path}`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Lỗi xuất ảnh.');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="page-header">
        <div>
          <h1 className="page-title">Dịch truyện • Offline OCR + OpenCV Inpaint</h1>
          <p className="page-desc">Tự nhận diện khung thoại (RapidOCR / Vision), xóa sạch chữ gốc bằng OpenCV Inpaint, dịch hàng loạt cả chapter & kéo thả chỉnh chữ.</p>
        </div>
        <div className="row">
          <select className="select" value={engine} onChange={(e) => setEngine(e.target.value as 'auto' | 'local' | 'vision')}>
            <option value="auto">Tự động (RapidOCR Local → Vision)</option>
            <option value="local">Offline 100% (RapidOCR + Inpaint)</option>
            <option value="vision">Vision AI (Gemini / OpenAI / Claude)</option>
          </select>
          <select className="select" value={targetLang} onChange={(e) => setTargetLang(e.target.value)}>
            <option value="Vietnamese">Dịch → Tiếng Việt</option>
            <option value="English">Dịch → English</option>
          </select>
        </div>
      </div>

      {/* Controls & Chapter Picker */}
      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="row">
          <label className="btn">
            <Upload size={14} /> Chọn ảnh / Nhiều trang
            <input type="file" accept="image/*" multiple hidden onChange={(e) => handleFilesUpload(e.target.files)} />
          </label>
          {library.length > 0 && (
            <select
              className="select"
              value=""
              onChange={(e) => e.target.value && loadLocalFolder(e.target.value)}
            >
              <option value="">-- Mở chapter từ Kho Manga --</option>
              {library.flatMap((s) =>
                s.chapters.map((c) => (
                  <option key={c.dirPath} value={c.dirPath}>
                    {s.title} / {c.name} ({c.pageCount} trang)
                  </option>
                ))
              )}
            </select>
          )}
          <input
            className="input grow"
            placeholder="Hoặc dán đường dẫn thư mục chứa ảnh chapter..."
            value={folderInput}
            onChange={(e) => setFolderInput(e.target.value)}
          />
          <button className="btn" onClick={() => loadLocalFolder(folderInput)}>
            <FolderOpen size={14} /> Mở thư mục
          </button>
        </div>

        <div className="row">
          <button className="btn btn-purple" onClick={handleOcrCurrent} disabled={!activePage || busy}>
            <Sparkles size={14} /> {busy ? 'Đang xử lý...' : 'OCR + Xóa chữ + Dịch trang này'}
          </button>
          {pages.length > 1 && (
            <button className="btn btn-lavender" onClick={handleBatchOcrAll} disabled={busy}>
              <Layers size={14} /> Dịch cả chapter ({pages.length} trang)
            </button>
          )}
          <button
            className="btn"
            disabled={!activePage}
            onClick={() =>
              updateCurrentPage((p) => ({
                ...p,
                bubbles: [...p.bubbles, { original: '', translated: 'Lời thoại mới', x: 50, y: 20 + p.bubbles.length * 10, w: 24, h: 10 }],
              }))
            }
          >
            <Plus size={14} /> Thêm khung
          </button>
          <button className={`btn ${useCleaned ? 'btn-active-tab' : ''}`} disabled={!activePage?.cleanedSrc} onClick={() => setUseCleaned((v) => !v)}>
            <Eye size={14} /> {useCleaned ? 'Đang xem nền Inpaint' : 'Đang xem ảnh gốc'}
          </button>
          <label className="row" style={{ gap: 5, fontSize: 12 }}>
            <input type="checkbox" checked={drawBox} onChange={(e) => setDrawBox(e.target.checked)} />
            Nền trắng khung
          </label>
          <input className="input" type="number" style={{ width: 64 }} value={fontSize} onChange={(e) => setFontSize(Number(e.target.value) || 16)} title="Cỡ chữ" />
          <select className="select" value={fontFamily} onChange={(e) => setFontFamily(e.target.value)}>
            <option value="Segoe UI">Segoe UI</option>
            <option value="Arial">Arial</option>
            <option value="Comic Sans MS">Comic Sans</option>
            <option value="Tahoma">Tahoma</option>
          </select>
          <input type="color" value={textColor} onChange={(e) => setTextColor(e.target.value)} title="Màu chữ" />
          <button className="btn primary" onClick={handleExportCurrent} disabled={!activePage}>
            <Download size={14} /> Xuất PNG
          </button>
        </div>

        {pages.length > 1 && (
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            {pages.map((p, i) => (
              <button key={p.name + i} className={`ep-chip ${i === pageIdx ? 'active' : ''}`} onClick={() => setPageIdx(i)}>
                Trang {i + 1} {p.bubbles.length > 0 ? `(${p.bubbles.length})` : ''}
              </button>
            ))}
          </div>
        )}

        {msg && <div className="ok-text">{msg}</div>}
        {err && <div className="err-text">{err}</div>}
      </div>

      {activePage && (
        <div className="split-2" style={{ gridTemplateColumns: '1.3fr 1fr' }}>
          <div className="card">
            <h2 className="card-title">Canvas ({activePage.name}) — Click thêm khung hoặc kéo khung thoại</h2>
            <canvas
              ref={canvasRef}
              onMouseDown={handleCanvasMouseDown}
              onMouseMove={handleCanvasMouseMove}
              onMouseUp={() => setDragIdx(null)}
              onMouseLeave={() => setDragIdx(null)}
              style={{ maxWidth: '100%', borderRadius: 8, border: '1px solid var(--border)', cursor: dragIdx !== null ? 'grabbing' : 'crosshair' }}
            />
          </div>
          <div className="card" style={{ maxHeight: '72vh', overflowY: 'auto' }}>
            <h2 className="card-title">Danh sách khung thoại ({activePage.bubbles.length})</h2>
            <div className="list">
              {activePage.bubbles.map((b, i) => (
                <div key={i} className="list-item" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
                  {b.original && <div className="muted" style={{ fontSize: 11 }}>Gốc: {b.original}</div>}
                  <div className="row">
                    <input
                      className="input grow"
                      value={b.translated}
                      onChange={(e) =>
                        updateCurrentPage((p) => ({
                          ...p,
                          bubbles: p.bubbles.map((it, idx) => (idx === i ? { ...it, translated: e.target.value } : it)),
                        }))
                      }
                    />
                    <button
                      className="btn danger"
                      style={{ padding: '6px 10px' }}
                      onClick={() => updateCurrentPage((p) => ({ ...p, bubbles: p.bubbles.filter((_, idx) => idx !== i) }))}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                  <div className="row" style={{ fontSize: 11.5 }}>
                    <span className="muted">X%:</span>
                    <input
                      className="input"
                      type="number"
                      style={{ width: 64 }}
                      value={b.x}
                      onChange={(e) =>
                        updateCurrentPage((p) => ({
                          ...p,
                          bubbles: p.bubbles.map((it, idx) => (idx === i ? { ...it, x: Number(e.target.value) } : it)),
                        }))
                      }
                    />
                    <span className="muted">Y%:</span>
                    <input
                      className="input"
                      type="number"
                      style={{ width: 64 }}
                      value={b.y}
                      onChange={(e) =>
                        updateCurrentPage((p) => ({
                          ...p,
                          bubbles: p.bubbles.map((it, idx) => (idx === i ? { ...it, y: Number(e.target.value) } : it)),
                        }))
                      }
                    />
                    <span className="muted">Rộng%:</span>
                    <input
                      className="input"
                      type="number"
                      style={{ width: 64 }}
                      value={b.w || 22}
                      onChange={(e) =>
                        updateCurrentPage((p) => ({
                          ...p,
                          bubbles: p.bubbles.map((it, idx) => (idx === i ? { ...it, w: Number(e.target.value) } : it)),
                        }))
                      }
                    />
                  </div>
                </div>
              ))}
              {activePage.bubbles.length === 0 && (
                <div className="muted">Bấm "OCR + Xóa chữ + Dịch trang này" để tự động xử lý.</div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
