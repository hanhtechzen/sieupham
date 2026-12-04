// Title / description / hashtag suggestions and thumbnail generation.
const { suggestMetadata, extractThumbnailCandidates, renderThumbnail, renameSeoMediaFile } = require('../metadata');

module.exports = (app) => {
  app.post('/api/metadata/suggest', async (req, res) => {
    try {
      res.json(await suggestMetadata(req.body || {}));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/metadata/rename-seo', (req, res) => {
    try {
      res.json(renameSeoMediaFile(req.body || {}));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/metadata/thumbnail-candidates', async (req, res) => {
    try {
      res.json(await extractThumbnailCandidates(req.body || {}));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/metadata/thumbnail', async (req, res) => {
    try {
      res.status(201).json(await renderThumbnail(req.body || {}));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
};
