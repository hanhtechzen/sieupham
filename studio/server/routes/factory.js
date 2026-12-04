// One-Click Reup Factory API routes (Auto-Shorts + AI Dubbing + Multi-layer Anti-Reup Edit + 15-Step Kit + Publish).
const { startFactoryRun, listFactoryRuns, getFactoryRun, controlFactoryRun } = require('../factory');

module.exports = (app) => {
  app.get('/api/factory/runs', (_req, res) => {
    res.json({ runs: listFactoryRuns() });
  });

  app.get('/api/factory/runs/:id', (req, res) => {
    const run = getFactoryRun(req.params.id);
    if (!run) return res.status(404).json({ error: 'Không tìm thấy phiên sản xuất 1-Click.' });
    res.json({ run });
  });

  app.post('/api/factory/run', (req, res) => {
    try {
      res.status(201).json({ run: startFactoryRun(req.body || {}) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/factory/runs/:id/:action', (req, res) => {
    const { id, action } = req.params;
    if (!['cancel', 'remove'].includes(action)) {
      return res.status(400).json({ error: 'Hành động không hợp lệ.' });
    }
    const out = controlFactoryRun(id, action);
    if (!out) return res.status(404).json({ error: 'Không tìm thấy phiên sản xuất.' });
    res.json(out);
  });
};
