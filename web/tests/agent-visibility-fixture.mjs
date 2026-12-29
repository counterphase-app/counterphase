/** An invented profile with something of every kind, for what a connected agent can see. Nothing in it is about a real person. */
import { createConfigFile } from '../server/config.mjs';
import { itemIdOf } from '../server/item-id.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { createCalendarModule } from '../server/modules/calendar/index.mjs';
import { DRAFT_MODULES } from '../server/modules/index.mjs';
import { createMailModule } from '../server/modules/mail/index.mjs';
import { createTaskAppsModule } from '../server/modules/task-apps/index.mjs';
import { createTrendingModule } from '../server/modules/trending/index.mjs';
import { HOME, ok, WORK } from './server-choices-helpers.mjs';
import { fakeCredentials, until } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

/** In everything that is private, and nowhere else. */
export const SECRET = 'quillwort';
/** What the favourite is called, in no title or text: only the star makes it a favourite. */
export const FAVOURITE = 'Estuary Letters';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** “Delivery tomorrow” counts from the day the mail was sent, so these are sent today, also just after midnight. */
const sentToday = (hours) => ({ publishedAt: Math.max(new Date().setHours(0, 0, 0, 0) + (24 - hours) * 1000, Date.now() - hours * HOUR) });
const CALENDAR = { id: 'c'.repeat(12), type: 'calendar', label: 'Family calendar' };
const FEEDS = [
  { url: 'https://quay.example/feed', title: 'Quay Courier' },
  { url: 'https://tideline.example/feed', title: 'Tideline' },
  { url: 'https://dispatch.example/feed', title: 'Northern Dispatch' },
  { url: 'https://letters.example/feed', title: FAVOURITE },
  { url: 'https://hour.example/feed', title: 'The Harbour Hour', module: 'podcasts' },
  { url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UCinvented000000000000000', title: 'Workshop Notes', module: 'youtube' },
];
const CLAUDE = { type: 'cli', cli: 'claude', model: 'default', effort: 'low' };

/** Rates everything the same, and writes one edition: a paragraph for each part that it was given something for. */
async function askClaude({ systemPrompt, prompt }) {
  const { items = [], mails = [] } = JSON.parse(prompt);
  if (/Write a personal English briefing/.test(systemPrompt)) {
    const parts = Map.groupBy(items, ({ section }) => section);
    return { text: JSON.stringify({ sections: [...parts].slice(0, 6).map(([section, of]) => ({ section, text: of[0].text, items: [of[0].n], action: 'none', target: 0 })) }) };
  }
  if (mails.length) {
    return { text: JSON.stringify({ items: mails.map(({ n, subject }) => (/key|rota/i.test(subject)
      ? { n, lane: 'matters', group: 'reply', rank: 80, ask: `Answer about: ${subject}`, line: 'Waits for an answer.', replies: [] } : { n, lane: 'recent', group: 'good', rank: 20, line: 'For information.' })) }) };
  }
  return { text: JSON.stringify({ items: items.map(({ n, title }) => ({ n, importance: /ferry|bridge/i.test(title || '') ? 75 : 55, summary: `In short: ${title}.`, why: 'About the harbour.', subjects: ['harbour'] })) }) };
}

const realModules = (found) => {
  const credentials = fakeCredentials();
  const ours = {
    mail: createMailModule({ credentials }), calendar: createCalendarModule({ credentials }), trending: createTrendingModule({ settleMs: 0 }),
    'task-apps': createTaskAppsModule({ credentials, appleRemindersAvailable: false }),
    ai: createAiModule({ askClaude, credentials, checkKey: async () => {}, detect: async () => ({ clis: [], local: [] }), tickMs: 20, quietMs: 0, minBatch: 1, settleMs: 0 }),
  };
  return DRAFT_MODULES.filter(({ id }) => !['choices', 'phone', 'updates'].includes(id)).map((one) => ours[one.id] || one).map(({ id, start }) => ({
    id, start: async (ctx) => {
      if (ctx.mailbox) found.mailbox = ctx.mailbox;
      return start(ctx);
    },
  }));
};

const story = (host, n, title, body, hours, more = {}) => ({
  guid: `${host}-${n}`, url: `https://${host}.example/${n}`, title, author: '', excerpt: body.slice(0, 160), body, publishedAt: Date.now() - hours * HOUR, ...more,
});
const letter = (n, from, title, body, hours, more = {}) => ({
  externalId: `m${n}`, kind: 'mail', sourceLabel: 'Home', title, author: `${from} <${from.split(' ')[0].toLowerCase()}@post.example>`, sender: `${from.split(' ')[0].toLowerCase()}@post.example`,
  folder: 'INBOX', thread: [`t${n}`], excerpt: body.slice(0, 160), body, publishedAt: Date.now() - hours * HOUR, ...more,
});
const dayOf = (at) => new Date(at).toLocaleDateString('en-CA');

/** @param {any} t @param {{ dataDir?: string, more?: any[] }} [options]   `more`: other modules, also in place of one with the same id */
export async function openProfile(t, { dataDir, more = [] } = {}) {
  const found = {};
  const app = await openReaders(t, { dataDir, feeds: FEEDS, accounts: [HOME, WORK, CALENDAR], modules: [...realModules(found).filter(({ id }) => !more.some((one) => one.id === id)), ...more] });
  const { store } = app;
  const must = async (path, body) => {
    const answer = await app.person(path, body);
    if (answer.status !== 200) throw new Error(`${path}: ${answer.status} ${answer.text}`);
    return answer.body;
  };
  const [quay, tide, north, letters, hour, video] = FEEDS;
  const fetched = { ...ok, lastAttemptAt: Date.now(), lastSuccessAt: Date.now() };
  for (const { id } of [HOME, CALENDAR]) await must('/api/choices/account', { account: id, ai: 'agent' });
  await must('/api/choices/account', { account: WORK.id, ai: 'none' });

  await store.recordFetch(quay.url, [
    story('quay', 1, 'Electric harbour ferry makes its first crossing', 'The first electric harbour ferry carried 90 passengers and used a third of its battery. '.repeat(400), 2),
    ...[3, 15, 27, 51, 69].map((hours, n) => story('quay', 10 + n, ['Night buses return', 'Snow on the pass', 'A longer pier', 'The oldest lamp', 'Winter swimming'][n], `Rosa Bell reports from the quay, part ${5 - n}.`, hours, { author: 'Rosa Bell' })),
    story('quay', 20, `Hidden ${SECRET} report`, `Everything about ${SECRET}.`, 4, { author: 'Rosa Bell' }),
  ], fetched);
  await store.recordFetch(tide.url, [story('tide', 1, 'Electric harbour ferry chargers arrive without training', 'Dock workers say the electric harbour ferry chargers came without the promised training.', 3), story('tide', 2, 'A kelp harvest', 'The first full kelp harvest off the point.', 30)], fetched);
  await store.recordFetch(north.url, [story('north', 1, 'Council to vote on more electric harbour ferry orders', 'The council decides in January whether to order four more electric harbour ferry boats.', 4)], fetched);
  await store.recordFetch(letters.url, [story('letters', 1, 'Why small theatres survive', 'Three stages with fewer than 80 seats share one lighting crew.', 5)], fetched);
  await store.recordFetch(hour.url, [1, 2, 3].map((n) => story('hour', n, `Harbour hour ${n}: how a lock works`, 'Two lock keepers describe a night shift.', n * 6, { kind: 'podcast', media: { url: `https://hour.example/${n}.mp3`, mimeType: 'audio/mpeg', durationSec: 2400 } })), { ...fetched, module: 'podcasts' });
  await store.recordFetch(video.url, [1, 2].map((n) => story('workshop', n, `Restoring a canoe, part ${n}`, 'A boat builder replaces three ribs.', n * 7, { kind: 'video', media: { durationSec: 1080 }, url: `https://www.youtube.com/watch?v=invented00${n}` })), { ...fetched, module: 'youtube' });
  const post = (network, who, n, words, hours) => ({ externalId: `${who}-${n}`, kind: 'social', sourceLabel: `@${who}@pier.example`, author: `${who[0].toUpperCase()}${who.slice(1)} Frost`, title: words, excerpt: words, body: words,
    url: `https://pier.example/@${who}/${n}`, publishedAt: Date.now() - hours * HOUR, extra: { network, handle: `@${who}@pier.example`, postText: words } });
  await store.upsertItems('social:mila', [post('Mastodon', 'mila', 1, 'The tide museum opens again in March.', 1), post('Mastodon', 'mila', 2, 'Our rain gauge data is public from today.', 26)]);
  await store.upsertItems('social:tom', [post('Bluesky', 'tom', 1, 'The choir needs two more basses before the concert.', 2)]);

  const homeMail = [
    letter(1, 'Ines Marlow', 'Boat house key', 'Can you bring the boat house key on Saturday morning? I need an answer by Friday.', 1),
    letter(2, 'Paul Reed', 'Rota for January', 'Please send me your free days for the January rota by Monday.', 3),
    letter(3, 'Home Goods', 'Order HG-20417 has shipped', 'Your parcel is on its way with DPD. Tracking number 15501234567890. Order HG-20417. Estimated delivery tomorrow.', 5, sentToday(5)),
    letter(4, 'Corner Bookshop', 'Order CB-48213 dispatched', 'Royal Mail has your parcel. Your order CB-48213 has shipped. Tracking number AB123456789GB. Estimated delivery tomorrow.', 6, sentToday(6)),
    ...[5, 6, 7, 8, 9, 10].map((n) => letter(n, `Reader ${n}`, `Reading group, evening ${n}`, `Notes of evening ${n}.`, n * 5)),
    letter(11, `Dr ${SECRET}`, `Results ${SECRET}`, `All about ${SECRET}. Your parcel is on its way with DPD. Tracking number 15509999999999. Order ${SECRET}-1 has shipped.`, 2),
    letter(12, 'Ada Lind', 'Your sign-in code', 'Your verification code is 482913. It works for ten minutes.', 1),
  ];
  const workMail = [
    { ...letter(20, 'Omar Vale', `Budget ${SECRET}`, `The ${SECRET} budget. Your parcel is on its way with DPD. Tracking number 15508888888888. Order ${SECRET}-2 has shipped.`, 1), sourceLabel: 'Work' },
  ];
  for (const [{ id }, letters] of [[HOME, homeMail], [WORK, workMail]]) {
    const source = `mail:${id}`;
    await store.upsertItems(source, letters);
    // The same mail where it lies in the mailbox, which is what sorting and parcels read.
    found.mailbox.saveFolders(source, [{ path: 'INBOX', name: 'Inbox', role: 'inbox' }]);
    found.mailbox.add(source, 'INBOX', letters.map((one, n) => {
      const from = { name: one.author.split(' <')[0], address: one.sender };
      return { uid: n + 1, id: itemIdOf(source, one.externalId), at: one.publishedAt, isSeen: false, isAnswered: false, thread: one.thread,
        data: { externalId: one.externalId, title: one.title, author: from.name, from, to: [{ name: 'Reader', address: 'reader@home.example' }], cc: [], excerpt: one.excerpt, text: one.body, files: [], messageId: `<${one.externalId}@post.example>` } };
    }));
  }
  const midday = new Date().setHours(23, 0, 0, 0);
  const event = (n, title, at, place, more = {}) => ({ externalId: `e${n}`, kind: 'event', sourceLabel: 'Family calendar', title, body: `${title}, bring the tickets.`, publishedAt: Date.now() - DAY, extra: { place, startsAt: at, endsAt: at + HOUR / 2, ...more } });
  await store.upsertItems(`calendar:${CALENDAR.id}`, [event(1, 'Dinner with Noor', midday, 'Pier 4', { endsAt: midday + HOUR - 1000 }), event(2, 'Dentist', midday + DAY - 12 * HOUR, 'Mill Lane 2'), event(3, 'Rowing club', midday + 6 * DAY, 'Boat house'), event(4, `Visit ${SECRET}`, midday - HOUR, 'Clinic')]);

  await must('/api/items/state', { notes: [{ id: 'note-local-1', title: 'Ferry idea', body: 'Ask the harbour office about a morning crossing.', status: 'active' }, { id: 'note-local-2', title: `About ${SECRET}`, body: `The ${SECRET} plan.`, status: 'active' }] });
  const ids = {
    ferry: await app.idOf('Electric harbour ferry makes its first crossing'), pier: await app.idOf('A longer pier'), lamp: await app.idOf('The oldest lamp'), hiddenReport: await app.idOf(`Hidden ${SECRET} report`),
    podcast: await app.idOf('Harbour hour 2: how a lock works'), video: await app.idOf('Restoring a canoe, part 2'), key: await app.idOf('Boat house key'), results: await app.idOf(`Results ${SECRET}`), visit: await app.idOf(`Visit ${SECRET}`),
    budget: await app.idOf(`Budget ${SECRET}`), theatres: await app.idOf('Why small theatres survive'), code: await app.idOf('Your sign-in code'), dinner: await app.idOf('Dinner with Noor'), post: await app.idOf('The tide museum opens again in March.'),
  };
  for (const [name, id] of Object.entries(ids)) if (!id) throw new Error(`The fixture has no ${name}.`);
  for (const id of [ids.results, ids.hiddenReport, ids.visit, 'note-local-2']) await must('/api/choices/private', { id, private: true });
  await must('/api/items/state', { changes: [{ id: ids.pier, saved: true }, { id: ids.lamp, pinned: true, userNote: 'Show this to Noor.' }] });
  await must('/api/sources/position', { id: ids.podcast, positionSec: 600, durationSec: 2400 });
  await must('/api/sources/position', { id: ids.video, positionSec: 540, durationSec: 1080 });
  await must('/api/sources/favourites', { name: FAVOURITE, on: true });
  await must('/api/reminders/add', { title: 'Call the harbour office', note: 'About the crossing', day: dayOf(Date.now() - DAY) });
  await must('/api/reminders/add', { title: 'Renew the boat licence', day: dayOf(Date.now() + 5 * DAY) });
  await must('/api/reminders/add', { title: `Answer ${SECRET}`, items: [ids.results], day: dayOf(Date.now() - DAY) });
  // Only now is there an AI, so that it has never been given what is private.
  const config = createConfigFile(app.dataDir);
  await config.write({ ...(await config.read()), ai: CLAUDE });
  let brief;
  let topics;
  let isSorted = false;
  for (let i = 0; i < 400 && !(brief?.paragraphs?.length && topics?.length && isSorted); i += 1) {
    const { body } = await app.person('/api/items');
    brief = body.modules.brief?.edition;
    topics = body.modules.trending?.topics;
    isSorted = body.items.some(({ id, mail }) => id === ids.key && mail?.lane === 'matters');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return { ...app, must, ids, edition: brief, topics, until };
}
