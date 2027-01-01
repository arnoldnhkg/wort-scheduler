import test from 'node:test';
import assert from 'node:assert/strict';
import { recordSharedAnswer, mergeSharedProgress } from './progress.js';
import { dateKey } from './progress.js';
import { lessonWithRecall, mixPractice } from './scheduler.js';

import { dailyPlan, learningHistory, advanceDays } from './scheduler.js';

// Synthetic data keeps these tests independent of any particular course.
const questions = Array.from({ length: 70 }, (_, i) => ({
  id: i === 0 ? 'f1' : i === 1 ? 'p1' : 'demo-' + i,
  type: 'write',
  lesson: Math.floor(i / 10),
  answers: ['Beispiel ' + i],
}));
questions.push(
  { id: 'u2-07', type: 'listen', audio: 'Der Zug hält.' },
  { id: 'u2-09', type: 'write', answers: ['Der Zug hält'] },
);
const blank = () => ({ answers: {}, activity: {} });
const day = (n) => new Date(2026, 11, 30 + n, 12);
const study = (p, n, ok = true, id = 'f1', replica = 'a') =>
  recordSharedAnswer(p, id, ok, { date: day(n), replica });
const inspect = (p, n = 0) => learningHistory(p, day(n)).get('f1');
const plan = (p, n = 0) => dailyPlan(questions, p, day(n));
test('calendar gaps increase only after a correct response on or after the scheduled day', () => {
  const p = blank();
  for (const [n, level, gap] of [
    [0, 1, 1],
    [1, 2, 3],
    [2, 2, 2],
    [4, 3, 7],
    [11, 4, 14],
    [25, 5, 30],
    [55, 5, 30],
  ]) {
    study(p, n);
    study(p, n);
    const h = inspect(p, n);
    assert.equal(h.level, level);
    assert.equal(h.next, dateKey(day(n + gap)));
    assert.equal(plan(p, n).batch.length, 0);
    assert.equal(plan(p, n + gap).batch[0].id, 'f1');
  }
  assert.equal(p.answers.f1.attempts, 14);
  assert.equal(advanceDays('2028-02-28', 1), '2028-02-29');
  assert.equal(advanceDays('2026-03-08', 1), '2026-03-09');
});
test('a miss followed by immediate correction leaves tomorrow scheduled, without losing the correction', () => {
  const p = blank();
  for (const n of [0, 1, 4]) study(p, n);
  assert.equal(plan(p, 4).secure, 1);
  study(p, 5, false);
  study(p, 5, true);
  assert.equal(p.answers.f1.lastCorrect, true);
  assert.equal(plan(p, 5).secure, 0);
  assert.equal(inspect(p, 5).level, 0);
  assert.equal(inspect(p, 5).next, dateKey(day(6)));
  assert.equal(plan(p, 5).batch.length, 0);
  assert.equal(plan(p, 6).batch.length, 1);
});
test('legacy totals have no invented dates or mastery, and only attempted ids are eligible', () => {
  const p = blank();
  p.answers.f1 = { attempts: 110, correct: 110, lastCorrect: true };
  const before = JSON.stringify(p);
  assert.equal(inspect(p).last, null);
  assert.equal(plan(p).secure, 0);
  assert.deepEqual(
    plan(p).batch.map((q) => q.id),
    ['f1'],
  );
  assert.equal(JSON.stringify(p), before);
  study(p, 0);
  assert.equal(plan(p).done, 1);
  assert.equal(p.answers.f1.attempts, 111);
  const older = study(blank(), -2);
  delete older.syncV2.clients.a.answers.f1.days;
  assert.equal(inspect(older).last, dateKey(day(-2)));
  assert.equal(inspect(older).level, 1);
});
test('two offline devices converge, including same-day conflicts and JSON backup round trips', () => {
  const a = study(blank(), 0);
  const b = study(blank(), 1, true, 'f1', 'b');
  const c = study(blank(), 1, false, 'f1', 'c');
  const ab = mergeSharedProgress(a, b);
  assert.equal(inspect(ab, 1).level, 2);
  const merged = mergeSharedProgress(mergeSharedProgress(ab, c), ab);
  const restored = JSON.parse(JSON.stringify(merged));
  assert.deepEqual(
    inspect(restored, 1),
    inspect(mergeSharedProgress(c, ab), 1),
  );
  assert.equal(inspect(restored, 1).level, 0);
  assert.equal(restored.answers.f1.attempts, 3);
  assert.equal(restored.activity[dateKey(day(1))], 2);
});
test('ten due items per day, priority for errors, no fillers, repeats or carry-over quota', () => {
  const p = blank();
  for (const q of questions.slice(0, 25)) study(p, 0, q.id !== 'p1', q.id);
  assert.equal(plan(p).done, 0);
  const first = plan(p, 1);
  assert.equal(first.batch[0].id, 'p1');
  assert.equal(first.batch.length, 10);
  assert.equal(new Set(first.batch.map((q) => q.id)).size, 10);
  for (const q of first.batch) study(p, 1, true, q.id);
  assert.equal(plan(p, 1).done, 10);
  assert.deepEqual(plan(p, 1).batch, []);
  assert.equal(plan(p, 2).batch.length, 10);
  assert.equal(plan(p, 2).done, 0);
});
test('automatic recall respects the due date but keeps manual practice usable', () => {
  const p = recordSharedAnswer(blank(), 'f1', true);
  const current = questions.slice(60, 70),
    old = questions.slice(0, 10);
  for (const build of [lessonWithRecall, mixPractice]) {
    assert.deepEqual(
      build(current, old, p).filter((q) => q.id === 'f1'),
      [],
    );
    assert.equal(build(current, old, p).length, 10);
  }
});
test('audio and writing of one phrase are not both suggested on the same day', () => {
  const p = blank();
  for (const id of ['u2-07', 'u2-09']) study(p, 0, true, id);
  const batch = plan(p, 1).batch;
  assert.equal(batch.length, 1);
  study(p, 1, true, batch[0].id);
  assert.equal(plan(p, 1).batch.length, 0);
  assert.equal(plan(p, 2).batch.length, 1);
});
test('repeating material ahead of schedule never delays a planned review', () => {
  const p = study(blank(), 0);
  study(p, 1);
  study(p, 2);
  assert.equal(inspect(p, 2).next, dateKey(day(4)));
  assert.equal(plan(p, 2).done, 0);
  assert.equal(plan(p, 4).batch.length, 1);
});
test('earlier blocks never inject the same German phrase the learner is about to practise', () => {
  const item = {
    id: 'new',
    type: 'write',
    lesson: 'b',
    prompt: 'Перевод',
    answers: ['Ich arbeite'],
  };
  const previous = {
    id: 'old',
    type: 'listen',
    lesson: 'a',
    prompt: 'На слух',
    audio: 'Ich arbeite.',
  };
  const p = {
    answers: { old: { attempts: 1, lastCorrect: true, correct: 1 } },
  };
  assert.deepEqual(lessonWithRecall([item], [previous], p), [item]);
});
test('a smaller optional goal keeps all older goals and defaults intact', async () => {
  const { dailyGoal } = await import('./scheduler.js');
  for (const goal of [10, 20, 30, 100, 120, 150])
    assert.equal(dailyGoal({ dailyGoal: goal }), goal);
  assert.equal(dailyGoal({}), 120);
});
test('the answer hint matches the next eligible date in both practice modes', async () => {
  const { reviewHint } = await import('./scheduler.js');
  const p = study(blank(), 0);
  assert.match(reviewHint(inspect(p), day(0)), /завтра/);
  study(p, 1);
  study(p, 4);
  assert.match(reviewHint(inspect(p, 4), day(4)), /Закреплено.*10 января/);
});
test('invalid inputs leave progress untouched', () => {
  const p = {};
  assert.throws(() => recordSharedAnswer(p, '', 'yes'), TypeError);
  assert.throws(
    () => recordSharedAnswer(p, 'f1', true, { date: new Date(NaN) }),
    RangeError,
  );
  assert.throws(() => recordSharedAnswer(p, 'f1', 'false'), TypeError);
  assert.deepEqual(p, {});
});
test('merging newer and older snapshots of one replica counts each attempt once', () => {
  const old = study(blank(), 0);
  const fresh = study(structuredClone(old), 1);
  for (const [a, b] of [
    [old, fresh],
    [fresh, old],
    [fresh, fresh],
  ]) {
    const merged = mergeSharedProgress(a, b);
    assert.deepEqual(merged.answers.f1, {
      attempts: 2,
      correct: 2,
      lastCorrect: true,
    });
    assert.equal(inspect(merged, 1).level, 2);
  }
  assert.equal(old.answers.f1.attempts, 1);
});
test('review is due on the next local calendar day even across a daylight saving change', () => {
  for (const [month, start] of [
    [2, 8],
    [10, 1],
  ]) {
    const p = recordSharedAnswer({}, 'f1', true, {
      date: new Date(2026, month, start, 0, 10),
    });
    const due = new Date(2026, month, start + 1, 0, 5);
    assert.equal(dailyPlan(questions, p, due).batch[0].id, 'f1');
  }
});
