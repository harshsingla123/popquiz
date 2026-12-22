// Import this first in every test: it gives the test file its own empty redis-ts on a free port.
import { startRedis } from '../scripts/redis.mjs';

const server = await startRedis(0);
process.env.REDIS_URL = `redis://127.0.0.1:${server.address().port}`;
process.env.QUESTION_MS ??= '400';
process.env.REVEAL_MS ??= '200';
