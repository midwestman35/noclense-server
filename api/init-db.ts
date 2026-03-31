import type { VercelRequest, VercelResponse } from '@vercel/node';
import { initDatabase } from '../src/lib/db.js';

export const config = { maxDuration: 30 };

export default async function handler(_req: VercelRequest, res: VercelResponse) {
  try {
    await initDatabase();
    res.json({ success: true, message: 'Database initialized' });
  } catch (err) {
    res.status(500).json({ error: 'Database init failed', details: String(err) });
  }
}
