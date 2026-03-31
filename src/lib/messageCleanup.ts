/**
 * Message cleanup utilities for noclense-server
 * Ported from ServerLense lib/messageCleanup.ts
 */

export interface CleanupResult {
  displayComponent: string;
  displayMessage: string;
}

function extractServiceFromPath(componentPath: string): string | null {
  const pekkoMatch = componentPath.match(/\/controller\/((?:[^/$]+\/?)+)/);
  if (pekkoMatch) {
    const segments = pekkoMatch[1].split('/').filter(s => s && !s.startsWith('$'));
    return segments[segments.length - 1] || null;
  }
  const simpleMatch = componentPath.match(/\/([^/\\$]+)$/);
  return simpleMatch ? simpleMatch[1] : null;
}

function toPascalCase(str: string): string {
  return str
    .split(/[-_]/)
    .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join('');
}

function cleanMessage(original: string): string {
  let cleaned = original;
  // Remove timestamp patterns
  cleaned = cleaned.replace(/\b[A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{4}\s+\d{2}:\d{2}:\d{2}\s+GMT[+-]\d{4}\s+\([^)]+\)/g, '');
  cleaned = cleaned.replace(/\s+at\s+\d{2}:\d{2}:\d{2}\s+[A-Z]{2,4}/g, '');
  // Clean Optional[value] -> value
  cleaned = cleaned.replace(/Optional\[([^\]]+)\]/g, '$1');
  cleaned = cleaned.replace(/\s+/g, ' ');
  cleaned = cleaned.replace(/^[\s,\]]+|[\s,\[]+$/g, '');
  cleaned = cleaned.replace(/\[CallTakingTimestamp\]\s+\d+:\s*/g, '');
  return cleaned.trim();
}

export function cleanupLogEntry(component: string, message: string): CleanupResult {
  const msgPekkoMatch = message.match(/^\[pekko:\/\/operator-actor-system\/user\/controller\/((?:[^/$\]]+\/?)+)/);

  let extractedService: string | null = null;
  let cleanedMessage = message;

  if (msgPekkoMatch) {
    const segments = msgPekkoMatch[1].split('/').filter(s => s && !s.startsWith('$'));
    extractedService = segments[segments.length - 1] || null;
    cleanedMessage = message.replace(/^\[pekko:\/\/[^\]]+\]\s*/, '');
  } else {
    extractedService = extractServiceFromPath(component);
  }

  let displayComponent: string;
  if (extractedService) {
    displayComponent = toPascalCase(extractedService);
  } else {
    const lastSegment = component.split('.').pop()?.split('-')[0];
    displayComponent = lastSegment ? toPascalCase(lastSegment) : component;
  }

  return {
    displayComponent,
    displayMessage: cleanMessage(cleanedMessage),
  };
}
