import { useEffect, useRef, useState } from 'react';
import { FolderOpen, Play, Plus, Scissors, Trash2, Undo2, Redo2, Languages, Flame } from 'lucide-react';
import { api, DownloadedFile } from '../api';

interface SubCue {
  id: number;
  start: string;
  end: string;
  text: string;
}

function tcToSec(tc: string): number {
  const m = tc.match(/(\d+):(\d+):(\d+)(?:[.,](\d+))?/);
  if (!m) return 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4] || 0) / 1000;
}

function snapSec(sec: number, enabled: boolean): number {
  const clamped = Math.max(0, sec);
  return enabled ? Math.round(clamped * 10) / 10 : clamped;
}

function secToTc(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = ms % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(r).padStart(3, '0')}`;
}

function cuesToSrt(cues: SubCue[]): string {
  return cues
    .map((c, idx) => `${idx + 1}\n${c.start.replace('.', ',')} --> ${c.end.replace('.', ',')}\n${c.text}\n`)
    .join('\n');
}

function parseSrt(raw: string): SubCue[] {
  const blocks = raw.trim().split(/\r?\n\r?\n+/);
  const list: SubCue[] = [];
  blocks.forEach((b, i) => {
    const lines = b.split(/\r?\n/);
    const timeLine = lines.find((l) => l.includes('-->'));
    if (!timeLine) return;
    const [s, e] = timeLine.split('-->').map((x) => x.trim().replace(',', '.'));
    const textLines = lines.slice(lines.indexOf(timeLine) + 1).join('\n');
    list.push({ id: Date.now() + i, start: s, end: e, text: textLines });
  });
  return list;
}

export function SubtitlesView() {
  const [files, setFiles] = useState<DownloadedFile[]>([]);
  const [mediaPath, setMediaPath] = useState('');
  const [showPicker, setShowPicker] = useState(false);
  const [rightTab, setRightTab] = useState<'cues' | 'style'>('cues');
  const [cues, setCues] = useState<SubCue[]>([
    { id: 1, start: '00:00:00.500', end: '00:00:03.500', text: 'Chào mừng đến với N3ON Studio' },
    { id: 2, start: '00:00:04.000', end: '00:00:07.500', text: 'Biên tập phụ đề trực quan có timeline' },
  ]);
  const [past, setPast] = useState<SubCue[][]>([]);
  const [future, setFuture] = useState<SubCue[][]>([]);

  const [selectedId, setSelectedId] = useState<number>(1);
  const [editStart, setEditStart] = useState('00:00:00.500');
  const [editEnd, setEditEnd] = useState('00:00:03.500');
  const [editText, setEditText] = useState('Chào mừng đến với N3ON Studio');

  const [fontSize, setFontSize] = useState(24);
  const [fontColor, setFontColor] = useState('#ffffff');
  const [outlineColor, setOutlineColor] = useState('#000000');
  const [marginV, setMarginV] = useState(42);

  const [snapMs, setSnapMs] = useState(true);
  const [zoom, setZoom] = useState(50);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(20);
  const [lang, setLang] = useState('auto');
  const [targetLang, setTargetLang] = useState('Vietnamese');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    api.listFiles().then((r) => setFiles(r.files)).catch(() => {});
  }, []);

  const commitCues = (next: SubCue[]) => {
    setPast((p) => [...p.slice(-24), cues]);
    setFuture([]);
    setCues(next);
  };

  const undo = () => {
    if (past.length === 0) return;
    const prev = past[past.length - 1];
    setPast((p) => p.slice(0, -1));
    setFuture((f) => [cues, ...f]);
    setCues(prev);
    if (prev[0]) selectCue(prev[0]);
  };

  const redo = () => {
    if (future.length === 0) return;
    const nxt = future[0];
    setFuture((f) => f.slice(1));
    setPast((p) => [...p, cues]);
    setCues(nxt);
    if (nxt[0]) selectCue(nxt[0]);
  };

  const selectCue = (c: SubCue) => {
    setSelectedId(c.id);
    setEditStart(c.start);
    setEditEnd(c.end);
    setEditText(c.text);
    if (videoRef.current) videoRef.current.currentTime = tcToSec(c.start);
  };

  const applyEdit = () => {
    const s = secToTc(snapSec(tcToSec(editStart), snapMs));
    const e = secToTc(snapSec(Math.max(tcToSec(editStart) + 0.2, tcToSec(editEnd)), snapMs));
    commitCues(cues.map((c) => (c.id === selectedId ? { ...c, start: s, end: e, text: editText } : c)));
    setEditStart(s);
    setEditEnd(e);
    setMsg('Đã áp dụng mốc thời gian.');
  };

  const splitSelectedCue = () => {
    const target = cues.find((c) => c.id === selectedId);
    if (!target) return;
    const sSec = tcToSec(target.start);
    const eSec = tcToSec(target.end);
    if (eSec - sSec < 0.4) {
      setMsg('Đoạn phụ đề quá ngắn để tách.');
      return;
    }
    const mid = currentTime > sSec + 0.2 && currentTime < eSec - 0.2 ? currentTime : (sSec + eSec) / 2;
    const splitPt = snapSec(mid, snapMs);
    const words = target.text.trim().split(/\s+/);
    const half = Math.max(1, Math.floor(words.length / 2));
    const leftText = words.slice(0, half).join(' ');
    const rightText = words.slice(half).join(' ') || leftText;
    const first: SubCue = { ...target, end: secToTc(splitPt), text: leftText };
    const second: SubCue = { id: Date.now(), start: secToTc(splitPt), end: target.end, text: rightText };
    const idx = cues.findIndex((c) => c.id === selectedId);
    const next = [...cues.slice(0, idx), first, second, ...cues.slice(idx + 1)];
    commitCues(next);
    selectCue(second);
    setMsg(`Đã tách đoạn tại ${secToTc(splitPt)}.`);
  };

  const addCue = () => {
    const lastEnd = cues.length ? tcToSec(cues[cues.length - 1].end) : 0;
    const next: SubCue = {
      id: Date.now(),
      start: secToTc(snapSec(lastEnd + 0.3, snapMs)),
      end: secToTc(snapSec(lastEnd + 3.0, snapMs)),
      text: 'Đoạn phụ đề mới',
    };
    commitCues([...cues, next]);
    selectCue(next);
  };

  const deleteCue = () => {
    commitCues(cues.filter((c) => c.id !== selectedId));
  };

  const handleImportSrt = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const parsed = parseSrt(String(reader.result || ''));
      if (parsed.length) {
        commitCues(parsed);
        selectCue(parsed[0]);
        setMsg(`Đã nhập ${parsed.length} đoạn phụ đề.`);
      }
    };
    reader.readAsText(file);
  };

  const handleAutoSub = async () => {
    if (!mediaPath) {
      setMsg('Hãy bấm "Mở media" để chọn video/audio trước.');
      return;
    }
    setBusy(true);
    setMsg('Đang tự tạo phụ đề (Whisper local / API)...');
    try {
      const res = await api.transcribeMedia(mediaPath, { language: lang, model: 'small' });
      const parsed = parseSrt(res.srt);
      if (parsed.length) {
        commitCues(parsed);
        selectCue(parsed[0]);
        setMsg(`Đã tự tạo ${parsed.length} đoạn phụ đề (${res.provider}).`);
      }
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Lỗi tự tạo phụ đề.');
    } finally {
      setBusy(false);
    }
  };

  const handleTranslateAll = async () => {
    if (cues.length === 0) return;
    setBusy(true);
    setMsg(`Đang dịch toàn bộ ${cues.length} đoạn sang ${targetLang}...`);
    try {
      const res = await api.translateSrt({ content: cuesToSrt(cues), targetLang });
      const parsed = parseSrt(res.translated);
      if (parsed.length) {
        commitCues(parsed);
        selectCue(parsed[0]);
        setMsg(`Đã dịch xong (${res.provider}).`);
      }
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Lỗi dịch phụ đề.');
    } finally {
      setBusy(false);
    }
  };

  const exportSrt = async (withVoice: boolean) => {
    const srt = cuesToSrt(cues);
    const saved = await api.saveSrt({ filename: `sub_${Date.now().toString().slice(-5)}.srt`, content: srt });
    if (withVoice) {
      const fullText = cues.map((c) => c.text).join('. ');
      const tts = await api.generateTts({ text: fullText, provider: 'edge', voice: 'vi-VN-HoaiMyNeural' });
      setMsg(`Đã xuất ${saved.name} và giọng đọc ${tts.path}`);
    } else {
      setMsg(`Đã xuất tệp phụ đề: ${saved.path}`);
    }
  };

  const handleBurnAssIntoVideo = async () => {
    if (!mediaPath) {
      setMsg('Cần chọn video nguồn ("Mở media") trước khi đốt phụ đề.');
      return;
    }
    setBusy(true);
    setMsg('Đang tạo .ASS kèm kiểu chữ và đốt vào video bằng FFmpeg...');
    try {
      const ass = await api.saveAss({
        filename: `styled_${Date.now().toString().slice(-5)}.ass`,
        cues,
        fontSize,
        fontColor,
        outlineColor,
        marginV,
      });
      const job = await api.editorRun({ action: 'burn_sub', inputPath: mediaPath, subtitlePath: ass.path });
      setMsg(`Đã đẩy FFmpeg đốt phụ đề kiểu chữ -> ${job.outputName}`);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Lỗi đốt phụ đề.');
    } finally {
      setBusy(false);
    }
  };

  const activeOverlayCue =
    cues.find((c) => currentTime >= tcToSec(c.start) && currentTime <= tcToSec(c.end)) ||
    cues.find((c) => c.id === selectedId);

  const pxPerSec = Math.max(30, zoom * 1.4);

  return (
    <div className="module-fill">
      <div className="module-breadcrumb">Phụ đề</div>

      {/* Top Toolbar */}
      <div className="card" style={{ padding: '10px 14px' }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <strong style={{ fontSize: 17 }}>Biên tập phụ đề</strong>
          <div className="row" style={{ gap: 7 }}>
            <button className="btn" onClick={() => { commitCues([]); setMsg('Đã tạo phiên mới.'); }}>Tạo mới</button>
            <label className="btn">
              Nhập SRT
              <input type="file" accept=".srt" hidden onChange={(e) => handleImportSrt(e.target.files?.[0])} />
            </label>
            <button
              className="btn"
              onClick={() => {
                const txt = window.prompt('Dán kịch bản (mỗi dòng 1 câu):');
                if (!txt) return;
                const built = txt.split(/\r?\n/).filter(Boolean).map((line, i) => ({
                  id: Date.now() + i,
                  start: secToTc(i * 3),
                  end: secToTc(i * 3 + 2.8),
                  text: line.trim(),
                }));
                commitCues(built);
                if (built[0]) selectCue(built[0]);
              }}
            >
              Dán kịch bản
            </button>
            <select className="select" value={lang} onChange={(e) => setLang(e.target.value)}>
              <option value="auto">Gốc: Tự nhận</option>
              <option value="zh">Tiếng Trung</option>
              <option value="vi">Tiếng Việt</option>
              <option value="en">Tiếng Anh</option>
              <option value="ja">Tiếng Nhật</option>
            </select>
            <button className="btn" disabled={busy} onClick={handleAutoSub}>Tự tạo phụ đề</button>
            <select className="select" value={targetLang} onChange={(e) => setTargetLang(e.target.value)}>
              <option value="Vietnamese">Dịch → Việt</option>
              <option value="English">Dịch → Anh</option>
              <option value="Chinese">Dịch → Trung</option>
            </select>
            <button className="btn btn-purple" disabled={busy || cues.length === 0} onClick={handleTranslateAll}>
              <Languages size={14} /> Dịch SRT
            </button>
          </div>
        </div>
      </div>

      {/* Middle Split */}
      <div className="split-2" style={{ gridTemplateColumns: '1.25fr 1fr', flex: 1, minHeight: 0 }}>
        {/* Left: Video Preview */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div className="row" style={{ gap: 8 }}>
              <FolderOpen size={15} className="muted" />
              <div>
                <div style={{ fontWeight: 600, fontSize: 13 }}>
                  {mediaPath ? mediaPath.split(/[\\/]/).pop() : 'Chưa mở media'}
                </div>
                <div className="muted" style={{ fontSize: 11 }}>Chọn video hoặc âm thanh tham chiếu</div>
              </div>
            </div>
            <button className="btn" onClick={() => setShowPicker((v) => !v)}>Mở media</button>
          </div>

          {showPicker && (
            <select
              className="select"
              value={mediaPath}
              onChange={(e) => {
                setMediaPath(e.target.value);
                setShowPicker(false);
              }}
            >
              <option value="">-- Chọn file từ Kho tải về --</option>
              {files.map((f) => (
                <option key={f.path} value={f.path}>{f.name}</option>
              ))}
            </select>
          )}

          <div className="sub-preview-stage">
            {mediaPath ? (
              <video
                ref={videoRef}
                key={mediaPath}
                src={api.mediaUrl(mediaPath)}
                onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
                onLoadedMetadata={(e) => setDuration(Math.max(20, Math.ceil(e.currentTarget.duration)))}
                style={{ width: '100%', height: '100%', objectFit: 'contain' }}
              />
            ) : (
              <div className="muted">Xem trước phụ đề</div>
            )}
            {activeOverlayCue && (
              <div
                className="sub-preview-caption"
                style={{
                  fontSize,
                  color: fontColor,
                  bottom: Math.max(8, Math.round(marginV * 0.4)),
                  textShadow: `0 0 4px ${outlineColor}, 1px 1px 2px ${outlineColor}`,
                }}
              >
                {activeOverlayCue.text}
              </div>
            )}
          </div>

          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div className="row">
              <button
                className="btn"
                onClick={() => {
                  if (!videoRef.current) return;
                  if (videoRef.current.paused) videoRef.current.play();
                  else videoRef.current.pause();
                }}
              >
                <Play size={13} /> Phát
              </button>
              <span className="muted" style={{ fontFamily: 'Consolas, monospace', fontSize: 12 }}>
                {secToTc(currentTime)} / {secToTc(duration)}
              </span>
            </div>
            {msg && <span className="ok-text" style={{ margin: 0 }}>{msg}</span>}
          </div>
        </div>

        {/* Right: Cues & Style */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="row" style={{ gap: 6 }}>
            <button className={`btn ${rightTab === 'cues' ? 'btn-active-tab' : ''}`} onClick={() => setRightTab('cues')}>
              Đoạn phụ đề ({cues.length})
            </button>
            <button className={`btn ${rightTab === 'style' ? 'btn-active-tab' : ''}`} onClick={() => setRightTab('style')}>
              Kiểu chữ (ASS)
            </button>
          </div>

          {rightTab === 'cues' ? (
            <>
              <div className="cue-table-wrap">
                <table className="cue-table">
                  <thead>
                    <tr>
                      <th>Bắt đầu</th>
                      <th>Kết thúc</th>
                      <th>Nội dung</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cues.map((c) => (
                      <tr key={c.id} className={c.id === selectedId ? 'selected' : ''} onClick={() => selectCue(c)}>
                        <td>{c.start}</td>
                        <td>{c.end}</td>
                        <td>{c.text}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="row">
                <span className="muted">Vào</span>
                <input className="input" style={{ width: 118 }} value={editStart} onChange={(e) => setEditStart(e.target.value)} />
                <span className="muted">Ra</span>
                <input className="input" style={{ width: 118 }} value={editEnd} onChange={(e) => setEditEnd(e.target.value)} />
                <button className="btn" onClick={applyEdit}>Áp dụng</button>
              </div>
              <textarea
                className="input"
                rows={2}
                placeholder="Nội dung đoạn đang chọn"
                value={editText}
                onChange={(e) => {
                  setEditText(e.target.value);
                  setCues((prev) => prev.map((c) => (c.id === selectedId ? { ...c, text: e.target.value } : c)));
                }}
              />
            </>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, flex: 1 }}>
              <div className="field">
                <label>Cỡ chữ ({fontSize}px)</label>
                <input type="range" min={14} max={44} value={fontSize} onChange={(e) => setFontSize(Number(e.target.value))} />
              </div>
              <div className="row">
                <div className="field grow">
                  <label>Màu chữ</label>
                  <input type="color" value={fontColor} onChange={(e) => setFontColor(e.target.value)} />
                </div>
                <div className="field grow">
                  <label>Màu viền</label>
                  <input type="color" value={outlineColor} onChange={(e) => setOutlineColor(e.target.value)} />
                </div>
              </div>
              <div className="field">
                <label>Khoảng cách lề dưới ({marginV}px)</label>
                <input type="range" min={16} max={180} value={marginV} onChange={(e) => setMarginV(Number(e.target.value))} />
              </div>
              <button className="btn btn-purple" disabled={busy || !mediaPath} onClick={handleBurnAssIntoVideo}>
                <Flame size={14} /> Đốt phụ đề kiểu chữ vào Video (FFmpeg)
              </button>
            </div>
          )}

          <div className="row" style={{ marginTop: 'auto' }}>
            <button className="btn" style={{ flex: 1, justifyContent: 'center' }} onClick={() => exportSrt(false)}>
              Xuất SRT
            </button>
            <button className="btn btn-lavender" style={{ flex: 1, justifyContent: 'center' }} onClick={() => exportSrt(true)}>
              Xuất kèm giọng đọc
            </button>
          </div>
        </div>
      </div>

      {/* Bottom Timeline */}
      <div className="card" style={{ padding: 12 }}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
          <div className="row" style={{ gap: 6 }}>
            <strong style={{ marginRight: 6 }}>Timeline</strong>
            <button className="btn btn-lavender" onClick={addCue}><Plus size={14} /> Thêm đoạn</button>
            <button className="btn" onClick={splitSelectedCue}><Scissors size={14} /> Tách</button>
            <button className="btn" onClick={deleteCue}><Trash2 size={14} /> Xóa đoạn</button>
            <button
              className="btn"
              onClick={() =>
                commitCues(
                  cues.map((c) => ({
                    ...c,
                    start: secToTc(snapSec(tcToSec(c.start) + 0.5, snapMs)),
                    end: secToTc(snapSec(tcToSec(c.end) + 0.5, snapMs)),
                  }))
                )
              }
            >
              Dời +0.5s
            </button>
            <button className="btn icon-btn" title="Hoàn tác" disabled={past.length === 0} onClick={undo}><Undo2 size={14} /></button>
            <button className="btn icon-btn" title="Làm lại" disabled={future.length === 0} onClick={redo}><Redo2 size={14} /></button>
          </div>
          <div className="row" style={{ gap: 10 }}>
            <label className="row" style={{ gap: 5, fontSize: 12 }}>
              <input type="checkbox" checked={snapMs} onChange={(e) => setSnapMs(e.target.checked)} />
              Bám 100 ms
            </label>
            <span className="muted" style={{ fontSize: 12 }}>Thu phóng</span>
            <input type="range" min={25} max={100} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} style={{ width: 90 }} />
          </div>
        </div>

        <div className="timeline-scroll">
          <div className="timeline-ruler" style={{ width: duration * pxPerSec }}>
            {Array.from({ length: Math.min(120, Math.ceil(duration)) + 1 }).map((_, sec) => (
              <div key={sec} className="timeline-tick" style={{ left: sec * pxPerSec }}>
                <span>00:00:{String(sec).padStart(2, '0')}</span>
              </div>
            ))}
          </div>
          <div className="timeline-track" style={{ width: duration * pxPerSec }}>
            {cues.map((c) => {
              const left = tcToSec(c.start) * pxPerSec;
              const width = Math.max(40, (tcToSec(c.end) - tcToSec(c.start)) * pxPerSec);
              return (
                <div
                  key={c.id}
                  className={`timeline-block ${c.id === selectedId ? 'selected' : ''}`}
                  style={{ left, width }}
                  onClick={() => selectCue(c)}
                >
                  {c.text}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
