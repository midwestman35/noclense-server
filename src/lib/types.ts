/**
 * Shared types for noclense-server
 * Aligned with NocLense client LogEntry interface
 */

export type LogLevel = 'INFO' | 'DEBUG' | 'ERROR' | 'WARN';
export type LogSourceType = 'apex' | 'datadog' | 'homer' | 'unknown';

export interface LogEntry {
  id?: number;
  timestamp: number;
  rawTimestamp: string;
  level: LogLevel;
  component: string;
  displayComponent: string;
  message: string;
  displayMessage: string;
  payload: string;
  type: 'LOG' | 'JSON';
  isSip: boolean;
  sipMethod?: string | null;
  callId?: string;
  reportId?: string;
  operatorId?: string;
  extensionId?: string;
  stationId?: string;
  sipFrom?: string;
  sipTo?: string;
  messageType?: string;
  cncID?: string;
  messageID?: string;
  fileName?: string;
  fileColor?: string;
  sourceType?: LogSourceType;
  hasEmbedding?: boolean;
  // Pre-computed lowercase for server-side filtering
  _messageLower?: string;
  _componentLower?: string;
  _payloadLower?: string;
  _callIdLower?: string;
}

export interface Session {
  id: string;
  name?: string;
  ticketId?: string;
  ticketSource?: 'zendesk' | 'jira';
  fileNames: string[];
  totalLogs: number;
  dateRange?: { start: number; end: number };
  createdAt: Date;
  updatedAt: Date;
}

export interface PaginatedResponse<T> {
  data: T[];
  total: number;
  offset: number;
  limit: number;
}

export interface CorrelationCount {
  value: string;
  count: number;
}

export interface TimelineBucket {
  timestamp: number;
  total: number;
  error: number;
  warn: number;
  info: number;
  debug: number;
  sip: number;
}
