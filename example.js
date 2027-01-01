import { recordSharedAnswer, mergeSharedProgress, dailyPlan } from './index.js';

const items = [
  { id: 'station', type: 'write', answers: ['Wo ist der Bahnhof?'] },
  { id: 'train', type: 'listen', audio: 'Der Zug kommt.' },
  { id: 'train-text', type: 'write', answers: ['Der Zug kommt'] },
];
const friday = new Date(2027, 0, 1, 12);
const saturday = new Date(2027, 0, 2, 12);
const phone = {},
  laptop = {};
recordSharedAnswer(phone, 'station', false, { replica: 'phone', date: friday });
recordSharedAnswer(phone, 'train', true, { replica: 'phone', date: friday });
recordSharedAnswer(laptop, 'train-text', true, {
  replica: 'laptop',
  date: friday,
});
const progress = mergeSharedProgress(phone, laptop);
const plan = dailyPlan(items, progress, saturday);
console.log('Due:', plan.due);
console.log('Review in order:', plan.batch.map((item) => item.id).join(', '));
