import type { VercelRequest, VercelResponse } from '@vercel/node';
import { queryLogs, type LogQueryParams } from '../../src/lib/db.js';

export const config = { maxDuration: 30 };

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  try {
    const params: LogQueryParams = {
      sessionId: req.query.sessionId as string | undefined,
      offset: parseInt(req.query.offset as string) || 0,
      limit: parseInt(req.query.limit as string) || 1000,
      level: req.query.level as string | undefined,
      component: req.query.component as string | undefined,
      callId: req.query.callId as string | undefined,
      reportId: req.query.reportId as string | undefined,
      operatorId: req.query.operatorId as string | undefined,
      extensionId: req.query.extensionId as string | undefined,
      stationId: req.query.stationId as string | undefined,
      cncId: req.query.cncId as string | undefined,
      messageId: req.query.messageId as string | undefined,
      fileName: req.query.fileName as string | undefined,
      search: req.query.search as string | undefined,
      startTime: req.query.startTime ? parseInt(req.query.startTime as string) : undefined,
      endTime: req.query.endTime ? parseInt(req.query.endTime as string) : undefined,
    };
    if (req.query.isSip !== undefined) params.isSip = req.query.isSip === 'true';

    const result = await queryLogs(params);
    res.json({ logs: result.logs, total: result.total, offset: params.offset, limit: params.limit });
  } catch (err) {
    res.status(500).json({ error: 'Query failed', details: String(err) });
  }
}
