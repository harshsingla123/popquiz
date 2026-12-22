import { randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { CATEGORIES, CODE_ALPHABET, CODE_LENGTH, MAX_NAME_LENGTH, MAX_PLAYERS } from '../shared/constants.js';
import { ROOM_TTL_SECONDS, SERVER_ID } from './config.js';
import { AppError } from './errors.js';
import { execAll, keys, publishRoom, redis } from './redis.js';

const CODE_PATTERN = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);
const isCode = (code) => typeof code === 'string' && CODE_PATTERN.test(code);

function cleanName(name) {
  if (typeof name !== 'string') throw new AppError(400, 'Enter a name.');
  // Invisible format characters go too, or two names could look identical.
  const clean = name.replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, '').trim();
  if (!clean) throw new AppError(400, 'Enter a name.');
  if ([...clean].length > MAX_NAME_LENGTH) {
    throw new AppError(400, `Names can be up to ${MAX_NAME_LENGTH} characters.`);
  }
  return clean;
}

async function claimCode() {
  for (let attempt = 0; attempt < 20; attempt++) {
    const code = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
    const claimed = await redis.set(keys.claim(code, 'code'), SERVER_ID, 'EX', ROOM_TTL_SECONDS, 'NX');
    // A room renews its TTL as it is played, so it can outlive its claim.
    if (claimed && !(await redis.exists(keys.room(code)))) return code;
  }
  throw new AppError(503, 'Could not create a room. Try again.');
}

const newPlayer = () => ({ playerId: randomUUID(), token: randomBytes(24).toString('base64url') });

function addPlayer(multi, code, { playerId, token }, name) {
  multi.hset(keys.players(code), playerId, JSON.stringify({ name, token })).zadd(keys.scores(code), 0, playerId);
  for (const key of [keys.room(code), keys.players(code), keys.scores(code)]) multi.expire(key, ROOM_TTL_SECONDS);
  return multi;
}

export async function createRoom({ name, category } = {}) {
  const hostName = cleanName(name);
  if (!CATEGORIES.some(({ id }) => id === category)) throw new AppError(400, 'Pick a category.');

  const code = await claimCode();
  const player = newPlayer();
  const room = { category, hostId: player.playerId, phase: 'lobby', step: 0, index: 0, total: 0, deadline: 0 };
  await execAll(addPlayer(redis.multi().hset(keys.room(code), room), code, player, hostName));
  return { code, ...player };
}

export async function joinRoom(rawCode, { name } = {}) {
  const playerName = cleanName(name);
  const code = String(rawCode).trim().toUpperCase();
  const phase = isCode(code) ? await redis.hget(keys.room(code), 'phase') : null;
  if (!phase) throw new AppError(404, 'No room with that code. Check it and try again.');
  if (phase !== 'lobby') throw new AppError(409, 'This game has already started.');

  // Not atomic with the write below: people joining at the same instant could share a name, exceed
  // the limit by one or two, or slip in as the game starts. None of that breaks a game.
  const players = Object.values(await redis.hgetall(keys.players(code))).map((json) => JSON.parse(json));
  if (players.length >= MAX_PLAYERS) throw new AppError(409, `This room is full (${MAX_PLAYERS} players).`);
  if (players.some((p) => p.name.toLowerCase() === playerName.toLowerCase())) {
    throw new AppError(409, `Someone here is already called ${playerName}. Pick another name.`);
  }

  const player = newPlayer();
  await execAll(addPlayer(redis.multi(), code, player, playerName));
  await publishRoom(code);
  return { code, ...player };
}

export async function authenticate(code, playerId, token) {
  if (!isCode(code) || typeof playerId !== 'string' || typeof token !== 'string') return false;
  const json = await redis.hget(keys.players(code), playerId);
  if (!json) return false;
  const expected = Buffer.from(JSON.parse(json).token);
  const given = Buffer.from(token);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export async function loadRoom(code) {
  if (!isCode(code)) return null;
  // MULTI, so phase and scores always belong to the same step.
  const [room, playerJson, scoreList] = await execAll(
    redis.multi().hgetall(keys.room(code)).hgetall(keys.players(code)).zrange(keys.scores(code), 0, -1, 'WITHSCORES'),
  );
  if (!room.phase) return null;

  const scores = new Map();
  for (let i = 0; i < scoreList.length; i += 2) scores.set(scoreList[i], Number(scoreList[i + 1]));
  const players = Object.entries(playerJson)
    .map(([id, json]) => ({ id, name: JSON.parse(json).name, score: scores.get(id) ?? 0 }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));

  const { category, hostId, phase } = room;
  const step = Number(room.step);
  const index = Number(room.index);
  const loaded = {
    code, category, hostId, phase, step, index,
    total: Number(room.total), deadline: Number(room.deadline),
    players, question: null, answers: {}, points: {},
  };
  if (phase !== 'question' && phase !== 'reveal') return loaded;

  // Answers and points are stored under the step in which the question was asked.
  const askedStep = phase === 'reveal' ? step - 1 : step;
  const reads = redis.pipeline().lrange(keys.questions(code), index, index).hgetall(keys.points(code, askedStep));
  for (const { id } of players) reads.get(keys.answer(code, askedStep, id));
  const [[questionJson], points, ...answers] = await execAll(reads);

  if (questionJson) loaded.question = JSON.parse(questionJson);
  for (const [id, won] of Object.entries(points)) loaded.points[id] = Number(won);
  answers.forEach((answer, i) => {
    if (!answer) return;
    const [choice, at] = answer.split(':').map(Number);
    loaded.answers[players[i].id] = { choice, at };
  });
  return loaded;
}

/** What one player may see. Built field by field, so nothing secret slips in from `room`. */
export function viewFor(room, playerId) {
  const { code, category, hostId, phase, step, deadline, question, answers, points } = room;
  const me = room.players.find(({ id }) => id === playerId);
  const reveal = phase === 'reveal';
  return {
    type: 'state', now: Date.now(), server: SERVER_ID, code, category, phase, step, deadline,
    you: {
      id: me.id, name: me.name, score: me.score,
      rank: 1 + room.players.filter(({ score }) => score > me.score).length,
      isHost: me.id === hostId,
    },
    players: room.players.map(({ id, name, score }) => ({
      id, name, score, isHost: id === hostId, answered: id in answers,
    })),
    question: question && {
      number: room.index + 1, total: room.total,
      text: question.text, choices: question.choices, difficulty: question.difficulty,
      yourChoice: answers[playerId]?.choice ?? null,
      correct: reveal ? question.correct : null,
      yourPoints: reveal ? (points[playerId] ?? 0) : null,
    },
  };
}
