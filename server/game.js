import { QUESTIONS_PER_GAME } from '../shared/constants.js';
import { QUESTION_MS, REVEAL_MS, ROOM_TTL_SECONDS, SERVER_ID } from './config.js';
import { AppError } from './errors.js';
import { pickQuestions } from './questions.js';
import { execAll, keys, publishRoom, redis } from './redis.js';
import { loadRoom } from './rooms.js';

const CLAIM_SECONDS = 5;
const RETRY_MS = 6_000; // longer than a claim, so a dead server's claim is gone by then
const GRACE_MS = 300; // lets answers sent just before the deadline reach redis
const ANSWER_TTL_SECONDS = 5 * 60;

/** 500 for being right, plus up to 500 for speed. */
export function scoreFor(answeredAt, deadline) {
  const left = Math.min(1, Math.max(0, (deadline - answeredAt) / QUESTION_MS));
  return 500 + Math.round(500 * left);
}

/** Runs `change(multi, room)` and moves the room to the state it returns, on one server only. */
async function transition(code, step, change) {
  const claimedAt = Date.now();
  const claimed = await redis.set(keys.claim(code, step), SERVER_ID, 'EX', CLAIM_SECONDS, 'NX');
  if (!claimed) return;
  const room = await loadRoom(code);
  if (room?.step !== step) return;

  // Values are absolute (ZADD, not ZINCRBY), so a resent MULTI can't give points twice.
  const multi = redis.multi();
  const next = change(multi, room);
  if (!next) return;
  multi.hset(keys.room(code), { ...next, step: step + 1 });
  for (const key of [keys.room, keys.players, keys.scores, keys.questions]) {
    multi.expire(key(code), ROOM_TTL_SECONDS);
  }
  multi.expire(keys.claim(code, 'code'), ROOM_TTL_SECONDS); // rooms.js: this code is taken
  // Stalled so long that another server may hold the claim by now: leave it to that one.
  if (Date.now() - claimedAt > (CLAIM_SECONDS - 1) * 1000) return;
  await execAll(multi);
  await publishRoom(code);
}

const questionPhase = (index) => ({ phase: 'question', index, deadline: Date.now() + QUESTION_MS });

export async function startGame(code, playerId) {
  const room = await loadRoom(code);
  if (!room) throw new AppError(404, 'Room not found.');
  if (room.hostId !== playerId) throw new AppError(403, 'Only the host can start the game.');
  if (room.phase !== 'lobby' && room.phase !== 'finished') throw new AppError(409, 'The game has already started.');

  const questions = await pickQuestions(room.category, QUESTIONS_PER_GAME);
  await transition(code, room.step, (multi, { players }) => {
    multi.del(keys.questions(code));
    multi.rpush(keys.questions(code), ...questions.map((q) => JSON.stringify(q)));
    for (const { id } of players) multi.zadd(keys.scores(code), 0, id);
    return { ...questionPhase(0), total: questions.length };
  });
}

export async function submitAnswer(code, playerId, step, choice) {
  if (!Number.isInteger(choice) || choice < 0 || choice > 3) throw new AppError(400, 'Pick one of the four answers.');
  const room = await loadRoom(code);
  if (!room) throw new AppError(404, 'Room not found.');
  if (!room.players.some((p) => p.id === playerId)) throw new AppError(403, 'You are not in this room.');
  const now = Date.now();
  if (room.phase !== 'question' || room.step !== step || now > room.deadline) {
    throw new AppError(409, 'Too late for this question.');
  }
  const saved = await redis.set(keys.answer(code, step, playerId), `${choice}:${now}`, 'EX', ANSWER_TTL_SECONDS, 'NX');
  if (!saved) throw new AppError(409, 'You have already answered.');

  // Load again: another player may have answered since.
  const after = await loadRoom(code);
  if (after?.step === step && after.players.every((p) => after.answers[p.id])) await advance(code, step);
  else await publishRoom(code);
}

export function advance(code, step) {
  return transition(code, step, (multi, room) => {
    if (room.phase === 'question') {
      for (const { id, score } of room.players) {
        const answer = room.answers[id];
        const points = answer?.choice === room.question.correct ? scoreFor(answer.at, room.deadline) : 0;
        multi.hset(keys.points(code, step), id, points);
        multi.zadd(keys.scores(code), score + points, id);
      }
      multi.expire(keys.points(code, step), ANSWER_TTL_SECONDS);
      return { phase: 'reveal', deadline: Date.now() + REVEAL_MS };
    }
    if (room.phase === 'reveal') {
      return room.index + 1 < room.total ? questionPhase(room.index + 1) : { phase: 'finished', deadline: 0 };
    }
  });
}

const timers = new Map(); // code -> { step, timeout }

export function schedule(room) {
  const { code, step, phase, deadline } = room;
  if (!deadline) return unschedule(code);
  if (timers.get(code)?.step >= step) return;
  unschedule(code);

  const timer = { step };
  const wait = (ms) => {
    timer.timeout = setTimeout(tick, ms);
  };
  async function tick() {
    let latest;
    try {
      await advance(code, step);
      latest = await loadRoom(code);
    } catch (err) {
      console.error(`room ${code}:`, err.message);
      latest = room;
    }
    if (timers.get(code) !== timer) return; // replaced or stopped meanwhile
    if (!latest) unschedule(code);
    else if (latest.step === step) wait(RETRY_MS);
    else schedule(latest);
  }
  timers.set(code, timer);
  wait(Math.max(0, deadline - Date.now()) + (phase === 'question' ? GRACE_MS : 0));
}

export function unschedule(code) {
  clearTimeout(timers.get(code)?.timeout);
  timers.delete(code);
}
