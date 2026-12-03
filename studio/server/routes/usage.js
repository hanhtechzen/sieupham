const { getUsageSummary, updatePrices, resetUsage, DEFAULT_PRICES } = require('../usage');

module.exports = (app) => {
  // Aggregated AI usage + estimated cost for the last N days (default 30).
  app.get('/api/usage', (req, res) => {
    try {
      res.json(getUsageSummary({ days: Number(req.query.days) || 30 }));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/usage/prices', (_req, res) => {
    res.json({ defaults: DEFAULT_PRICES, overrides: getUsageSummary({ days: 1 }).prices.overrides });
  });

  // { prices?: { 'provider/model' | 'provider/*': { input?, output?, perKChars?, perMinute? } | null }, monthlyBudgetUsd?: number }
  app.post('/api/usage/prices', (req, res) => {
    try {
      res.json(updatePrices(req.body || {}));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Reset recorded usage (price overrides and budget are kept).
  app.delete('/api/usage', (_req, res) => {
    res.json(resetUsage());
  });
};
