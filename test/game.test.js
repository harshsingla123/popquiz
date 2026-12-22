import './setup.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

// Loaded after setup.js has set REDIS_URL.
const { keys, redis } = await import('../server/redis.js');
const { QUESTION_MS } = await import('../server/config.js');
const { createRoom, joinRoom, loadRoom } = await import('../server/rooms.js');
const game = await import('../server/game.js');
const otherServer = await import('../server/game.js?other'); // a second copy, with its own timers
const { advance, schedule, scoreFor, startGame, submitAnswer, unschedule } = game;

async function newGame() {
  const { code, playerId: host } = await createRoom({ name: 'Asha', category: 'movies' });
  const { playerId: guest } = await joinRoom(code, { name: 'Ben' });
  await startGame(code, host);
  return { code, host, guest, room: await loadRoom(code) };
}

const scoreOf = (room, id) => room.players.find((p) => p.id === id).score;
const status = (code) => (err) => err.status === code;

async function waitFor(code, done, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) {
    const room = await loadRoom(code);
    if (done(room)) return room;
  }
  assert.fail('the room did not move on in time');
}

test('scoreFor gives 1000 at the start, 500 at and after the deadline', () => {
  assert.equal(scoreFor(0, QUESTION_MS), 1000);
  assert.equal(scoreFor(QUESTION_MS / 2, QUESTION_MS), 750);
  assert.equal(scoreFor(QUESTION_MS, QUESTION_MS), 500);
  assert.equal(scoreFor(QUESTION_MS + 1000, QUESTION_MS), 500);
});

test('a full game, then play again', async () => {
  let { code, host, guest, room } = await newGame();
  for (let index = 0; index < room.total; index++) {
    assert.equal(room.phase, 'question');
    assert.equal(room.index, index);
    const { step, question } = room;
    const before = scoreOf(room, host);

    await submitAnswer(code, host, step, question.correct);
    room = await loadRoom(code);
    assert.equal(room.step, step, 'waits for the other player');
    assert.equal(scoreOf(room, host), before, 'no points before the reveal');

    await submitAnswer(code, guest, step, (question.correct + 1) % 4);
    room = await loadRoom(code);
    assert.equal(room.phase, 'reveal', 'moves on once all have answered');
    assert.equal(room.step, step + 1);
    assert.ok(room.points[host] >= 500 && room.points[host] <= 1000);
    assert.equal(room.points[guest], 0);
    assert.equal(scoreOf(room, host), before + room.points[host]);
    assert.equal(scoreOf(room, guest), 0);

    await advance(code, room.step);
    room = await loadRoom(code);
  }
  assert.equal(room.phase, 'finished');
  assert.equal(room.deadline, 0);
  const finalStep = room.step;
  await advance(code, finalStep);
  assert.equal((await loadRoom(code)).step, finalStep, 'finished is the end');

  await redis.del(keys.claim(code, finalStep));
  await startGame(code, host);
  room = await loadRoom(code);
  assert.equal(room.phase, 'question');
  assert.equal(room.step, finalStep + 1);
  assert.equal(room.index, 0);
  assert.deepEqual(room.players.map((p) => p.score), [0, 0]);
  assert.equal(await redis.llen(keys.questions(code)), room.total);
});

test('only the host starts, and a double click starts once', async () => {
  const { code, playerId: host } = await createRoom({ name: 'Asha', category: 'mixed' });
  const { playerId: guest } = await joinRoom(code, { name: 'Ben' });
  const { step } = await loadRoom(code);
  await assert.rejects(startGame(code, guest), status(403));
  await Promise.allSettled([startGame(code, host), otherServer.startGame(code, host)]);
  const room = await loadRoom(code);
  assert.equal(room.step, step + 1);
  assert.equal(await redis.llen(keys.questions(code)), room.total);
  await assert.rejects(startGame(code, host), status(409));
});

test('bad answers are refused', async () => {
  const { code, host, guest, room } = await newGame();
  for (const choice of [-1, 4, 1.5, '1', undefined]) {
    await assert.rejects(submitAnswer(code, host, room.step, choice), status(400));
  }
  await assert.rejects(submitAnswer(code, 'stranger', room.step, 1), status(403));
  await assert.rejects(submitAnswer(code, host, room.step - 1, 1), status(409));
  await submitAnswer(code, host, room.step, 1);
  await assert.rejects(submitAnswer(code, host, room.step, 2), status(409));
  assert.equal((await loadRoom(code)).answers[host].choice, 1);

  await redis.hset(keys.room(code), 'deadline', Date.now() - 1);
  await assert.rejects(submitAnswer(code, guest, room.step, 1), status(409));
});

test('two servers advancing the same step move it once', async () => {
  const { code, host, room } = await newGame();
  await submitAnswer(code, host, room.step, room.question.correct);
  await Promise.all([advance(code, room.step), otherServer.advance(code, room.step), advance(code, room.step)]);
  const after = await loadRoom(code);
  assert.equal(after.step, room.step + 1);
  assert.equal(scoreOf(after, host), after.points[host]);

  // Even with the claim gone, an old step can't move the room again.
  await redis.del(keys.claim(code, room.step));
  await advance(code, room.step);
  assert.deepEqual(await loadRoom(code), after);
});

test('simultaneous last answers both count', async () => {
  const { code, host, guest, room } = await newGame();
  const { step, question } = room;
  await Promise.all([
    submitAnswer(code, host, step, question.correct),
    otherServer.submitAnswer(code, guest, step, question.correct),
  ]);
  const after = await waitFor(code, (r) => r.step === step + 1, 300);
  assert.ok(after.points[host] >= 500 && after.points[guest] >= 500);
});

test('timers on two servers move the game on, and unschedule stops them', async () => {
  const { code, room } = await newGame();
  schedule(room);
  schedule(room);
  otherServer.schedule(room);
  await waitFor(code, (r) => r.phase === 'question' && r.index === 1, 3000);
  unschedule(code);
  otherServer.unschedule(code);
  await sleep(50);
  const { step } = await loadRoom(code);
  await sleep(QUESTION_MS + 500);
  assert.equal((await loadRoom(code)).step, step);
});

test('a room recovers when the claiming server died', async () => {
  const { code, room } = await newGame();
  await redis.set(keys.claim(code, room.step), 'dead server', 'EX', 5);
  schedule(room);
  await sleep(QUESTION_MS + 600);
  assert.equal((await loadRoom(code)).step, room.step, 'still claimed');
  await waitFor(code, (r) => r.step > room.step, 7000);
  unschedule(code);
});

test('every room key gets a fresh expiry', async () => {
  const { code, room } = await newGame();
  const all = [keys.room(code), keys.players(code), keys.scores(code), keys.questions(code), keys.claim(code, 'code')];
  for (const key of all) await redis.expire(key, 60);
  await advance(code, room.step);
  for (const key of all) assert.ok((await redis.ttl(key)) > 7000, key);
});
