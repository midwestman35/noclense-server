/**
 * Vercel Blob storage integration for noclense-server
 *
 * Replaces S3 — files are stored in Vercel Blob for the demo/proof-of-concept.
 * Client uploads via handleUpload (server-signed), or the API can upload directly.
 */

import { put, del, list, head } from '@vercel/blob';
import { handleUpload, type HandleUploadBody } from '@vercel/blob/client';
import { logger } from './logger.js';

/**
 * Upload file content directly from the server (for n8n / webhook flows).
 */
export async function uploadBlob(fileName: string, content: string | Buffer): Promise<{ url: string }> {
  const blob = await put(`logs/${Date.now()}-${fileName}`, content, {
    access: 'public',
    contentType: 'text/plain',
  });
  logger.info(`Uploaded blob: ${blob.url}`);
  return { url: blob.url };
}

/**
 * Handle client-side upload token generation.
 * Called from the /api/blob-upload-token endpoint.
 */
export async function handleClientUpload(body: HandleUploadBody, request: Request) {
  return handleUpload({
    body,
    request,
    onBeforeGenerateToken: async (pathname) => {
      logger.info(`Generating upload token for: ${pathname}`);
      return {
        allowedContentTypes: ['text/plain', 'text/csv', 'application/octet-stream'],
        maximumSizeInBytes: 500 * 1024 * 1024, // 500MB max
      };
    },
    onUploadCompleted: async ({ blob }) => {
      logger.info(`Upload completed: ${blob.url} (${blob.pathname})`);
    },
  });
}

/**
 * Fetch blob content as text (streaming for large files).
 * Returns an async generator yielding lines.
 */
export async function* streamBlobLines(blobUrl: string): AsyncGenerator<string> {
  const MAX_RETRIES = 5;
  const INITIAL_DELAY = 2000;

  let response: Response | null = null;

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      response = await fetch(blobUrl);
      if (response.ok) break;

      if (response.status === 404 && attempt < MAX_RETRIES - 1) {
        const delay = INITIAL_DELAY * Math.pow(2, attempt);
        logger.warn(`Blob not ready (404), retry ${attempt + 1}/${MAX_RETRIES} in ${delay}ms`);
        await new Promise(r => setTimeout(r, delay));
        continue;
      }
      throw new Error(`Blob fetch failed: ${response.status}`);
    } catch (err: unknown) {
      if (attempt < MAX_RETRIES - 1) {
        const delay = INITIAL_DELAY * Math.pow(2, attempt);
        await new Promise(r => setTimeout(r, delay));
        continue;
      }
      throw err;
    }
  }

  if (!response || !response.ok) {
    throw new Error(`Failed to fetch blob after ${MAX_RETRIES} attempts`);
  }

  const reader = response.body?.getReader();
  if (!reader) throw new Error('Response body not readable');

  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      if (buffer) yield buffer;
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    for (const line of lines) {
      yield line;
    }
  }
}

/**
 * Get full blob content as text (for small files).
 */
export async function getBlobContent(blobUrl: string): Promise<string> {
  const MAX_RETRIES = 5;
  const INITIAL_DELAY = 2000;

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      const response = await fetch(blobUrl);
      if (response.ok) return await response.text();
      if (response.status === 404 && attempt < MAX_RETRIES - 1) {
        await new Promise(r => setTimeout(r, INITIAL_DELAY * Math.pow(2, attempt)));
        continue;
      }
      throw new Error(`Blob fetch failed: ${response.status}`);
    } catch (err) {
      if (attempt < MAX_RETRIES - 1) {
        await new Promise(r => setTimeout(r, INITIAL_DELAY * Math.pow(2, attempt)));
        continue;
      }
      throw err;
    }
  }
  throw new Error('Failed to fetch blob');
}

/**
 * Get blob metadata (size, etc.)
 */
export async function getBlobSize(blobUrl: string): Promise<number> {
  try {
    const metadata = await head(blobUrl);
    return metadata.size;
  } catch {
    // Fallback: HEAD request
    const response = await fetch(blobUrl, { method: 'HEAD' });
    return parseInt(response.headers.get('content-length') || '0', 10);
  }
}

/**
 * Delete a blob by URL.
 */
export async function deleteBlob(blobUrl: string): Promise<void> {
  await del(blobUrl);
}

/**
 * Delete all blobs with a given prefix.
 */
export async function deleteBlobsByPrefix(prefix: string): Promise<number> {
  const blobs = await list({ prefix });
  let deleted = 0;
  for (const blob of blobs.blobs) {
    await del(blob.url);
    deleted++;
  }
  return deleted;
}

/**
 * Check blob storage connectivity.
 */
export async function healthCheck(): Promise<boolean> {
  try {
    await list({ limit: 1 });
    return true;
  } catch {
    return false;
  }
}
