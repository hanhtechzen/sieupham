const { readGlossary, upsertEntry, deleteEntry, importEntries } = require('../glossary');

module.exports = (app) => {
  app.get('/api/glossary', (_req, res) => {
    res.json({ entries: readGlossary() });
  });

  app.post('/api/glossary', (req, res) => {
    try {
      res.status(201).json(upsertEntry(req.body || {}));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/glossary/:id', (req, res) => {
    res.json({ ok: deleteEntry(req.params.id) });
  });

  app.post('/api/glossary/import', (req, res) => {
    try {
      const { entries, text, replace } = req.body || {};
      res.json(importEntries(entries || text || '', { replace: Boolean(replace) }));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
};
