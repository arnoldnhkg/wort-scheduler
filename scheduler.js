import { dateKey } from './progress.js';

const gaps = [1, 3, 7, 14, 30];
export const dailyLimit = 10;

// Store local calendar days. UTC here is only used for date arithmetic across DST.
export function advanceDays(key, count) {
  const d = new Date(key + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + count);
  return d.toISOString().slice(0, 10);
}
const validDay = (key) =>
  /^\d{4}-\d\d-\d\d$/.test(key) &&
  Number.isFinite(Date.parse(key)) &&
  advanceDays(key, 0) === key;

function observations(progress) {
  const records = new Map();
  for (const client of Object.values(progress.syncV2?.clients || {})) {
    for (const [id, entry] of Object.entries(client.answers || {})) {
      if (!records.has(id)) records.set(id, { days: new Map(), legacy: null });
      const record = records.get(id);
      if (!entry.days) {
        // Pre-schedule replicas only give us the latest answer, not its history.
        if (
          entry.at > 0 &&
          entry.at < 8640000000000000 &&
          entry.at > (record.legacy?.at || 0)
        )
          record.legacy = entry;
        continue;
      }
      for (const [key, value] of Object.entries(entry.days)) {
        if (!validDay(key) || (value !== 1 && value !== 0)) continue;
        // One observation per question/day. A same-day retry cannot erase a miss.
        record.days.set(key, Math.min(value, record.days.get(key) ?? 1));
      }
    }
  }
  for (const { days, legacy } of records.values()) {
    if (!legacy) continue;
    const key = dateKey(new Date(legacy.at));
    days.set(key, Math.min(Number(legacy.lastCorrect), days.get(key) ?? 1));
  }
  return records;
}

export function learningHistory(progress, today = new Date()) {
  const now = dateKey(today),
    records = observations(progress),
    history = new Map();
  for (const [id, answer] of Object.entries(progress.answers || {})) {
    if (!answer?.attempts) continue;
    let next = null,
      last = null,
      level = 0,
      reviewed = false,
      misses = 0;
    const days = records.get(id)?.days || [];
    for (const [key, value] of [...days].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      if (key === now)
        reviewed = next
          ? key >= next
          : Boolean(progress.syncV2?.base?.answers?.[id]?.attempts);
      last = key;
      if (!value) {
        level = 0;
        misses++;
        next = advanceDays(key, 1);
      } else if (!next || key >= next) {
        level = Math.min(gaps.length, level + 1);
        next = advanceDays(key, gaps[level - 1]);
      }
    }
    history.set(id, {
      last,
      next,
      level,
      reviewed,
      misses,
      due: !next || next <= now,
    });
  }
  return history;
}

export function phrase(q) {
  const text =
    q.audio ||
    q.answers?.[0] ||
    q.stem?.replace('___', q.options?.[q.answer]) ||
    q.options?.[q.answer];
  return text && /[a-zäöüß]/i.test(text)
    ? text
        .toLowerCase()
        .replace(/[.,?!]/g, '')
        .trim()
    : q.id;
}
export function dailyPlan(items, progress, today = new Date()) {
  const history = learningHistory(progress, today),
    pool = [],
    used = new Set(),
    now = dateKey(today);
  let done = 0,
    secure = 0,
    next = null,
    seen = 0;
  for (const q of items) {
    const h = history.get(q.id);
    if (!h) continue;
    seen++;
    if (h.reviewed) done++;
    if (h.last === now) used.add(phrase(q));
    if (h.level >= 3) secure++;
    if (!h.due) {
      if (!next || h.next < next) next = h.next;
      continue;
    }
    const a = progress.answers[q.id];
    const struggling = !a.lastCorrect || (h.last && h.level === 0);
    const priority = struggling
      ? 2
      : h.misses || a.attempts > a.correct
        ? 1
        : 0;
    pool.push({
      q,
      priority,
      date: h.next || '',
      misses: h.misses,
      phrase: phrase(q),
    });
  }
  const due = pool.length;
  pool.sort(
    (a, b) =>
      b.priority - a.priority ||
      a.date.localeCompare(b.date) ||
      b.misses - a.misses,
  );
  const batch = [];
  while (batch.length + done < dailyLimit && pool.length) {
    const prev = batch.at(-1);
    const candidates = pool.filter((x) => !used.has(x.phrase));
    if (!candidates.length) break;
    const top = candidates.filter((x) => x.priority === candidates[0].priority);
    const pick =
      top.find(({ q }) => q.type !== prev?.type && q.lesson !== prev?.lesson) ||
      top.find(({ q }) => q.type !== prev?.type) ||
      top.find(({ q }) => q.lesson !== prev?.lesson) ||
      top[0];
    batch.push(pick.q);
    used.add(pick.phrase);
    pool.splice(pool.indexOf(pick), 1);
  }
  return {
    batch,
    seen,
    secure,
    due,
    history,
    done: Math.min(done, dailyLimit),
    next: due && !batch.length ? advanceDays(dateKey(today), 1) : next,
  };
}

export function dateLabel(key, today = new Date()) {
  if (!key) return '';
  if (key <= dateKey(today)) return 'сегодня';
  if (key === advanceDays(dateKey(today), 1)) return 'завтра';
  return new Date(key + 'T12:00:00').toLocaleDateString('ru-RU', {
    day: 'numeric',
    month: 'long',
  });
}
export function reviewHint(record, today = new Date()) {
  if (!record?.next) return '';
  const level = ['Повторим ещё раз', 'Знакомство', 'Закрепляем', 'Закреплено'][
    Math.min(record.level, 3)
  ];
  return (
    level +
    ' · ' +
    (record.level ? 'Следующее повторение — ' : '') +
    dateLabel(record.next, today)
  );
}

// Learning plans only reorder supplied exercises. They never generate or change answers.
const norm = (value) =>
  String(value ?? '')
    .normalize('NFC')
    .toLocaleLowerCase('de-DE')
    .trim()
    .replace(/\s+/g, ' ');
export function exerciseKey(q) {
  const answer = q.type === 'write' ? q.answers?.[0] : q.options?.[q.answer];
  return [q.type, q.prompt, q.stem, q.audio, answer].map(norm).join('§');
}
export function uniqueExercises(items) {
  const used = new Set();
  return items.filter((q) => {
    const key = exerciseKey(q);
    if (used.has(key)) return false;
    used.add(key);
    return true;
  });
}
function scheduled(items, history) {
  return items.filter((q) => history.get(q.id)?.due);
}
function scored(items, progress, random = Math.random) {
  const recent = progress.recentQuestions || [],
    answers = progress.answers || {};
  return uniqueExercises(items)
    .map((q) => {
      const pos = recent.lastIndexOf(q.id),
        attempts = answers[q.id]?.attempts || 0;
      return {
        q,
        score:
          (pos < 0 ? 32 : -32 + (recent.length - 1 - pos) * 0.4) +
          (answers[q.id]?.lastCorrect === false ? 20 : 0) -
          Math.min(attempts, 15) * 1.5 +
          random() * 2,
      };
    })
    .sort((a, b) => b.score - a.score)
    .map((row) => row.q);
}
export function interleave(items) {
  const pool = [...items],
    out = [];
  let last = '';
  while (pool.length) {
    let index = pool.findIndex((q) => q.type !== last);
    if (index < 0) index = 0;
    const [q] = pool.splice(index, 1);
    out.push(q);
    last = q.type;
  }
  return out;
}
export function mixPractice(
  current,
  prior,
  progress,
  count = 10,
  random = Math.random,
) {
  const history = learningHistory(progress);
  const currentSorted = scored(current, progress, random).sort(
    (a, b) =>
      Number(history.get(a.id)?.due === false) -
      Number(history.get(b.id)?.due === false),
  );
  const priorSorted = scored(scheduled(prior, history), progress, random);
  const priorSlots = priorSorted.length
    ? Math.min(3, Math.floor(count * 0.3))
    : 0;
  const picked = [],
    used = new Set();
  function add(items, limit) {
    for (const q of items) {
      if (picked.length >= limit) break;
      const key = phrase(q);
      if (!used.has(key)) {
        used.add(key);
        picked.push(q);
      }
    }
  }
  add(currentSorted, count - priorSlots);
  add(priorSorted, count);
  add(currentSorted, count);
  // Only an explicitly requested mix may need two formats of the same phrase.
  return interleave(
    uniqueExercises([...picked, ...currentSorted]).slice(0, count),
  );
}
// Keep productive tasks at the end of each lesson.
function writingOrder(group) {
  const tasks = group.filter((q) => q.type === 'write');

  return tasks;
}
export function lessonWithRecall(
  lesson,
  earlier,
  progress,
  random = Math.random,
) {
  const fresh = uniqueExercises(lesson);
  const used = new Set(fresh.map(phrase)),
    recall = [];
  for (const q of scored(
    scheduled(earlier, learningHistory(progress)),
    progress,
    random,
  )) {
    const key = phrase(q);
    if (used.has(key)) continue;
    used.add(key);
    recall.push(q);
    if (recall.length === 2) break;
  }
  // Alternating meaning and listening is useful. Keep free production for the end.
  const recognition = studyOrder(fresh.filter((q) => q.type !== 'write'));
  return [...recognition, ...recall, ...writingOrder(fresh)];
}
export function trackRecent(progress, id, limit = 75) {
  const current = Array.isArray(progress.recentQuestions)
    ? progress.recentQuestions
    : [];
  progress.recentQuestions = [...current.filter((x) => x !== id), id].slice(
    -limit,
  );
}
export const dailyGoals = [10, 20, 30, 100, 120, 150];
export function dailyGoal(settings) {
  return dailyGoals.includes(settings?.dailyGoal) ? settings.dailyGoal : 120;
}
export function streakDays(activity = {}, goal = 120, today = new Date()) {
  let cursor = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const key = (d) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  if ((activity[key(cursor)] || 0) < goal) cursor.setDate(cursor.getDate() - 1);
  let count = 0;
  while ((activity[key(cursor)] || 0) >= goal && count < 3650) {
    count++;
    cursor.setDate(cursor.getDate() - 1);
  }
  return count;
}

// Catalogue order inside a block is 6 recognition, 2 listening, 2 writing.
// Distance between a sentence and its second use prevents immediate copying.
export function studyOrder(items) {
  const groups = new Map();
  for (const q of items) {
    if (!groups.has(q.lesson)) groups.set(q.lesson, []);
    groups.get(q.lesson).push(q);
  }
  return [...groups.values()].flatMap((group) => {
    const choices = group.filter((q) => q.type === 'choice'),
      audio = group.filter((q) => q.type === 'listen');
    const writing = writingOrder(group);
    if (choices.length !== 6 || audio.length !== 2)
      return [...interleave([...choices, ...audio]), ...writing];
    return [
      choices[0],
      audio[0],
      choices[3],
      choices[4],
      audio[1],
      choices[1],
      choices[5],
      choices[2],
      ...writing,
    ];
  });
}
