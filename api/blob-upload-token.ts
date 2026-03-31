import type { VercelRequest, VercelResponse } from '@vercel/node';
import { handleClientUpload } from '../src/lib/blob.js';

export const config = { maxDuration: 30 };

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  try {
    const result = await handleClientUpload(req.body, req as unknown as Request);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: 'Blob upload token failed', details: String(err) });
  }
}
