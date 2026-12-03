import { useEffect, useState } from 'react';
import {
  Search,
  Download,
  BookOpen,
  X,
  Heart,
  FolderOpen,
  Eye,
  Sparkles,
  ChevronLeft,
  ChevronRight,
  ListChecks,
  BellRing,
  RefreshCw,
  FileArchive,
  FileText,
  RotateCcw,
  Trash2,
  CheckCheck,
} from 'lucide-react';
import { api, LocalMangaSeries, MangaJob } from '../api';
import { mediaApi, FollowedManga, MangaExportResult } from '../api/media';

function fmtTime(iso?: string | null) {
  return iso ? new Date(iso).toLocaleString('vi-VN') : 'chưa kiểm tra';
}

interface MangaItem {
  id: string;
  source?: string;
  title: string;
  status: string;
  thumbnail: string | null;
}

interface ChapterItem {
  id: string;
  chapter: string;
  title: string;
  lang: string;
  pages: number;
}

export function MangaDownloaderView({ onSendFolderToComics }: { onSendFolderToComics?: (dirPath: string) => void }) {
  const [subTab, setSubTab] = useState<'explore' | 'library' | 'followed' | 'queue'>('explore');
  const [source, setSource] = useState<'mangadex' | 'comick'>('mangadex');
  const [lang, setLang] = useState('all');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);

  const [items, setItems] = useState<MangaItem[]>([]);
  const [library, setLibrary] = useState<LocalMangaSeries[]>([]);
  const [followed, setFollowed] = useState<FollowedManga[]>([]);
  const [lastUpdateCheckAt, setLastUpdateCheckAt] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkMsg, setCheckMsg] = useState<string | null>(null);
  // Local library export (CBZ / PDF)
  const [exportSel, setExportSel] = useState<string[]>([]);
  const [exportMerge, setExportMerge] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportRes, setExportRes] = useState<MangaExportResult | null>(null);
  const [exportErr, setExportErr] = useState<string | null>(null);
  const [jobs, setJobs] = useState<MangaJob[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const [activeManga, setActiveManga] = useState<MangaItem | null>(null);
  const [chapters, setChapters] = useState<ChapterItem[]>([]);
  const [selectedChIds, setSelectedChIds] = useState<string[]>([]);
  const [chapLoading, setChapLoading] = useState(false);
  const [dlMsg, setDlMsg] = useState<string | null>(null);

  // Built-in Reader Modal
  const [readerTitle, setReaderTitle] = useState('');
  const [readerPages, setReaderPages] = useState<string[]>([]);

  const loadAux = async () => {
    try {
      const [lib, st, j] = await Promise.all([api.mangaLibrary(), api.mangaState(), api.mangaJobs()]);
      setLibrary(lib.series);
      setFollowed((st.followed || []) as unknown as FollowedManga[]);
      setLastUpdateCheckAt(((st as Record<string, unknown>).lastUpdateCheckAt as string) || null);
      setJobs(j.jobs);
    } catch {
      // ignore
    }
  };

  const search = async (q = query, p = 1) => {
    setLoading(true);
    setErr(null);
    try {
      const data = await api.searchManga({ query: q, page: p, source, lang });
      setItems(data.items || []);
      const notice = (data as { notice?: string }).notice;
      if (notice) setErr(notice);
      setPage(p);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Không tải được danh sách manga.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    search('', 1);
    loadAux();
  }, [source, lang]);

  useEffect(() => {
    if (!jobs.some((j) => (j.status as string) === 'running' || (j.status as string) === 'queued')) return;
    const t = setInterval(loadAux, 1500);
    return () => clearInterval(t);
  }, [jobs]);

  const newChapterTotal = followed.reduce((a, m) => a + (m.newChapters?.length || 0), 0);

  const checkUpdates = async (id?: string) => {
    setChecking(true);
    setCheckMsg(null);
    try {
      const r = await mediaApi.checkMangaUpdates(id);
      setFollowed(r.state.followed || []);
      setLastUpdateCheckAt(r.state.lastUpdateCheckAt || null);
      const errors = r.results.filter((x) => x.error).length;
      const unsupported = r.results.filter((x) => x.unsupported).length;
      setCheckMsg(
        `Đã kiểm tra ${r.checked} bộ: ${r.added} chương mới${r.queued ? `, tự động xếp hàng tải ${r.queued} chương` : ''}` +
          `${unsupported ? ` • ${unsupported} bộ ComicK không hỗ trợ kiểm tra` : ''}${errors ? ` • ${errors} bộ lỗi mạng` : ''}.`
      );
      if (r.queued) loadAux();
    } catch (e) {
      setCheckMsg(e instanceof Error ? e.message : 'Không kiểm tra được chương mới.');
    } finally {
      setChecking(false);
    }
  };

  const toggleAutoDownload = async (m: FollowedManga, value: boolean) => {
    try {
      const r = await mediaApi.setFollowedOptions(m.id, { autoDownload: value });
      setFollowed((prev) => prev.map((f) => (f.id === m.id ? r.item : f)));
      if (r.queued) {
        setCheckMsg(`Đã xếp hàng tải ${r.queued} chương mới của "${m.title}".`);
        loadAux();
      }
    } catch (e) {
      setCheckMsg(e instanceof Error ? e.message : 'Không lưu được tuỳ chọn.');
    }
  };

  const markSeen = async (m: FollowedManga, chapterIds?: string[]) => {
    try {
      const item = await mediaApi.markFollowedSeen(m.id, chapterIds);
      setFollowed((prev) => prev.map((f) => (f.id === m.id ? item : f)));
    } catch {
      // ignore
    }
  };

  const downloadNewChapter = async (m: FollowedManga, ch: { id: string; chapter: string }) => {
    try {
      await api.downloadMangaChapter({ chapterId: ch.id, mangaTitle: m.title, chapterNum: ch.chapter });
      await markSeen(m, [ch.id]);
      setCheckMsg(`Đã đẩy "${m.title}" Ch. ${ch.chapter} vào hàng đợi tải.`);
      loadAux();
    } catch (e) {
      setCheckMsg(e instanceof Error ? e.message : 'Lỗi tải chương.');
    }
  };

  const runExport = async (chapterDirs: string[], format: 'cbz' | 'pdf', merge: boolean, title?: string) => {
    if (chapterDirs.length === 0) return;
    setExporting(true);
    setExportErr(null);
    setExportRes(null);
    try {
      setExportRes(await mediaApi.exportManga({ chapterDirs, format, merge, title }));
    } catch (e) {
      setExportErr(e instanceof Error ? e.message : 'Không xuất được tệp.');
    } finally {
      setExporting(false);
    }
  };

  const controlChapterJob = async (id: string, action: 'cancel' | 'retry' | 'remove') => {
    try {
      await api.controlTask('manga', id, action);
    } catch {
      // ignore
    }
    loadAux();
  };

  const openChapters = async (m: MangaItem) => {
    setActiveManga(m);
    setChapLoading(true);
    setChapters([]);
    setSelectedChIds([]);
    setDlMsg(null);
    try {
      const data = await api.mangaChapters(m.id, lang);
      setChapters(data.chapters || []);
    } catch {
      setChapters([]);
    } finally {
      setChapLoading(false);
    }
  };

  const downloadChapter = async (ch: ChapterItem) => {
    if (!activeManga) return;
    try {
      await api.downloadMangaChapter({ chapterId: ch.id, mangaTitle: activeManga.title, chapterNum: ch.chapter });
      setDlMsg(`Đã đẩy Chương ${ch.chapter} vào hàng đợi tải (không giới hạn số trang).`);
      loadAux();
    } catch (e) {
      setDlMsg(e instanceof Error ? e.message : 'Lỗi tải chương.');
    }
  };

  const downloadSelectedChapters = async () => {
    if (!activeManga || selectedChIds.length === 0) return;
    const chosen = chapters.filter((c) => selectedChIds.includes(c.id));
    for (const ch of chosen) {
      await api.downloadMangaChapter({ chapterId: ch.id, mangaTitle: activeManga.title, chapterNum: ch.chapter });
    }
    setDlMsg(`Đã đẩy ${chosen.length} chương vào hàng đợi tải.`);
    setSelectedChIds([]);
    loadAux();
  };

  const openOnlineReader = async (ch: ChapterItem) => {
    if (!activeManga) return;
    setDlMsg('Đang tải ảnh trang truyện để đọc...');
    try {
      const { pages } = await api.mangaChapterPages(ch.id);
      setReaderTitle(`${activeManga.title} — Ch. ${ch.chapter}`);
      setReaderPages(pages.map((p) => p.proxyUrl));
      api.recordMangaHistory({ mangaId: activeManga.id, title: activeManga.title, chapter: ch.chapter }).catch(() => {});
    } catch (e) {
      setDlMsg(e instanceof Error ? e.message : 'Không mở được trình đọc.');
    }
  };

  const handleToggleFollow = async (m: MangaItem) => {
    await api.toggleFollowManga(m as unknown as Record<string, unknown>);
    loadAux();
  };

  const isFollowed = (id: string) => followed.some((f) => f.id === id);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="page-header">
        <div>
          <h1 className="page-title">Tải manga & Kho truyện</h1>
          <p className="page-desc">Tải không giới hạn trang, quản lý Kho manga local, đọc trực tiếp & gửi sang tab Dịch truyện chỉ với 1 click.</p>
        </div>
        <div className="row">
          <div className="segmented">
            <button className={subTab === 'explore' ? 'active' : ''} onClick={() => setSubTab('explore')}>Khám phá</button>
            <button className={subTab === 'library' ? 'active' : ''} onClick={() => { setSubTab('library'); loadAux(); }}>
              <FolderOpen size={13} /> Kho ({library.length})
            </button>
            <button className={subTab === 'followed' ? 'active' : ''} onClick={() => { setSubTab('followed'); loadAux(); }}>
              <Heart size={13} /> Theo dõi ({followed.length})
              {newChapterTotal > 0 && (
                <span className="pill" style={{ marginLeft: 6, background: 'rgba(236, 72, 153, 0.2)', color: '#f9a8d4' }}>{newChapterTotal} mới</span>
              )}
            </button>
            <button className={subTab === 'queue' ? 'active' : ''} onClick={() => { setSubTab('queue'); loadAux(); }}>
              <ListChecks size={13} /> Hàng đợi ({jobs.filter((j) => (j.status as string) === 'running' || (j.status as string) === 'queued').length})
            </button>
          </div>
        </div>
      </div>

      {subTab === 'explore' && (
        <>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div className="row">
              <select className="select" value={source} onChange={(e) => setSource(e.target.value as 'mangadex' | 'comick')}>
                <option value="mangadex">Nguồn: MangaDex</option>
                <option value="comick" disabled title="ComicK đã ngừng API công khai (chuyển sang comick.dev)">Nguồn: ComicK (ngừng hoạt động)</option>
              </select>
              <select className="select" value={lang} onChange={(e) => setLang(e.target.value)}>
                <option value="all">Ngôn ngữ: Tất cả</option>
                <option value="vi">Tiếng Việt</option>
                <option value="en">English</option>
                <option value="ja">日本語</option>
                <option value="zh">中文</option>
              </select>
            </div>
            <div className="row">
              <input
                className="input"
                style={{ width: 260 }}
                placeholder="Tìm tên manga..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && search(query, 1)}
              />
              <button className="btn btn-purple" onClick={() => search(query, 1)}>
                <Search size={14} /> Tìm truyện
              </button>
            </div>
          </div>

          {err && <div className="err-text">{err}</div>}

          {loading ? (
            <div className="card muted" style={{ textAlign: 'center', padding: 36 }}>Đang tải danh sách truyện...</div>
          ) : (
            <div className="poster-grid">
              {items.map((m) => (
                <div key={m.id} className="poster-card">
                  <div className="poster-thumb-wrap">
                    {m.thumbnail ? <img className="poster-img" src={m.thumbnail} alt={m.title} loading="lazy" /> : <div className="poster-img" />}
                    <span className="poster-ep">{m.status || 'Manga'}</span>
                    <div className="poster-overlay">
                      <button className="btn btn-purple" style={{ width: '100%', justifyContent: 'center' }} onClick={() => openChapters(m)}>
                        <BookOpen size={14} /> Chọn chương
                      </button>
                      <button className="btn" style={{ width: '100%', justifyContent: 'center' }} onClick={() => handleToggleFollow(m)}>
                        <Heart size={14} fill={isFollowed(m.id) ? '#ec4899' : 'none'} /> {isFollowed(m.id) ? 'Đang theo dõi' : 'Theo dõi'}
                      </button>
                    </div>
                  </div>
                  <div className="poster-title" title={m.title}>{m.title}</div>
                </div>
              ))}
            </div>
          )}

          <div className="row" style={{ justifyContent: 'center' }}>
            <button className="btn" disabled={page <= 1 || loading} onClick={() => search(query, Math.max(1, page - 1))}>
              <ChevronLeft size={14} /> Trang trước
            </button>
            <span className="pill" style={{ padding: '6px 14px' }}>Trang {page}</span>
            <button className="btn" disabled={loading} onClick={() => search(query, page + 1)}>
              Trang sau <ChevronRight size={14} />
            </button>
          </div>
        </>
      )}

      {subTab === 'library' && (
        <div className="list">
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
              <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                <strong>Xuất truyện</strong>
                <span className="muted" style={{ fontSize: 12 }}>Đã chọn {exportSel.length} chương</span>
                <label className="row" style={{ gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
                  <input type="checkbox" checked={exportMerge} onChange={(e) => setExportMerge(e.target.checked)} />
                  Gộp thành 1 tệp
                </label>
              </div>
              <div className="row">
                <button className="btn" disabled={exporting || exportSel.length === 0} onClick={() => runExport(exportSel, 'cbz', exportMerge)}>
                  <FileArchive size={13} /> Xuất CBZ
                </button>
                <button className="btn" disabled={exporting || exportSel.length === 0} onClick={() => runExport(exportSel, 'pdf', exportMerge)}>
                  <FileText size={13} /> Xuất PDF
                </button>
                {exportSel.length > 0 && <button className="btn" onClick={() => setExportSel([])}>Bỏ chọn</button>}
              </div>
            </div>
            <div className="muted" style={{ fontSize: 11.5 }}>
              Lưu vào thư mục manga_exports trong thư mục tải. PDF nhúng thẳng ảnh JPEG; trang PNG/WebP được chuyển sang JPEG bằng FFmpeg (bỏ qua nếu thiếu FFmpeg).
            </div>
            {exporting && <div className="muted">Đang xuất tệp...</div>}
            {exportErr && <div className="err-text">{exportErr}</div>}
            {exportRes && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {exportRes.files.map((f) => (
                  <div key={f.path} className="ok-text" style={{ margin: 0 }}>
                    ✓ {f.path} — {f.pages} trang • {(f.bytes / 1048576).toFixed(1)} MB
                  </div>
                ))}
                {exportRes.warnings.map((w, i) => (
                  <div key={i} className="err-text" style={{ margin: 0, color: '#fbbf24' }}>⚠ {w}</div>
                ))}
                <div>
                  <button className="btn" onClick={() => api.openFolder(exportRes.outDir)}>
                    <FolderOpen size={13} /> Mở thư mục xuất
                  </button>
                </div>
              </div>
            )}
          </div>
          {library.map((s) => (
            <div key={s.dirPath} className="card">
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
                <strong>{s.title}</strong>
                <div className="row">
                  <span className="pill">{s.chapters.length} chương đã tải</span>
                  <button
                    className="btn"
                    disabled={exporting}
                    title="Xuất cả bộ thành 1 tệp CBZ"
                    onClick={() => runExport(s.chapters.map((c) => c.dirPath), 'cbz', true, s.title)}
                  >
                    <FileArchive size={13} /> Cả bộ CBZ
                  </button>
                  <button
                    className="btn"
                    disabled={exporting}
                    title="Xuất cả bộ thành 1 tệp PDF"
                    onClick={() => runExport(s.chapters.map((c) => c.dirPath), 'pdf', true, s.title)}
                  >
                    <FileText size={13} /> Cả bộ PDF
                  </button>
                </div>
              </div>
              <div className="list">
                {s.chapters.map((c) => (
                  <div key={c.dirPath} className="list-item">
                    <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={exportSel.includes(c.dirPath)}
                        onChange={() =>
                          setExportSel((prev) => (prev.includes(c.dirPath) ? prev.filter((x) => x !== c.dirPath) : [...prev, c.dirPath]))
                        }
                      />
                      <span><strong>{c.name}</strong> • {c.pageCount} trang</span>
                    </label>
                    <div className="row">
                      <button className="btn" disabled={exporting} title="Xuất chương thành CBZ" onClick={() => runExport([c.dirPath], 'cbz', false, s.title)}>
                        CBZ
                      </button>
                      <button className="btn" disabled={exporting} title="Xuất chương thành PDF" onClick={() => runExport([c.dirPath], 'pdf', false, s.title)}>
                        PDF
                      </button>
                      <button
                        className="btn"
                        onClick={() => {
                          setReaderTitle(`${s.title} — ${c.name}`);
                          setReaderPages(c.pages.map((fp) => api.mediaUrl(fp)));
                        }}
                      >
                        <Eye size={13} /> Đọc
                      </button>
                      {onSendFolderToComics && (
                        <button className="btn btn-purple" onClick={() => onSendFolderToComics(c.dirPath)}>
                          <Sparkles size={13} /> Dịch chương này
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
          {library.length === 0 && <div className="card muted">Kho manga local đang trống. Hãy tải ít nhất 1 chương.</div>}
        </div>
      )}

      {subTab === 'followed' && (
        <>
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
              <div>
                <strong><BellRing size={14} /> Chương mới</strong>
                <div className="muted" style={{ fontSize: 11.5 }}>
                  Tự kiểm tra mỗi 6 giờ (MangaDex) • Lần cuối: {fmtTime(lastUpdateCheckAt)}
                </div>
              </div>
              <button className="btn btn-purple" disabled={checking || followed.length === 0} onClick={() => checkUpdates()}>
                <RefreshCw size={14} /> {checking ? 'Đang kiểm tra...' : 'Kiểm tra chương mới'}
              </button>
            </div>
            {checkMsg && <div className="ok-text" style={{ margin: 0 }}>{checkMsg}</div>}
            {newChapterTotal > 0 ? (
              <div className="list" style={{ maxHeight: 260, overflowY: 'auto' }}>
                {followed
                  .filter((m) => (m.newChapters?.length || 0) > 0)
                  .flatMap((m) =>
                    (m.newChapters || []).map((ch) => (
                      <div key={`${m.id}_${ch.id}`} className="list-item">
                        <span style={{ minWidth: 0 }}>
                          <span className="pill" style={{ marginRight: 6, background: 'rgba(236, 72, 153, 0.2)', color: '#f9a8d4' }}>Mới</span>
                          <strong>{m.title}</strong> — Ch. {ch.chapter} {ch.title && ch.title !== `Chương ${ch.chapter}` ? `• ${ch.title}` : ''}
                          <span className="muted" style={{ fontSize: 11 }}> ({ch.lang.toUpperCase()} • {ch.pages} trang{ch.queued ? ' • đã tự xếp hàng tải' : ''})</span>
                        </span>
                        <div className="row" style={{ flexShrink: 0 }}>
                          {!ch.queued && (
                            <button className="btn btn-purple" onClick={() => downloadNewChapter(m, ch)}>
                              <Download size={13} /> Tải
                            </button>
                          )}
                          <button className="btn" title="Đánh dấu đã xem" onClick={() => markSeen(m, [ch.id])}>
                            <CheckCheck size={13} />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
              </div>
            ) : (
              <div className="muted" style={{ fontSize: 12 }}>Chưa có chương mới nào kể từ lần kiểm tra trước.</div>
            )}
          </div>
          <div className="poster-grid">
            {followed.map((m) => (
              <div key={m.id} className="poster-card">
                <div className="poster-thumb-wrap">
                  {m.thumbnail ? <img className="poster-img" src={m.thumbnail} alt={m.title} /> : <div className="poster-img" />}
                  {(m.newChapters?.length || 0) > 0 && (
                    <span className="poster-ep" style={{ background: '#db2777', color: '#fff' }}>{m.newChapters!.length} chương mới</span>
                  )}
                  <div className="poster-overlay">
                    <button className="btn btn-purple" style={{ width: '100%', justifyContent: 'center' }} onClick={() => openChapters(m as MangaItem)}>
                      <BookOpen size={14} /> Chọn chương
                    </button>
                    {(m.newChapters?.length || 0) > 0 && (
                      <button className="btn" style={{ width: '100%', justifyContent: 'center' }} onClick={() => markSeen(m)}>
                        <CheckCheck size={14} /> Đã xem hết
                      </button>
                    )}
                    <button className="btn danger" style={{ width: '100%', justifyContent: 'center' }} onClick={() => handleToggleFollow(m as MangaItem)}>
                      Bỏ theo dõi
                    </button>
                  </div>
                </div>
                <div className="poster-title" title={m.title}>{m.title}</div>
                {m.unsupported ? (
                  <div className="muted" style={{ fontSize: 10.5 }}>ComicK: chưa hỗ trợ kiểm tra chương mới</div>
                ) : (
                  <>
                    <label className="row" style={{ gap: 5, fontSize: 11, cursor: 'pointer' }} title="Tự xếp hàng tải chương mới khi phát hiện">
                      <input type="checkbox" checked={Boolean(m.autoDownload)} onChange={(e) => toggleAutoDownload(m, e.target.checked)} />
                      Tự động tải chương mới
                    </label>
                    <div className="muted" style={{ fontSize: 10.5 }}>
                      {m.lastKnownChapter ? `Mới nhất: Ch. ${m.lastKnownChapter}` : 'Chưa có mốc chương'}
                      {m.checkError ? ` • lỗi: ${m.checkError}` : ''}
                    </div>
                  </>
                )}
              </div>
            ))}
            {followed.length === 0 && <div className="card muted">Chưa theo dõi bộ truyện nào.</div>}
          </div>
        </>
      )}

      {subTab === 'queue' && (
        <div className="card">
          <h2 className="card-title">Hàng đợi tải chương ({jobs.length})</h2>
          <div className="list">
            {jobs.map((j) => (
              <div key={j.id} className="list-item" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <strong>{j.mangaTitle} — Ch. {j.chapterNum}</strong>
                  <div className="row">
                    <span className="pill">{j.status.toUpperCase()} • {j.saved}/{j.total || '?'} trang</span>
                    {((j.status as string) === 'running' || (j.status as string) === 'queued') && (
                      <button className="btn danger" style={{ padding: '4px 8px' }} onClick={() => controlChapterJob(j.id, 'cancel')}>
                        <X size={13} /> Huỷ
                      </button>
                    )}
                    {((j.status as string) === 'error' || (j.status as string) === 'cancelled') && (
                      <button className="btn" style={{ padding: '4px 8px' }} onClick={() => controlChapterJob(j.id, 'retry')}>
                        <RotateCcw size={13} /> Thử lại
                      </button>
                    )}
                    {(j.status as string) !== 'running' && (
                      <button className="btn" style={{ padding: '4px 8px' }} title="Xoá khỏi danh sách" onClick={() => controlChapterJob(j.id, 'remove')}>
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                </div>
                {j.error && <div className="err-text" style={{ fontSize: 11, margin: 0 }}>{j.error}</div>}
                <div className="progress-bar">
                  <div className="progress-fill" style={{ width: `${j.total ? Math.round((j.saved / j.total) * 100) : 0}%` }} />
                </div>
                {j.outDir && j.status === 'done' && onSendFolderToComics && (
                  <div className="row" style={{ justifyContent: 'flex-end', marginTop: 4 }}>
                    <button className="btn btn-purple" onClick={() => onSendFolderToComics(j.outDir)}>
                      <Sparkles size={13} /> Mở trong Dịch truyện
                    </button>
                  </div>
                )}
              </div>
            ))}
            {jobs.length === 0 && <div className="muted">Chưa có tác vụ tải chương nào.</div>}
          </div>
        </div>
      )}

      {/* Chapters Modal */}
      {activeManga && (
        <div className="modal-backdrop" onClick={() => setActiveManga(null)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
              <div>
                <h2 className="card-title" style={{ margin: 0 }}>{activeManga.title}</h2>
                <div className="muted" style={{ fontSize: 12 }}>
                  {chapLoading ? 'Đang tải danh sách chương...' : `${chapters.length} chương khả dụng`}
                </div>
              </div>
              <div className="row">
                {selectedChIds.length > 0 && (
                  <button className="btn btn-purple" onClick={downloadSelectedChapters}>
                    <Download size={13} /> Tải {selectedChIds.length} chương
                  </button>
                )}
                <button className="btn icon-btn" onClick={() => setActiveManga(null)}><X size={15} /></button>
              </div>
            </div>
            {dlMsg && <div className="ok-text" style={{ marginBottom: 8 }}>{dlMsg}</div>}
            <div className="list" style={{ maxHeight: '54vh', overflowY: 'auto' }}>
              {chapters.map((ch) => (
                <div key={ch.id} className="list-item">
                  <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={selectedChIds.includes(ch.id)}
                      onChange={() =>
                        setSelectedChIds((prev) => (prev.includes(ch.id) ? prev.filter((x) => x !== ch.id) : [...prev, ch.id]))
                      }
                    />
                    <span>
                      {followed.some((f) => f.id === activeManga.id && (f.newChapters || []).some((n) => n.id === ch.id)) && (
                        <span className="pill" style={{ marginRight: 6, background: 'rgba(236, 72, 153, 0.2)', color: '#f9a8d4' }}>Mới</span>
                      )}
                      <strong>Ch. {ch.chapter}</strong> — {ch.title}
                      <span className="pill" style={{ marginLeft: 8 }}>{ch.lang.toUpperCase()} • {ch.pages} trang</span>
                    </span>
                  </label>
                  <div className="row">
                    <button className="btn" onClick={() => openOnlineReader(ch)}>
                      <Eye size={13} /> Đọc
                    </button>
                    <button className="btn btn-purple" onClick={() => downloadChapter(ch)}>
                      <Download size={13} /> Tải
                    </button>
                  </div>
                </div>
              ))}
              {!chapLoading && chapters.length === 0 && (
                <div className="muted">Không có chương nào cho ngôn ngữ đang lọc.</div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Built-in Manga Reader Modal */}
      {readerPages.length > 0 && (
        <div className="modal-backdrop" onClick={() => setReaderPages([])}>
          <div className="modal-box" style={{ width: 'min(900px, 96vw)', maxHeight: '90vh', display: 'flex', flexDirection: 'column' }} onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
              <strong>{readerTitle} ({readerPages.length} trang)</strong>
              <button className="btn icon-btn" onClick={() => setReaderPages([])}><X size={16} /></button>
            </div>
            <div style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'center' }}>
              {readerPages.map((src, i) => (
                <img key={i} src={src} alt={`Page ${i + 1}`} style={{ maxWidth: '100%', borderRadius: 4 }} loading="lazy" />
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
