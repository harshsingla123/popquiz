// Starts redis-ts from its own folder. It has no password, so it listens on this computer only.
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = process.env.REDIS_TS_DIR ?? path.resolve(import.meta.dirname, '../../redis');

export async function startRedis(port = 6380) {
  const { startServer } = await import(pathToFileURL(path.join(dir, 'dist/server.js')).href);
  const server = startServer({ port, host: '127.0.0.1', log: false });
  await new Promise((ok, fail) => server.once('listening', ok).once('error', fail));
  return server;
}
