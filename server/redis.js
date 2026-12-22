import Redis from 'ioredis';
import { REDIS_URL } from './config.js';

function connect() {
  const client = new Redis(REDIS_URL, { maxRetriesPerRequest: 2 });
  client.on('error', (err) => console.error('redis:', err.message));
  return client;
}

export const redis = connect();
/** A subscribed connection can't run other commands, so pub/sub needs its own. */
export const createSubscriber = connect;

export const keys = {
  room: (code) => `room:${code}`, // hash
  players: (code) => `room:${code}:players`, // hash: playerId -> JSON { name, token }
  scores: (code) => `room:${code}:scores`, // sorted set: playerId by score
  questions: (code) => `room:${code}:questions`, // list of question JSON
  answer: (code, step, playerId) => `room:${code}:answer:${step}:${playerId}`, // string "choice:timeMs"
  points: (code, step) => `room:${code}:points:${step}`, // hash: playerId -> points won in this step
  claim: (code, step) => `room:${code}:claim:${step}`, // string: which server advances this step
  events: (code) => `events:${code}`, // pub/sub channel
};

/** Runs a MULTI and throws if any command in it failed (ioredis only reports that in the array). */
export async function execAll(multi) {
  const results = await multi.exec();
  if (!results) throw new Error('transaction aborted');
  return results.map(([err, value]) => {
    if (err) throw err;
    return value;
  });
}

/** Tells every server that a room changed. Each one then reloads it and updates its own players. */
export const publishRoom = (code) => redis.publish(keys.events(code), 'changed');
