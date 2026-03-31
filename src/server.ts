/**
 * noclense-server — Local development entry point
 *
 * For production, use `vercel dev` or deploy to Vercel.
 * This file exists for local testing without the Vercel CLI.
 *
 * In Vercel deployment, the api/ directory handlers are used directly.
 */

import { initDatabase } from './lib/db.js';
import { logger } from './lib/logger.js';

async function main() {
  logger.info('Initializing database...');
  await initDatabase();
  logger.info('Database initialized. Use `vercel dev` to run the API locally, or deploy to Vercel.');
}

main().catch((err) => {
  logger.error('Startup failed', { error: err });
  process.exit(1);
});
