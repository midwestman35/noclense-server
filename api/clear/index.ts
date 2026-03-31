import type { VercelRequest, VercelResponse } from '@vercel/node';
import { deleteSession } from '../../src/lib/db.js';
import { deleteBlobsByPrefix } from '../../src/lib/blob.js';

export const config = { maxDuration: 30 };

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  try {
    const { sessionId } = req.body;
    if (!sessionId) {
      res.status(400).json({ error: 'sessionId is required' });
      return;
    }

    const deletedLogs = await deleteSession(sessionId);
    let deletedBlobs = 0;
    try {
      deletedBlobs = await deleteBlobsByPrefix(`logs/${sessionId}`);
    } catch {
      // Non-critical
    }

    res.json({ success: true, deletedLogs, deletedBlobs });
  } catch (err) {
    res.status(500).json({ error: 'Clear failed', details: String(err) });
  }
}
