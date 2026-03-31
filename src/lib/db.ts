/**
 * Database layer for noclense-server (Vercel / Neon Serverless)
 *
 * Uses @neondatabase/serverless for HTTP-based PostgreSQL queries.
 * Schema extended from ServerLense with sessions table and new correlation fields.
 */

import { neon, type NeonQueryFunction } from '@neondatabase/serverless';
import { logger } from './logger.js';
import type { LogEntry, Session, CorrelationCount, TimelineBucket } from './types.js';

let sqlInstance: NeonQueryFunction<false, false> | null = null;

function getSql(): NeonQueryFunction<false, false> {
  if (!sqlInstance) {
    const connStr = process.env.POSTGRES_URL || process.env.DATABASE_URL;
    if (!connStr) {
      throw new Error('POSTGRES_URL or DATABASE_URL environment variable is required');
    }
    sqlInstance = neon(connStr);
  }
  return sqlInstance;
}

export async function initDatabase(): Promise<void> {
  const sql = getSql();

  await sql`
    CREATE TABLE IF NOT EXISTS sessions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name VARCHAR(255),
      ticket_id VARCHAR(255),
      ticket_source VARCHAR(50),
      file_names TEXT[] DEFAULT '{}',
      total_logs INTEGER DEFAULT 0,
      date_range_start BIGINT,
      date_range_end BIGINT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS logs (
      id SERIAL PRIMARY KEY,
      session_id UUID REFERENCES sessions(id) ON DELETE CASCADE,
      timestamp BIGINT NOT NULL,
      raw_timestamp VARCHAR(255),
      level VARCHAR(10) NOT NULL,
      component VARCHAR(255),
      display_component VARCHAR(255),
      message TEXT,
      display_message TEXT,
      payload TEXT,
      type VARCHAR(50) DEFAULT 'LOG',
      is_sip BOOLEAN DEFAULT FALSE,
      sip_method VARCHAR(255),
      file_name VARCHAR(255),
      file_color VARCHAR(7),
      call_id VARCHAR(255),
      report_id VARCHAR(255),
      operator_id VARCHAR(255),
      extension_id VARCHAR(255),
      station_id VARCHAR(255),
      message_type VARCHAR(100),
      cnc_id VARCHAR(255),
      message_id VARCHAR(255),
      source_type VARCHAR(50) DEFAULT 'unknown',
      has_embedding BOOLEAN DEFAULT FALSE,
      sip_from TEXT,
      sip_to TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;

  const indexes = [
    'CREATE INDEX IF NOT EXISTS idx_logs_session_id ON logs(session_id)',
    'CREATE INDEX IF NOT EXISTS idx_logs_timestamp ON logs(timestamp)',
    'CREATE INDEX IF NOT EXISTS idx_logs_file_name ON logs(file_name)',
    'CREATE INDEX IF NOT EXISTS idx_logs_call_id ON logs(call_id)',
    'CREATE INDEX IF NOT EXISTS idx_logs_component ON logs(component)',
    'CREATE INDEX IF NOT EXISTS idx_logs_level ON logs(level)',
    'CREATE INDEX IF NOT EXISTS idx_logs_is_sip ON logs(is_sip)',
    'CREATE INDEX IF NOT EXISTS idx_logs_report_id ON logs(report_id)',
    'CREATE INDEX IF NOT EXISTS idx_logs_operator_id ON logs(operator_id)',
    'CREATE INDEX IF NOT EXISTS idx_logs_extension_id ON logs(extension_id)',
    'CREATE INDEX IF NOT EXISTS idx_logs_station_id ON logs(station_id)',
    'CREATE INDEX IF NOT EXISTS idx_logs_cnc_id ON logs(cnc_id)',
    'CREATE INDEX IF NOT EXISTS idx_logs_message_id ON logs(message_id)',
    'CREATE INDEX IF NOT EXISTS idx_logs_message_type ON logs(message_type)',
  ];

  for (const idx of indexes) {
    await sql(idx);
  }

  // Full-text search index (separate because template literal syntax differs)
  await sql`
    CREATE INDEX IF NOT EXISTS idx_logs_message_fts ON logs
    USING GIN(to_tsvector('english', COALESCE(message, '') || ' ' || COALESCE(payload, '')))
  `;

  logger.info('Database initialized successfully');
}

// --- Session operations ---

export async function createSession(name?: string, ticketId?: string, ticketSource?: string): Promise<Session> {
  const sql = getSql();
  const result = await sql`
    INSERT INTO sessions (name, ticket_id, ticket_source)
    VALUES (${name || null}, ${ticketId || null}, ${ticketSource || null})
    RETURNING *
  `;
  return mapSessionRow(result[0]);
}

export async function getSession(id: string): Promise<Session | null> {
  const sql = getSql();
  const result = await sql`SELECT * FROM sessions WHERE id = ${id}`;
  return result[0] ? mapSessionRow(result[0]) : null;
}

export async function listSessions(limit = 50, offset = 0): Promise<{ sessions: Session[]; total: number }> {
  const sql = getSql();
  const [dataResult, countResult] = await Promise.all([
    sql`SELECT * FROM sessions ORDER BY created_at DESC LIMIT ${limit} OFFSET ${offset}`,
    sql`SELECT COUNT(*) as total FROM sessions`,
  ]);
  return {
    sessions: dataResult.map(mapSessionRow),
    total: parseInt(String(countResult[0].total), 10),
  };
}

export async function updateSessionMeta(
  sessionId: string,
  fileNames: string[],
  totalLogs: number,
  dateRangeStart: number,
  dateRangeEnd: number
): Promise<void> {
  const sql = getSql();
  await sql`
    UPDATE sessions SET
      file_names = ${fileNames as unknown as string},
      total_logs = ${totalLogs},
      date_range_start = ${dateRangeStart},
      date_range_end = ${dateRangeEnd},
      updated_at = NOW()
    WHERE id = ${sessionId}
  `;
}

export async function deleteSession(sessionId: string): Promise<number> {
  const sql = getSql();
  const countResult = await sql`SELECT COUNT(*) as c FROM logs WHERE session_id = ${sessionId}`;
  const deleted = parseInt(String(countResult[0].c), 10);
  await sql`DELETE FROM sessions WHERE id = ${sessionId}`;
  return deleted;
}

// --- Log operations ---

export async function insertLogBatch(sessionId: string, logs: LogEntry[]): Promise<void> {
  if (logs.length === 0) return;
  const sql = getSql();

  // Neon serverless uses tagged template literals, so we build a raw SQL query
  // for batch inserts (more efficient than individual inserts)
  const columns = [
    'session_id', 'timestamp', 'raw_timestamp', 'level', 'component',
    'display_component', 'message', 'display_message', 'payload', 'type',
    'is_sip', 'sip_method', 'file_name', 'file_color', 'call_id',
    'report_id', 'operator_id', 'extension_id', 'station_id',
    'message_type', 'cnc_id', 'message_id', 'source_type', 'has_embedding',
    'sip_from', 'sip_to',
  ];
  const colCount = columns.length;

  const values: unknown[] = [];
  const placeholders: string[] = [];

  for (let i = 0; i < logs.length; i++) {
    const log = logs[i];
    const base = i * colCount;
    const row: string[] = [];
    for (let j = 1; j <= colCount; j++) {
      row.push(`$${base + j}`);
    }
    placeholders.push(`(${row.join(',')})`);

    values.push(
      sessionId, log.timestamp, log.rawTimestamp, log.level, log.component,
      log.displayComponent, log.message, log.displayMessage, log.payload, log.type || 'LOG',
      log.isSip || false, log.sipMethod || null, log.fileName || null, log.fileColor || null, log.callId || null,
      log.reportId || null, log.operatorId || null, log.extensionId || null, log.stationId || null,
      log.messageType || null, log.cncID || null, log.messageID || null, log.sourceType || 'unknown', log.hasEmbedding || false,
      log.sipFrom || null, log.sipTo || null,
    );
  }

  const query = `INSERT INTO logs (${columns.join(',')}) VALUES ${placeholders.join(',')}`;
  await sql(query, values);
}

export interface LogQueryParams {
  sessionId?: string;
  offset?: number;
  limit?: number;
  level?: string;
  component?: string;
  callId?: string;
  reportId?: string;
  operatorId?: string;
  extensionId?: string;
  stationId?: string;
  cncId?: string;
  messageId?: string;
  fileName?: string;
  isSip?: boolean;
  search?: string;
  startTime?: number;
  endTime?: number;
}

export async function queryLogs(params: LogQueryParams): Promise<{ logs: LogEntry[]; total: number }> {
  const conditions: string[] = [];
  const values: unknown[] = [];
  let paramIndex = 1;

  function addCondition(sqlFragment: string, value: unknown) {
    conditions.push(sqlFragment.replace('?', `$${paramIndex}`));
    values.push(value);
    paramIndex++;
  }

  if (params.sessionId) addCondition('session_id = ?', params.sessionId);
  if (params.level) addCondition('level = ?', params.level.toUpperCase());
  if (params.component) addCondition('component ILIKE ?', `%${params.component}%`);
  if (params.callId) addCondition('call_id = ?', params.callId);
  if (params.reportId) addCondition('report_id = ?', params.reportId);
  if (params.operatorId) addCondition('operator_id = ?', params.operatorId);
  if (params.extensionId) addCondition('extension_id = ?', params.extensionId);
  if (params.stationId) addCondition('station_id = ?', params.stationId);
  if (params.cncId) addCondition('cnc_id = ?', params.cncId);
  if (params.messageId) addCondition('message_id = ?', params.messageId);
  if (params.fileName) addCondition('file_name = ?', params.fileName);
  if (params.isSip !== undefined) addCondition('is_sip = ?', params.isSip);
  if (params.startTime) addCondition('timestamp >= ?', params.startTime);
  if (params.endTime) addCondition('timestamp <= ?', params.endTime);

  if (params.search) {
    conditions.push(`to_tsvector('english', COALESCE(message, '') || ' ' || COALESCE(payload, '')) @@ plainto_tsquery('english', $${paramIndex})`);
    values.push(params.search);
    paramIndex++;
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const limit = Math.min(params.limit || 1000, 10000);
  const offset = params.offset || 0;

  const sql = getSql();
  const [dataResult, countResult] = await Promise.all([
    sql(`SELECT * FROM logs ${where} ORDER BY timestamp ASC LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`, [...values, limit, offset]),
    sql(`SELECT COUNT(*) as total FROM logs ${where}`, values),
  ]);

  return {
    logs: dataResult.map(mapLogRow),
    total: parseInt(String(countResult[0].total), 10),
  };
}

export type CountType = 'file' | 'callId' | 'report' | 'operator' | 'extension' | 'station' | 'cnc' | 'messageId' | 'messageType';

const countColumnMap: Record<CountType, string> = {
  file: 'file_name',
  callId: 'call_id',
  report: 'report_id',
  operator: 'operator_id',
  extension: 'extension_id',
  station: 'station_id',
  cnc: 'cnc_id',
  messageId: 'message_id',
  messageType: 'message_type',
};

export async function getCounts(type: CountType, sessionId?: string): Promise<CorrelationCount[]> {
  const sql = getSql();
  const column = countColumnMap[type];
  if (!column) throw new Error(`Invalid count type: ${type}`);

  const query = sessionId
    ? `SELECT ${column} as value, COUNT(*) as count FROM logs WHERE ${column} IS NOT NULL AND ${column} != '' AND session_id = $1 GROUP BY ${column} ORDER BY count DESC LIMIT 500`
    : `SELECT ${column} as value, COUNT(*) as count FROM logs WHERE ${column} IS NOT NULL AND ${column} != '' GROUP BY ${column} ORDER BY count DESC LIMIT 500`;

  const result = sessionId ? await sql(query, [sessionId]) : await sql(query);

  return result.map((r: Record<string, unknown>) => ({
    value: String(r.value),
    count: parseInt(String(r.count), 10),
  }));
}

export async function getTimeline(
  startTime: number,
  endTime: number,
  sessionId?: string,
  bucketSize = 60
): Promise<TimelineBucket[]> {
  const sql = getSql();
  const bucketMs = bucketSize * 1000;

  const query = sessionId
    ? `SELECT (timestamp / $1) * $1 as bucket_ts, COUNT(*) as total,
       COUNT(*) FILTER (WHERE level = 'ERROR') as error_count,
       COUNT(*) FILTER (WHERE level = 'WARN') as warn_count,
       COUNT(*) FILTER (WHERE level = 'INFO') as info_count,
       COUNT(*) FILTER (WHERE level = 'DEBUG') as debug_count,
       COUNT(*) FILTER (WHERE is_sip = true) as sip_count
       FROM logs WHERE timestamp >= $2 AND timestamp <= $3 AND session_id = $4
       GROUP BY bucket_ts ORDER BY bucket_ts ASC`
    : `SELECT (timestamp / $1) * $1 as bucket_ts, COUNT(*) as total,
       COUNT(*) FILTER (WHERE level = 'ERROR') as error_count,
       COUNT(*) FILTER (WHERE level = 'WARN') as warn_count,
       COUNT(*) FILTER (WHERE level = 'INFO') as info_count,
       COUNT(*) FILTER (WHERE level = 'DEBUG') as debug_count,
       COUNT(*) FILTER (WHERE is_sip = true) as sip_count
       FROM logs WHERE timestamp >= $2 AND timestamp <= $3
       GROUP BY bucket_ts ORDER BY bucket_ts ASC`;

  const params = sessionId
    ? [bucketMs, startTime, endTime, sessionId]
    : [bucketMs, startTime, endTime];

  const result = await sql(query, params);

  return result.map((r: Record<string, unknown>) => ({
    timestamp: parseInt(String(r.bucket_ts), 10),
    total: parseInt(String(r.total), 10),
    error: parseInt(String(r.error_count), 10),
    warn: parseInt(String(r.warn_count), 10),
    info: parseInt(String(r.info_count), 10),
    debug: parseInt(String(r.debug_count), 10),
    sip: parseInt(String(r.sip_count), 10),
  }));
}

export async function clearSessionLogs(sessionId: string): Promise<number> {
  return deleteSession(sessionId);
}

export async function healthCheck(): Promise<{ connected: boolean; logCount: number }> {
  try {
    const sql = getSql();
    const result = await sql`SELECT COUNT(*) as c FROM logs`;
    return { connected: true, logCount: parseInt(String(result[0].c), 10) };
  } catch {
    return { connected: false, logCount: 0 };
  }
}

// --- Row mappers ---

function mapSessionRow(row: Record<string, unknown>): Session {
  return {
    id: row.id as string,
    name: row.name as string | undefined,
    ticketId: row.ticket_id as string | undefined,
    ticketSource: row.ticket_source as 'zendesk' | 'jira' | undefined,
    fileNames: (row.file_names as string[]) || [],
    totalLogs: (row.total_logs as number) || 0,
    dateRange: row.date_range_start
      ? { start: Number(row.date_range_start), end: Number(row.date_range_end) }
      : undefined,
    createdAt: row.created_at as Date,
    updatedAt: row.updated_at as Date,
  };
}

function mapLogRow(row: Record<string, unknown>): LogEntry {
  return {
    id: row.id as number,
    timestamp: Number(row.timestamp),
    rawTimestamp: (row.raw_timestamp as string) || '',
    level: (row.level as LogEntry['level']) || 'INFO',
    component: (row.component as string) || '',
    displayComponent: (row.display_component as string) || '',
    message: (row.message as string) || '',
    displayMessage: (row.display_message as string) || '',
    payload: (row.payload as string) || '',
    type: (row.type as 'LOG' | 'JSON') || 'LOG',
    isSip: (row.is_sip as boolean) || false,
    sipMethod: row.sip_method as string | null,
    callId: row.call_id as string | undefined,
    reportId: row.report_id as string | undefined,
    operatorId: row.operator_id as string | undefined,
    extensionId: row.extension_id as string | undefined,
    stationId: row.station_id as string | undefined,
    sipFrom: row.sip_from as string | undefined,
    sipTo: row.sip_to as string | undefined,
    messageType: row.message_type as string | undefined,
    cncID: row.cnc_id as string | undefined,
    messageID: row.message_id as string | undefined,
    fileName: row.file_name as string | undefined,
    fileColor: row.file_color as string | undefined,
    sourceType: row.source_type as LogEntry['sourceType'],
    hasEmbedding: (row.has_embedding as boolean) || false,
  };
}
