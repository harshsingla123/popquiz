import { redis, execAll } from './redis.js';
import fallbackQuestions from './fallbackQuestions.js';

const API = process.env.OPENTDB_URL ?? 'https://opentdb.com';
const API_CATEGORIES = { movies: 11, series: 14, anime: 31 };
const CATEGORIES = Object.keys(API_CATEGORIES);
const BANK_TARGET = 150;
const MAX_AMOUNT = 50;
const TOKEN_TTL_SECONDS = 6 * 60 * 60; // Open Trivia DB drops a token after 6 idle hours
const LOCK_SECONDS = 6;
const FETCH_TIMEOUT_MS = 5_000; // shorter than the lock, so two requests never overlap
const RETRY_MS = 30_000;

export const questionKeys = {
  bank: (category) => `questions:${category}`, // list of { category, difficulty, text, correct, wrong } JSON
  seen: (category) => `questions:${category}:seen`, // set of question texts already in the bank
  lock: 'opentdb:lock',
  token: 'opentdb:token',
};

function shuffle(items) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function toQuestion({ category, difficulty, text, correct, wrong }) {
  const choices = shuffle([correct, ...wrong]);
  return { text, choices, correct: choices.indexOf(correct), difficulty, category };
}

async function pickFrom(category, count, fallback) {
  if (count === 0) return [];
  // shortcut: a crash between LPOP and RPUSH loses these few questions, use LMOVE if redis-ts gets it.
  const popped = (await redis.lpop(questionKeys.bank(category), count)) ?? [];
  if (popped.length) await redis.rpush(questionKeys.bank(category), ...popped);

  const picked = popped.map((json) => JSON.parse(json));
  const texts = new Set(picked.map((q) => q.text));
  for (const q of shuffle(fallback.filter((f) => f.category === category))) {
    if (picked.length === count) break;
    if (texts.has(q.text)) continue;
    texts.add(q.text);
    picked.push(q);
  }
  return picked;
}

export async function pickQuestions(category, count, fallback = fallbackQuestions) {
  // Shuffled so that a different category gets the extra question each time.
  const sources = category === 'mixed' ? shuffle(CATEGORIES) : [category];
  const picked = await Promise.all(
    sources.map((source, i) => pickFrom(source, Math.ceil((count - i) / sources.length), fallback)),
  );
  return shuffle(picked.flat()).map(toQuestion);
}

async function callApi(fetchFn, path) {
  const response = await fetchFn(`${API}/${path}`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/** Decodes one API result, or returns null if it isn't a usable question. */
function parseResult(category, result) {
  const fields = [result?.question, result?.correct_answer, result?.difficulty];
  const wrongFields = result?.incorrect_answers;
  if (!Array.isArray(wrongFields) || wrongFields.length !== 3) return null;
  if (![...fields, ...wrongFields].every((field) => typeof field === 'string' && field)) return null;
  try {
    const [text, correct, difficulty] = fields.map(decodeURIComponent);
    const wrong = wrongFields.map(decodeURIComponent);
    if (new Set([correct, ...wrong]).size !== 4) return null;
    return { category, difficulty, text, correct, wrong };
  } catch {
    return null; // malformed percent-encoding
  }
}

async function addToBank(category, results) {
  const parsed = results.map((result) => parseResult(category, result)).filter(Boolean);
  const byText = new Map(parsed.map((q) => [q.text, q]));
  const seen = new Set(await redis.smembers(questionKeys.seen(category)));
  const fresh = [...byText.values()].filter((q) => !seen.has(q.text));
  if (!fresh.length) return;
  await execAll(
    redis
      .multi()
      .sadd(questionKeys.seen(category), ...fresh.map((q) => q.text))
      .rpush(questionKeys.bank(category), ...fresh.map((q) => JSON.stringify(q))),
  );
}

export const newAmounts = () => Object.fromEntries(CATEGORIES.map((category) => [category, MAX_AMOUNT]));

/**
 * Makes at most one API request. `amounts` is how many questions to ask for per category; it shrinks as a
 * category runs out, and 0 means exhausted. Returns the ms to wait before the next call, or null when all is done.
 */
export async function refillOnce(amounts, fetchFn = fetch) {
  const sizes = await Promise.all(CATEGORIES.map((category) => redis.llen(questionKeys.bank(category))));
  const [next] = CATEGORIES.map((category, i) => ({ category, size: sizes[i] }))
    .filter(({ category, size }) => size < BANK_TARGET && amounts[category] > 0)
    .sort((a, b) => a.size - b.size);
  if (!next) return null;

  // The API allows one request per 5 seconds per IP, so all app servers share this lock and let it expire.
  if (!(await redis.set(questionKeys.lock, '1', 'EX', LOCK_SECONDS, 'NX'))) return 1_000;
  const wait = LOCK_SECONDS * 1000 + 100;

  const token = await redis.get(questionKeys.token);
  if (!token) {
    const body = await callApi(fetchFn, 'api_token.php?command=request');
    if (body?.response_code !== 0 || typeof body.token !== 'string') throw new Error('no session token');
    await redis.set(questionKeys.token, body.token, 'EX', TOKEN_TTL_SECONDS);
    return wait;
  }

  const { category } = next;
  const query = new URLSearchParams({
    amount: amounts[category],
    category: API_CATEGORIES[category],
    type: 'multiple',
    encode: 'url3986',
    token,
  });
  const body = await callApi(fetchFn, `api.php?${query}`);
  switch (body?.response_code) {
    case 0:
      if (!Array.isArray(body.results)) throw new Error('no results in the response');
      await redis.expire(questionKeys.token, TOKEN_TTL_SECONDS);
      await addToBank(category, body.results);
      break;
    case 1:
    case 4: // fewer questions left than we asked for
      amounts[category] = Math.floor(amounts[category] / 2);
      break;
    case 3:
      await redis.del(questionKeys.token);
      break;
    default:
      throw new Error(`response code ${body?.response_code}`);
  }
  return wait;
}

/** Fills the banks in the background. Returns a function that stops it. */
export function startRefilling(fetchFn = fetch) {
  const amounts = newAmounts();
  let stopped = false;
  let timer;

  async function run() {
    let wait;
    try {
      wait = await refillOnce(amounts, fetchFn);
    } catch (err) {
      if (!stopped) console.error('refilling questions:', err.message);
      wait = RETRY_MS;
    }
    if (!stopped && wait !== null) timer = setTimeout(run, wait).unref();
  }

  run();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
