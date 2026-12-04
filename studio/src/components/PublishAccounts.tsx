import { useEffect, useState } from 'react';
import { CheckCircle2, ExternalLink, KeyRound, Pencil, Plus, RotateCcw, Square, Trash2, Upload, X } from 'lucide-react';
import {
  automationExtra,
  openExternalUrl,
  PublishAccount,
  PublishAccountInput,
  PublishJob,
  PublishPlatform,
} from '../api/automationExtra';

export const PLATFORM_LABEL: Record<PublishPlatform, string> = { youtube: 'YouTube', facebook: 'Facebook Page', tiktok: 'TikTok' };
const PLATFORM_COLOR: Record<PublishPlatform, string> = { youtube: '#b91c1c', facebook: '#1d4ed8', tiktok: '#0f172a' };
const STATUS_LABEL: Record<PublishJob['status'], string> = {
  queued: 'Chờ',
  running: 'Đang tải lên',
  done: 'Xong',
  error: 'Lỗi',
  cancelled: 'Đã hủy',
};

const errMsg = (e: unknown) => (e instanceof Error ? e.message : 'Lỗi không xác định');
const mb = (n: number) => `${(n / 1048576).toFixed(1)} MB`;

export function TikTokNotice() {
  return (
    <div className="info-callout" style={{ fontSize: 11.5, lineHeight: 1.5 }}>
      <strong>Lưu ý TikTok:</strong> cần ứng dụng TikTok Developer <em>của riêng bạn</em> đã được duyệt Content Posting API
      và access token có scope <code>video.upload</code>. Chế độ này tải video vào <strong>hộp thư nháp</strong> trong app TikTok —
      bạn mở app TikTok để hoàn tất đăng. TikTok không có hẹn giờ cho chế độ này: N3ON giữ tác vụ trên máy và chỉ tải lên khi
      tới giờ hẹn (máy phải đang bật).
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------------------------

export function PublishAccountsPanel({ onChanged }: { onChanged?: (accounts: PublishAccount[]) => void }) {
  const [accounts, setAccounts] = useState<PublishAccount[]>([]);
  const [form, setForm] = useState<PublishAccountInput | null>(null);
  const [msg, setMsg] = useState('');
  const [busyId, setBusyId] = useState('');
  const [authLink, setAuthLink] = useState('');

  const load = async () => {
    try {
      const list = (await automationExtra.listPublishAccounts()).accounts;
      setAccounts(list);
      onChanged?.(list);
    } catch (e) {
      setMsg(errMsg(e));
    }
  };

  useEffect(() => {
    load();
  }, []);

  // While waiting for the Google consent screen, refresh until the account turns "connected".
  useEffect(() => {
    if (!authLink) return;
    const t = setInterval(load, 3000);
    const stop = setTimeout(() => setAuthLink(''), 10 * 60 * 1000);
    return () => {
      clearInterval(t);
      clearTimeout(stop);
    };
  }, [authLink]);

  const set = <K extends keyof PublishAccountInput>(k: K, v: PublishAccountInput[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));

  const save = async () => {
    if (!form) return;
    try {
      const acc = await automationExtra.savePublishAccount(form);
      setForm(null);
      setMsg(`Đã lưu tài khoản "${acc.name}".`);
      await load();
      if (acc.platform === 'youtube' && !acc.hasRefreshToken) connectGoogle(acc.id);
    } catch (e) {
      setMsg(errMsg(e));
    }
  };

  const connectGoogle = async (id: string) => {
    try {
      const { authUrl } = await automationExtra.startYoutubeOAuth(id);
      setAuthLink(authUrl);
      openExternalUrl(authUrl);
      setMsg('Đã mở trang đăng nhập Google. Sau khi cấp quyền, trạng thái sẽ tự cập nhật.');
    } catch (e) {
      setMsg(errMsg(e));
    }
  };

  const test = async (id: string) => {
    setBusyId(id);
    try {
      const r = await automationExtra.testPublishAccount(id);
      setMsg(`Kết nối OK: ${r.account.statusMessage}`);
    } catch (e) {
      setMsg(`Kiểm tra thất bại: ${errMsg(e)}`);
    } finally {
      setBusyId('');
      load();
    }
  };

  const remove = async (a: PublishAccount) => {
    if (!window.confirm(`Xóa tài khoản "${a.name}"? Token đã lưu sẽ bị xóa khỏi máy.`)) return;
    await automationExtra.deletePublishAccount(a.id);
    load();
  };

  const subtitle = (a: PublishAccount) => {
    if (a.platform === 'youtube') return a.channelTitle ? `Kênh: ${a.channelTitle}` : `Client ID: ${a.clientId.slice(0, 18)}…`;
    if (a.platform === 'facebook') return `Page ${a.pageName || a.pageId}`;
    return a.displayName ? `@${a.displayName}` : 'Access token đã lưu';
  };

  return (
    <div className="card" style={{ maxHeight: 380, overflowY: 'auto' }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2 className="card-title" style={{ margin: 0 }}><KeyRound size={15} /> Tài khoản đăng ({accounts.length})</h2>
        <div className="row" style={{ gap: 4 }}>
          {(['youtube', 'facebook', 'tiktok'] as PublishPlatform[]).map((p) => (
            <button key={p} className="btn" onClick={() => { setForm({ platform: p, name: '' }); setMsg(''); }}>
              <Plus size={12} /> {PLATFORM_LABEL[p]}
            </button>
          ))}
        </div>
      </div>
      {msg && <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>{msg}</div>}
      {authLink && (
        <div className="muted" style={{ fontSize: 11.5, marginTop: 4, wordBreak: 'break-all' }}>
          Nếu trình duyệt chưa mở, hãy mở liên kết này: <a href={authLink} target="_blank" rel="noreferrer">{authLink.slice(0, 90)}…</a>{' '}
          <button className="btn" style={{ padding: '1px 6px' }} onClick={() => navigator.clipboard?.writeText(authLink)}>Sao chép</button>
        </div>
      )}

      {form && (
        <div className="card" style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <strong>{form.id ? 'Sửa' : 'Thêm'} tài khoản {PLATFORM_LABEL[form.platform as PublishPlatform]}</strong>
            <button className="btn icon-btn" onClick={() => setForm(null)}><X size={13} /></button>
          </div>
          <div className="field">
            <label>Tên hiển thị</label>
            <input className="input" value={form.name || ''} onChange={(e) => set('name', e.target.value)} />
          </div>
          {form.platform === 'youtube' && (
            <>
              <div className="info-callout" style={{ fontSize: 11.5, lineHeight: 1.5 }}>
                Tạo OAuth Client loại <strong>Desktop app</strong> trong Google Cloud Console (bật YouTube Data API v3) rồi dán Client ID / Secret.
                N3ON dùng địa chỉ chuyển hướng <code>http://127.0.0.1:&lt;cổng&gt;/api/publish/youtube/callback</code> (PKCE). Nếu app đang ở
                chế độ Testing, thêm tài khoản Google của bạn vào Test users (refresh token của chế độ này hết hạn sau 7 ngày).
              </div>
              <div className="field">
                <label>OAuth Client ID</label>
                <input className="input" value={form.clientId || ''} onChange={(e) => set('clientId', e.target.value)} placeholder="xxxx.apps.googleusercontent.com" />
              </div>
              <div className="field">
                <label>OAuth Client Secret {form.id && '(để trống = giữ nguyên)'}</label>
                <input className="input" type="password" value={form.clientSecret || ''} onChange={(e) => set('clientSecret', e.target.value)} />
              </div>
            </>
          )}
          {form.platform === 'facebook' && (
            <>
              <div className="info-callout" style={{ fontSize: 11.5, lineHeight: 1.5 }}>
                Dán <strong>Page Access Token</strong> (quyền pages_manage_posts, pages_read_engagement, publish_video). Nên dùng token dài hạn
                lấy từ token người dùng dài hạn để không phải dán lại thường xuyên.
              </div>
              <div className="field">
                <label>Page ID</label>
                <input className="input" value={form.pageId || ''} onChange={(e) => set('pageId', e.target.value)} />
              </div>
              <div className="field">
                <label>Page Access Token {form.id && '(để trống = giữ nguyên)'}</label>
                <input className="input" type="password" value={form.pageToken || ''} onChange={(e) => set('pageToken', e.target.value)} />
              </div>
              <div className="field">
                <label>Phiên bản Graph API (tùy chọn)</label>
                <input className="input" placeholder="v23.0" value={form.graphVersion || ''} onChange={(e) => set('graphVersion', e.target.value)} />
              </div>
            </>
          )}
          {form.platform === 'tiktok' && (
            <>
              <TikTokNotice />
              <div className="field">
                <label>Access Token (scope video.upload) {form.id && '(để trống = giữ nguyên)'}</label>
                <input className="input" type="password" value={form.accessToken || ''} onChange={(e) => set('accessToken', e.target.value)} />
              </div>
              <div className="muted" style={{ fontSize: 11.5 }}>Tùy chọn — để tự làm mới token khi hết hạn (24 giờ):</div>
              <div className="row" style={{ gap: 6 }}>
                <input className="input grow" placeholder="Client key" value={form.clientKey || ''} onChange={(e) => set('clientKey', e.target.value)} />
                <input className="input grow" type="password" placeholder="Client secret" value={form.clientSecret || ''} onChange={(e) => set('clientSecret', e.target.value)} />
                <input className="input grow" type="password" placeholder="Refresh token" value={form.refreshToken || ''} onChange={(e) => set('refreshToken', e.target.value)} />
              </div>
            </>
          )}
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="btn" onClick={() => setForm(null)}>Hủy</button>
            <button className="btn btn-purple" onClick={save}>{form.platform === 'youtube' && !form.id ? 'Lưu & kết nối Google' : 'Lưu'}</button>
          </div>
        </div>
      )}

      <div className="list" style={{ marginTop: 8 }}>
        {accounts.map((a) => (
          <div key={a.id} className="list-item" style={{ alignItems: 'flex-start' }}>
            <div style={{ minWidth: 0 }}>
              <span className="pill" style={{ background: PLATFORM_COLOR[a.platform], color: '#fff' }}>{PLATFORM_LABEL[a.platform]}</span>{' '}
              <strong>{a.name}</strong>{' '}
              <span className={a.status === 'connected' ? 'ok-text' : a.status === 'error' ? 'err-text' : 'muted'} style={{ fontSize: 11.5 }}>
                {a.status === 'connected' ? '● Đã kết nối' : a.status === 'error' ? '● Lỗi' : '● Chưa xác nhận'}
              </span>
              <div className="muted" style={{ fontSize: 11.5 }}>{subtitle(a)}</div>
              {a.statusMessage && <div className="muted" style={{ fontSize: 11.5 }}>{a.statusMessage}</div>}
            </div>
            <div className="row" style={{ gap: 4, flexShrink: 0 }}>
              {a.platform === 'youtube' && (
                <button className="btn" onClick={() => connectGoogle(a.id)}>{a.hasRefreshToken ? 'Kết nối lại' : 'Kết nối Google'}</button>
              )}
              <button className="btn" disabled={busyId === a.id} onClick={() => test(a.id)}><CheckCircle2 size={12} /> Kiểm tra</button>
              <button
                className="btn"
                title="Sửa"
                onClick={() => setForm({ id: a.id, platform: a.platform, name: a.name, clientId: a.clientId, pageId: a.pageId, graphVersion: a.graphVersion, clientKey: a.clientKey })}
              >
                <Pencil size={12} />
              </button>
              <button className="btn danger" title="Xóa" onClick={() => remove(a)}><Trash2 size={12} /></button>
            </div>
          </div>
        ))}
        {accounts.length === 0 && <div className="muted">Chưa có tài khoản nào. Thêm YouTube, Facebook Page hoặc TikTok để đăng tự động.</div>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Publish history (+ manual upload)
// ---------------------------------------------------------------------------------------------

interface HistoryProps {
  accounts: PublishAccount[];
  files: Array<{ name: string; path: string }>;
}

export function PublishHistoryPanel({ accounts, files }: HistoryProps) {
  const [jobs, setJobs] = useState<PublishJob[]>([]);
  const [msg, setMsg] = useState('');
  const [expanded, setExpanded] = useState('');
  const [manual, setManual] = useState<{ accountId: string; filePath: string; title: string; description: string; privacy: 'public' | 'unlisted' | 'private'; language: string; publishAt: string } | null>(null);

  const load = async () => {
    try {
      setJobs((await automationExtra.listPublishJobs()).jobs);
    } catch {
      // ignore transient errors while polling
    }
  };

  useEffect(() => {
    load();
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, []);

  const control = async (id: string, action: 'cancel' | 'retry' | 'remove') => {
    try {
      await automationExtra.controlPublishJob(id, action);
      load();
    } catch (e) {
      setMsg(errMsg(e));
    }
  };

  const submitManual = async () => {
    if (!manual) return;
    const acc = accounts.find((a) => a.id === manual.accountId);
    if (!acc) return setMsg('Chọn tài khoản đăng.');
    try {
      await automationExtra.publish({
        platform: acc.platform,
        accountId: acc.id,
        filePath: manual.filePath,
        title: manual.title,
        description: manual.description,
        privacy: manual.privacy,
        language: manual.language || undefined,
        audioLanguage: manual.language || undefined,
        publishAt: manual.publishAt ? new Date(manual.publishAt).toISOString() : undefined,
      });
      setManual(null);
      setMsg('Đã đưa vào hàng đợi đăng.');
      load();
    } catch (e) {
      setMsg(errMsg(e));
    }
  };

  const manualAcc = accounts.find((a) => a.id === manual?.accountId);

  return (
    <div className="card" style={{ maxHeight: 380, overflowY: 'auto' }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2 className="card-title" style={{ margin: 0 }}><Upload size={15} /> Lịch sử đăng ({jobs.length})</h2>
        <button
          className="btn btn-purple"
          disabled={accounts.length === 0}
          onClick={() => setManual({ accountId: accounts[0]?.id || '', filePath: files[0]?.path || '', title: '{{filename}}', description: '', privacy: 'private', language: 'es', publishAt: '' })}
        >
          <Plus size={12} /> Đăng tệp
        </button>
      </div>
      {msg && <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>{msg}</div>}

      {manual && (
        <div className="card" style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="row" style={{ gap: 6 }}>
            <select className="select grow" value={manual.accountId} onChange={(e) => setManual({ ...manual, accountId: e.target.value })}>
              {accounts.map((a) => <option key={a.id} value={a.id}>{PLATFORM_LABEL[a.platform]} • {a.name}</option>)}
            </select>
            <select className="select grow" value={manual.filePath} onChange={(e) => setManual({ ...manual, filePath: e.target.value })}>
              <option value="">-- Chọn video --</option>
              {files.map((f) => <option key={f.path} value={f.path}>{f.name}</option>)}
            </select>
          </div>
          <input className="input" placeholder="Hoặc dán đường dẫn tệp video" value={manual.filePath} onChange={(e) => setManual({ ...manual, filePath: e.target.value })} />
          {manualAcc?.platform !== 'tiktok' && (
            <>
              <input className="input" placeholder="Tiêu đề ({{filename}}, {{date}})" value={manual.title} onChange={(e) => setManual({ ...manual, title: e.target.value })} />
              <textarea className="input" rows={2} placeholder="Mô tả" value={manual.description} onChange={(e) => setManual({ ...manual, description: e.target.value })} />
            </>
          )}
          <div className="row" style={{ gap: 6 }}>
            {manualAcc?.platform === 'youtube' && (
              <>
                <select className="select" value={manual.privacy} onChange={(e) => setManual({ ...manual, privacy: e.target.value as 'public' | 'unlisted' | 'private' })}>
                  <option value="private">Riêng tư</option>
                  <option value="unlisted">Không công khai</option>
                  <option value="public">Công khai</option>
                </select>
                <select className="select" value={manual.language} onChange={(e) => setManual({ ...manual, language: e.target.value })} title="Ngôn ngữ âm thanh & tiêu đề gửi lên YouTube API">
                  <option value="es">Ngôn ngữ: ES (Mỹ Latin)</option>
                  <option value="pt-BR">Ngôn ngữ: PT-BR (Brazil)</option>
                  <option value="en">Ngôn ngữ: EN (US/UK)</option>
                  <option value="vi">Ngôn ngữ: VI (Việt Nam)</option>
                </select>
              </>
            )}
            <label className="muted" style={{ fontSize: 12 }}>Hẹn giờ:</label>
            <input className="input" type="datetime-local" value={manual.publishAt} onChange={(e) => setManual({ ...manual, publishAt: e.target.value })} />
          </div>
          {manualAcc?.platform === 'tiktok' && <TikTokNotice />}
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="btn" onClick={() => setManual(null)}>Hủy</button>
            <button className="btn btn-purple" disabled={!manual.filePath || !manual.accountId} onClick={submitManual}>Đưa vào hàng đợi</button>
          </div>
        </div>
      )}

      <div className="list" style={{ marginTop: 8 }}>
        {jobs.map((j) => (
          <div key={j.id} className="list-item" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <div style={{ minWidth: 0, cursor: 'pointer' }} onClick={() => setExpanded(expanded === j.id ? '' : j.id)}>
                <span className="pill" style={{ background: PLATFORM_COLOR[j.platform], color: '#fff' }}>{j.platformLabel}</span>{' '}
                <strong>{j.title}</strong>{' '}
                <span className={j.status === 'done' ? 'ok-text' : j.status === 'error' ? 'err-text' : 'muted'} style={{ fontSize: 11.5 }}>{STATUS_LABEL[j.status]}</span>
                <div className="muted" style={{ fontSize: 11.5 }}>
                  {j.detail}{j.bytesTotal ? ` • ${mb(j.bytesSent)} / ${mb(j.bytesTotal)}` : ''}{j.attempts > 1 ? ` • lần thử ${j.attempts}/${j.maxAttempts}` : ''}
                </div>
              </div>
              <div className="row" style={{ gap: 4, flexShrink: 0 }}>
                {j.url && <button className="btn" title="Mở liên kết" onClick={() => openExternalUrl(j.url)}><ExternalLink size={12} /></button>}
                {(j.status === 'queued' || j.status === 'running') && <button className="btn" title="Hủy" onClick={() => control(j.id, 'cancel')}><Square size={12} /></button>}
                {(j.status === 'error' || j.status === 'cancelled') && <button className="btn" title="Thử lại" onClick={() => control(j.id, 'retry')}><RotateCcw size={12} /> Thử lại</button>}
                <button className="btn danger" title="Xóa khỏi danh sách" onClick={() => control(j.id, 'remove')}><Trash2 size={12} /></button>
              </div>
            </div>
            {(j.status === 'running' || j.status === 'queued') && (
              <div className="progress-bar"><div className="progress-fill" style={{ width: `${j.progress}%` }} /></div>
            )}
            {j.url && <div style={{ fontSize: 11.5 }}><a href={j.url} target="_blank" rel="noreferrer" onClick={(e) => { e.preventDefault(); openExternalUrl(j.url); }}>{j.url}</a></div>}
            {j.error && j.status !== 'done' && <div className="err-text" style={{ fontSize: 11.5 }}>{j.error}</div>}
            {expanded === j.id && (
              <pre className="muted" style={{ fontSize: 11, whiteSpace: 'pre-wrap', margin: '4px 0 0' }}>{j.logs.join('\n')}</pre>
            )}
          </div>
        ))}
        {jobs.length === 0 && <div className="muted">Chưa có tác vụ đăng nào.</div>}
      </div>
    </div>
  );
}
