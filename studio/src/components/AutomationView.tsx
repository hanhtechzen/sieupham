import { useEffect, useState } from 'react';
import {
  Play,
  Pause,
  CheckCircle2,
  RotateCcw,
  History,
  Undo2,
  Redo2,
  Trash2,
  Save,
  FolderOpen,
  ZoomIn,
  ZoomOut,
  Square,
  Link2,
  Bot,
  Send,
  CalendarClock,
  KeyRound,
  Upload,
} from 'lucide-react';
import { api, DownloadedFile, VoiceProfile, WorkflowRun } from '../api';
import { automationExtra, PublishAccount, PublishPlatform } from '../api/automationExtra';
import { SchedulesPanel } from './SchedulesPanel';
import { PublishAccountsPanel, PublishHistoryPanel, TikTokNotice, PLATFORM_LABEL } from './PublishAccounts';

type DrawerKind = 'none' | 'history' | 'saved' | 'mcp' | 'schedules' | 'accounts' | 'publishes';

interface FlowNode {
  id: string;
  type: string;
  title: string;
  subtitle: string;
  x: number;
  y: number;
  headerColor: string;
  inputs: string[];
  outputs: string[];
  config: Record<string, string | boolean | number>;
}

type EdgePair = [string, string];

const LANG_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'Tiếng Việt', label: 'Tiếng Việt' },
  { value: 'English', label: 'English' },
  { value: 'Spanish (Latin America)', label: 'Español (Latinoamérica)' },
  { value: 'Spanish (Spain)', label: 'Español (España)' },
  { value: 'Brazilian Portuguese', label: 'Português (Brasil)' },
  { value: 'Chinese', label: '中文' },
  { value: 'Japanese', label: '日本語' },
  { value: 'Korean', label: '한국어' },
];

const TEMPLATES: Record<string, { label: string; nodes: FlowNode[]; edges: EdgePair[] }> = {
  dub_es_ptbr: {
    label: 'Lồng tiếng ES / PT-BR • Video → STT → Lồng tiếng AI khớp giờ → MP4 có phụ đề',
    nodes: [
      { id: 'n_start', type: 'start', title: 'Bắt đầu', subtitle: 'Kích hoạt thủ công', x: 30, y: 80, headerColor: '#166534', inputs: [], outputs: ['Tiếp'], config: {} },
      { id: 'n_source', type: 'source', title: 'Video đầu vào', subtitle: 'Video bạn có quyền dùng', x: 230, y: 80, headerColor: '#1e3a8a', inputs: ['Vào'], outputs: ['Video'], config: { filePath: '' } },
      { id: 'n_stt', type: 'stt', title: 'STT • Lời thoại gốc', subtitle: 'Whisper Local / API', x: 440, y: 40, headerColor: '#0e7490', inputs: ['Video'], outputs: ['SRT'], config: { model: 'small', language: 'auto' } },
      { id: 'n_dub', type: 'dub', title: 'Lồng tiếng AI', subtitle: 'Dịch + giọng khớp mốc thời gian', x: 440, y: 210, headerColor: '#be185d', inputs: ['Video', 'SRT'], outputs: ['Audio + SRT'], config: { targetLang: 'Spanish (Latin America)', multiSpeaker: true, keepBackground: true } },
      { id: 'n_transcode', type: 'transcode', title: 'Ghép giọng & phụ đề', subtitle: 'FFmpeg 1080p • Anti-Reup', x: 680, y: 120, headerColor: '#312e81', inputs: ['Video', 'Audio', 'SRT'], outputs: ['MP4'], config: { quality: '1080p', burnSrt: true, useExternalAudio: true, cheSub: false, antiReup: true, antiReupLevel: 'standard', antiReupAudio: true } },
      { id: 'n_end', type: 'end', title: 'Hoàn tất', subtitle: 'Xuất file cuối', x: 680, y: 290, headerColor: '#1e293b', inputs: ['Vào'], outputs: [], config: {} },
    ],
    edges: [
      ['n_start', 'n_source'],
      ['n_source', 'n_stt'],
      ['n_stt', 'n_dub'],
      ['n_dub', 'n_transcode'],
      ['n_source', 'n_transcode'],
      ['n_transcode', 'n_end'],
    ],
  },
  shorts_reup: {
    label: 'Reup Shorts 9:16 • Video → TTS → Chuyển mã + Che Sub → Xuất bản',
    nodes: [
      { id: 'n_start', type: 'start', title: 'Bắt đầu', subtitle: 'Kích hoạt thủ công', x: 30, y: 50, headerColor: '#166534', inputs: [], outputs: ['Tiếp'], config: {} },
      { id: 'n_source', type: 'source', title: 'Video đầu vào', subtitle: 'Chọn tệp từ Kho', x: 250, y: 40, headerColor: '#1e3a8a', inputs: ['Vào'], outputs: ['Video'], config: { filePath: '' } },
      { id: 'n_tts', type: 'tts', title: 'TTS • Tạo giọng đọc', subtitle: 'Edge Neural / Clone', x: 250, y: 210, headerColor: '#9a3412', inputs: ['Văn bản'], outputs: ['Audio'], config: { provider: 'edge', voice: 'vi-VN-HoaiMyNeural', text: 'Xin chào các bạn, cùng xem đoạn phim hấp dẫn ngay sau đây!' } },
      { id: 'n_transcode', type: 'transcode', title: 'Chuyển mã FFmpeg', subtitle: 'Shorts 9:16 • H.264/AAC', x: 500, y: 80, headerColor: '#312e81', inputs: ['Video', 'Audio', 'SRT'], outputs: ['MP4'], config: { quality: 'Shorts / TikTok (9:16)', blurBg: true, cheSub: true, burnSrt: false, useExternalAudio: true, filterPreset: 'cinema', antiReup: true, antiReupLevel: 'standard', antiReupAudio: true } },
      { id: 'n_publish', type: 'publish', title: 'Đóng gói / Webhook', subtitle: 'Lưu thư mục published', x: 740, y: 120, headerColor: '#374151', inputs: ['Video'], outputs: ['Xong'], config: { webhookUrl: '' } },
      { id: 'n_end', type: 'end', title: 'Hoàn tất', subtitle: 'Kết thúc quy trình', x: 740, y: 270, headerColor: '#1e293b', inputs: ['Vào'], outputs: [], config: {} },
    ],
    edges: [
      ['n_start', 'n_source'],
      ['n_source', 'n_tts'],
      ['n_tts', 'n_transcode'],
      ['n_source', 'n_transcode'],
      ['n_transcode', 'n_publish'],
      ['n_publish', 'n_end'],
    ],
  },
  review_auto: {
    label: 'Full Review Phim • Video → Review AI + TTS + SRT → Burn Sub 1080p',
    nodes: [
      { id: 'n_start', type: 'start', title: 'Bắt đầu', subtitle: 'Review tự động', x: 30, y: 80, headerColor: '#166534', inputs: [], outputs: ['Tiếp'], config: {} },
      { id: 'n_source', type: 'source', title: 'Video đầu vào', subtitle: 'Phim nguồn', x: 240, y: 80, headerColor: '#1e3a8a', inputs: ['Vào'], outputs: ['Video'], config: { filePath: '' } },
      { id: 'n_review', type: 'review', title: 'Review Phim AI', subtitle: 'STT → Kịch bản → TTS + SRT', x: 460, y: 80, headerColor: '#6d28d9', inputs: ['Video'], outputs: ['Audio + SRT'], config: { characterName: '', storyContext: 'Phim ngắn cao trào bất ngờ', voice: 'capcut-hoatngon' } },
      { id: 'n_transcode', type: 'transcode', title: 'Ghép Review & Burn Sub', subtitle: 'FFmpeg 1080p', x: 690, y: 80, headerColor: '#312e81', inputs: ['Video', 'Audio', 'SRT'], outputs: ['MP4'], config: { quality: '1080p', cheSub: true, burnSrt: true, useExternalAudio: true, filterPreset: 'vivid' } },
      { id: 'n_end', type: 'end', title: 'Hoàn tất', subtitle: 'Xuất file cuối', x: 690, y: 250, headerColor: '#1e293b', inputs: ['Vào'], outputs: [], config: {} },
    ],
    edges: [
      ['n_start', 'n_source'],
      ['n_source', 'n_review'],
      ['n_review', 'n_transcode'],
      ['n_transcode', 'n_end'],
    ],
  },
  dl_stt_trans: {
    label: 'Tải Link → STT → Dịch SRT → Chuyển mã Video',
    nodes: [
      { id: 'n_start', type: 'start', title: 'Bắt đầu', subtitle: 'Link tự động', x: 30, y: 80, headerColor: '#166534', inputs: [], outputs: ['Tiếp'], config: {} },
      { id: 'n_dl', type: 'download', title: 'Tải Video (yt-dlp)', subtitle: 'Từ URL bất kỳ', x: 240, y: 80, headerColor: '#0369a1', inputs: ['Vào'], outputs: ['Video'], config: { url: '', quality: '1080p' } },
      { id: 'n_stt', type: 'stt', title: 'STT • Tách phụ đề', subtitle: 'Whisper Local / API', x: 460, y: 80, headerColor: '#0e7490', inputs: ['Video'], outputs: ['SRT'], config: { model: 'small', language: 'auto' } },
      { id: 'n_tr', type: 'translate_srt', title: 'Dịch SRT sang Việt', subtitle: 'AI / M2M100 / Free', x: 460, y: 240, headerColor: '#4338ca', inputs: ['SRT'], outputs: ['SRT Việt'], config: { targetLang: 'Vietnamese' } },
      { id: 'n_transcode', type: 'transcode', title: 'Đốt Sub & Xuất MP4', subtitle: 'FFmpeg', x: 690, y: 150, headerColor: '#312e81', inputs: ['Video', 'SRT'], outputs: ['MP4'], config: { quality: '1080p', burnSrt: true, useExternalAudio: false } },
      { id: 'n_end', type: 'end', title: 'Hoàn tất', subtitle: 'Xong', x: 690, y: 310, headerColor: '#1e293b', inputs: ['Vào'], outputs: [], config: {} },
    ],
    edges: [
      ['n_start', 'n_dl'],
      ['n_dl', 'n_stt'],
      ['n_stt', 'n_tr'],
      ['n_tr', 'n_transcode'],
      ['n_transcode', 'n_end'],
    ],
  },
};

const PALETTE: Array<{ group: string; items: Array<{ type: string; label: string; color: string; sub: string }> }> = [
  {
    group: 'ĐẦU VÀO',
    items: [
      { type: 'source', label: 'Video đầu vào', color: '#1e3a8a', sub: 'Chọn từ Kho' },
      { type: 'audio_input', label: 'Âm thanh đầu vào', color: '#1d4ed8', sub: 'MP3 / WAV' },
      { type: 'srt_input', label: 'SRT / Văn bản đầu vào', color: '#2563eb', sub: 'Kịch bản / SRT' },
    ],
  },
  {
    group: 'TẢI XUỐNG',
    items: [{ type: 'download', label: 'Tải video qua URL', color: '#0369a1', sub: 'yt-dlp' }],
  },
  {
    group: 'XỬ LÝ AI & FFMPEG',
    items: [
      { type: 'stt', label: 'STT • Nhận dạng giọng', color: '#0e7490', sub: 'Whisper' },
      { type: 'translate_srt', label: 'Dịch SRT đa ngôn ngữ', color: '#4338ca', sub: 'AI / M2M100 / Free' },
      { type: 'review', label: 'Tạo Review Phim AI', color: '#6d28d9', sub: 'Script + Voice + SRT' },
      { type: 'tts', label: 'TTS • Tạo giọng đọc', color: '#9a3412', sub: 'Edge / Clone' },
      { type: 'dub', label: 'Lồng tiếng AI (khớp thời gian)', color: '#be185d', sub: 'Dịch + giọng theo mốc' },
      { type: 'transcode', label: 'Chuyển mã FFmpeg', color: '#312e81', sub: 'Scale / Sub / Dub' },
    ],
  },
  {
    group: 'XUẤT BẢN & ĐIỀU KHIỂN',
    items: [
      { type: 'publish', label: 'Xuất bản (YouTube / Facebook / TikTok / Webhook)', color: '#374151', sub: 'Đăng / Lưu / Gửi API' },
      { type: 'end', label: 'Hoàn tất', color: '#1e293b', sub: 'Kết thúc' },
    ],
  },
];

export function AutomationView() {
  const [templateKey, setTemplateKey] = useState('dub_es_ptbr');
  const [workflowName, setWorkflowName] = useState('Lồng tiếng ES / PT-BR');
  const [nodes, setNodes] = useState<FlowNode[]>(TEMPLATES.dub_es_ptbr.nodes);
  const [edges, setEdges] = useState<EdgePair[]>(TEMPLATES.dub_es_ptbr.edges);
  const [importingVideo, setImportingVideo] = useState(false);
  const [history, setHistory] = useState<Array<{ nodes: FlowNode[]; edges: EdgePair[] }>>([]);
  const [future, setFuture] = useState<Array<{ nodes: FlowNode[]; edges: EdgePair[] }>>([]);

  const [selectedId, setSelectedId] = useState<string>('n_source');
  const [connectFrom, setConnectFrom] = useState<string | null>(null);
  const [paletteQuery, setPaletteQuery] = useState('');
  const [zoom, setZoom] = useState(92);
  const [dragging, setDragging] = useState<{ id: string; ox: number; oy: number } | null>(null);

  const [files, setFiles] = useState<DownloadedFile[]>([]);
  const [exportsList, setExportsList] = useState<DownloadedFile[]>([]);
  const [voices, setVoices] = useState<VoiceProfile[]>([]);
  const [savedWorkflows, setSavedWorkflows] = useState<Array<{ id: string; name: string; nodes: unknown[]; edges: unknown[] }>>([]);
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [activeRun, setActiveRun] = useState<WorkflowRun | null>(null);
  const [drawer, setDrawer] = useState<DrawerKind>('none');
  const [publishAccounts, setPublishAccounts] = useState<PublishAccount[]>([]);
  // Saved workflow currently open on the canvas: saving under the same name updates it in place,
  // so schedules attached to that workflow pick up the edits.
  const [currentWorkflow, setCurrentWorkflow] = useState<{ id: string; name: string } | null>(null);
  const toggleDrawer = (d: DrawerKind) => setDrawer(drawer === d ? 'none' : d);
  const [logs, setLogs] = useState<string[]>(['Sẵn sàng. Click chấm tròn xanh (đầu ra) → click chấm xanh dương (đầu vào) để nối dây node.']);

  // AI MCP Chat
  const [chatInput, setChatInput] = useState('');
  const [chatMsgs, setChatMsgs] = useState<Array<{ role: 'user' | 'ai'; text: string }>>([
    { role: 'ai', text: 'N3ON AI MCP sẵn sàng. Gõ câu hỏi hoặc lệnh: /list, /stats, /clean, /tts <text>, /translate <text>, /download <url>.' },
  ]);
  const [chatBusy, setChatBusy] = useState(false);

  const loadAux = async () => {
    try {
      const [f, e, v, wfs, r] = await Promise.all([
        api.listFiles(),
        api.editorExports(),
        api.listVoices(),
        api.listWorkflows(),
        api.listWorkflowRuns(),
      ]);
      setFiles(f.files);
      setExportsList(e.files);
      setVoices(v.voices);
      setSavedWorkflows(wfs.workflows);
      setRuns(r.runs);
      automationExtra.listPublishAccounts().then((a) => setPublishAccounts(a.accounts)).catch(() => undefined);
      if (f.files[0]) {
        setNodes((prev) =>
          prev.map((n) => (n.type === 'source' && !n.config.filePath ? { ...n, config: { ...n.config, filePath: f.files[0].path } } : n))
        );
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadAux();
  }, []);

  // Poll live workflow run progress
  useEffect(() => {
    if (!activeRun || activeRun.status !== 'running') return;
    const t = setInterval(async () => {
      try {
        const updated = await api.getWorkflowRun(activeRun.id);
        setActiveRun(updated);
        setLogs(updated.logs);
        if (updated.status !== 'running') {
          loadAux();
        }
      } catch {
        // ignore
      }
    }, 800);
    return () => clearInterval(t);
  }, [activeRun]);

  const pushHistory = (nextNodes: FlowNode[], nextEdges: EdgePair[]) => {
    setHistory((h) => [...h.slice(-20), { nodes, edges }]);
    setFuture([]);
    setNodes(nextNodes);
    setEdges(nextEdges);
  };

  const undo = () => {
    if (history.length === 0) return;
    const prev = history[history.length - 1];
    setHistory((h) => h.slice(0, -1));
    setFuture((f) => [{ nodes, edges }, ...f]);
    setNodes(prev.nodes);
    setEdges(prev.edges);
  };

  const redo = () => {
    if (future.length === 0) return;
    const nxt = future[0];
    setFuture((f) => f.slice(1));
    setHistory((h) => [...h, { nodes, edges }]);
    setNodes(nxt.nodes);
    setEdges(nxt.edges);
  };

  const applyTemplate = (key: string) => {
    const tpl = TEMPLATES[key];
    if (!tpl) return;
    const seededNodes = tpl.nodes.map((n) =>
      n.type === 'source' && files[0] ? { ...n, config: { ...n.config, filePath: files[0].path } } : n
    );
    pushHistory(seededNodes, tpl.edges);
    setWorkflowName(tpl.label.split('•')[0].trim());
    setCurrentWorkflow(null);
    setLogs((p) => [...p, `Đã nạp mẫu: ${tpl.label}`]);
  };

  const addNodeFromPalette = (item: { type: string; label: string; color: string; sub: string }) => {
    const id = `n_${Date.now().toString().slice(-5)}`;
    const next: FlowNode = {
      id,
      type: item.type,
      title: item.label,
      subtitle: item.sub,
      x: 160 + (nodes.length % 4) * 55,
      y: 110 + (nodes.length % 3) * 55,
      headerColor: item.color,
      inputs: item.type === 'start' ? [] : ['Đầu vào'],
      outputs: item.type === 'end' ? [] : ['Đầu ra'],
      config: item.type === 'source' && files[0] ? { filePath: files[0].path } : {},
    };
    pushHistory([...nodes, next], edges);
    setSelectedId(id);
  };

  const deleteSelectedNode = () => {
    if (nodes.length <= 1) return;
    pushHistory(
      nodes.filter((n) => n.id !== selectedId),
      edges.filter(([a, b]) => a !== selectedId && b !== selectedId)
    );
  };

  const handleConnectInput = (targetId: string) => {
    if (!connectFrom || connectFrom === targetId) {
      setConnectFrom(null);
      return;
    }
    const exists = edges.some(([a, b]) => a === connectFrom && b === targetId);
    if (!exists) {
      pushHistory(nodes, [...edges, [connectFrom, targetId]]);
      setLogs((p) => [...p, `Đã nối dây: ${connectFrom} → ${targetId}`]);
    }
    setConnectFrom(null);
  };

  const handleValidate = async () => {
    const res = await api.validateWorkflow(nodes, edges);
    if (res.valid) {
      setLogs((p) => [...p, `✓ Sơ đồ hợp lệ (${res.order.length} bước theo thứ tự DAG).`]);
    } else {
      setLogs((p) => [...p, `✗ Lỗi sơ đồ: ${res.errors.join('; ')}`]);
    }
  };

  const handleRunFlow = async () => {
    try {
      const run = await api.runWorkflow({ name: workflowName, nodes, edges });
      setActiveRun(run);
      setLogs(run.logs);
    } catch (e) {
      setLogs((p) => [...p, `✗ Không thể khởi chạy: ${e instanceof Error ? e.message : 'unknown'}`]);
    }
  };

  const handleSaveWorkflow = async () => {
    const name = window.prompt('Tên quy trình cần lưu:', workflowName);
    if (!name || !name.trim()) return;
    setWorkflowName(name.trim());
    const sameId = currentWorkflow && currentWorkflow.name === name.trim() ? currentWorkflow.id : undefined;
    const saved = await api.saveWorkflow({ id: sameId, name: name.trim(), nodes, edges });
    setCurrentWorkflow({ id: saved.id, name: saved.name });
    setLogs((p) => [...p, `✓ Đã ${sameId ? 'cập nhật' : 'lưu'} quy trình "${name.trim()}" xuống ổ đĩa.`]);
    loadAux();
  };

  const handleSendChat = async () => {
    if (!chatInput.trim() || chatBusy) return;
    const msg = chatInput.trim();
    setChatInput('');
    setChatMsgs((p) => [...p, { role: 'user', text: msg }]);
    setChatBusy(true);
    try {
      const res = await api.assistantChat(msg);
      setChatMsgs((p) => [...p, { role: 'ai', text: `[${res.provider}]\n${res.reply}` }]);
    } catch (e) {
      setChatMsgs((p) => [...p, { role: 'ai', text: `Lỗi: ${e instanceof Error ? e.message : 'unknown'}` }]);
    } finally {
      setChatBusy(false);
    }
  };

  const selectedNode = nodes.find((n) => n.id === selectedId) || nodes[0];
  const updateConfig = (key: string, val: string | boolean | number) => {
    setNodes((prev) => prev.map((n) => (n.id === selectedId ? { ...n, config: { ...n.config, [key]: val } } : n)));
  };

  const isRunning = activeRun?.status === 'running';

  return (
    <div className="module-fill">
      <div className="module-breadcrumb">Auto • DAG Workflow Engine</div>

      {/* Toolbar Row 1 */}
      <div className="card" style={{ padding: '8px 12px' }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div className="row" style={{ gap: 6 }}>
            <button className="btn" disabled={history.length === 0} onClick={undo}><Undo2 size={13} /> Hoàn tác</button>
            <button className="btn" disabled={future.length === 0} onClick={redo}><Redo2 size={13} /> Làm lại</button>
            <select className="select" style={{ minWidth: 280 }} value={templateKey} onChange={(e) => setTemplateKey(e.target.value)}>
              {Object.entries(TEMPLATES).map(([k, t]) => (
                <option key={k} value={k}>{t.label}</option>
              ))}
            </select>
            <button className="btn" onClick={() => applyTemplate(templateKey)}>Dùng mẫu</button>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <button className="btn" onClick={deleteSelectedNode}><Trash2 size={13} /> Xóa bước</button>
            <button className="btn" onClick={handleSaveWorkflow}><Save size={13} /> Lưu</button>
            <button className={`btn ${drawer === 'saved' ? 'btn-purple' : ''}`} onClick={() => setDrawer(drawer === 'saved' ? 'none' : 'saved')}>
              <FolderOpen size={13} /> Mở ({savedWorkflows.length})
            </button>
          </div>
        </div>
      </div>

      {/* Toolbar Row 2 */}
      <div className="row" style={{ gap: 8 }}>
        <button className="btn btn-lavender" onClick={handleRunFlow} disabled={isRunning}>
          <Play size={14} /> {isRunning ? 'Đang chạy luồng thật...' : 'Khởi động luồng DAG'}
        </button>
        {isRunning && activeRun && (
          <>
            <button className="btn" onClick={() => api.controlWorkflowRun(activeRun.id, activeRun.paused ? 'resume' : 'pause').then(setActiveRun)}>
              {activeRun.paused ? <RotateCcw size={14} /> : <Pause size={14} />} {activeRun.paused ? 'Tiếp tục' : 'Tạm dừng'}
            </button>
            <button className="btn danger" onClick={() => api.controlWorkflowRun(activeRun.id, 'cancel').then(setActiveRun)}>
              <Square size={14} /> Hủy luồng
            </button>
          </>
        )}
        <button className="btn" onClick={handleValidate}><CheckCircle2 size={14} /> Kiểm tra DAG</button>
        <button className={`btn ${drawer === 'history' ? 'btn-purple' : ''}`} onClick={() => { setDrawer(drawer === 'history' ? 'none' : 'history'); loadAux(); }}>
          <History size={14} /> Lịch sử ({runs.length})
        </button>
        <button className={`btn ${drawer === 'mcp' ? 'btn-purple' : ''}`} onClick={() => setDrawer(drawer === 'mcp' ? 'none' : 'mcp')}>
          <Bot size={14} /> AI MCP Assistant
        </button>
        <button className={`btn ${drawer === 'schedules' ? 'btn-purple' : ''}`} onClick={() => { toggleDrawer('schedules'); loadAux(); }}>
          <CalendarClock size={14} /> Lịch chạy
        </button>
        <button className={`btn ${drawer === 'accounts' ? 'btn-purple' : ''}`} onClick={() => toggleDrawer('accounts')}>
          <KeyRound size={14} /> Tài khoản đăng ({publishAccounts.length})
        </button>
        <button className={`btn ${drawer === 'publishes' ? 'btn-purple' : ''}`} onClick={() => toggleDrawer('publishes')}>
          <Upload size={14} /> Lịch sử đăng
        </button>
        {connectFrom && (
          <span className="pill" style={{ background: '#7c3aed', color: '#fff' }}>
            <Link2 size={12} /> Đang nối từ {connectFrom} — Click cổng vào của node đích (hoặc click lại để hủy)
          </span>
        )}
      </div>

      {/* Optional Drawers */}
      {drawer === 'saved' && (
        <div className="card" style={{ maxHeight: 170, overflowY: 'auto' }}>
          <h2 className="card-title">Quy trình đã lưu ({savedWorkflows.length})</h2>
          <div className="list">
            {savedWorkflows.map((wf) => (
              <div key={wf.id} className="list-item">
                <strong>{wf.name}</strong>
                <div className="row">
                  <button
                    className="btn btn-purple"
                    onClick={() => {
                      pushHistory(wf.nodes as FlowNode[], wf.edges as EdgePair[]);
                      setWorkflowName(wf.name);
                      setCurrentWorkflow({ id: wf.id, name: wf.name });
                      setDrawer('none');
                    }}
                  >
                    Mở
                  </button>
                  <button className="btn danger" onClick={() => api.deleteWorkflow(wf.id).then(loadAux)}>Xóa</button>
                </div>
              </div>
            ))}
            {savedWorkflows.length === 0 && <div className="muted">Chưa có quy trình nào được lưu.</div>}
          </div>
        </div>
      )}

      {drawer === 'history' && (
        <div className="card" style={{ maxHeight: 190, overflowY: 'auto' }}>
          <h2 className="card-title">Lịch sử chạy DAG ({runs.length})</h2>
          <div className="list">
            {runs.map((r) => (
              <div key={r.id} className="list-item">
                <div>
                  <strong>{r.name}</strong> <span className="pill">{r.status.toUpperCase()}</span>
                  <div className="muted" style={{ fontSize: 11 }}>{r.logs[r.logs.length - 1]}</div>
                </div>
                <span className="muted" style={{ fontSize: 11 }}>{r.outputs.length} output</span>
              </div>
            ))}
            {runs.length === 0 && <div className="muted">Chưa có lịch sử chạy.</div>}
          </div>
        </div>
      )}

      {drawer === 'mcp' && (
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 240 }}>
          <div style={{ overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
            {chatMsgs.map((m, i) => (
              <div key={i} style={{ fontSize: 12.5, whiteSpace: 'pre-wrap', padding: '6px 10px', borderRadius: 8, background: m.role === 'user' ? 'rgba(124,58,237,0.22)' : 'rgba(255,255,255,0.04)' }}>
                <strong>{m.role === 'user' ? 'Operator' : 'N3ON MCP'}:</strong> {m.text}
              </div>
            ))}
          </div>
          <div className="row">
            <input
              className="input grow"
              placeholder="Gõ lệnh (/stats, /list, /tts ..., /clean) hoặc hỏi AI..."
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleSendChat()}
            />
            <button className="btn btn-purple" disabled={chatBusy} onClick={handleSendChat}><Send size={13} /> Gửi</button>
          </div>
        </div>
      )}

      {drawer === 'schedules' && (
        <SchedulesPanel
          workflows={savedWorkflows.map((w) => ({ id: w.id, name: w.name }))}
          onRunStarted={async (runId) => {
            try {
              const run = await api.getWorkflowRun(runId);
              setActiveRun(run);
              setLogs(run.logs);
            } catch {
              // ignore
            }
          }}
        />
      )}

      {drawer === 'accounts' && <PublishAccountsPanel onChanged={setPublishAccounts} />}

      {drawer === 'publishes' && (
        <PublishHistoryPanel accounts={publishAccounts} files={[...exportsList, ...files].map((f) => ({ name: f.name, path: f.path }))} />
      )}

      {/* 3-Column Node Studio */}
      <div className="auto-grid">
        {/* Left: Khối chức năng */}
        <div className="card auto-palette">
          <div style={{ fontWeight: 700, marginBottom: 8 }}>Khối chức năng</div>
          <input className="input" style={{ width: '100%', marginBottom: 10 }} placeholder="Tìm khối..." value={paletteQuery} onChange={(e) => setPaletteQuery(e.target.value)} />
          <div style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
            {PALETTE.map((grp) => {
              const matched = grp.items.filter((i) => i.label.toLowerCase().includes(paletteQuery.toLowerCase()));
              if (!matched.length) return null;
              return (
                <div key={grp.group}>
                  <div className="sidebar-section-label" style={{ padding: 0, marginBottom: 5 }}>{grp.group}</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {matched.map((item) => (
                      <button key={item.type + item.label} className="sys-btn" onClick={() => addNodeFromPalette(item)}>
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Center: Interactive Node Canvas */}
        <div
          className="node-canvas-wrap"
          onMouseMove={(e) => {
            if (!dragging) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const nx = Math.max(10, (e.clientX - rect.left) / (zoom / 100) - dragging.ox);
            const ny = Math.max(10, (e.clientY - rect.top) / (zoom / 100) - dragging.oy);
            setNodes((prev) => prev.map((n) => (n.id === dragging.id ? { ...n, x: Math.round(nx), y: Math.round(ny) } : n)));
          }}
          onMouseUp={() => setDragging(null)}
        >
          <div className="canvas-toolbar">
            <span className="muted" style={{ fontSize: 12 }}>Sơ đồ DAG ({nodes.length} node • {edges.length} kết nối — Click dây để xóa)</span>
            <div className="row" style={{ gap: 6 }}>
              <span className="muted" style={{ fontSize: 11.5 }}>{zoom}%</span>
              <button className="btn icon-btn" onClick={() => setZoom((z) => Math.min(120, z + 10))}><ZoomIn size={13} /></button>
              <button className="btn icon-btn" onClick={() => setZoom((z) => Math.max(60, z - 10))}><ZoomOut size={13} /></button>
            </div>
          </div>

          <div className="node-canvas" style={{ transform: `scale(${zoom / 100})`, transformOrigin: 'top left' }}>
            <svg className="node-edges-svg" style={{ pointerEvents: 'auto' }}>
              {edges.map(([fromId, toId]) => {
                const a = nodes.find((n) => n.id === fromId);
                const b = nodes.find((n) => n.id === toId);
                if (!a || !b) return null;
                const x1 = a.x + 190;
                const y1 = a.y + 44;
                const x2 = b.x;
                const y2 = b.y + 44;
                const mx = (x1 + x2) / 2;
                return (
                  <path
                    key={`${fromId}-${toId}`}
                    d={`M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`}
                    stroke="#60a5fa"
                    strokeWidth="2.5"
                    fill="none"
                    style={{ cursor: 'pointer' }}
                    onClick={() => pushHistory(nodes, edges.filter(([f, t]) => !(f === fromId && t === toId)))}
                  />
                );
              })}
            </svg>

            {nodes.map((node) => {
              const isActive = activeRun?.currentNodeId === node.id;
              const isDone = activeRun?.completedNodes.includes(node.id);
              const isFailed = activeRun?.failedNodeId === node.id;
              return (
                <div
                  key={node.id}
                  className={`flow-node ${selectedId === node.id ? 'selected' : ''} ${isActive ? 'running' : ''} ${isDone ? 'done' : ''} ${isFailed ? 'failed' : ''}`}
                  style={{ left: node.x, top: node.y }}
                  onMouseDown={(e) => {
                    setSelectedId(node.id);
                    const rect = e.currentTarget.getBoundingClientRect();
                    setDragging({ id: node.id, ox: (e.clientX - rect.left) / (zoom / 100), oy: (e.clientY - rect.top) / (zoom / 100) });
                  }}
                >
                  <div className="flow-node-header" style={{ background: node.headerColor }}>
                    <div style={{ fontWeight: 700, fontSize: 12.5 }}>{node.title}</div>
                    <div style={{ fontSize: 10.5, opacity: 0.85 }}>{node.subtitle}</div>
                  </div>
                  <div className="flow-node-body">
                    <div>
                      {node.inputs.map((inp) => (
                        <div
                          key={inp}
                          className="port-row"
                          style={{ cursor: 'pointer' }}
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={() => handleConnectInput(node.id)}
                          title="Click để nhận kết nối"
                        >
                          <span className="port-dot in" /> {inp}
                        </div>
                      ))}
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      {node.outputs.map((out) => (
                        <div
                          key={out}
                          className="port-row right"
                          style={{ cursor: 'pointer' }}
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={() => setConnectFrom(connectFrom === node.id ? null : node.id)}
                          title="Click để kéo kết nối tới node khác"
                        >
                          {out} <span className="port-dot out" />
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right: Dynamic Node Inspector */}
        <div className="card auto-inspector" style={{ overflowY: 'auto' }}>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>Cấu hình node</div>
          <div className="muted" style={{ fontSize: 12, marginBottom: 12 }}>{selectedNode?.title} ({selectedNode?.type})</div>

          {selectedNode?.type === 'source' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="field">
                <label>Đẩy video từ máy vào luồng</label>
                <label className="btn btn-purple" style={{ justifyContent: 'center', cursor: importingVideo ? 'wait' : 'pointer' }}>
                  <Upload size={13} /> {importingVideo ? 'Đang nạp video...' : 'Chọn file video (.mp4 / .mkv)'}
                  <input
                    type="file"
                    accept="video/*,.mp4,.mkv,.mov,.webm"
                    style={{ display: 'none' }}
                    disabled={importingVideo}
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      setImportingVideo(true);
                      try {
                        const imported = await api.importLocalMedia(file);
                        setFiles((prev) => [imported, ...prev.filter((x) => x.path !== imported.path)]);
                        updateConfig('filePath', imported.path);
                        setLogs((p) => [...p, `✓ Đã nạp video đầu vào: ${imported.name}`]);
                      } catch (err) {
                        setLogs((p) => [...p, `✗ Lỗi nạp video: ${err instanceof Error ? err.message : 'unknown'}`]);
                      } finally {
                        setImportingVideo(false);
                      }
                    }}
                  />
                </label>
              </div>
              <div className="field">
                <label>Hoặc chọn từ Kho tải về</label>
                <select className="select" value={String(selectedNode.config.filePath || '')} onChange={(e) => updateConfig('filePath', e.target.value)}>
                  <option value="">-- Chọn từ Kho tải về --</option>
                  {files.map((f) => <option key={f.path} value={f.path}>{f.name}</option>)}
                </select>
              </div>
            </div>
          )}

          {selectedNode?.type === 'download' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="field">
                <label>URL cần tải (yt-dlp)</label>
                <input className="input" placeholder="https://..." value={String(selectedNode.config.url || '')} onChange={(e) => updateConfig('url', e.target.value)} />
              </div>
              <div className="field">
                <label>Chất lượng</label>
                <select className="select" value={String(selectedNode.config.quality || '1080p')} onChange={(e) => updateConfig('quality', e.target.value)}>
                  <option value="best">Cao nhất</option>
                  <option value="1080p">1080p</option>
                  <option value="720p">720p</option>
                </select>
              </div>
            </div>
          )}

          {selectedNode?.type === 'tts' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="field">
                <label>Engine / Giọng đọc</label>
                <select className="select" value={String(selectedNode.config.provider || 'edge')} onChange={(e) => updateConfig('provider', e.target.value)}>
                  <option value="edge">Edge Neural TTS</option>
                  <option value="capcut">CapCut Review Style</option>
                  <option value="google">Google TTS</option>
                  <option value="clone">Hồ sơ Giọng Clone</option>
                </select>
              </div>
              {selectedNode.config.provider === 'clone' && (
                <div className="field">
                  <label>Hồ sơ Clone</label>
                  <select className="select" value={String(selectedNode.config.voiceProfileId || '')} onChange={(e) => updateConfig('voiceProfileId', e.target.value)}>
                    <option value="">-- Chọn hồ sơ --</option>
                    {voices.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
                  </select>
                </div>
              )}
              <div className="field">
                <label>Ngôn ngữ đọc (bỏ trống = theo bước Dịch trước đó)</label>
                <select className="select" value={String(selectedNode.config.language || '')} onChange={(e) => updateConfig('language', e.target.value)}>
                  <option value="">Theo luồng</option>
                  {LANG_OPTIONS.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
                </select>
                <div className="muted" style={{ fontSize: 11 }}>Giọng tự đổi sang giọng của ngôn ngữ này nếu giọng đang chọn không nói được.</div>
              </div>
              <div className="field">
                <label>Nội dung đọc (bỏ trống = dùng text từ node trước)</label>
                <textarea className="input" rows={4} value={String(selectedNode.config.text || '')} onChange={(e) => updateConfig('text', e.target.value)} />
              </div>
            </div>
          )}

          {selectedNode?.type === 'review' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="field">
                <label>Nhân vật chính</label>
                <input className="input" value={String(selectedNode.config.characterName || '')} onChange={(e) => updateConfig('characterName', e.target.value)} />
              </div>
              <div className="field">
                <label>Ngữ cảnh cốt truyện</label>
                <textarea className="input" rows={3} value={String(selectedNode.config.storyContext || '')} onChange={(e) => updateConfig('storyContext', e.target.value)} />
              </div>
              <div className="field">
                <label>Ngôn ngữ kịch bản & giọng đọc</label>
                <select className="select" value={String(selectedNode.config.language || '')} onChange={(e) => updateConfig('language', e.target.value)}>
                  <option value="">Theo luồng (mặc định Tiếng Việt)</option>
                  {LANG_OPTIONS.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
                </select>
              </div>
            </div>
          )}

          {selectedNode?.type === 'dub' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="field">
                <label>Lồng tiếng sang</label>
                <select className="select" value={String(selectedNode.config.targetLang || '')} onChange={(e) => updateConfig('targetLang', e.target.value)}>
                  <option value="">Theo bước Dịch trước đó</option>
                  {LANG_OPTIONS.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
                </select>
              </div>
              <div className="field">
                <label>Giọng</label>
                <select className="select" value={String(selectedNode.config.voiceProfileId || '')} onChange={(e) => updateConfig('voiceProfileId', e.target.value)}>
                  <option value="">Giọng Neural theo ngôn ngữ (tự chọn)</option>
                  {voices.map((v) => <option key={v.id} value={v.id}>Clone: {v.name}</option>)}
                </select>
              </div>
              <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
                <input type="checkbox" checked={Boolean(selectedNode.config.multiSpeaker)} onChange={(e) => updateConfig('multiSpeaker', e.target.checked)} />
                Nhiều giọng theo người nói
              </label>
              <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
                <input type="checkbox" checked={selectedNode.config.keepBackground !== false} onChange={(e) => updateConfig('keepBackground', e.target.checked)} />
                Giữ nhạc nền gốc (tách giọng)
              </label>
              <div className="muted" style={{ fontSize: 11 }}>
                Dùng lời thoại gốc từ node STT / SRT trước đó (không có thì tự nhận dạng từ video), dịch giữ đúng mốc thời gian rồi tạo giọng khớp từng câu. Bật "Dùng audio ngoài" + "Đốt phụ đề" ở node Chuyển mã để ghép vào video.
              </div>
            </div>
          )}

          {selectedNode?.type === 'translate_srt' && (
            <div className="field">
              <label>Dịch sang ngôn ngữ</label>
              <select className="select" value={String(selectedNode.config.targetLang || 'Vietnamese')} onChange={(e) => updateConfig('targetLang', e.target.value)}>
                <option value="Vietnamese">Tiếng Việt</option>
                {LANG_OPTIONS.filter((l) => l.value !== 'Tiếng Việt').map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
              </select>
            </div>
          )}

          {selectedNode?.type === 'transcode' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="field">
                <label>Độ phân giải / Tỷ lệ</label>
                <select className="select" value={String(selectedNode.config.quality || '1080p')} onChange={(e) => updateConfig('quality', e.target.value)}>
                  <option value="1080p">Full HD (1920x1080)</option>
                  <option value="Shorts / TikTok (9:16)">Shorts / TikTok (1080x1920)</option>
                  <option value="720p">HD (1280x720)</option>
                </select>
              </div>
              <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
                <input type="checkbox" checked={Boolean(selectedNode.config.blurBg)} onChange={(e) => updateConfig('blurBg', e.target.checked)} />
                Nền mờ 9:16 (Blur BG)
              </label>
              <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
                <input type="checkbox" checked={Boolean(selectedNode.config.cheSub)} onChange={(e) => updateConfig('cheSub', e.target.checked)} />
                Che Sub cứng (FFmpeg delogo)
              </label>
              <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
                <input type="checkbox" checked={Boolean(selectedNode.config.burnSrt)} onChange={(e) => updateConfig('burnSrt', e.target.checked)} />
                Đốt phụ đề SRT từ node trước
              </label>
              <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
                <input type="checkbox" checked={Boolean(selectedNode.config.useExternalAudio)} onChange={(e) => updateConfig('useExternalAudio', e.target.checked)} />
                Ghép giọng TTS từ node trước
              </label>
              <label className="row" style={{ gap: 6, fontSize: 12.5, fontWeight: 600 }}>
                <input type="checkbox" checked={Boolean(selectedNode.config.antiReup)} onChange={(e) => updateConfig('antiReup', e.target.checked)} />
                Chống trùng lặp sâu (Anti-Reup Pro)
              </label>
              {Boolean(selectedNode.config.antiReup) && (
                <>
                  <div className="field">
                    <label>Mức Anti-Reup</label>
                    <select className="select" value={String(selectedNode.config.antiReupLevel || 'standard')} onChange={(e) => updateConfig('antiReupLevel', e.target.value)}>
                      <option value="light">Nhẹ (Review / Lồng tiếng)</option>
                      <option value="standard">Tiêu chuẩn (Shorts / TikTok)</option>
                      <option value="aggressive">Mạnh (Phá chuỗi VideoDNA)</option>
                    </select>
                  </div>
                  <label className="row" style={{ gap: 6, fontSize: 12 }}>
                    <input type="checkbox" checked={selectedNode.config.antiReupAudio !== false} onChange={(e) => updateConfig('antiReupAudio', e.target.checked)} />
                    Đổi vân tay âm thanh gốc
                  </label>
                  <label className="row" style={{ gap: 6, fontSize: 12 }}>
                    <input type="checkbox" checked={Boolean(selectedNode.config.antiReupCut)} onChange={(e) => updateConfig('antiReupCut', e.target.checked)} />
                    Cắt nhịp vi mô (~110ms / 4s)
                  </label>
                </>
              )}
            </div>
          )}

          {selectedNode?.type === 'publish' && (() => {
            const cfg = selectedNode.config;
            const platform = String(cfg.platform || (cfg.webhookUrl ? 'webhook' : 'local'));
            const isSocial = platform === 'youtube' || platform === 'facebook' || platform === 'tiktok';
            const accs = publishAccounts.filter((a) => a.platform === platform);
            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="field">
                  <label>Nơi xuất bản</label>
                  <select className="select" value={platform} onChange={(e) => updateConfig('platform', e.target.value)}>
                    <option value="local">Lưu vào thư mục exports/published</option>
                    <option value="webhook">Gửi Webhook (n8n / Make / API riêng)</option>
                    <option value="youtube">Đăng lên YouTube</option>
                    <option value="facebook">Đăng lên Facebook Page</option>
                    <option value="tiktok">Gửi lên TikTok (hộp thư nháp)</option>
                  </select>
                </div>

                {platform === 'webhook' && (
                  <div className="field">
                    <label>Webhook URL</label>
                    <input className="input" placeholder="https://n8n.../webhook/..." value={String(cfg.webhookUrl || '')} onChange={(e) => updateConfig('webhookUrl', e.target.value)} />
                  </div>
                )}

                {isSocial && (
                  <>
                    <div className="field">
                      <label>Tài khoản {PLATFORM_LABEL[platform as PublishPlatform]}</label>
                      <select className="select" value={String(cfg.accountId || '')} onChange={(e) => updateConfig('accountId', e.target.value)}>
                        <option value="">-- Chọn tài khoản --</option>
                        {accs.map((a) => (
                          <option key={a.id} value={a.id}>{a.name}{a.status !== 'connected' ? ' (chưa xác nhận)' : ''}</option>
                        ))}
                      </select>
                      {accs.length === 0 && (
                        <button className="btn" style={{ marginTop: 4 }} onClick={() => setDrawer('accounts')}><KeyRound size={12} /> Thêm tài khoản</button>
                      )}
                    </div>
                    {platform !== 'tiktok' && (
                      <>
                        <div className="field">
                          <label>Tiêu đề ({'{{filename}}'}, {'{{date}}'}, {'{{workflow}}'})</label>
                          <input className="input" placeholder="{{filename}}" value={String(cfg.title || '')} onChange={(e) => updateConfig('title', e.target.value)} />
                        </div>
                        <div className="field">
                          <label>Mô tả (trống = dùng văn bản/kịch bản từ node trước)</label>
                          <textarea className="input" rows={3} value={String(cfg.description || '')} onChange={(e) => updateConfig('description', e.target.value)} />
                        </div>
                      </>
                    )}
                    {platform === 'youtube' && (
                      <>
                        <div className="field">
                          <label>Thẻ (cách nhau bằng dấu phẩy)</label>
                          <input className="input" placeholder="review phim, shorts" value={String(cfg.tags || '')} onChange={(e) => updateConfig('tags', e.target.value)} />
                        </div>
                        <div className="field">
                          <label>Chế độ hiển thị</label>
                          <select className="select" value={String(cfg.privacy || 'private')} onChange={(e) => updateConfig('privacy', e.target.value)}>
                            <option value="private">Riêng tư</option>
                            <option value="unlisted">Không công khai</option>
                            <option value="public">Công khai</option>
                          </select>
                        </div>
                        <div className="field">
                          <label>Ngôn ngữ Video & Âm thanh (YouTube SEO)</label>
                          <select className="select" value={String(cfg.language || '')} onChange={(e) => updateConfig('language', e.target.value)}>
                            <option value="">Theo luồng (tự nhận từ bước Lồng tiếng / Dịch)</option>
                            <option value="es">Español (es-419 • Mỹ Latin / TBN)</option>
                            <option value="pt-BR">Português (pt-BR • Brazil)</option>
                            <option value="en">English (en • US / UK)</option>
                            <option value="vi">Tiếng Việt (vi)</option>
                          </select>
                        </div>
                        <div className="field">
                          <label>Danh mục</label>
                          <select className="select" value={String(cfg.categoryId || '22')} onChange={(e) => updateConfig('categoryId', e.target.value)}>
                            <option value="22">Mọi người & Blog</option>
                            <option value="1">Phim & Hoạt hình</option>
                            <option value="24">Giải trí</option>
                            <option value="20">Trò chơi</option>
                            <option value="10">Âm nhạc</option>
                            <option value="27">Giáo dục</option>
                            <option value="25">Tin tức & Chính trị</option>
                          </select>
                        </div>
                        <div className="field">
                          <label>Ảnh thumbnail (đường dẫn JPG/PNG ≤ 2MB, tùy chọn)</label>
                          <input className="input" value={String(cfg.thumbnailPath || '')} onChange={(e) => updateConfig('thumbnailPath', e.target.value)} />
                        </div>
                        <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
                          <input type="checkbox" checked={Boolean(cfg.madeForKids)} onChange={(e) => updateConfig('madeForKids', e.target.checked)} />
                          Nội dung dành cho trẻ em
                        </label>
                      </>
                    )}
                    <div className="field">
                      <label>Hẹn đăng sau khi chạy (phút, 0 = đăng ngay)</label>
                      <input className="input" type="number" min={0} value={Number(cfg.publishAfterMinutes || 0)} onChange={(e) => updateConfig('publishAfterMinutes', Number(e.target.value))} />
                    </div>
                    <div className="field">
                      <label>Hoặc hẹn giờ cố định</label>
                      <input className="input" type="datetime-local" value={String(cfg.publishAt || '')} onChange={(e) => updateConfig('publishAt', e.target.value)} />
                    </div>
                    <div className="muted" style={{ fontSize: 11.5 }}>
                      {platform === 'youtube' && 'YouTube: video hẹn giờ được tải lên ở chế độ Riêng tư và tự công khai đúng giờ.'}
                      {platform === 'facebook' && 'Facebook: chỉ hẹn được từ 10 phút đến 30 ngày tính từ lúc đăng.'}
                    </div>
                    {platform === 'tiktok' && <TikTokNotice />}
                  </>
                )}

                {platform === 'local' && (
                  <div className="muted" style={{ fontSize: 11.5 }}>Tệp đầu ra cuối cùng sẽ được chép vào thư mục exports/published.</div>
                )}
              </div>
            );
          })()}
        </div>
      </div>

      {/* Bottom Live Log & Output Bar */}
      <div className="bottom-action-bar">
        <div className="muted" style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          <strong style={{ color: 'var(--text)' }}>Nhật ký DAG:</strong> {logs[logs.length - 1]}
        </div>
        <div className="row">
          <select className="select" style={{ maxWidth: 260 }}>
            <option>Đầu ra gần đây ({exportsList.length})</option>
            {exportsList.map((f) => <option key={f.path}>{f.name}</option>)}
          </select>
        </div>
      </div>
    </div>
  );
}
