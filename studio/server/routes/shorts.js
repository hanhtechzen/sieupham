// Auto Shorts API: analyse a long video into short clip candidates, then export chosen clips.
const { startShortsAnalysis, listShortsJobsDetailed, getShortsJob, controlShortsJob, exportShorts } = require('../shorts');

module.exports = (app) => {
  app.post('/api/shorts/analyze', (req, res) => {
    try {
      res.status(201).json({ job: startShortsAnalysis(req.body || {}) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/shorts/jobs', (_req, res) => {
    res.json({ jobs: listShortsJobsDetailed() });
  });

  app.get('/api/shorts/jobs/:id', (req, res) => {
    const job = getShortsJob(req.params.id);
    if (!job) return res.status(404).json({ error: 'Không tìm thấy phiên phân tích.' });
    res.json({ job });
  });

  app.post('/api/shorts/jobs/:id/:action', (req, res) => {
    const { id, action } = req.params;
    if (!['cancel', 'retry', 'remove'].includes(action)) {
      return res.status(400).json({ error: 'Hành động không hợp lệ.' });
    }
    try {
      const ok = controlShortsJob(id, action);
      if (!ok) return res.status(404).json({ error: 'Không tìm thấy tác vụ hoặc không áp dụng được hành động này.' });
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/shorts/export', async (req, res) => {
    try {
      res.status(201).json(await exportShorts(req.body || {}));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
};
