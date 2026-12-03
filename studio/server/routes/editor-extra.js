const { listPresets, getPreset, createPreset, updatePreset, deletePreset, pickPresetValues } = require('../presets');
const { startDocExport, startBatchExport, primeSourceInfo } = require('../editor');

module.exports = (app) => {
  // ----- Export presets ("Mẫu xuất") -----
  app.get('/api/editor/presets', (_req, res) => {
    res.json({ presets: listPresets() });
  });

  app.post('/api/editor/presets', (req, res) => {
    try {
      res.status(201).json(createPreset(req.body || {}));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.put('/api/editor/presets/:id', (req, res) => {
    try {
      const updated = updatePreset(req.params.id, req.body || {});
      if (!updated) return res.status(404).json({ error: 'Không tìm thấy mẫu xuất.' });
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/editor/presets/:id', (req, res) => {
    try {
      const ok = deletePreset(req.params.id);
      if (!ok) return res.status(404).json({ error: 'Không tìm thấy mẫu xuất.' });
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // ----- Single export from the editor document (same mapping as batch export) -----
  // body: { inputPath, doc: <EditorView docState>, flags?: { voiceLayerOff, subLayerHidden, durationSec }, outputSuffix? }
  app.post('/api/editor/export-doc', async (req, res) => {
    try {
      const { inputPath, doc, flags, outputSuffix } = req.body || {};
      if (!inputPath) return res.status(400).json({ error: 'Chưa chọn video nguồn.' });
      await primeSourceInfo(String(inputPath)); // probe off the event loop before building
      res.status(201).json(startDocExport({ inputPath, doc: doc || {}, flags: flags || {}, outputSuffix }));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // ----- Batch export -----
  // body: { items: [{ inputPath, outputSuffix? }] | inputPaths: string[], presetId?: string, values?: object, outputSuffix?: string }
  app.post('/api/editor/batch-export', async (req, res) => {
    try {
      const body = req.body || {};
      let values;
      if (body.presetId) {
        const preset = getPreset(String(body.presetId));
        if (!preset) return res.status(404).json({ error: 'Không tìm thấy mẫu xuất.' });
        values = preset.values;
      } else {
        values = pickPresetValues(body.values || {});
      }
      const items = Array.isArray(body.items) ? body.items : Array.isArray(body.inputPaths) ? body.inputPaths : [];
      // Probe every source asynchronously (a few at a time) so building N jobs never blocks the server.
      const paths = items.map((it) => String(typeof it === 'string' ? it : it?.inputPath || '')).filter(Boolean);
      for (let i = 0; i < paths.length; i += 4) {
        await Promise.all(paths.slice(i, i + 4).map((p) => primeSourceInfo(p)));
      }
      const result = startBatchExport({ items, values, outputSuffix: body.outputSuffix || '' });
      res.status(result.jobs.length ? 201 : 400).json(
        result.jobs.length ? result : { ...result, error: result.errors[0]?.error || 'Không có video hợp lệ để xuất.' }
      );
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
};
