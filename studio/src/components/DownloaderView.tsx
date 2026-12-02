import { useEffect, useState } from 'react';
import {
  Download,
  Link2,
  Search,
  ListChecks,
  FileText,
  XCircle,
  Trash2,
  ChevronLeft,
  ChevronRight,
  Plus,
  Layers,
  X,
  ScanSearch,
  FolderOpen,
  CheckCircle2,
  Filter,
} from 'lucide-react';
import { api, DownloadedFile, DownloadJob, EpisodeItem, HealthResponse, ProbeResult, SearchVideoItem } from '../api';

const PLATFORMS = [
  { id: 'bilibili', label: 'BiliBili (API)', defaultQuery: '__popular__', dot: '#38bdf8' },
  { id: 'hongguo', label: 'Hongguo', defaultQuery: 'phim ngắn trung quốc trọn bộ', dot: '#f97316' },
  { id: 'huolong', label: 'Huolong', defaultQuery: 'hoạt hình 3d trung quốc trọn bộ', dot: '#a855f7' },
  { id: 'douyin', label: 'Douyin', defaultQuery: '短剧 完整版', dot: '#ec4899' },
  { id: 'xhs', label: 'Xiaohongshu', defaultQuery: '古风 短剧', dot: '#ef4444' },
  { id: 'more', label: 'Mở rộng', defaultQuery: 'short drama', dot: '#6366f1' },
];

const CATEGORIES = [
  { id: 'mankich', label: 'Mạn kịch', suffix: 'hoạt hình' },
  { id: 'live', label: 'Phim người thật', suffix: 'phim ngắn' },
  { id: 'ai', label: 'Phim AI', suffix: 'AI' },
];

const TOPICS = [
  'Tất cả chủ đề',
  'Huyền huyễn',
  'Đô thị',
  'Xuyên không',
  'Ngôn tình',
  'Cổ trang',
  'Hệ thống',
  'Tu tiên',
  'Hài',
  'Thanh xuân',
  'Trinh thám',
  'Khoa học viễn tưởng',
  'Hành động',
  'Kinh dị',
  'Phép thuật',
  'Lãng mạn',
];

function parseRangeExpr(expr: string, maxLen: number): number[] {
  const set = new Set<number>();
  for (const part of expr.split(/[,;\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)-(\d+)$/);
    if (m) {
      const a = Math.max(1, Math.min(Number(m[1]), Number(m[2])));
      const b = Math.min(maxLen, Math.max(Number(m[1]), Number(m[2])));
      for (let i = a; i <= b; i++) set.add(i);
    } else if (/^\d+$/.test(part)) {
      const n = Number(part);
      if (n >= 1 && n <= maxLen) set.add(n);
    }
  }
  return Array.from(set).sort((a, b) => a - b);
}

export function DownloaderView({ health, onOpenLibrary }: { health: HealthResponse | null; onOpenLibrary?: () => void }) {
  const [platform, setPlatform] = useState(PLATFORMS[0].id);
  const [category, setCategory] = useState(CATEGORIES[0].id);
  const [topic, setTopic] = useState('Tất cả chủ đề');
  const [topicOpen, setTopicOpen] = useState(false);
  const [topicSearch, setTopicSearch] = useState('');

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [linkModalOpen, setLinkModalOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);

  const [items, setItems] = useState<SearchVideoItem[]>([]);
  const [catalogSource, setCatalogSource] = useState('');
  const [loadingGrid, setLoadingGrid] = useState(false);
  const [page, setPage] = useState(1);

  const [url, setUrl] = useState('');
  const [mode, setMode] = useState<'video' | 'audio'>('video');
  const [quality, setQuality] = useState('best');
  const [formatId, setFormatId] = useState('');
  const [probeData, setProbeData] = useState<ProbeResult | null>(null);
  const [probing, setProbing] = useState(false);

  const [jobs, setJobs] = useState<DownloadJob[]>([]);
  const [files, setFiles] = useState<DownloadedFile[]>([]);
  const [downloadDir, setDownloadDir] = useState('');
  const [error, setError] = useState<string | null>(null);

  // Episode Picker Modal (matches 00:47 in video!)
  const [epModalOpen, setEpModalOpen] = useState(false);
  const [epLoading, setEpLoading] = useState(false);
  const [epSeriesTitle, setEpSeriesTitle] = useState('');
  const [epSeriesThumb, setEpSeriesThumb] = useState<string | null>(null);
  const [episodes, setEpisodes] = useState<EpisodeItem[]>([]);
  const [selectedEps, setSelectedEps] = useState<number[]>([]);
  const [rangeExpr, setRangeExpr] = useState('1-3, 5');

  // Batch Download Progress Modal (matches 00:56-01:22 in video!)
  const [progressModalOpen, setProgressModalOpen] = useState(false);
  const [batchJobIds, setBatchJobIds] = useState<string[]>([]);
  const [batchTitle, setBatchTitle] = useState('');

  const loadJobsAndFiles = async () => {
    try {
      const [j, f, s] = await Promise.all([api.listJobs(), api.listFiles(), api.getSettings()]);
      setJobs(j.jobs);
      setFiles(f.files);
      setDownloadDir(s.downloadDir);
    } catch {
      // ignore
    }
  };

  const buildQuery = () => {
    const p = PLATFORMS.find((x) => x.id === platform) || PLATFORMS[0];
    if (searchText.trim()) return searchText.trim();
    if (p.id === 'bilibili' && topic === 'Tất cả chủ đề') return '__popular__';
    const c = CATEGORIES.find((x) => x.id === category) || CATEGORIES[0];
    const topicPart = topic !== 'Tất cả chủ đề' ? ` ${topic}` : '';
    return `${p.defaultQuery === '__popular__' ? '' : p.defaultQuery} ${c.suffix}${topicPart}`.trim();
  };

  const fetchCatalog = async (q: string, targetPage = 1, plat = platform) => {
    setLoadingGrid(true);
    setError(null);
    try {
      const res = await api.searchVideos(q, 16, plat !== 'bilibili' && plat !== 'more', plat, targetPage);
      setItems(res.items);
      setCatalogSource(res.source || plat);
      setPage(targetPage);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không tải được danh sách video.');
    } finally {
      setLoadingGrid(false);
    }
  };

  useEffect(() => {
    loadJobsAndFiles();
  }, []);

  useEffect(() => {
    fetchCatalog(buildQuery(), 1, platform);
  }, [platform, category, topic]);

  const handleProbe = async () => {
    if (!url.trim()) return;
    setProbing(true);
    setError(null);
    setProbeData(null);
    setFormatId('');
    try {
      setProbeData(await api.probeUrl(url.trim()));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không phân tích được URL.');
    } finally {
      setProbing(false);
    }
  };

  const triggerDownload = async (targetUrl: string, subfolder?: string, prefix?: string, customFormatId?: string) => {
    setError(null);
    const job = await api.startDownload({
      url: targetUrl,
      mode,
      quality,
      formatId: customFormatId || formatId || undefined,
      subfolder,
      prefix,
    });
    setJobs((prev) => [job, ...prev]);
    api.streamJob(job.id, (updated) => {
      setJobs((prev) => prev.map((j) => (j.id === updated.id ? updated : j)));
      if (updated.status === 'done') loadJobsAndFiles();
    });
    return job;
  };

  const openEpisodesModal = async (targetUrl: string, fallbackTitle?: string, itemId?: string, thumb?: string | null) => {
    setEpModalOpen(true);
    setEpLoading(true);
    setEpSeriesTitle(fallbackTitle || 'Đang quét danh sách tập...');
    setEpSeriesThumb(thumb || null);
    setEpisodes([]);
    setSelectedEps([]);
    setError(null);
    try {
      const res = await api.getEpisodes(targetUrl);
      setEpSeriesTitle(res.title || fallbackTitle || 'Danh sách tập');
      setEpisodes(res.episodes);
      const initial = res.episodes.slice(0, Math.min(3, res.episodes.length)).map((e) => e.index);
      setSelectedEps(initial);
      setRangeExpr(res.episodes.length > 5 ? '1-3, 5' : `1-${res.episodes.length}`);
      if (itemId) {
        setItems((prev) => prev.map((it) => (it.id === itemId ? { ...it, episodes: `${res.total} tập` } : it)));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không lấy được danh sách tập.');
    } finally {
      setEpLoading(false);
    }
  };

  const downloadSelectedEpisodes = async () => {
    const chosen = episodes.filter((e) => selectedEps.includes(e.index));
    if (!chosen.length) return;
    setEpModalOpen(false);
    setBatchTitle(epSeriesTitle);
    setProgressModalOpen(true);
    const ids: string[] = [];
    for (const ep of chosen) {
      try {
        const prefix = `Tap_${String(ep.index).padStart(3, '0')}`;
        const job = await triggerDownload(ep.url, epSeriesTitle, prefix);
        ids.push(job.id);
      } catch {
        // ignore individual start errors
      }
    }
    setBatchJobIds(ids);
  };

  const batchJobs = jobs.filter((j) => batchJobIds.includes(j.id));
  const batchDone = batchJobs.filter((j) => j.status === 'done').length;
  const batchRunning = batchJobs.filter((j) => j.status === 'running' || j.status === 'queued').length;
  const batchErrors = batchJobs.filter((j) => j.status === 'error').length;
  const batchPct =
    batchJobs.length > 0
      ? Math.round(batchJobs.reduce((acc, j) => acc + (j.status === 'done' ? 100 : j.progress || 0), 0) / batchJobs.length)
      : 0;
  const batchAllFinished = batchJobs.length > 0 && batchRunning === 0;

  const runningCount = jobs.filter((j) => j.status === 'running' || j.status === 'queued').length;
  const ytDlpMissing = health && !health.binaries.ytDlp.available;
  const filteredTopics = TOPICS.filter((t) => t.toLowerCase().includes(topicSearch.toLowerCase()));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="page-header">
        <div className="row" style={{ gap: 10 }}>
          <h1 className="page-title" style={{ fontSize: 19 }}>Tải video</h1>
          {catalogSource && <span className="pill">Nguồn: {catalogSource}</span>}
        </div>
        <button className="btn btn-purple" onClick={() => setLinkModalOpen((v) => !v)}>
          <Link2 size={15} /> Tải qua link
        </button>
      </div>

      {ytDlpMissing && (
        <div className="card" style={{ borderColor: 'rgba(248, 113, 113, 0.5)' }}>
          <strong style={{ color: 'var(--err)' }}>Chưa tìm thấy yt-dlp.</strong> Kiểm tra tab <b>Thiết lập chung</b>.
        </div>
      )}

      {linkModalOpen && (
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="row">
            <input
              className="input grow"
              placeholder="Dán link video hoặc Playlist (YouTube, BiliBili, Douyin, TikTok, Facebook, Dailymotion...)"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
            <button className="btn" disabled={!url.trim() || probing} onClick={handleProbe}>
              <ScanSearch size={14} /> {probing ? 'Đang quét...' : 'Phân tích'}
            </button>
            <select className="select" value={mode} onChange={(e) => setMode(e.target.value as 'video' | 'audio')}>
              <option value="video">MP4</option>
              <option value="audio">MP3</option>
            </select>
            {mode === 'video' && (
              <select className="select" value={quality} onChange={(e) => setQuality(e.target.value)}>
                <option value="best">Cao nhất</option>
                <option value="1080p">1080p</option>
                <option value="720p">720p</option>
              </select>
            )}
            <button className="btn" disabled={!url.trim()} onClick={() => openEpisodesModal(url.trim(), 'Playlist từ link')}>
              <Layers size={14} /> Chọn tập
            </button>
            <button
              className="btn btn-purple"
              disabled={!url.trim()}
              onClick={async () => {
                const job = await triggerDownload(url.trim());
                setBatchTitle(probeData?.title || url.trim());
                setBatchJobIds([job.id]);
                setProgressModalOpen(true);
                setUrl('');
                setProbeData(null);
              }}
            >
              <Download size={14} /> Tải ngay
            </button>
          </div>
          {probeData && (
            <div className="row" style={{ gap: 12, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
              {probeData.thumbnail && <img src={probeData.thumbnail} alt="" style={{ width: 96, height: 56, objectFit: 'cover', borderRadius: 6 }} />}
              <div className="grow">
                <strong>{probeData.title}</strong>
                <div className="muted" style={{ fontSize: 11.5 }}>{probeData.uploader} • {Math.round(probeData.duration / 60)} phút</div>
              </div>
              <select className="select" value={formatId} onChange={(e) => setFormatId(e.target.value)}>
                <option value="">Tự chọn tốt nhất</option>
                {probeData.formats.map((f) => (
                  <option key={f.formatId} value={f.formatId}>[{f.formatId}] {f.resolution} ({f.ext})</option>
                ))}
              </select>
            </div>
          )}
        </div>
      )}

      {/* Platform Bar */}
      <div className="platform-bar">
        <div className="row" style={{ gap: 6 }}>
          {PLATFORMS.map((p) => (
            <button key={p.id} className={`plat-tab ${platform === p.id ? 'active' : ''}`} onClick={() => { setSearchText(''); setPlatform(p.id); }}>
              <span className="dot" style={{ background: p.dot, marginRight: 2 }} />
              {p.label}
            </button>
          ))}
        </div>
        <div className="row" style={{ gap: 8 }}>
          <button className={`btn ${queueOpen ? 'btn-purple' : ''}`} onClick={() => setQueueOpen((v) => !v)}>
            <ListChecks size={14} /> Hàng đợi ({runningCount} / {jobs.length})
          </button>
          <button className="btn" onClick={() => setSearchOpen((v) => !v)}><Search size={14} /> Tìm kiếm</button>
          <button className="btn" onClick={() => setLogsOpen((v) => !v)}><FileText size={14} /> Nhật ký</button>
        </div>
      </div>

      {searchOpen && (
        <div className="row">
          <input
            className="input grow"
            placeholder="Nhập tên bộ phim / video cần tìm..."
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && searchText.trim() && fetchCatalog(searchText.trim(), 1, platform)}
          />
          <button className="btn btn-purple" onClick={() => searchText.trim() && fetchCatalog(searchText.trim(), 1, platform)}>
            <Search size={14} /> Tìm ngay
          </button>
        </div>
      )}

      {/* Filter Bar + Rich Topic Popover (matches 00:39 in video!) */}
      <div className="row" style={{ justifyContent: 'space-between', position: 'relative' }}>
        <div className="row" style={{ gap: 8 }}>
          <span className="muted" style={{ fontSize: 12.5 }}>Thể loại</span>
          {CATEGORIES.map((c) => (
            <button key={c.id} className={`cat-pill ${category === c.id ? 'active' : ''}`} onClick={() => setCategory(c.id)}>
              {c.label}
            </button>
          ))}
        </div>

        <div style={{ position: 'relative' }}>
          <button className="btn" onClick={() => setTopicOpen((v) => !v)}>
            <Filter size={13} /> {topic}
          </button>
          {topicOpen && (
            <div className="topic-popover">
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                <strong style={{ fontSize: 12 }}>Chủ đề phim</strong>
                <span className="muted" style={{ fontSize: 11 }}>{TOPICS.length} chủ đề</span>
              </div>
              <input className="input" style={{ width: '100%', marginBottom: 6 }} placeholder="Tìm nhanh chủ đề..." value={topicSearch} onChange={(e) => setTopicSearch(e.target.value)} />
              <div className="topic-list">
                {filteredTopics.map((t) => (
                  <button
                    key={t}
                    className={`sys-btn ${topic === t ? 'active' : ''}`}
                    onClick={() => {
                      setTopic(t);
                      setTopicOpen(false);
                    }}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {error && <div className="err-text">{error}</div>}

      {queueOpen && (
        <div className="card">
          <h2 className="card-title">Hàng đợi tải ({jobs.length}) & Tệp mới nhất ({files.length})</h2>
          <div className="list">
            {jobs.map((job) => (
              <div key={job.id} className="list-item" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <strong>{job.filename || job.url}</strong>
                  <div className="row">
                    <span className="pill">{job.status.toUpperCase()}</span>
                    {(job.status === 'running' || job.status === 'queued') && (
                      <button className="btn danger" style={{ padding: '4px 8px' }} onClick={() => api.cancelJob(job.id)}>
                        <XCircle size={13} /> Hủy
                      </button>
                    )}
                  </div>
                </div>
                <div className="progress-bar"><div className="progress-fill" style={{ width: `${job.progress}%` }} /></div>
                <div className="muted" style={{ fontSize: 12 }}>
                  {job.progress.toFixed(1)}% {job.speed ? `• ${job.speed}` : ''} {job.eta ? `• ETA ${job.eta}` : ''}
                </div>
              </div>
            ))}
            {jobs.length === 0 && <div className="muted">Hàng đợi đang trống.</div>}
          </div>
          {files.length > 0 && (
            <div className="list" style={{ marginTop: 10 }}>
              {files.slice(0, 5).map((f) => (
                <div key={f.name} className="list-item">
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.name}</span>
                  <button className="btn danger" style={{ padding: '4px 8px' }} onClick={() => api.deleteFile(f.name).then(loadJobsAndFiles)}>
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {logsOpen && (
        <div className="card">
          <h2 className="card-title">Nhật ký tải (yt-dlp)</h2>
          <pre style={{ margin: 0, fontSize: 11.5, color: 'var(--muted)', maxHeight: 160, overflow: 'auto' }}>
            {jobs[0]?.logs?.join('\n') || 'Chưa có log nào.'}
          </pre>
        </div>
      )}

      {/* Poster Grid */}
      {loadingGrid ? (
        <div className="card muted" style={{ textAlign: 'center', padding: 40 }}>
          Đang tham chiếu danh mục từ {PLATFORMS.find((p) => p.id === platform)?.label}...
        </div>
      ) : (
        <div className="poster-grid">
          {items.map((item) => (
            <div key={item.id} className="poster-card">
              <div className="poster-thumb-wrap">
                {item.thumbnail ? <img className="poster-img" src={item.thumbnail} alt={item.title} loading="lazy" /> : <div className="poster-img" />}
                <span className="poster-ep">{item.episodes}</span>
                <div className="poster-overlay">
                  <button className="btn btn-purple" style={{ width: '100%', justifyContent: 'center' }} onClick={() => openEpisodesModal(item.url, item.title, item.id, item.thumbnail)}>
                    <Download size={14} /> Tải
                  </button>
                  <button
                    className="btn"
                    style={{ width: '100%', justifyContent: 'center' }}
                    onClick={async () => {
                      const job = await triggerDownload(item.url, item.title);
                      setBatchTitle(item.title);
                      setBatchJobIds([job.id]);
                      setProgressModalOpen(true);
                    }}
                  >
                    <Plus size={14} /> Thêm hàng đợi
                  </button>
                </div>
              </div>
              <div className="poster-title" title={item.title}>{item.title}</div>
            </div>
          ))}
        </div>
      )}

      {/* Pagination */}
      <div className="row" style={{ justifyContent: 'center', marginTop: 6 }}>
        <button className="btn" disabled={page <= 1 || loadingGrid} onClick={() => fetchCatalog(buildQuery(), Math.max(1, page - 1), platform)}>
          <ChevronLeft size={14} /> Trang trước
        </button>
        <span className="pill" style={{ padding: '6px 14px' }}>Trang {page} • {items.length} mục</span>
        <button className="btn" disabled={loadingGrid} onClick={() => fetchCatalog(buildQuery(), page + 1, platform)}>
          Trang sau <ChevronRight size={14} />
        </button>
      </div>

      {/* EPISODE PICKER TABLE MODAL (matches 00:47-00:55 in video!) */}
      {epModalOpen && (
        <div className="modal-backdrop" onClick={() => setEpModalOpen(false)}>
          <div className="modal-box" style={{ width: 'min(760px, 96vw)' }} onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
              <div className="row" style={{ gap: 12 }}>
                {epSeriesThumb && <img src={epSeriesThumb} alt="" style={{ width: 46, height: 62, objectFit: 'cover', borderRadius: 6 }} />}
                <div>
                  <span className="pill" style={{ marginBottom: 4, display: 'inline-block' }}>{PLATFORMS.find((p) => p.id === platform)?.label}</span>
                  <h2 className="card-title" style={{ margin: 0 }}>{epSeriesTitle}</h2>
                  <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                    {epLoading ? 'Đang quét danh sách tập...' : `${episodes.length} tập • Đã chọn ${selectedEps.length} tập`}
                  </div>
                </div>
              </div>
              <button className="btn icon-btn" onClick={() => setEpModalOpen(false)}><X size={16} /></button>
            </div>

            {!epLoading && episodes.length > 0 && (
              <>
                <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
                  <div className="row" style={{ gap: 6 }}>
                    <button className="btn" onClick={() => setSelectedEps(episodes.map((e) => e.index))}>Chọn tất cả</button>
                    <button className="btn" onClick={() => setSelectedEps([])}>Bỏ chọn</button>
                    <input className="input" style={{ width: 130 }} placeholder="1-3, 5" value={rangeExpr} onChange={(e) => setRangeExpr(e.target.value)} />
                    <button className="btn btn-lavender" onClick={() => setSelectedEps(parseRangeExpr(rangeExpr, episodes.length))}>Chọn khoảng</button>
                  </div>
                </div>

                <div className="cue-table-wrap" style={{ maxHeight: '46vh' }}>
                  <table className="cue-table">
                    <thead>
                      <tr>
                        <th style={{ width: 34 }} />
                        <th style={{ width: 70 }}>Tập</th>
                        <th>Tiêu đề</th>
                        <th style={{ width: 80 }}>Thời lượng</th>
                        <th style={{ width: 90 }}>Trạng thái</th>
                      </tr>
                    </thead>
                    <tbody>
                      {episodes.map((ep) => {
                        const checked = selectedEps.includes(ep.index);
                        return (
                          <tr
                            key={ep.id + ep.index}
                            className={checked ? 'selected' : ''}
                            onClick={() => setSelectedEps((p) => (p.includes(ep.index) ? p.filter((x) => x !== ep.index) : [...p, ep.index]))}
                          >
                            <td><input type="checkbox" checked={checked} readOnly /></td>
                            <td><strong>Tập {ep.index}</strong></td>
                            <td style={{ maxWidth: 360, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ep.title}</td>
                            <td>{ep.duration ? `${Math.floor(ep.duration / 60)}:${String(ep.duration % 60).padStart(2, '0')}` : '—'}</td>
                            <td><span className="muted">Chưa tải</span></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="row" style={{ justifyContent: 'space-between', marginTop: 12 }}>
                  <span className="muted" style={{ fontSize: 12 }}>Lưu vào: {downloadDir}</span>
                  <div className="row">
                    <button className="btn" onClick={() => setEpModalOpen(false)}>Đóng</button>
                    <button className="btn btn-purple" disabled={selectedEps.length === 0} onClick={downloadSelectedEpisodes}>
                      <Download size={14} /> Tải ngay ({selectedEps.length} tập)
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* LIVE DOWNLOAD PROGRESS + COMPLETION MODAL (matches 00:56-01:22 in video!) */}
      {progressModalOpen && (
        <div className="modal-backdrop" onClick={() => setProgressModalOpen(false)}>
          <div className="modal-box" style={{ width: 'min(640px, 95vw)', gap: 12 }} onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <div className="row" style={{ gap: 10 }}>
                <div className="hero-icon purple">{batchAllFinished ? <CheckCircle2 size={20} /> : <Download size={20} />}</div>
                <div>
                  <h2 className="card-title" style={{ margin: 0 }}>
                    {!batchAllFinished
                      ? 'Tiến độ tải video'
                      : batchErrors > 0 && batchDone === 0
                        ? 'Tải video thất bại'
                        : batchErrors > 0
                          ? `Tải xong (${batchDone} thành công, ${batchErrors} lỗi)`
                          : 'Đã tải xong video'}
                  </h2>
                  <div className="muted" style={{ fontSize: 12 }}>{batchTitle}</div>
                </div>
              </div>
              <button className="btn icon-btn" onClick={() => setProgressModalOpen(false)}><X size={16} /></button>
            </div>

            <div>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
                <span className="muted" style={{ fontSize: 12 }}>Tiến độ tổng thể</span>
                <strong style={{ fontSize: 18 }}>{batchPct}%</strong>
              </div>
              <div className="progress-bar" style={{ height: 10 }}>
                <div className="progress-fill" style={{ width: `${batchPct}%` }} />
              </div>
            </div>

            <div className="dl-stat-grid">
              <div className="dl-stat-box">
                <strong style={{ color: '#34d399', fontSize: 18 }}>{batchDone} / {batchJobs.length}</strong>
                <span className="muted">ĐÃ TẢI</span>
              </div>
              <div className="dl-stat-box">
                <strong style={{ color: '#38bdf8', fontSize: 18 }}>{batchRunning}</strong>
                <span className="muted">ĐANG TẢI</span>
              </div>
              <div className="dl-stat-box">
                <strong style={{ color: '#f87171', fontSize: 18 }}>{batchErrors}</strong>
                <span className="muted">CÓ LỖI</span>
              </div>
            </div>

            <div className="list" style={{ maxHeight: 200, overflowY: 'auto' }}>
              {batchJobs.map((j, idx) => (
                <div key={j.id} className="list-item" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                  <div className="row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
                    <strong>{j.filename || `Tập ${idx + 1}`}</strong>
                    <span style={{ color: j.status === 'error' ? '#f87171' : j.status === 'done' ? '#34d399' : undefined }}>
                      {j.status === 'done'
                        ? 'Đã tải xong 100%'
                        : j.status === 'error'
                          ? 'Lỗi tải'
                          : `${j.progress.toFixed(0)}% ${j.speed ? `• ${j.speed}` : ''}`}
                    </span>
                  </div>
                  <div className="progress-bar"><div className="progress-fill" style={{ width: `${j.status === 'done' ? 100 : j.progress}%`, background: j.status === 'error' ? '#ef4444' : undefined }} /></div>
                  {j.status === 'error' && j.error && (
                    <div className="err-text" style={{ fontSize: 11, margin: '4px 0 0', wordBreak: 'break-word' }}>{j.error}</div>
                  )}
                </div>
              ))}
            </div>

            <div className="row" style={{ justifyContent: 'space-between', paddingTop: 6, borderTop: '1px solid var(--border)' }}>
              <button className="btn" onClick={() => api.openFolder(downloadDir)}>
                <FolderOpen size={14} /> Mở thư mục
              </button>
              <div className="row">
                <button className="btn" onClick={() => setProgressModalOpen(false)}>Tải tiếp</button>
                {onOpenLibrary && (
                  <button className="btn btn-purple" onClick={() => { setProgressModalOpen(false); onOpenLibrary(); }}>
                    Xem Kho video
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
