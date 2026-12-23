import { redis, execAll } from './redis.js';
import questionList from './questionList.js';

const CATEGORIES = ['movies', 'series', 'anime'];

export const deckKey = (category) => `deck:${category}`; // list of { category, text, correct, wrong } JSON

function shuffle(items) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function toQuestion({ category, text, correct, wrong }) {
  const choices = shuffle([correct, ...wrong]);
  return { text, choices, correct: choices.indexOf(correct), category };
}

/** Draws from a shuffled deck that all servers share, so nothing comes back until the whole deck was played. */
async function draw(category, count) {
  const drawn = (await redis.lpop(deckKey(category), count)) ?? [];
  if (drawn.length < count) {
    const all = questionList.filter((q) => q.category === category).map((q) => JSON.stringify(q));
    const deck = shuffle(all.filter((json) => !drawn.includes(json)));
    drawn.push(...deck.splice(0, count - drawn.length));
    // Replaces the deck rather than adding to it, or two games refilling at once could put a question in twice.
    await execAll(redis.multi().del(deckKey(category)).rpush(deckKey(category), ...deck));
  }
  return drawn.map((json) => JSON.parse(json));
}

export async function pickQuestions(category, count) {
  // Shuffled so that a different category gets the extra question each time.
  const sources = category === 'mixed' ? shuffle(CATEGORIES) : [category];
  const picked = await Promise.all(
    sources.map((source, i) => draw(source, Math.ceil((count - i) / sources.length))),
  );
  return shuffle(picked.flat()).map(toQuestion);
}
