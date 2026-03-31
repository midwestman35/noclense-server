import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createSession, getSession } from '../src/lib/db.js';

export const config = { maxDuration: 15 };

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  try {
    const { sessionId, sessionName, ticketId, ticketSource } = req.body;

    let session;
    if (sessionId) {
      session = await getSession(sessionId);
      if (!session) {
        res.status(404).json({ error: `Session ${sessionId} not found` });
        return;
      }
    } else {
      session = await createSession(sessionName, ticketId, ticketSource);
    }

    // Client will use @vercel/blob client upload directly.
    // This endpoint just creates/validates the session.
    res.json({ sessionId: session.id });
  } catch (err) {
    res.status(500).json({ error: 'Upload session creation failed', details: String(err) });
  }
}
