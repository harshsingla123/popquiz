import test from 'node:test';
import assert from 'node:assert/strict';
import questions from '../server/fallbackQuestions.js';

test('has 20 questions per category', () => {
  assert.equal(questions.length, 60);
  for (const category of ['movies', 'series', 'anime']) {
    assert.equal(questions.filter((q) => q.category === category).length, 20, category);
  }
});

test('every question has a valid shape, distinct options and fits the screen', () => {
  for (const q of questions) {
    assert.deepEqual(Object.keys(q).sort(), ['category', 'correct', 'difficulty', 'text', 'wrong']);
    assert.ok(['easy', 'medium', 'hard'].includes(q.difficulty), q.text);
    assert.ok(q.text.trim() && q.text.length < 120, q.text);
    assert.equal(q.wrong.length, 3, q.text);
    const options = [q.correct, ...q.wrong];
    for (const option of options) {
      assert.ok(typeof option === 'string' && option.trim() && option.length < 45, q.text);
    }
    assert.equal(new Set(options.map((o) => o.trim().toLowerCase())).size, 4, q.text);
  }
});

test('has no duplicate texts', () => {
  assert.equal(new Set(questions.map((q) => q.text.trim().toLowerCase())).size, questions.length);
});
