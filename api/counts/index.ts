import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getCounts, type CountType } from '../../src/lib/db.js';

export const config = { maxDuration: 30 };

const VALID_TYPES: CountType[] = ['file', 'callId', 'report', 'operator', 'extension', 'station', 'cnc', 'messageId', 'messageType'];

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  try {
    const type = req.query.type as string;
    if (!type || !VALID_TYPES.includes(type as CountType)) {
      res.status(400).json({ error: `type must be one of: ${VALID_TYPES.join(', ')}` });
      return;
    }
    const sessionId = req.query.sessionId as string | undefined;
    const counts = await getCounts(type as CountType, sessionId);
    res.json({ counts });
  } catch (err) {
    res.status(500).json({ error: 'Counts query failed', details: String(err) });
  }
}
