import { useEffect, useState } from 'react';
import { Film, Music, Image as ImageIcon, Subtitles as SubIcon, BookOpen, Cpu, Palette, Package, Sliders, X, Send } from 'lucide-react';
import { api, HealthResponse } from './api';
import { Sidebar, ModuleId } from './components/Sidebar';
import { ProjectsView } from './components/ProjectsView';
import { DownloaderView } from './components/DownloaderView';
import { MangaDownloaderView } from './components/MangaDownloaderView';
import { LibraryView } from './components/LibraryView';
import { SettingsView } from './components/SettingsView';
import { EditorView } from './components/EditorView';
import { TtsView } from './components/TtsView';
import { SttView } from './components/SttView';
import { SubtitlesView } from './components/SubtitlesView';
import { VoiceCloneView } from './components/VoiceCloneView';
import { ComicsView } from './components/ComicsView';
import { AutomationView } from './components/AutomationView';
import { TasksView } from './components/TasksView';
import { ShortsView } from './components/ShortsView';

const THEMES: Array<'dark' | 'midnight' | 'light'> = ['dark', 'midnight', 'light'];

export default function App() {
  const [active, setActive] = useState<ModuleId>('projects');
  const [libraryTab, setLibraryTab] = useState<'video' | 'audio' | 'image' | 'subtitle'>('video');
  const [activeProjectId, setActiveProjectId] = useState('proj_default');
  const [activeProjectName, setActiveProjectName] = useState('Dự án mới');
  const [editorFile, setEditorFile] = useState('');
  const [comicsFolder, setComicsFolder] = useState('');
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [theme, setTheme] = useState<'dark' | 'midnight' | 'light'>('dark');

  // Global AI MCP Modal
  const [mcpOpen, setMcpOpen] = useState(false);
  const [mcpInput, setMcpInput] = useState('');
  const [mcpBusy, setMcpBusy] = useState(false);
  const [mcpLogs, setMcpLogs] = useState<Array<{ role: 'user' | 'ai'; text: string }>>([
    { role: 'ai', text: 'N3ON AI MCP Online. Thử lệnh: /stats, /list, /clean, /tts <câu>, /translate <câu>, /download <url>.' },
  ]);

  const refreshHealth = async () => {
    try {
      const [h, s] = await Promise.all([api.health(), api.getSettings()]);
      setHealth(h);
      if (s.theme) setTheme(s.theme);
    } catch {
      setHealth(null);
    }
  };

  useEffect(() => {
    refreshHealth();
  }, []);

  const cycleTheme = async () => {
    const next = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];
    setTheme(next);
    try {
      await api.saveSettings({ theme: next });
    } catch {
      // ignore
    }
  };

  const sendMcp = async () => {
    if (!mcpInput.trim() || mcpBusy) return;
    const text = mcpInput.trim();
    setMcpInput('');
    setMcpLogs((p) => [...p, { role: 'user', text }]);
    setMcpBusy(true);
    try {
      const res = await api.assistantChat(text);
      setMcpLogs((p) => [...p, { role: 'ai', text: `[${res.provider}]\n${res.reply}` }]);
    } catch (e) {
      setMcpLogs((p) => [...p, { role: 'ai', text: `Lỗi: ${e instanceof Error ? e.message : 'unknown'}` }]);
    } finally {
      setMcpBusy(false);
    }
  };

  const connected = Boolean(health?.ok);

  return (
    <div className="studio-root" data-theme={theme}>
      {/* Row 1: Title Bar */}
      <header className="topbar-1">
        <div className="row" style={{ gap: 10 }}>
          <div className="brand-badge-sm">N3</div>
          <strong style={{ fontSize: 13.5 }}>N3ON Studio</strong>
          <span className="badge-green">v{health?.version || '2.0'}</span>
          <span className="badge-gold">Unlimited Local</span>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <button className="top-pill purple" onClick={() => setMcpOpen(true)}>
            <Cpu size={13} /> AI MCP
          </button>
          <button className="top-pill" onClick={cycleTheme} title="Đổi giao diện Dark / Midnight / Light">
            <Palette size={13} /> {theme === 'dark' ? 'Dark' : theme === 'midnight' ? 'Midnight' : 'Light'}
          </button>
        </div>
      </header>

      {/* Row 2: Sub Header Bar — 4 Libraries matching Rinachi Studio + Kho manga */}
      <div className="topbar-2">
        <div className="row" style={{ gap: 7 }}>
          <button
            className={`sub-tab blue ${active === 'library' && libraryTab === 'video' ? 'active' : ''}`}
            onClick={() => { setLibraryTab('video'); setActive('library'); }}
          >
            <Film size={13} /> Kho video
          </button>
          <button
            className={`sub-tab purple ${active === 'library' && libraryTab === 'audio' ? 'active' : ''}`}
            onClick={() => { setLibraryTab('audio'); setActive('library'); }}
          >
            <Music size={13} /> Kho âm thanh
          </button>
          <button
            className={`sub-tab green ${active === 'library' && libraryTab === 'image' ? 'active' : ''}`}
            onClick={() => { setLibraryTab('image'); setActive('library'); }}
          >
            <ImageIcon size={13} /> Kho ảnh
          </button>
          <button
            className={`sub-tab amber ${active === 'library' && libraryTab === 'subtitle' ? 'active' : ''}`}
            onClick={() => { setLibraryTab('subtitle'); setActive('library'); }}
          >
            <SubIcon size={13} /> Kho phụ đề
          </button>
          <button className={`sub-tab teal ${active === 'manga_dl' ? 'active' : ''}`} onClick={() => setActive('manga_dl')}>
            <BookOpen size={13} /> Kho manga
          </button>
        </div>
        <div className="row" style={{ gap: 10 }}>
          <button className="sub-tab green" onClick={() => { setLibraryTab('audio'); setActive('library'); }}>
            <Package size={14} /> Tài nguyên
          </button>
          <button className={`sub-tab purple ${active === 'settings' ? 'active' : ''}`} onClick={() => setActive('settings')}>
            <Sliders size={14} /> Thiết lập chung
          </button>
          <span className="conn-status">
            <span className={`dot ${connected ? 'ok' : 'err'}`} />
            {connected ? 'Đã kết nối' : 'Mất kết nối'}
          </span>
        </div>
      </div>

      {/* Main Body */}
      <div className="app-shell">
        <Sidebar active={active} onSelect={setActive} onOpenMcp={() => setMcpOpen(true)} />
        <main className="main-area">
          {active === 'projects' && (
            <ProjectsView
              onOpenEditor={(p) => {
                setActiveProjectId(p.id || 'proj_default');
                setActiveProjectName(p.name || 'Dự án mới');
                setActive('editor');
              }}
            />
          )}
          {active === 'editor' && (
            <EditorView
              projectId={activeProjectId}
              projectName={activeProjectName}
              initialFilePath={editorFile}
              onBack={() => setActive('projects')}
              onOpenSettings={() => setActive('settings')}
            />
          )}
          {active === 'library' && (
            <LibraryView
              initialTab={libraryTab}
              onTabChange={setLibraryTab}
              onSendToEditor={(fp) => {
                setEditorFile(fp);
                setActiveProjectName(fp.split(/[\\/]/).pop() || 'Dự án mới');
                setActive('editor');
              }}
            />
          )}
          {active === 'downloader' && <DownloaderView health={health} onOpenLibrary={() => setActive('library')} />}
          {active === 'manga_dl' && (
            <MangaDownloaderView
              onSendFolderToComics={(dirPath) => {
                setComicsFolder(dirPath);
                setActive('comics');
              }}
            />
          )}
          {active === 'comics' && <ComicsView initialFolder={comicsFolder} />}
          {active === 'tts' && <TtsView />}
          {active === 'stt' && <SttView />}
          {active === 'subtitles' && <SubtitlesView />}
          {active === 'voice_clone' && <VoiceCloneView onOpenSettings={() => setActive('settings')} />}
          {active === 'automation' && <AutomationView />}
          {active === 'tasks' && <TasksView />}
          {active === 'shorts' && <ShortsView />}
          {active === 'settings' && <SettingsView onSaved={refreshHealth} />}
        </main>
      </div>

      {/* Global AI MCP Modal */}
      {mcpOpen && (
        <div className="modal-backdrop" onClick={() => setMcpOpen(false)}>
          <div className="modal-box" style={{ width: 'min(640px, 94vw)', display: 'flex', flexDirection: 'column', gap: 10 }} onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <div className="row" style={{ gap: 8 }}>
                <Cpu size={16} color="#a78bfa" />
                <strong>N3ON AI MCP Assistant</strong>
              </div>
              <button className="btn icon-btn" onClick={() => setMcpOpen(false)}><X size={15} /></button>
            </div>
            <div style={{ maxHeight: 320, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
              {mcpLogs.map((m, i) => (
                <div key={i} style={{ fontSize: 12.5, whiteSpace: 'pre-wrap', padding: '8px 12px', borderRadius: 8, background: m.role === 'user' ? 'rgba(124,58,237,0.22)' : 'rgba(255,255,255,0.05)' }}>
                  <strong>{m.role === 'user' ? 'Operator' : 'MCP'}:</strong> {m.text}
                </div>
              ))}
            </div>
            <div className="row">
              <input
                className="input grow"
                placeholder="Gõ lệnh (/stats, /list, /clean, /tts ...) hoặc hỏi AI..."
                value={mcpInput}
                onChange={(e) => setMcpInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && sendMcp()}
              />
              <button className="btn btn-purple" disabled={mcpBusy} onClick={sendMcp}><Send size={13} /> Gửi</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
