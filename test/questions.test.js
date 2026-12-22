import './setup.js';
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

const { redis } = await import('../server/redis.js');
const { pickQuestions, questionKeys, refillOnce, newAmounts, startRefilling } = await import('../server/questions.js');

const CATEGORIES = ['movies', 'series', 'anime'];
const make = (category, i) => ({
  category,
  difficulty: 'easy',
  text: `${category} ${i}?`,
  correct: 'right',
  wrong: ['a', 'b', 'c'],
});
const many = (category, count) => Array.from({ length: count }, (_, i) => make(category, i));
const fillBank = (category, count) =>
  redis.rpush(questionKeys.bank(category), ...many(category, count).map((q) => JSON.stringify(q)));
const texts = (questions) => questions.map((q) => q.text).sort();

const apiResult = (text) => ({
  type: 'multiple',
  difficulty: 'hard',
  question: encodeURIComponent(text),
  correct_answer: encodeURIComponent('Amélie & co'),
  incorrect_answers: ['x', 'y', 'z'],
});

/** A fetch that gives these bodies in order and records the URLs. */
function fakeFetch(...bodies) {
  const urls = [];
  const fetchFn = async (url) => {
    urls.push(new URL(url));
    return Response.json(bodies.shift());
  };
  return { fetchFn, urls };
}

/** Like waiting for the lock to expire. */
async function step(amounts, fetchFn) {
  await redis.del(questionKeys.lock);
  return refillOnce(amounts, fetchFn);
}

beforeEach(async () => {
  await redis.del(
    questionKeys.lock,
    questionKeys.token,
    ...CATEGORIES.flatMap((c) => [questionKeys.bank(c), questionKeys.seen(c)]),
  );
});

test('picks shuffled questions and rotates the bank', async () => {
  await fillBank('movies', 6);
  const first = await pickQuestions('movies', 3, []);
  const second = await pickQuestions('movies', 3, []);
  for (const q of first) {
    assert.deepEqual(Object.keys(q).sort(), ['category', 'choices', 'correct', 'difficulty', 'text']);
    assert.equal(q.choices[q.correct], 'right');
    assert.deepEqual([...q.choices].sort(), ['a', 'b', 'c', 'right']);
  }
  assert.deepEqual(texts([...first, ...second]), texts(many('movies', 6)));
  assert.equal(await redis.llen(questionKeys.bank('movies')), 6);
});

test('tops up a small bank from the fallback without duplicates', async () => {
  await fillBank('anime', 2);
  const picked = await pickQuestions('anime', 5, [...many('anime', 5), ...many('movies', 5)]);
  assert.deepEqual(texts(picked), texts(many('anime', 5)));
});

test('mixed draws evenly from all categories', async () => {
  const picked = await pickQuestions('mixed', 10, CATEGORIES.flatMap((c) => many(c, 10)));
  assert.equal(new Set(texts(picked)).size, 10);
  const counts = CATEGORIES.map((c) => picked.filter((q) => q.category === c).length).sort();
  assert.deepEqual(counts, [3, 3, 4]);
});

test('gets a token, then decodes, validates and dedupes questions', async () => {
  const amounts = newAmounts();
  const results = [apiResult('Who’s "Neo"?'), apiResult('Who’s "Neo"?'), { ...apiResult('bad'), incorrect_answers: ['x'] }];
  const { fetchFn, urls } = fakeFetch(
    { response_code: 0, token: 'abc' },
    { response_code: 0, results },
    { response_code: 0, results },
  );
  await step(amounts, fetchFn);
  await step(amounts, fetchFn);
  assert.equal(urls[1].searchParams.get('token'), 'abc');
  assert.equal(urls[1].searchParams.get('category'), '11');
  assert.deepEqual((await redis.lrange(questionKeys.bank('movies'), 0, -1)).map((q) => JSON.parse(q)), [
    { category: 'movies', difficulty: 'hard', text: 'Who’s "Neo"?', correct: 'Amélie & co', wrong: ['x', 'y', 'z'] },
  ]);

  await fillBank('series', 150);
  await fillBank('anime', 150);
  await step(amounts, fetchFn);
  assert.equal(urls.length, 3);
  assert.equal(await redis.llen(questionKeys.bank('movies')), 1);
});

test('makes no request while another server holds the lock', async () => {
  await redis.set(questionKeys.lock, '1');
  const { fetchFn, urls } = fakeFetch();
  assert.ok((await refillOnce(newAmounts(), fetchFn)) > 0);
  assert.equal(urls.length, 0);
});

test('stops asking when every category is exhausted', async () => {
  await redis.set(questionKeys.token, 'abc');
  const amounts = newAmounts();
  let requests = 0;
  const fetchFn = async () => {
    requests++;
    return Response.json({ response_code: requests % 2 ? 4 : 1, results: [] });
  };
  while ((await step(amounts, fetchFn)) !== null) assert.ok(requests < 30);
  assert.deepEqual(Object.values(amounts), [0, 0, 0]);
});

test('makes no request once the banks are full', async () => {
  for (const c of CATEGORIES) await fillBank(c, 150);
  const { fetchFn, urls } = fakeFetch();
  assert.equal(await step(newAmounts(), fetchFn), null);
  assert.equal(urls.length, 0);
});

test('drops a missing token, and throws on rate limits', async () => {
  await redis.set(questionKeys.token, 'old');
  const { fetchFn } = fakeFetch({ response_code: 3 });
  await step(newAmounts(), fetchFn);
  assert.equal(await redis.get(questionKeys.token), null);
  await assert.rejects(step(newAmounts(), async () => new Response('', { status: 429 })), /429/);
});

test('startRefilling logs a failure instead of throwing', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  const stop = startRefilling(async () => {
    throw new Error('offline');
  });
  while (!log.mock.callCount()) await new Promise((resolve) => setTimeout(resolve, 5));
  stop();
  assert.deepEqual(log.mock.calls[0].arguments, ['refilling questions:', 'offline']);
});
