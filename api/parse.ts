import type { VercelRequest, VercelResponse } from '@vercel/node';
import { parseAndInsert } from '../src/lib/parser.js';
import { updateSessionMeta, queryLogs, getSession } from '../src/lib/db.js';
import { deleteBlob } from '../src/lib/blob.js';

// Pro plan: up to 300s. Set to 300 for large file parsing.
export const config = { maxDuration: 300, memory: 3008 };

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  try {
    const { blobUrl, sessionId, fileName, fileColor } = req.body;

    if (!blobUrl || !sessionId || !fileName) {
      res.status(400).json({ error: 'blobUrl, sessionId, and fileName are required' });
      return;
    }

    const session = await getSession(sessionId);
    if (!session) {
      res.status(404).json({ error: `Session ${sessionId} not found` });
      return;
    }

    console.log(`[Parse] Starting: ${fileName} (session ${sessionId})`);
    const startTime = Date.now();

    const result = await parseAndInsert(blobUrl, sessionId, fileName, fileColor || '#3b82f6');

    // Update session metadata
    const fileNames = [...new Set([...session.fileNames, fileName])];
    const totalLogs = session.totalLogs + result.count;

    const { logs: firstLog } = await queryLogs({ sessionId, limit: 1, offset: 0 });
    const { logs: lastLog } = await queryLogs({ sessionId, limit: 1, offset: Math.max(0, totalLogs - 1) });

    const dateRangeStart = firstLog[0]?.timestamp || Date.now();
    const dateRangeEnd = lastLog[0]?.timestamp || Date.now();

    await updateSessionMeta(sessionId, fileNames, totalLogs, dateRangeStart, dateRangeEnd);

    // Clean up blob after parsing
    try {
      await deleteBlob(blobUrl);
      console.log(`[Parse] Cleaned up blob: ${blobUrl}`);
    } catch (cleanupErr) {
      console.warn(`[Parse] Failed to clean up blob: ${blobUrl}`, cleanupErr);
    }

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log(`[Parse] Complete: ${result.count} entries from ${fileName} in ${elapsed}s`);

    res.json({
      success: true,
      count: result.count,
      sourceType: result.sourceType,
      sessionId,
      elapsed: `${elapsed}s`,
    });
  } catch (err) {
    console.error('[Parse] Failed:', err);
    res.status(500).json({ error: 'Parse failed', details: String(err) });
  }
}
