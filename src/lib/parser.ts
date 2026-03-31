/**
 * Server-side streaming log parser for noclense-server
 *
 * Ported from ServerLense lib/parser.ts with key improvements:
 * - True streaming via Vercel Blob fetch
 * - New correlation fields: cncID, messageID, messageType
 * - Log level normalization (NocLense client parity)
 * - SIP response code level detection
 *
 * Supports: Original Apex, ISO Date, Homer SIP, Datadog CSV
 */

import type { LogEntry, LogLevel } from './types.js';
import { cleanupLogEntry } from './messageCleanup.js';
import { streamBlobLines, getBlobContent, getBlobSize } from './blob.js';
import { insertLogBatch } from './db.js';
import { logger } from './logger.js';

// --- Log level normalization (from NocLense client parser) ---

function normalizeLogLevel(level: string): LogLevel {
  const upper = level.toUpperCase().trim();
  if (['ERROR', 'ERR', 'CRITICAL', 'FATAL', 'SEVERE', 'FAILURE', 'FAIL'].includes(upper)) return 'ERROR';
  if (['WARN', 'WARNING', 'CAUTION'].includes(upper)) return 'WARN';
  if (['DEBUG', 'TRACE', 'VERBOSE', 'FINE', 'FINER', 'FINEST'].includes(upper)) return 'DEBUG';
  if (upper.includes('ERR') || upper.includes('FATAL') || upper.includes('CRIT')) return 'ERROR';
  if (upper.includes('WARN')) return 'WARN';
  if (upper.includes('DEBUG') || upper.includes('TRACE')) return 'DEBUG';
  return 'INFO';
}

function getSipResponseLevel(sipMethod: string | null | undefined): LogLevel | null {
  if (!sipMethod) return null;
  const codeMatch = sipMethod.match(/^(\d{3})/);
  if (!codeMatch) return null;
  const code = parseInt(codeMatch[1], 10);
  if (code >= 400 && code < 500) return 'WARN';
  if (code >= 500) return 'ERROR';
  return null;
}

// --- Correlation ID extraction ---

const CORRELATION_PATTERNS = {
  callId: [/callId[=:]\s*([^\s;,\[\]\(\)]+)/i, /Call-ID:\s*([^\s]+)/i],
  reportId: [/report(?:ID|Id|_id)[=:]\s*(\d+)/i, /"reportID"\s*:\s*(\d+)/],
  operatorId: [/operator(?:ID|Id|_id)[=:]\s*([^\s;,\[\]\(\)]+)/i],
  extensionId: [/extensionID:\s*(?:Optional\[)?(\d+)\]?/i],
  stationId: [/stationId[=:]\s*([^\s;,\[\]\(\)]+)/i],
  cncID: [/cncID[=:]\s*([^\s;,\[\]\(\)]+)/i, /"cncID"\s*:\s*"([^"]+)"/],
  messageID: [/messageID[=:]\s*([^\s;,\[\]\(\)]+)/i, /"messageID"\s*:\s*"([^"]+)"/],
} as const;

function extractCorrelationIds(log: LogEntry): void {
  const searchText = `${log.message} ${log.payload || ''}`;

  const logRecord = log as unknown as Record<string, unknown>;
  for (const [field, patterns] of Object.entries(CORRELATION_PATTERNS)) {
    if (logRecord[field]) continue;
    for (const pattern of patterns) {
      const match = searchText.match(pattern);
      if (match) {
        logRecord[field] = match[1].trim();
        break;
      }
    }
  }

  // Derive stationId from extensionId if missing
  if (log.extensionId && !log.stationId && log.extensionId.length > 2) {
    log.stationId = log.extensionId.substring(2);
  }
}

// --- Message type detection ---

function detectMessageType(log: LogEntry): string | undefined {
  const msg = log.message.toLowerCase();
  const payload = (log.payload || '').toLowerCase();
  const combined = msg + ' ' + payload;

  if (combined.includes('messageType') || combined.includes('"messagetype"')) {
    const match = combined.match(/"messageType"\s*:\s*(\d+)/i);
    if (match) return `type_${match[1]}`;
  }
  if (log.isSip) return 'SIP';
  if (combined.includes('websocket') || combined.includes('web socket')) return 'WebSocket';
  if (combined.includes('rtp metric') || combined.includes('candidate-pair')) return 'RTP';
  if (combined.includes('nlpconversation') || combined.includes('reportnlp')) return 'NLP';
  return undefined;
}

// --- Payload / SIP processing (from ServerLense) ---

function processLogPayload(log: LogEntry): void {
  const trimmedPayload = log.payload?.trim() || '';

  // JSON parsing
  if (trimmedPayload.startsWith('{') && trimmedPayload.endsWith('}')) {
    try {
      const json = JSON.parse(trimmedPayload);
      log.type = 'JSON';

      if (json.reportNLPConversation?.reportID) {
        log.reportId = String(json.reportNLPConversation.reportID);
      }
      if (json.recipientsClientIDs?.length > 0) {
        log.operatorId = json.recipientsClientIDs[0];
      }
      if (json.operatorID) log.operatorId = json.operatorID;
      if (json.extensionID) {
        log.extensionId = String(json.extensionID);
        if (log.extensionId.length > 2) log.stationId = log.extensionId.substring(2);
      }
      if (json.messageID) log.messageID = json.messageID;
      if (json.cncID) log.cncID = json.cncID;
      if (json.messageType !== undefined) log.messageType = `type_${json.messageType}`;
    } catch {
      // Not valid JSON
    }
  }

  // Regex-based correlation extraction
  extractCorrelationIds(log);

  // SIP detection
  if (log.payload?.includes('SIP/2.0') || log.message.toLowerCase().includes('sip')) {
    log.isSip = true;

    const firstLine = log.payload?.split('\n')[0] || '';
    const responseMatch = firstLine.match(/^SIP\/2\.0\s+(\d{3})\s+(.*)/i);
    if (responseMatch) {
      log.sipMethod = `${responseMatch[1]} ${responseMatch[2]}`;
    } else {
      const requestMatch = firstLine.match(/^([A-Z]+)\s+sip:.*SIP\/2\.0/i);
      if (requestMatch) {
        log.sipMethod = requestMatch[1];
      } else {
        const knownMethods = ['INVITE', 'ACK', 'BYE', 'CANCEL', 'OPTIONS', 'REGISTER', 'PRACK', 'UPDATE', 'SUBSCRIBE', 'NOTIFY', 'REFER', 'INFO', 'MESSAGE', 'PUBLISH'];
        for (const m of knownMethods) {
          if (firstLine.toUpperCase().includes(m)) {
            log.sipMethod = m;
            break;
          }
        }
      }
    }

    // Override level based on SIP response code
    const sipLevel = getSipResponseLevel(log.sipMethod);
    if (sipLevel) log.level = sipLevel;

    // Extract Call-ID, From, To
    const callIdMatch = log.payload?.match(/Call-ID:\s*(.+)/i);
    if (callIdMatch) log.callId = callIdMatch[1].trim();

    const fromMatch = log.payload?.match(/From:\s*(.+)/i);
    if (fromMatch) log.sipFrom = fromMatch[1].trim();

    const toMatch = log.payload?.match(/To:\s*(.+)/i);
    if (toMatch) log.sipTo = toMatch[1].trim();

    const agentIdMatch = log.payload?.match(/agentid=([a-f0-9-]+)/i);
    if (agentIdMatch && !log.operatorId) log.operatorId = agentIdMatch[1];
  }

  // Detect message type
  if (!log.messageType) {
    log.messageType = detectMessageType(log);
  }
}

// --- Standard log format streaming parser ---

const LOG_REGEX_ORIGINAL = /^\[(INFO|DEBUG|ERROR|WARN|WARNING|ERR|CRITICAL|FATAL)\]\s\[(\d{1,2}\/\d{1,2}\/\d{4}),\s(.*?)\]\s\[(.*?)\]:\s(.*)/;
const LOG_REGEX_ISO = /^\[(INFO|DEBUG|ERROR|WARN|WARNING|ERR|CRITICAL|FATAL)\]\s\[(\d{4}-\d{2}-\d{2})\s(\d{2}:\d{2}:\d{2},\d+)\]\s\[(.*?)\]\s(.*)/;

function parseTimestamp(date: string, time: string, message: string, dateFormat: string): { timestamp: number; rawTimestamp: string } {
  // Try extracting timestamp from message first
  const msgTsMatch = message.match(/(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{4}\s+\d{2}:\d{2}:\d{2}\s+GMT[+-]\d{4})/);
  if (msgTsMatch) {
    const ts = new Date(msgTsMatch[1]).getTime();
    if (!isNaN(ts)) return { timestamp: ts, rawTimestamp: msgTsMatch[1] };
  }

  if (dateFormat === 'iso') {
    const isoStr = `${date}T${time.replace(',', '.')}`;
    return { timestamp: new Date(isoStr).getTime() || Date.now(), rawTimestamp: `${date} ${time}` };
  }

  // Original format with milliseconds
  let timeWithoutMs = time;
  let ms = 0;
  const msMatch = time.match(/(.+?),\s*(\d+)$/);
  if (msMatch) {
    timeWithoutMs = msMatch[1].trim();
    ms = parseInt(msMatch[2], 10);
  }

  const base = new Date(`${date} ${timeWithoutMs}`).getTime();
  return {
    timestamp: !isNaN(base) ? base + ms : Date.now(),
    rawTimestamp: `${date} ${time}`,
  };
}

/**
 * Main entry point: parse a log file from S3 and insert into the database.
 *
 * Streams the file line-by-line for files > 10MB, avoiding memory exhaustion.
 * Inserts in batches of 200 rows for optimal throughput.
 */
export async function parseAndInsert(
  blobUrl: string,
  sessionId: string,
  fileName: string,
  fileColor: string = '#3b82f6',
  onProgress?: (progress: number) => void
): Promise<{ count: number; sourceType: string }> {
  const fileSize = await getBlobSize(blobUrl);
  const useStreaming = fileSize > 10 * 1024 * 1024;
  logger.info(`Parsing ${fileName}: ${(fileSize / 1024 / 1024).toFixed(1)}MB, streaming=${useStreaming}`);

  if (onProgress) onProgress(0.05);

  // For small files or special formats, load fully
  if (!useStreaming) {
    const content = await getBlobContent(blobUrl);
    if (onProgress) onProgress(0.2);

    const isCSV = fileName.toLowerCase().endsWith('.csv');
    const isHomer = /^proto:\S+\s+\S+\s+\S+\s*(--->|<---)\s+\S+/im.test(content);

    if (isCSV) {
      const logs = parseDatadogCSV(content, fileColor, fileName);
      await insertInBatches(sessionId, logs, onProgress, 0.2);
      return { count: logs.length, sourceType: 'datadog' };
    }
    if (isHomer) {
      const logs = parseHomerText(content, fileColor, fileName);
      await insertInBatches(sessionId, logs, onProgress, 0.2);
      return { count: logs.length, sourceType: 'homer' };
    }

    // Standard format, small file
    const logs = parseStandardText(content, fileColor, fileName);
    await insertInBatches(sessionId, logs, onProgress, 0.2);
    return { count: logs.length, sourceType: 'apex' };
  }

  // TRUE STREAMING for large files
  return await parseStreamingFromBlob(blobUrl, sessionId, fileName, fileColor, fileSize, onProgress);
}

async function parseStreamingFromBlob(
  blobUrl: string,
  sessionId: string,
  fileName: string,
  fileColor: string,
  fileSize: number,
  onProgress?: (progress: number) => void
): Promise<{ count: number; sourceType: string }> {
  const BATCH_SIZE = 200;
  const batch: LogEntry[] = [];
  let totalCount = 0;
  let processedBytes = 0;
  let currentLog: LogEntry | null = null;

  for await (const line of streamBlobLines(blobUrl)) {
    processedBytes += line.length + 1;
    if (onProgress && fileSize > 0) {
      onProgress(Math.min(0.1 + (processedBytes / fileSize) * 0.85, 0.95));
    }

    if (!line.trim()) continue;

    let match = line.match(LOG_REGEX_ORIGINAL);
    let dateFormat = 'original';
    if (!match) {
      match = line.match(LOG_REGEX_ISO);
      dateFormat = 'iso';
    }

    if (match) {
      if (currentLog) {
        processLogPayload(currentLog);
        batch.push(currentLog);
        totalCount++;
        if (batch.length >= BATCH_SIZE) {
          await insertLogBatch(sessionId, batch);
          batch.length = 0;
        }
      }

      const [, levelRaw, date, time, component, message] = match;
      const level = normalizeLogLevel(levelRaw);
      const { timestamp, rawTimestamp } = parseTimestamp(date, time, message, dateFormat);
      const cleaned = cleanupLogEntry(component, message.trim());

      let specialTag = '';
      if (message.includes('MEDIA_TIMEOUT') || line.includes('MEDIA_TIMEOUT')) specialTag += '[MEDIA_TIMEOUT] ';
      if (line.includes('X-Recovery: true') || message.includes('X-Recovery: true')) specialTag += '[RECOVERED] ';

      const trimmedMsg = message.trim();
      currentLog = {
        timestamp: isNaN(timestamp) ? Date.now() : timestamp,
        rawTimestamp,
        level,
        component,
        displayComponent: cleaned.displayComponent,
        message: trimmedMsg,
        displayMessage: specialTag + cleaned.displayMessage,
        payload: '',
        type: 'LOG',
        isSip: false,
        fileName,
        fileColor,
        sourceType: 'apex',
      };
    } else if (currentLog) {
      currentLog.payload = (currentLog.payload || '') + (currentLog.payload ? '\n' : '') + line;
    }
  }

  // Flush final entry
  if (currentLog) {
    processLogPayload(currentLog);
    batch.push(currentLog);
    totalCount++;
  }
  if (batch.length > 0) {
    await insertLogBatch(sessionId, batch);
  }

  if (onProgress) onProgress(1.0);
  logger.info(`Streaming parse complete: ${totalCount} entries from ${fileName}`);
  return { count: totalCount, sourceType: 'apex' };
}

// --- Non-streaming parsers for small files and special formats ---

function parseStandardText(text: string, fileColor: string, fileName: string): LogEntry[] {
  const lines = text.split(/\r?\n/);
  const logs: LogEntry[] = [];
  let currentLog: LogEntry | null = null;

  for (const line of lines) {
    if (!line.trim()) continue;

    let match = line.match(LOG_REGEX_ORIGINAL);
    let dateFormat = 'original';
    if (!match) {
      match = line.match(LOG_REGEX_ISO);
      dateFormat = 'iso';
    }

    if (match) {
      if (currentLog) {
        processLogPayload(currentLog);
        logs.push(currentLog);
      }

      const [, levelRaw, date, time, component, message] = match;
      const level = normalizeLogLevel(levelRaw);
      const { timestamp, rawTimestamp } = parseTimestamp(date, time, message, dateFormat);
      const cleaned = cleanupLogEntry(component, message.trim());

      let specialTag = '';
      if (message.includes('MEDIA_TIMEOUT')) specialTag += '[MEDIA_TIMEOUT] ';
      if (message.includes('X-Recovery: true')) specialTag += '[RECOVERED] ';

      const trimmedMsg = message.trim();
      currentLog = {
        timestamp: isNaN(timestamp) ? Date.now() : timestamp,
        rawTimestamp,
        level,
        component,
        displayComponent: cleaned.displayComponent,
        message: trimmedMsg,
        displayMessage: specialTag + cleaned.displayMessage,
        payload: '',
        type: 'LOG',
        isSip: false,
        fileName,
        fileColor,
        sourceType: 'apex',
      };
    } else if (currentLog) {
      currentLog.payload = (currentLog.payload || '') + (currentLog.payload ? '\n' : '') + line;
    }
  }

  if (currentLog) {
    processLogPayload(currentLog);
    logs.push(currentLog);
  }

  logs.sort((a, b) => a.timestamp - b.timestamp);
  return logs;
}

function parseDatadogCSV(text: string, fileColor: string, fileName: string): LogEntry[] {
  const lines = text.split(/\r?\n/);
  const logs: LogEntry[] = [];

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    try {
      const csvMatch = line.match(/^"([^"]+)","([^"]+)","([^"]+)","(.+)"$/);
      if (!csvMatch) continue;

      const [, isoDate, host, service, contentJson] = csvMatch;
      const unescapedJson = contentJson.replace(/""/g, '"');
      const content = JSON.parse(unescapedJson);
      if (!content.log) continue;

      const log = content.log;
      const timestamp = new Date(isoDate).getTime();
      const level = normalizeLogLevel(log.logLevel || 'INFO');
      const component = log.logSource || service || 'Unknown';
      const message = log.message || '';
      const rawTimestamp = log.timestamp || isoDate;

      let payload = '';
      if (log.machineData) {
        payload += `Machine: ${log.machineData.name || ''}\nStack: ${log.machineData.stack || ''}\nCall Center: ${log.machineData.callCenterName || ''}\n`;
      }
      if (log.threadName) payload += `Thread: ${log.threadName}\n`;
      if (log.optionCause) payload += `\nException:\n${log.optionCause}`;

      const cleaned = cleanupLogEntry(component, message);
      const entry: LogEntry = {
        timestamp,
        rawTimestamp,
        level,
        component,
        displayComponent: cleaned.displayComponent,
        message,
        displayMessage: cleaned.displayMessage,
        payload: payload.trim(),
        type: 'LOG',
        isSip: false,
        fileName: `${host}-${service}`,
        fileColor,
        sourceType: 'datadog',
      };

      processLogPayload(entry);
      logs.push(entry);
    } catch (err) {
      logger.warn(`Failed to parse CSV line ${i}`, { error: err });
    }
  }
  return logs;
}

function parseHomerText(text: string, fileColor: string, fileName: string): LogEntry[] {
  const lines = text.split(/\r?\n/);
  const logs: LogEntry[] = [];
  let currentMessage: string[] = [];
  let currentTimestamp: number | null = null;
  let currentTimestampStr = '';
  let currentDirection = '';

  function flushMessage() {
    if (currentMessage.length === 0 || currentTimestamp === null) return;
    const sipPayload = currentMessage.join('\n');
    const firstLine = currentMessage[0] || '';
    let message = firstLine.length > 100 ? firstLine.substring(0, 100) + '...' : firstLine;
    if (currentDirection) message = `[${currentDirection}] ${message}`;

    const entry: LogEntry = {
      timestamp: currentTimestamp,
      rawTimestamp: currentTimestampStr,
      level: 'INFO',
      component: 'Homer SIP',
      displayComponent: 'Homer SIP',
      message,
      displayMessage: message,
      payload: sipPayload,
      type: 'LOG',
      isSip: true,
      sipMethod: null,
      fileName,
      fileColor,
      sourceType: 'homer',
    };
    processLogPayload(entry);
    logs.push(entry);
  }

  for (const line of lines) {
    const trimmed = line.trim();
    const protoMatch = trimmed.match(/^proto:\S+\s+(\S+)\s+(\S+)\s*(--->|<---)\s*(\S+)/i);
    if (protoMatch) {
      flushMessage();
      const [, timestampStr, , direction] = protoMatch;
      currentTimestamp = new Date(timestampStr).getTime();
      currentTimestampStr = timestampStr;
      currentDirection = direction === '--->' ? 'OUT' : 'IN';
      currentMessage = [];
    } else if (currentTimestamp !== null) {
      if (currentMessage.length === 0 && !trimmed) continue;
      if (trimmed || currentMessage.length > 0) currentMessage.push(line);
    }
  }
  flushMessage();
  return logs;
}

// --- Helper ---

async function insertInBatches(sessionId: string, logs: LogEntry[], onProgress?: (progress: number) => void, startProgress = 0): Promise<void> {
  const BATCH = 200;
  for (let i = 0; i < logs.length; i += BATCH) {
    await insertLogBatch(sessionId, logs.slice(i, i + BATCH));
    if (onProgress) {
      onProgress(startProgress + ((i + BATCH) / logs.length) * (1 - startProgress));
    }
  }
}
