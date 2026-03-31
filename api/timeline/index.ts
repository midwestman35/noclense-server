import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getTimeline } from '../../src/lib/db.js';

export const config = { maxDuration: 30 };

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  try {
    const startTime = parseInt(req.query.startTime as string);
    const endTime = parseInt(req.query.endTime as string);
    if (!startTime || !endTime) {
      res.status(400).json({ error: 'startTime and endTime are required' });
      return;
    }
    const sessionId = req.query.sessionId as string | undefined;
    const bucketSize = parseInt(req.query.bucketSize as string) || 60;
    const buckets = await getTimeline(startTime, endTime, sessionId, bucketSize);
    res.json({ buckets });
  } catch (err) {
    res.status(500).json({ error: 'Timeline query failed', details: String(err) });
  }
}
