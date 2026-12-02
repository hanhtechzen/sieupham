import { useEffect, useState } from 'react';
import { FolderOpen, Plus, RefreshCw, Search, Trash2 } from 'lucide-react';
import { api, StudioProject } from '../api';

interface Props {
  onOpenEditor: (project: StudioProject) => void;
}

export function ProjectsView({ onOpenEditor }: Props) {
  const [projects, setProjects] = useState<StudioProject[]>([]);
  const [query, setQuery] = useState('');
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');

  const load = async () => {
    try {
      const res = await api.listProjects();
      setProjects(res.projects);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleCreate = async () => {
    const name = window.prompt('Tên dự án mới:', `Dự án ${projects.length + 1}`);
    if (!name || !name.trim()) return;
    await api.createProject(name.trim());
    load();
  };

  const handleDelete = async (id: string) => {
    await api.deleteProject(id);
    load();
  };

  const filtered = projects.filter((p) => p.name.toLowerCase().includes(query.toLowerCase()));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div className="page-header">
        <h1 className="page-title" style={{ fontSize: 24 }}>Dự án</h1>
        <div className="row">
          <button className="btn" onClick={() => onOpenEditor(projects[0] || { id: 'quick', name: 'Mở từ tệp', path: '', createdAt: '' })}>
            <FolderOpen size={15} /> Mở từ tệp
          </button>
          <button className="btn btn-lavender" onClick={handleCreate}>
            <Plus size={15} /> Tạo dự án
          </button>
        </div>
      </div>

      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div className="row" style={{ gap: 8 }}>
          <span style={{ fontWeight: 600 }}>Gần đây</span>
          <span className="pill">{filtered.length}</span>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <div className="search-wrap">
            <Search size={14} className="muted" />
            <input
              className="search-input"
              placeholder="Tìm dự án..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <button className="btn icon-btn" onClick={load} title="Làm mới">
            <RefreshCw size={14} />
          </button>
          <div className="segmented">
            <button className={viewMode === 'list' ? 'active' : ''} onClick={() => setViewMode('list')}>
              Danh sách
            </button>
            <button className={viewMode === 'grid' ? 'active' : ''} onClick={() => setViewMode('grid')}>
              Lưới
            </button>
          </div>
        </div>
      </div>

      <div className={viewMode === 'grid' ? 'project-grid' : 'list'}>
        {filtered.map((proj) => (
          <div key={proj.id} className="project-card">
            <div className="project-left">
              <div className="project-thumb">
                <span>N3</span>
              </div>
              <div>
                <div style={{ fontWeight: 700, fontSize: 15 }}>{proj.name}</div>
                <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                  {new Date(proj.createdAt).toLocaleString('vi-VN')}
                </div>
                <div className="muted" style={{ fontSize: 11.5, marginTop: 2, opacity: 0.8 }}>
                  {proj.path}
                </div>
              </div>
            </div>
            <div className="row">
              <button className="btn" onClick={() => onOpenEditor(proj)}>
                <FolderOpen size={14} /> Mở dự án
              </button>
              <button className="btn icon-btn" onClick={() => handleDelete(proj.id)} title="Xóa dự án">
                <Trash2 size={14} />
              </button>
            </div>
          </div>
        ))}
        {filtered.length === 0 && <div className="muted">Không tìm thấy dự án nào.</div>}
      </div>
    </div>
  );
}
