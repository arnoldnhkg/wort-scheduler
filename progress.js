export function dateKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
const object = (x) =>
  x && typeof x === 'object' && !Array.isArray(x) ? x : {};
const count = (x) => (Number.isSafeInteger(x) && x >= 0 ? x : 0);
const validAnswer = (x) =>
  x && count(x.attempts) > 0 && typeof x.lastCorrect === 'boolean';
const copy = (x) => JSON.parse(JSON.stringify(x));
const cloneAnswers = (x) =>
  Object.fromEntries(
    Object.entries(object(x))
      .filter(([, v]) => validAnswer(v))
      .map(([id, v]) => [
        id,
        {
          attempts: count(v.attempts),
          correct: Math.min(count(v.correct), count(v.attempts)),
          lastCorrect: v.lastCorrect,
        },
      ]),
  );
const cloneActivity = (x) =>
  Object.fromEntries(
    Object.entries(object(x)).filter(
      ([day, n]) =>
        /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isSafeInteger(n) && n >= 0,
    ),
  );

export function ensureSharedCounters(progress) {
  if (!progress.syncV2 || !object(progress.syncV2.base).answers) {
    progress.syncV2 = {
      base: {
        answers: cloneAnswers(progress.answers),
        activity: cloneActivity(progress.activity),
      },
      clients: {},
    };
  }
  progress.syncV2.clients = object(progress.syncV2.clients);
  return progress;
}

// Duplicating a tab clones sessionStorage. A fresh document needs its own counter.
export function uniqueID() {
  return (
    globalThis.crypto?.randomUUID?.() ||
    Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)
  );
}
// A guest and a signed-in learner may answer the same question in this document.
const replicas = new Map();
export function tabReplicaId(owner = null) {
  if (!replicas.has(owner)) replicas.set(owner, uniqueID());
  return replicas.get(owner);
}

export function recalculateShared(progress) {
  ensureSharedCounters(progress);
  const base = progress.syncV2.base;
  const answers = cloneAnswers(base.answers),
    activity = cloneActivity(base.activity);
  const latest = Object.create(null);
  for (const [clientId, client] of Object.entries(
    object(progress.syncV2.clients),
  )) {
    for (const [id, entry] of Object.entries(object(client.answers))) {
      if (!validAnswer(entry)) continue;
      const current = Object.hasOwn(answers, id)
        ? answers[id]
        : { attempts: 0, correct: 0, lastCorrect: false };
      current.attempts += count(entry.attempts);
      current.correct += Math.min(count(entry.correct), count(entry.attempts));
      answers[id] = current;
      const time = Number(entry.at) || 0;
      if (
        !latest[id] ||
        time > latest[id].at ||
        (time === latest[id].at && clientId > latest[id].id)
      )
        latest[id] = { at: time, id: clientId, lastCorrect: entry.lastCorrect };
    }
    for (const [day, n] of Object.entries(object(client.activity))) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(day))
        activity[day] = (activity[day] || 0) + count(n);
    }
  }
  for (const [id, latestEntry] of Object.entries(latest))
    answers[id].lastCorrect = latestEntry.lastCorrect;
  progress.answers = answers;
  progress.activity = activity;
  return progress;
}

export function recordSharedAnswer(
  progress,
  id,
  correct,
  { owner = null, replica = tabReplicaId(owner), date = new Date() } = {},
) {
  for (const key of [id, replica]) {
    if (
      typeof key !== 'string' ||
      !key.trim() ||
      Object.hasOwn(Object.prototype, key)
    )
      throw new TypeError('Use non-empty, non-reserved string IDs');
  }
  if (typeof correct !== 'boolean')
    throw new TypeError('Expected a Boolean result');
  if (!(date instanceof Date) || !Number.isFinite(date.getTime()))
    throw new RangeError('Invalid study date');
  ensureSharedCounters(progress);
  const clients = progress.syncV2.clients,
    client = clients[replica] || { answers: {}, activity: {} };
  client.answers = object(client.answers);
  client.activity = object(client.activity);
  const old = client.answers[id] || { attempts: 0, correct: 0 };
  const day = dateKey(date),
    days = old.days || {};
  days[day] = Math.min(days[day] ?? 1, Number(Boolean(correct)));
  client.answers[id] = {
    attempts: count(old.attempts) + 1,
    correct: count(old.correct) + Number(Boolean(correct)),
    lastCorrect: Boolean(correct),
    at: date.getTime(),
    days,
  };
  client.activity[day] = count(client.activity[day]) + 1;
  clients[replica] = client;
  recalculateShared(progress);
  const recent = Array.isArray(progress.recentQuestions)
    ? progress.recentQuestions
    : [];
  progress.recentQuestions = [...recent.filter((x) => x !== id), id].slice(-75);
  return progress;
}

function maxRecord(a, b) {
  if (!a) return b ? copy(b) : null;
  if (!b) return copy(a);
  const newer =
    count(a.attempts) > count(b.attempts)
      ? a
      : count(b.attempts) > count(a.attempts)
        ? b
        : (Number(a.at) || 0) >= (Number(b.at) || 0)
          ? a
          : b;
  return copy(newer);
}
function mergeAnswerMaps(a, b) {
  const out = {};
  for (const id of new Set([
    ...Object.keys(object(a)),
    ...Object.keys(object(b)),
  ])) {
    const v = maxRecord(object(a)[id], object(b)[id]);
    if (v) out[id] = v;
  }
  return out;
}
function mergeActivity(a, b) {
  const out = {};
  for (const day of new Set([
    ...Object.keys(object(a)),
    ...Object.keys(object(b)),
  ]))
    out[day] = Math.max(count(object(a)[day]), count(object(b)[day]));
  return out;
}

// The preferred snapshot supplies unrelated metadata.
// Answer counters always merge as a grow-only set; nothing is summed twice.
export function mergeSharedProgress(
  first,
  second,
  { preferred = 'second' } = {},
) {
  const a = copy(object(first)),
    b = copy(object(second));
  ensureSharedCounters(a);
  ensureSharedCounters(b);
  const other = preferred === 'first' ? b : a,
    chosen = preferred === 'first' ? a : b;
  const merged = { ...other, ...chosen };
  const ca = object(a.syncV2.clients),
    cb = object(b.syncV2.clients),
    clients = {};
  for (const id of new Set([...Object.keys(ca), ...Object.keys(cb)])) {
    const left = object(ca[id]),
      right = object(cb[id]);
    clients[id] = {
      answers: mergeAnswerMaps(left.answers, right.answers),
      activity: mergeActivity(left.activity, right.activity),
    };
  }
  merged.syncV2 = {
    base: {
      answers: mergeAnswerMaps(a.syncV2.base.answers, b.syncV2.base.answers),
      activity: mergeActivity(a.syncV2.base.activity, b.syncV2.base.activity),
    },
    clients,
  };
  merged.recentQuestions = [
    ...new Set([
      ...(Array.isArray(other.recentQuestions) ? other.recentQuestions : []),
      ...(Array.isArray(chosen.recentQuestions) ? chosen.recentQuestions : []),
    ]),
  ].slice(-75);
  return recalculateShared(merged);
}
