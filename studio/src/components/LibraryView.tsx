import { useEffect, useState } from 'react';
import { Film, Music, Image as ImageIcon, Subtitles as SubIcon, RefreshCw, Trash2, Play, FolderOpen, ChevronLeft, X, Download, Eye } from 'lucide-react';
import { api, DownloadedFile } from '../api';

export type LibraryTabId = 'video' | 'audio' | 'image' | 'subtitle';

interface Props {
  initialTab?: LibraryTabId;
  onTabChange?: (tab: LibraryTabId) => void;
  onSendToEditor: (filePath: string) => void;
}

interface SeriesGroup {
  name: string;
  files: DownloadedFile[];
  totalSize: number;
  coverPath: string;
}

/** Sidecar subtitles written by the downloader next to a video: "<video base>.<lang>.srt". */
function baseOf(p: string) {
  return p.replace(/\.[^.\\/]+$/, '');
}

function sidecarSubs(video: DownloadedFile, subtitles: DownloadedFile[]) {
  const base = baseOf(video.path);
  return subtitles
    .filter((s) => s.path.startsWith(`${base}.`) && /\.(srt|vtt)$/i.test(s.path))
    .map((s) => ({ file: s, lang: baseOf(s.path).slice(base.length + 1) || 'sub' }));
}

/** SRT -> WebVTT so the <video> element can show downloaded subtitles. */
function srtToVtt(srt: string) {
  const body = srt
    .replace(/^\uFEFF/, '')
    .replace(/\r/g, '')
    .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
  return body.startsWith('WEBVTT') ? body : `WEBVTT\n\n${body}`;
}

interface SfxItem {
  name: string;
  filename: string;
  category: string;
  path: string;
  size: number;
  ext: string;
}

export function LibraryView({ initialTab = 'video', onTabChange, onSendToEditor }: Props) {
  const [tab, setTab] = useState<LibraryTabId>(initialTab);
  const [videoSubTab, setVideoSubTab] = useState<'downloads' | 'exports'>('downloads');
  const [downloads, setDownloads] = useState<DownloadedFile[]>([]);
  const [videosAll, setVideosAll] = useState<DownloadedFile[]>([]);
  const [audios, setAudios] = useState<DownloadedFile[]>([]);
  const [images, setImages] = useState<DownloadedFile[]>([]);
  const [subtitles, setSubtitles] = useState<DownloadedFile[]>([]);
  const [sfx, setSfx] = useState<SfxItem[]>([]);
  const [activeSeries, setActiveSeries] = useState<string | null>(null);
  const [previewFile, setPreviewFile] = useState<DownloadedFile | null>(null);
  const [previewSubText, setPreviewSubText] = useState<{ name: string; content: string } | null>(null);
  const [downloadDir, setDownloadDir] = useState('');
  const [previewTracks, setPreviewTracks] = useState<Array<{ lang: string; url: string }>>([]);

  // Attach sidecar subtitles (converted to WebVTT blobs) when previewing a downloaded video.
  useEffect(() => {
    if (!previewFile || !/\.(mp4|mkv|webm|mov)$/i.test(previewFile.ext)) {
      setPreviewTracks([]);
      return;
    }
    let cancelled = false;
    const urls: string[] = [];
    (async () => {
      const tracks: Array<{ lang: string; url: string }> = [];
      for (const sub of sidecarSubs(previewFile, subtitles)) {
        try {
          const txt = await (await fetch(api.mediaUrl(sub.file.path))).text();
          const url = URL.createObjectURL(new Blob([srtToVtt(txt)], { type: 'text/vtt' }));
          urls.push(url);
          tracks.push({ lang: sub.lang, url });
        } catch {
          // skip unreadable subtitle
        }
      }
      if (!cancelled) setPreviewTracks(tracks);
    })();
    return () => {
      cancelled = true;
      urls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [previewFile, subtitles]);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  const switchTab = (next: LibraryTabId) => {
    setTab(next);
    onTabChange?.(next);
  };

  const load = async () => {
    try {
      const [d, assets, s] = await Promise.all([api.listFiles(), api.listLibraryAssets(), api.getSettings()]);
      setDownloads(d.files.filter((f) => /\.(mp4|mkv|webm|mov)$/i.test(f.ext)));
      setVideosAll(assets.videos);
      setAudios(assets.audios);
      setImages(assets.images);
      setSubtitles(assets.subtitles);
      setSfx(assets.sfx || []);
      setDownloadDir(s.downloadDir);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    load();
  }, []);

  const openSubPreview = async (f: DownloadedFile) => {
    try {
      const res = await fetch(api.mediaUrl(f.path));
      const txt = await res.text();
      setPreviewSubText({ name: f.name, content: txt.slice(0, 12000) });
    } catch {
      setPreviewSubText({ name: f.name, content: 'Không đọc được nội dung phụ đề.' });
    }
  };

  const seriesMap = new Map<string, DownloadedFile[]>();
  for (const f of downloads) {
    const parts = f.name.split('/');
    const groupName = parts.length > 1 ? parts[0] : 'Video lẻ';
    if (!seriesMap.has(groupName)) seriesMap.set(groupName, []);
    seriesMap.get(groupName)!.push(f);
  }
  const seriesGroups: SeriesGroup[] = Array.from(seriesMap.entries()).map(([name, list]) => ({
    name,
    files: list,
    totalSize: list.reduce((a, b) => a + b.size, 0),
    coverPath: list.find((f) => /\.(mp4|mkv|webm)$/i.test(f.ext))?.path || list[0].path,
  }));

  const exportedVideos = videosAll.filter((v) => v.name.startsWith('exports/'));
  const totalDownloadMb = (downloads.reduce((a, b) => a + b.size, 0) / (1024 * 1024)).toFixed(1);
  const activeGroup = seriesGroups.find((g) => g.name === activeSeries) || null;

  const titles: Record<LibraryTabId, { title: string; desc: string }> = {
    video: { title: 'Kho video', desc: 'Quản lý theo từng bộ phim, xem trước bằng trình phát tích hợp & gửi thẳng sang Edit Video.' },
    audio: { title: 'Kho âm thanh', desc: 'Tất cả giọng lồng AI, TTS, âm thanh tách & Kho SFX / Nhạc nền miễn phí tích hợp sẵn.' },
    image: { title: 'Kho ảnh', desc: 'Thư viện ảnh truyện đã dịch, trang manga & khung hình lưu trong workspace.' },
    subtitle: { title: 'Kho phụ đề', desc: 'Toàn bộ tệp .SRT / .ASS đã tạo từ STT & Lồng tiếng AI — xem nội dung và tải về ngay.' },
  };

  return (
    <div className="module-fill">
      <div className="page-header">
        <div>
          <h1 className="page-title">{titles[tab].title}</h1>
          <p className="page-desc">{titles[tab].desc}</p>
        </div>
        <div className="row">
          <button className="btn" onClick={() => api.openFolder(downloadDir)}><FolderOpen size={14} /> Mở thư mục</button>
          <button className="btn" onClick={load}><RefreshCw size={14} /> Làm mới</button>
        </div>
      </div>

      {/* 4 Library Switcher Bar */}
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div className="segmented">
          <button className={tab === 'video' ? 'active' : ''} onClick={() => switchTab('video')}>
            <Film size={13} /> Kho video ({videosAll.length})
          </button>
          <button className={tab === 'audio' ? 'active' : ''} onClick={() => switchTab('audio')}>
            <Music size={13} /> Kho âm thanh ({audios.length + sfx.length})
          </button>
          <button className={tab === 'image' ? 'active' : ''} onClick={() => switchTab('image')}>
            <ImageIcon size={13} /> Kho ảnh ({images.length})
          </button>
          <button className={tab === 'subtitle' ? 'active' : ''} onClick={() => switchTab('subtitle')}>
            <SubIcon size={13} /> Kho phụ đề ({subtitles.length})
          </button>
        </div>
        {tab === 'video' && activeGroup && (
          <button className="btn" onClick={() => setActiveSeries(null)}>
            <ChevronLeft size={14} /> Quay lại danh sách bộ phim
          </button>
        )}
      </div>

      {/* TAB 1: KHO VIDEO */}
      {tab === 'video' && (
        <>
          <div className="dl-stat-grid">
            <div className="dl-stat-box">
              <strong style={{ fontSize: 20 }}>{downloads.length}</strong>
              <span className="muted">Video đã tải</span>
            </div>
            <div className="dl-stat-box">
              <strong style={{ fontSize: 20, color: '#38bdf8' }}>{seriesGroups.length}</strong>
              <span className="muted">Bộ phim</span>
            </div>
            <div className="dl-stat-box">
              <strong style={{ fontSize: 20, color: '#34d399' }}>{totalDownloadMb} MB</strong>
              <span className="muted">Tổng dung lượng</span>
            </div>
          </div>

          <div className="segmented" style={{ alignSelf: 'flex-start' }}>
            <button className={videoSubTab === 'downloads' ? 'active' : ''} onClick={() => { setVideoSubTab('downloads'); setActiveSeries(null); }}>
              Video đã tải ({downloads.length})
            </button>
            <button className={videoSubTab === 'exports' ? 'active' : ''} onClick={() => setVideoSubTab('exports')}>
              Video đã xuất ({exportedVideos.length})
            </button>
          </div>

          {videoSubTab === 'downloads' && !activeGroup && (
            <div className="card" style={{ flex: 1, overflowY: 'auto' }}>
              <h2 className="card-title">Bộ phim của bạn ({seriesGroups.length})</h2>
              <div className="poster-grid">
                {seriesGroups.map((g) => (
                  <div key={g.name} className="poster-card">
                    <div className="poster-thumb-wrap">
                      <img className="poster-img" src={api.editorThumbUrl(g.coverPath)} alt={g.name} loading="lazy" />
                      <span className="poster-ep">{g.files.length} tập • {(g.totalSize / 1048576).toFixed(0)} MB</span>
                      <div className="poster-overlay">
                        <button className="btn btn-purple" style={{ width: '100%', justifyContent: 'center' }} onClick={() => setActiveSeries(g.name)}>
                          <FolderOpen size={14} /> Mở bộ
                        </button>
                      </div>
                    </div>
                    <div className="poster-title" title={g.name}>{g.name}</div>
                  </div>
                ))}
              </div>
              {seriesGroups.length === 0 && <div className="muted" style={{ textAlign: 'center', padding: 30 }}>Kho video đang trống. Hãy tải video từ tab Tải video.</div>}
            </div>
          )}

          {videoSubTab === 'downloads' && activeGroup && (
            <div className="card" style={{ flex: 1, overflowY: 'auto' }}>
              <h2 className="card-title">{activeGroup.name} ({activeGroup.files.length} tập)</h2>
              <div className="poster-grid">
                {activeGroup.files.map((f) => (
                  <div key={f.path} className="poster-card">
                    <div className="poster-thumb-wrap">
                      <img className="poster-img" src={api.editorThumbUrl(f.path)} alt={f.name} loading="lazy" />
                      <span className="poster-ep">
                        {(f.size / 1048576).toFixed(1)} MB
                        {sidecarSubs(f, subtitles).length > 0 && ` • CC ${sidecarSubs(f, subtitles).map((x) => x.lang).join(', ')}`}
                      </span>
                      <div className="poster-overlay">
                        <button className="btn btn-purple" style={{ width: '100%', justifyContent: 'center' }} onClick={() => setPreviewFile(f)}>
                          <Play size={14} /> Phát video
                        </button>
                        <button className="btn" style={{ width: '100%', justifyContent: 'center' }} onClick={() => onSendToEditor(f.path)}>
                          <Film size={14} /> Đưa vào Edit
                        </button>
                        <button className="btn danger" style={{ width: '100%', justifyContent: 'center' }} onClick={() => api.deleteFile(f.name).then(load)}>
                          <Trash2 size={13} /> Xóa
                        </button>
                      </div>
                    </div>
                    <div className="poster-title" title={f.name}>{f.name.split('/').pop()}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {videoSubTab === 'exports' && (
            <div className="card" style={{ flex: 1, overflowY: 'auto' }}>
              <div className="list">
                {exportedVideos.map((f) => (
                  <div key={f.path} className="list-item">
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.name.replace(/^exports\//, '')}</div>
                      <div className="muted" style={{ fontSize: 11.5 }}>{(f.size / 1048576).toFixed(2)} MB • {new Date(f.modifiedAt).toLocaleString('vi-VN')}</div>
                    </div>
                    <div className="row" style={{ flexShrink: 0 }}>
                      <button className="btn" onClick={() => setPreviewFile(f)}><Play size={13} /> Phát</button>
                      <button className="btn btn-purple" onClick={() => onSendToEditor(f.path)}><Film size={13} /> Edit</button>
                    </div>
                  </div>
                ))}
                {exportedVideos.length === 0 && <div className="muted" style={{ textAlign: 'center', padding: 30 }}>Chưa có video xuất nào.</div>}
              </div>
            </div>
          )}
        </>
      )}

      {/* TAB 2: KHO ÂM THANH + SFX CÓ SẴN */}
      {tab === 'audio' && (
        <div className="split-2" style={{ flex: 1, minHeight: 0 }}>
          <div className="card" style={{ overflowY: 'auto' }}>
            <h2 className="card-title">Kho SFX & Nhạc nền tích hợp ({sfx.length})</h2>
            <div className="list">
              {sfx.map((s) => (
                <div key={s.path} className="list-item" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <strong>{s.name}</strong>
                    <span className="pill">{s.category}</span>
                  </div>
                  <audio controls src={api.mediaUrl(s.path)} style={{ width: '100%', height: 32 }} />
                </div>
              ))}
            </div>
          </div>

          <div className="card" style={{ overflowY: 'auto' }}>
            <h2 className="card-title">Giọng lồng AI / TTS / Tách âm ({audios.length})</h2>
            <div className="list">
              {audios.map((a) => (
                <div key={a.path} className="list-item" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 600, fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.name.replace(/^exports\//, '')}</div>
                      <div className="muted" style={{ fontSize: 11 }}>{(a.size / 1024).toFixed(0)} KB • {new Date(a.modifiedAt).toLocaleString('vi-VN')}</div>
                    </div>
                    <button className="btn icon-btn" title="Mở thư mục" onClick={() => api.openFolder(a.path)}><FolderOpen size={13} /></button>
                  </div>
                  <audio controls src={api.mediaUrl(a.path)} style={{ width: '100%', height: 30 }} />
                </div>
              ))}
              {audios.length === 0 && <div className="muted" style={{ textAlign: 'center', padding: 24 }}>Chưa có tệp âm thanh nào.</div>}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: KHO ẢNH */}
      {tab === 'image' && (
        <div className="card" style={{ flex: 1, overflowY: 'auto' }}>
          <h2 className="card-title">Thư viện hình ảnh ({images.length})</h2>
          <div className="poster-grid">
            {images.map((img) => (
              <div key={img.path} className="poster-card" onClick={() => setPreviewFile(img)} style={{ cursor: 'pointer' }}>
                <div className="poster-thumb-wrap">
                  <img className="poster-img" src={api.mediaUrl(img.path)} alt={img.name} loading="lazy" />
                  <span className="poster-ep">{(img.size / 1024).toFixed(0)} KB</span>
                </div>
                <div className="poster-title" title={img.name}>{img.name.split('/').pop()}</div>
              </div>
            ))}
          </div>
          {images.length === 0 && <div className="muted" style={{ textAlign: 'center', padding: 30 }}>Kho ảnh đang trống. Tải Manga hoặc xuất ảnh Dịch truyện để xem tại đây.</div>}
        </div>
      )}

      {/* TAB 4: KHO PHỤ ĐỀ */}
      {tab === 'subtitle' && (
        <div className="card" style={{ flex: 1, overflowY: 'auto' }}>
          <h2 className="card-title">Tệp phụ đề SRT / ASS ({subtitles.length})</h2>
          <div className="list">
            {subtitles.map((f) => (
              <div key={f.path} className="list-item">
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.name.replace(/^exports\//, '')}</div>
                  <div className="muted" style={{ fontSize: 11.5 }}>{f.ext.toUpperCase()} • {(f.size / 1024).toFixed(1)} KB • {new Date(f.modifiedAt).toLocaleString('vi-VN')}</div>
                </div>
                <div className="row" style={{ flexShrink: 0 }}>
                  <button className="btn" onClick={() => openSubPreview(f)}><Eye size={13} /> Xem</button>
                  <a className="btn btn-purple" href={api.mediaUrl(f.path)} download={f.name.split('/').pop()}><Download size={13} /> Tải về</a>
                </div>
              </div>
            ))}
            {subtitles.length === 0 && <div className="muted" style={{ textAlign: 'center', padding: 30 }}>Chưa có tệp phụ đề nào. Chạy STT hoặc Lồng tiếng AI để tạo phụ đề.</div>}
          </div>
        </div>
      )}

      {/* Media / Image Preview Popup */}
      {previewFile && (
        <div className="modal-backdrop" onClick={() => setPreviewFile(null)}>
          <div className="modal-box" style={{ width: 'min(860px, 95vw)' }} onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
              <strong>Xem trước • {previewFile.name.split('/').pop()}</strong>
              <div className="row">
                {/\.(mp4|mkv|webm)$/i.test(previewFile.ext) && (
                  <button className="btn btn-purple" onClick={() => { const fp = previewFile.path; setPreviewFile(null); onSendToEditor(fp); }}>
                    <Film size={14} /> Mở trong Edit Video
                  </button>
                )}
                <button className="btn icon-btn" onClick={() => setPreviewFile(null)}><X size={16} /></button>
              </div>
            </div>
            {/\.(png|jpg|jpeg|webp)$/i.test(previewFile.ext) ? (
              <img src={api.mediaUrl(previewFile.path)} alt={previewFile.name} style={{ maxWidth: '100%', maxHeight: '72vh', objectFit: 'contain', borderRadius: 8, margin: '0 auto' }} />
            ) : /\.(mp3|wav|m4a)$/i.test(previewFile.ext) ? (
              <audio controls autoPlay src={api.mediaUrl(previewFile.path)} style={{ width: '100%' }} />
            ) : (
              <video controls autoPlay src={api.mediaUrl(previewFile.path)} style={{ width: '100%', maxHeight: '68vh', borderRadius: 8, background: '#000' }}>
                {previewTracks.map((t, i) => (
                  <track key={t.url} kind="subtitles" src={t.url} srcLang={t.lang.slice(0, 8)} label={t.lang} default={i === 0} />
                ))}
              </video>
            )}
          </div>
        </div>
      )}

      {/* Subtitle Preview Modal */}
      {previewSubText && (
        <div className="modal-backdrop" onClick={() => setPreviewSubText(null)}>
          <div className="modal-box" style={{ width: 'min(720px, 95vw)' }} onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
              <strong>Phụ đề • {previewSubText.name.split('/').pop()}</strong>
              <button className="btn icon-btn" onClick={() => setPreviewSubText(null)}><X size={16} /></button>
            </div>
            <pre style={{ background: '#0c1018', padding: 12, borderRadius: 8, maxHeight: '65vh', overflowY: 'auto', fontSize: 12, whiteSpace: 'pre-wrap', margin: 0 }}>
              {previewSubText.content}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
