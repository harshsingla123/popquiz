// npm run dev: redis-ts, two PopQuiz servers (3001 and 3002) and the built web app, in one terminal.
import { spawn } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { build } from 'vite';
import { startRedis } from './redis.mjs';

const root = path.resolve(import.meta.dirname, '..');
const inUse = (port) =>
  new Promise((ok) => {
    const s = net.connect(port, '127.0.0.1', () => (s.destroy(), ok(true))).on('error', () => ok(false));
  });

for (const port of [3001, 3002]) {
  if (await inUse(port)) {
    console.error(`Port ${port} is already in use. Is PopQuiz already running?`);
    process.exit(1);
  }
}
if (!process.env.REDIS_URL) {
  if (await inUse(6380)) console.log('Using the redis server already running on port 6380');
  else {
    await startRedis(6380);
    console.log('redis-ts started on port 6380');
  }
}
await build({ root: path.join(root, 'web'), logLevel: 'warn' });

const servers = [3001, 3002].map((port) => {
  const child = spawn(process.execPath, [path.join(root, 'server/index.js')], {
    stdio: 'inherit',
    env: { ...process.env, PORT: String(port), SERVER_ID: `server-${port}` },
  });
  child.on('exit', (code) => console.log(`server ${port} stopped (${code})`));
  return child;
});
const stop = () => {
  for (const child of servers) child.kill();
  process.exit(0);
};
process.on('SIGINT', stop).on('SIGTERM', stop);

const lan = Object.values(os.networkInterfaces())
  .flat()
  .filter((a) => a.family === 'IPv4' && !a.internal)
  .map((a) => a.address);
console.log('\nPopQuiz: http://localhost:3001 and http://localhost:3002 (same rooms on both)');
for (const ip of lan) console.log(`  Phones on your Wi-Fi: http://${ip}:3001`);
