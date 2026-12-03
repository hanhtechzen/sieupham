// Workflow schedules: CRUD + run-now + toggle. Requiring ../scheduler starts the scheduler loop.
const {
  listSchedules,
  createSchedule,
  updateSchedule,
  deleteSchedule,
  toggleSchedule,
  runScheduleNow,
} = require('../scheduler');

module.exports = (app) => {
  app.get('/api/schedules', (_req, res) => {
    res.json({ schedules: listSchedules() });
  });

  app.post('/api/schedules', (req, res) => {
    try {
      res.status(201).json(createSchedule(req.body || {}));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.put('/api/schedules/:id', (req, res) => {
    try {
      const s = updateSchedule(req.params.id, req.body || {});
      if (!s) return res.status(404).json({ error: 'Không tìm thấy lịch chạy.' });
      res.json(s);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/schedules/:id', (req, res) => {
    res.json(deleteSchedule(req.params.id));
  });

  app.post('/api/schedules/:id/run-now', (req, res) => {
    try {
      const s = runScheduleNow(req.params.id);
      if (!s) return res.status(404).json({ error: 'Không tìm thấy lịch chạy.' });
      res.json(s);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/schedules/:id/toggle', (req, res) => {
    const s = toggleSchedule(req.params.id, req.body?.enabled);
    if (!s) return res.status(404).json({ error: 'Không tìm thấy lịch chạy.' });
    res.json(s);
  });
};
