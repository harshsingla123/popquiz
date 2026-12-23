import './setup.js';
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { WebSocket } from 'ws';

// The question refill must not reach the real Open Trivia DB; our own requests still go out.
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (!String(url).startsWith('http://127.0.0.1:')) throw new Error('no network in tests');
  return realFetch(url, options);
};
process.env.IP_HEADER = 'x-real-ip';
const { start } = await import('../server/index.js');
const { redis } = await import('../server/redis.js');
const { port, close } = await start(0);
after(close);

beforeEach(async () => {
  // Every test gets its own rate limit, whichever minute it runs in.
  const minute = Math.floor(Date.now() / 60_000);
  for (const ip of ['127.0.0.1', '::ffff:127.0.0.1']) {
    await redis.del(`limit:${ip}:${minute}`, `limit:${ip}:${minute + 1}`);
  }
});

async function post(path, body, headers) {
  const res = await fetch(`http://127.0.0.1:${port}/api/rooms${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

/** A WebSocket whose messages can be waited for, including ones that already arrived. */
function connect(session) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const messages = [];
  const waiting = new Set();
  ws.on('message', (data) => {
    messages.push(JSON.parse(data));
    for (const check of waiting) check();
  });
  if (session) ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', ...session })));
  return {
    closed: new Promise((resolve) => ws.on('close', resolve)),
    opened: new Promise((resolve) => ws.on('open', resolve)),
    messages,
    send: (message) => ws.send(typeof message === 'string' ? message : JSON.stringify(message)),
    close: () => ws.close(),
    until: (matches) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`not received, got ${JSON.stringify(messages)}`)), 3000);
        const check = () => {
          const found = messages.find(matches);
          if (!found) return;
          clearTimeout(timer);
          waiting.delete(check);
          resolve(found);
        };
        waiting.add(check);
        check();
      }),
  };
}

const isError = (message) => message.type === 'error';

async function twoPlayers() {
  const host = (await post('', { name: 'Asha', category: 'anime' })).body;
  const guest = (await post(`/${host.code}/players`, { name: 'Ben' })).body;
  return { host, guest };
}

test('health', async () => {
  const res = await fetch(`http://127.0.0.1:${port}/api/health`);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.redis, true);
});

test('creates and joins a room', async () => {
  const created = await post('', { name: 'Asha', category: 'movies' });
  assert.equal(created.status, 201);
  assert.deepEqual(Object.keys(created.body).sort(), ['code', 'playerId', 'token']);
  const joined = await post(`/${created.body.code}/players`, { name: 'Ben' });
  assert.equal(joined.status, 201);
  assert.equal(joined.body.code, created.body.code);
});

test('bad requests get a JSON error', async () => {
  for (const body of [{ name: '', category: 'movies' }, '{oops', 'null', '']) {
    const res = await post('', body);
    assert.equal(res.status, 400);
    assert.equal(typeof res.body.error, 'string');
  }
  assert.equal((await post('', { name: 'x'.repeat(5000) })).status, 413);
});

test('the 21st request in a minute is refused', async () => {
  const statuses = [];
  for (let i = 0; i < 21; i++) statuses.push((await post('', {})).status);
  // If the minute turned over halfway, the count started again.
  if (Math.floor(Date.now() / 60_000) !== Math.floor((Date.now() - 2000) / 60_000)) return;
  assert.deepEqual(statuses, [...Array(20).fill(400), 429]);
});

test('visitors behind the same proxy have separate limits', async () => {
  const statuses = [];
  for (let i = 0; i < 25; i++) statuses.push((await post('', {}, { 'x-real-ip': `203.0.113.${i}` })).status);
  assert.deepEqual(statuses, Array(25).fill(400));
});

test('hello with a bad token is fatal', async () => {
  const { host } = await twoPlayers();
  const socket = connect({ ...host, token: 'wrong' });
  assert.equal((await socket.until(isError)).fatal, true);
  await socket.closed;
});

test('players get the state, see each other join, and only the host can start', async () => {
  const host = (await post('', { name: 'Asha', category: 'anime' })).body;
  const hostSocket = connect(host);
  const first = await hostSocket.until((m) => m.type === 'state');
  assert.equal(first.you.name, 'Asha');
  assert.equal(first.players.length, 1);

  const guest = (await post(`/${host.code}/players`, { name: 'Ben' })).body;
  await hostSocket.until((m) => m.players?.length === 2);
  const guestSocket = connect(guest);
  const seen = await guestSocket.until((m) => m.type === 'state');
  assert.equal(seen.you.isHost, false);

  guestSocket.send({ type: 'start' });
  assert.ok(!(await guestSocket.until(isError)).fatal);

  hostSocket.send({ type: 'start' });
  const question = await guestSocket.until((m) => m.phase === 'question');
  assert.equal(question.question.correct, null);
  await guestSocket.until((m) => m.phase === 'reveal'); // the server's own timer moved it on

  const steps = guestSocket.messages.filter((m) => m.type === 'state').map((m) => m.step);
  assert.deepEqual(steps, steps.toSorted((a, b) => a - b));
  hostSocket.close();
  guestSocket.close();
});

test('garbage messages do not break the connection', async () => {
  const { host } = await twoPlayers();
  const socket = connect();
  await socket.opened;
  for (const garbage of ['{oops', 'null', '[]', '{"type":"start"}']) socket.send(garbage);
  await socket.until(isError);
  socket.send({ type: 'hello', ...host });
  await socket.until((m) => m.type === 'state');
  socket.send({ type: 'dance' });
  await socket.until((m) => m.message === 'Unknown message');
  socket.close();
});

test('a room that no longer exists is fatal', async () => {
  const { host } = await twoPlayers();
  const socket = connect(host);
  await socket.until((m) => m.type === 'state');
  await redis.del(`room:${host.code}`);
  await redis.publish(`events:${host.code}`, 'changed');
  assert.equal((await socket.until(isError)).fatal, true);
  await socket.closed;
});

test('reloads rooms after redis reconnects', async () => {
  const { host } = await twoPlayers();
  const socket = connect(host);
  await socket.until((m) => m.type === 'state');
  redis.disconnect(true); // reconnects, and "ready" reloads every local room
  await socket.until((m) => m.type === 'state' && m !== socket.messages[0]);
  socket.close();
});
