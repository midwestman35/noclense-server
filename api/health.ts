import type { VercelRequest, VercelResponse } from '@vercel/node';
import { healthCheck as dbHealth } from '../src/lib/db.js';
import { healthCheck as blobHealth } from '../src/lib/blob.js';

export const config = { maxDuration: 10 };

export default async function handler(_req: VercelRequest, res: VercelResponse) {
  const [db, blob] = await Promise.all([dbHealth(), blobHealth()]);
  const status = db.connected && blob ? 'ok' : 'degraded';

  res.status(status === 'ok' ? 200 : 503).json({
    status,
    database: { connected: db.connected, logCount: db.logCount },
    blob: { connected: blob },
    timestamp: new Date().toISOString(),
  });
}
