import 'dotenv/config';
import express from 'express';
import { validateDatabaseConfig } from '../server/db.ts';
import { runScheduledMonitoringCycle } from '../server/monitoring.ts';
import { loadSsmSecretsIfConfigured } from '../server/secrets.ts';

const PORT = Number(process.env.PORT) || 8080;

async function startMonitorServer() {
  await loadSsmSecretsIfConfigured();
  validateDatabaseConfig();

  const app = express();
  app.use(express.json({ limit: '256kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      mode: 'scheduled-monitor',
      timestamp: new Date().toISOString(),
    });
  });

  app.post('/_internal/monitor', async (_req, res) => {
    try {
      const summary = await runScheduledMonitoringCycle();
      console.log('[monitor-lambda] cycle completed:', JSON.stringify(summary));
      if (summary.errors > 0 && summary.evaluated === 0 && summary.totalMonitored > 0) {
        res.status(500).json(summary);
        return;
      }
      res.json(summary);
    } catch (err) {
      console.error('[monitor-lambda] cycle error:', (err as Error).message || err);
      res.status(500).json({ error: (err as Error).message || 'Scheduled monitoring failed.' });
    }
  });

  app.listen(PORT, '127.0.0.1', () => {
    console.log(`KOHRA SAATHI monitor worker listening on http://127.0.0.1:${PORT}`);
  });
}

startMonitorServer().catch((err) => {
  console.error('Failed to start scheduled monitor worker:', err);
  process.exit(1);
});
