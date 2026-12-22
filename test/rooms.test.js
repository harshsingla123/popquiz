import './setup.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_PLAYERS } from '../shared/constants.js';

// Dynamic, because config.js must read REDIS_URL after setup.js has set it.
const { createSubscriber, keys, redis } = await import('../server/redis.js');
const { authenticate, createRoom, joinRoom, loadRoom, viewFor } = await import('../server/rooms.js');

const rejects = (promise, status, message = /./) =>
  assert.rejects(promise, (err) => err.status === status && message.test(err.message));
const question = { text: 'Who?', choices: ['Ann', 'Ben', 'Cat', 'Dan'], correct: 2, difficulty: 'easy', category: 'anime' };

/** A room with two players in the given phase; the question was asked in step 1. */
async function playedRoom(phase, step) {
  const host = await createRoom({ name: 'Mia', category: 'anime' });
  const guest = await joinRoom(host.code, { name: 'Leo' });
  const { code } = host;
  await redis.hset(keys.room(code), { phase, step, index: 1, total: 2, deadline: 5000 });
  await redis.rpush(keys.questions(code), JSON.stringify({ ...question, text: 'Old' }), JSON.stringify(question));
  await redis.set(keys.answer(code, 1, guest.playerId), '2:1234');
  return { code, host, guest };
}

test('creates a room in the lobby, with a TTL on every key', async () => {
  const { code, playerId, token } = await createRoom({ name: '  Mi\u0000a\u200b ', category: 'mixed' });
  assert.match(code, /^[A-HJKMNP-Z2-9]{4}$/);
  assert.ok(token.length >= 32);
  assert.deepEqual(await loadRoom(code), {
    code, category: 'mixed', hostId: playerId, phase: 'lobby', step: 0, index: 0, total: 0, deadline: 0,
    players: [{ id: playerId, name: 'Mia', score: 0 }], question: null, answers: {}, points: {},
  });
  for (const key of [keys.room(code), keys.players(code), keys.scores(code), keys.claim(code, 'code')]) {
    assert.ok((await redis.ttl(key)) > 0, key);
  }
});

test('rejects bad names and categories of any type', async () => {
  for (const name of [undefined, null, 5, {}, ['Mia'], '', '   ', '\n\u200b', 'x'.repeat(17)]) {
    await rejects(createRoom({ name, category: 'anime' }), 400);
  }
  for (const category of [undefined, null, 5, {}, ['anime'], 'constructor', 'ANIME']) {
    await rejects(createRoom({ name: 'Mia', category }), 400);
  }
  await rejects(createRoom(), 400);
  await createRoom({ name: 'x'.repeat(16), category: 'anime' });
});

test('joins with a lower-case code and tells the other servers', async () => {
  const { code } = await createRoom({ name: 'Mia', category: 'anime' });
  const subscriber = createSubscriber();
  await subscriber.subscribe(keys.events(code));
  const event = new Promise((resolve) => subscriber.once('message', resolve));
  const joined = await joinRoom(code.toLowerCase(), { name: 'Leo' });
  assert.equal(joined.code, code);
  assert.equal(await event, keys.events(code));
  subscriber.disconnect();
  assert.deepEqual((await loadRoom(code)).players.map((p) => p.name), ['Leo', 'Mia']);
});

test('refuses to join an unknown, started or full room, or with a taken name', async () => {
  const { code } = await createRoom({ name: 'Mia', category: 'anime' });
  for (const bad of [undefined, null, {}, 'ABC', 'AB0D', 'ABCDE', '']) await rejects(joinRoom(bad, { name: 'Leo' }), 404);
  await rejects(joinRoom(code === 'ABCD' ? 'ABCE' : 'ABCD', { name: 'Leo' }), 404);
  await rejects(joinRoom(code, {}), 400);
  await rejects(joinRoom(code, { name: ' mIA ' }), 409, /already called/);

  for (let i = 1; i < MAX_PLAYERS; i++) await joinRoom(code, { name: `p${i}` });
  await rejects(joinRoom(code, { name: 'Late' }), 409, /full/);
  await redis.hset(keys.room(code), 'phase', 'question');
  await rejects(joinRoom(code, { name: 'Late' }), 409, /started/);
});

test('authenticates only the right token', async () => {
  const a = await createRoom({ name: 'Mia', category: 'anime' });
  const b = await joinRoom(a.code, { name: 'Leo' });
  assert.equal(await authenticate(a.code, a.playerId, a.token), true);
  assert.equal(await authenticate(a.code, a.playerId, b.token), false);
  for (const bad of [undefined, null, 5, {}, '', a.token.slice(1)]) {
    assert.equal(await authenticate(a.code, a.playerId, bad), false);
    assert.equal(await authenticate(a.code, bad, a.token), false);
    assert.equal(await authenticate(bad, a.playerId, a.token), false);
  }
});

test('loadRoom returns null for a missing or malformed code', async () => {
  for (const code of ['ZZZZ', 'x', undefined, {}]) assert.equal(await loadRoom(code), null);
});

test('question phase: loads the answers and leaks nothing', async () => {
  const { code, host, guest } = await playedRoom('question', 1);
  const room = await loadRoom(code);
  assert.deepEqual(room.question, question);
  assert.deepEqual(room.answers, { [guest.playerId]: { choice: 2, at: 1234 } });

  const view = viewFor(room, host.playerId);
  const { choices, ...rest } = view.question;
  assert.deepEqual(choices, question.choices);
  assert.deepEqual(rest, {
    number: 2, total: 2, text: 'Who?', difficulty: 'easy', yourChoice: null, correct: null, yourPoints: null,
  });
  assert.deepEqual(view.players.map((p) => [p.name, p.answered, p.isHost]), [['Leo', true, false], ['Mia', false, true]]);
  const text = JSON.stringify(view);
  for (const secret of [host.token, guest.token, 'token', '"choice"', '1234', '"correct":2', '"answers"']) {
    assert.ok(!text.includes(secret), secret);
  }
  assert.equal(viewFor(room, guest.playerId).question.yourChoice, 2);
});

test('reveal phase: reads the previous step and shows the correct answer', async () => {
  const { code, host, guest } = await playedRoom('reveal', 2);
  await redis.hset(keys.points(code, 1), guest.playerId, 900);
  await redis.zadd(keys.scores(code), 900, guest.playerId);
  const room = await loadRoom(code);
  assert.deepEqual(room.answers, { [guest.playerId]: { choice: 2, at: 1234 } });
  assert.deepEqual(room.points, { [guest.playerId]: 900 });

  const mine = viewFor(room, host.playerId);
  assert.equal(mine.question.correct, 2);
  assert.equal(mine.question.yourPoints, 0);
  assert.equal(mine.you.rank, 2);
  const text = JSON.stringify(mine);
  for (const secret of [host.token, guest.token, '"choice"']) assert.ok(!text.includes(secret));
  assert.equal(viewFor(room, guest.playerId).question.yourPoints, 900);
});

test('sorts by score then name, and equal scores share a rank', async () => {
  const cat = await createRoom({ name: 'Cat', category: 'anime' });
  const { code } = cat;
  const bob = await joinRoom(code, { name: 'bob' });
  const ann = await joinRoom(code, { name: 'Ann' });
  const zoe = await joinRoom(code, { name: 'Zoe' });
  await redis.zadd(keys.scores(code), 1000, zoe.playerId, 500, bob.playerId, 500, ann.playerId);
  const room = await loadRoom(code);
  assert.deepEqual(room.players.map((p) => p.name), ['Zoe', 'Ann', 'bob', 'Cat']);
  assert.deepEqual([zoe, ann, bob, cat].map((p) => viewFor(room, p.playerId).you.rank), [1, 2, 2, 4]);
});
