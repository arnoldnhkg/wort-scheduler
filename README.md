# Wort Scheduler

An offline spaced-repetition engine extracted from Wort, a German practice app. Use it in a browser or in Node.js to decide which exercises a learner should review next. No runtime dependencies, account or server required.

Suppose a learner misses **Wo ist der Bahnhof?** on a phone, then practices **Der Zug kommt** as both a listening and a writing exercise. The next day, three exercises are due. Wort puts the missed question first and shows just one version of the train sentence. The other version stays eligible for another day.

## Try it

From a local copy with Node.js 20 or later, run:

```sh
node example.js
node --test
```

The [example](example.js) merges two offline study sessions and prints:

```text
Due: 3
Review in order: station, train
```

## Add a review queue

Copy `index.js`, `scheduler.js` and `progress.js` together into an ES module project. Each exercise needs a stable string ID. For listening tasks, `audio` is the spoken text.

```js
import { recordSharedAnswer, dailyPlan } from './index.js';

const items = [{ id: 'tea', type: 'write', answers: ['Einen Tee, bitte.'] }];
const progress = {};
recordSharedAnswer(progress, 'tea', true, {
  replica: 'phone',
  date: new Date(2027, 0, 1, 12)
});

const plan = dailyPlan(items, progress, new Date(2027, 0, 2, 12));
console.log(plan.batch[0].id); // tea
console.log(plan.history.get('tea').next); // 2027-01-02
```

| Event | Scheduling rule |
| --- | --- |
| First correct answer | Review tomorrow. Unseen items stay out of the review queue. |
| Correct answer on or after the due date | Advance through intervals of 1, 3, 7, 14 and 30 calendar days. |
| Early correct answer | Keep the existing due date. |
| Miss, even if corrected the same day | Reset the interval and review tomorrow. |
| More than 10 exercises due | Prioritize mistakes and limit the daily queue to 10 reviews, including completed reviews. |

`dailyPlan` returns the due count before deduplication, the remaining `batch`, the completed count `done` and a per-ID `history` map. Phrases are compared using lowercase text with basic punctuation removed. This heuristic targets German and other Latin-script exercises. It does not infer translations or synonyms.

## Save and merge progress

`recordSharedAnswer` updates its progress object in place. Save that entire object as JSON. Give each concurrent writer its own replica ID. Two independent writers using the same ID can lose attempts. The default ID is generated per module instance and owner.

```js
import { mergeSharedProgress } from './index.js';

const combined = mergeSharedProgress(phoneSnapshot, laptopSnapshot);
```

Merge only trusted snapshots of **one learner** with a common starting history. Each replica keeps cumulative counts, so merging the same snapshot twice does not double its attempts. Conflicts on the same local day favor the missed answer for scheduling. The caller handles storage, transport and clock settings.

## Contributing

For a scheduling bug, include the local time zone, a short sequence of dated answers and the expected next review date. Use invented exercise IDs and synthetic answers. Add a regression case to [scheduler.test.js](scheduler.test.js) and run `node --test` before opening a pull request.

[MIT license](LICENSE)
