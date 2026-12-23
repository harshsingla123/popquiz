import './setup.js';
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

const { redis } = await import('../server/redis.js');
const { pickQuestions, deckKey } = await import('../server/questions.js');
const { default: questionList } = await import('../server/questionList.js');

const CATEGORIES = ['movies', 'series', 'anime'];
const texts = (questions) => questions.map((q) => q.text).sort();
const listed = (category) => texts(questionList.filter((q) => q.category === category));

beforeEach(() => redis.del(...CATEGORIES.map(deckKey)));

test('gives shuffled choices with the right one marked', async () => {
  for (const q of await pickQuestions('movies', 10)) {
    const source = questionList.find(({ text }) => text === q.text);
    assert.deepEqual(Object.keys(q).sort(), ['category', 'choices', 'correct', 'text']);
    assert.equal(q.choices[q.correct], source.correct);
    assert.deepEqual([...q.choices].sort(), [source.correct, ...source.wrong].sort());
  }
});

test('repeats nothing until the whole deck was played, then starts again', async () => {
  const games = [];
  for (let i = 0; i < 6; i++) games.push(...(await pickQuestions('anime', 10)));
  assert.deepEqual(texts(games), listed('anime'));
  assert.equal((await pickQuestions('anime', 10)).length, 10);
});

test('a game that uses up the deck has no question twice', async () => {
  await pickQuestions('series', 55);
  const picked = await pickQuestions('series', 10);
  assert.equal(new Set(texts(picked)).size, 10);
});

test('games starting together never leave a question in the deck twice', async () => {
  await Promise.all(Array.from({ length: 5 }, () => pickQuestions('movies', 10)));
  const deck = await redis.lrange(deckKey('movies'), 0, -1);
  assert.ok(deck.length > 0);
  assert.equal(new Set(deck).size, deck.length);
});

test('mixed draws evenly from all categories', async () => {
  const picked = await pickQuestions('mixed', 10);
  assert.equal(new Set(texts(picked)).size, 10);
  const counts = CATEGORIES.map((c) => picked.filter((q) => q.category === c).length).sort();
  assert.deepEqual(counts, [3, 3, 4]);
});
