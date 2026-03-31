import type { VercelRequest, VercelResponse } from '@vercel/node';
import { listSessions, getSession, deleteSession } from '../../src/lib/db.js';
import { deleteBlobsByPrefix } from '../../src/lib/blob.js';

export const config = { maxDuration: 30 };

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method === 'GET') {
    try {
      // Check if a specific session ID is requested via query param
      const id = req.query.id as string | undefined;
      if (id) {
        const session = await getSession(id);
        if (!session) {
          res.status(404).json({ error: 'Session not found' });
          return;
        }
        res.json(session);
        return;
      }

      const limit = parseInt(req.query.limit as string) || 50;
      const offset = parseInt(req.query.offset as string) || 0;
      const result = await listSessions(limit, offset);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: 'Failed to list sessions' });
    }
    return;
  }

  if (req.method === 'DELETE') {
    try {
      const sessionId = req.query.id as string;
      if (!sessionId) {
        res.status(400).json({ error: 'id query param is required' });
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
      res.status(500).json({ error: 'Failed to delete session' });
    }
    return;
  }

  res.status(405).json({ error: 'Method not allowed' });
}
