// Publish accounts (YouTube OAuth / Facebook Page token / TikTok token) + publish queue endpoints.
const {
  enqueuePublish,
  listPublishJobs,
  getPublishJob,
  controlPublishJob,
  testAccount,
  accounts,
  youtube,
} = require('../publishers');

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function resultPage(ok, message) {
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>N3ON Studio</title>
<style>body{font-family:system-ui,Segoe UI,sans-serif;background:#0b0e16;color:#e5e7eb;display:flex;align-items:center;justify-content:center;height:100vh;margin:0}
.box{max-width:520px;padding:28px 32px;border-radius:14px;background:#141927;border:1px solid #273046}
h1{font-size:20px;margin:0 0 10px;color:${ok ? '#4ade80' : '#f87171'}}p{line-height:1.5;margin:0}</style></head>
<body><div class="box"><h1>${ok ? 'Kết nối YouTube thành công' : 'Kết nối YouTube thất bại'}</h1><p>${escapeHtml(message)}</p>
<p style="margin-top:12px;opacity:.7">Bạn có thể đóng tab này và quay lại N3ON Studio.</p></div></body></html>`;
}

module.exports = (app) => {
  app.get('/api/publish/accounts', (_req, res) => {
    res.json({ accounts: accounts.listAccounts() });
  });

  app.post('/api/publish/accounts', (req, res) => {
    try {
      res.status(201).json(accounts.upsertAccount(req.body || {}));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.put('/api/publish/accounts/:id', (req, res) => {
    try {
      if (!accounts.getAccount(req.params.id)) return res.status(404).json({ error: 'Không tìm thấy tài khoản.' });
      res.json(accounts.upsertAccount({ ...(req.body || {}), id: req.params.id }));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/publish/accounts/:id', (req, res) => {
    res.json(accounts.deleteAccount(req.params.id));
  });

  app.post('/api/publish/accounts/:id/test', async (req, res) => {
    try {
      const out = await testAccount(req.params.id);
      res.json({ ...out, account: accounts.publicView(accounts.getAccount(req.params.id)) });
    } catch (err) {
      res.status(400).json({ error: err.message, account: accounts.publicView(accounts.getAccount(req.params.id)) });
    }
  });

  // OAuth (installed app, loopback redirect to this server).
  app.post('/api/publish/youtube/oauth/start', (req, res) => {
    try {
      const port = req.socket.localPort || Number(process.env.PORT || 3847);
      const redirectUri = `http://127.0.0.1:${port}/api/publish/youtube/callback`;
      res.json(youtube.startOAuth(String(req.body?.accountId || ''), redirectUri));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/publish/youtube/callback', async (req, res) => {
    try {
      const acc = await youtube.finishOAuth({
        state: String(req.query.state || ''),
        code: String(req.query.code || ''),
        error: req.query.error ? String(req.query.error) : '',
      });
      res.type('html').send(resultPage(true, acc.channelTitle ? `Đã liên kết kênh "${acc.channelTitle}".` : 'Đã lưu quyền truy cập Google.'));
    } catch (err) {
      res.status(400).type('html').send(resultPage(false, err.message));
    }
  });

  // Publish queue
  app.post('/api/publish', (req, res) => {
    try {
      res.status(201).json(enqueuePublish({ ...(req.body || {}), source: { kind: 'manual' } }));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/publish/jobs', (_req, res) => {
    res.json({ jobs: listPublishJobs() });
  });

  app.get('/api/publish/jobs/:id', (req, res) => {
    const job = getPublishJob(req.params.id);
    if (!job) return res.status(404).json({ error: 'Không tìm thấy tác vụ đăng.' });
    res.json(job);
  });

  app.post('/api/publish/jobs/:id/:action', (req, res) => {
    const job = controlPublishJob(req.params.id, req.params.action);
    if (!job) return res.status(404).json({ error: 'Không tìm thấy tác vụ hoặc hành động không hợp lệ.' });
    res.json(job);
  });
};
