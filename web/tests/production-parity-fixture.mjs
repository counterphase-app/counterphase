// One synthetic world for all routes: mail, calendar, reminders, feed, AI stand-in. Invented data only.
import { startMailPage, aiStandIn, PICTURE, HOUR } from './mail-page-helpers.mjs';
import { createCalendarModule } from '../server/modules/calendar/index.mjs';
import { createRemindersModule } from '../server/modules/reminders/index.mjs';
import { DAV_PASSWORD, DAV_USER, startCalendarServer, vcalendar, vevent } from './server-calendar-helpers.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { png } from './server-reading-helpers.mjs';
const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone, two = n => String(n).padStart(2, '0');
const day = c => { const d = new Date(); d.setDate(d.getDate() + c); return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}`; };
const iso = c => day(c).replace(/(\d{4})(\d\d)(\d\d)/, '$1-$2-$3');
let seq = 0; const hm = min => `${two(Math.floor(min / 60))}${two(min % 60)}`;
const timed = (title, c, a, b, ...m) => [`z${++seq}`, vcalendar(vevent(`UID:z${seq}`, 'DTSTAMP:20260101T000000Z', `DTSTART;TZID=${ZONE}:${day(c)}T${hm(a)}00`, `DTEND;TZID=${ZONE}:${day(c)}T${hm(b)}00`, `SUMMARY:${title}`, ...m))];
const whole = (title, c, len = 1, ...m) => [`z${++seq}`, vcalendar(vevent(`UID:z${seq}`, 'DTSTAMP:20260101T000000Z', `DTSTART;VALUE=DATE:${day(c)}`, `DTEND;VALUE=DATE:${day(c + len)}`, `SUMMARY:${title}`, ...m))];
const pickupDate = new Intl.DateTimeFormat('en-GB', { dateStyle: 'full' }).format(new Date(Date.now() + 5 * 24 * HOUR));
const list = { 'List-Id': '<letters.example>', 'List-Unsubscribe': '<https://letters.example/off>' };
export const MAILS = [
  { from: 'Odile Farrow <odile@farrow.example>', subject: 'Friday’s book stall', ago: 1, text: 'Morning!\n\nBram has a cold and can’t do the stall on Friday. Could you take 13:00 to 16:00?\n\nOdile' },
  { from: 'Ruben Alder <ruben@alder.example>', subject: 'Re: Keys of the boat shed', ago: 4, text: 'Hello,\n\nWould Sunday suit you for the keys? I can come by at ten.\n\nRuben' },
  { from: 'Nadia Corwell <nadia@corwell.example>', subject: 'Shop open today', ago: 26, text: 'The shop is open till around 13:30 today. Can you come by?' },
  { from: 'First Post <no-reply@firstpost.example>', subject: 'Your parcel is on its way', ago: 50, text: 'Your parcel AB123456789 has been shipped.\nTracking number: AB123456789' },
  { from: 'First Post <no-reply@firstpost.example>', subject: 'Your parcel is ready to collect', ago: 3, text: `Your parcel is ready to collect.\nTracking number: AB123456789\nCollect from: Corner Photo, 12 Mill Lane\nCollect by: ${pickupDate}\nPickup code: 4471`, files: [{ name: 'pickup-qr.png', type: 'image/png', base64: PICTURE }] },
  { from: 'East Pool <no-reply@eastpool.example>', subject: 'Booking confirmation', ago: 6, text: 'Booking confirmation\nDate: 2026-12-22\nTime: 17:00\nVenue: East Pool, 4 River Road\nPrice: €24.00' },
  { from: 'Paper Tide <receipts@papertide.example>', subject: 'Your receipt', ago: 8, text: 'Receipt\nItem: Two notebooks\nTotal: €18.40\nThank you.' },
  { from: 'Harbour Bank <alerts@harbourbank.example>', subject: 'New sign-in to your account', ago: 9, text: 'A new sign-in to your account was seen at 04:10.' },
  { from: 'The Slow Letter <post@slowletter.example>', subject: 'On mending things', ago: 5, headers: list, html: '<h1>On mending things</h1><p>A chair with three legs is not broken. It is waiting.</p><p>The workshop keeps every offcut.</p>' },
  { from: 'Quay Dispatch <post@quay.example>', subject: 'The week on the water', ago: 7, headers: { ...list, 'List-Id': '<quay.example>' }, html: '<h1>The week on the water</h1><p>Three ferries changed berth this week. The harbour master explains why.</p>' },
  { from: 'Harbour Library <desk@library.example>', subject: 'Opening hours in January', ago: 12, text: 'The library opens at ten in January.' },
];
// Newsletters with real-world title lengths (about 20, 60 and 110 characters) in English and French, for the cards and the
// reader. Pass them with `startParityWorld(t, { mails: [...MAILS, ...NEWSLETTERS] })`. The long French one is drawn by
// Counterphase; the long English one is a 600 px table, as most sent newsletters are.
const FR_TEXT = ['Le port de Selby a retrouvé son rythme d’hiver. Les bateaux de pêche partent plus tard, les cafés du quai ouvrent à huit heures et la capitainerie publie de nouveau ses tables de marées chaque lundi matin.',
  'La nouvelle passerelle, fermée depuis le mois de mars, rouvrira samedi. Les ingénieurs ont remplacé les planches du tablier et ajouté un garde-corps plus haut, à la demande des parents de l’école voisine.',
  'Nous avons demandé aux pêcheurs ce qu’ils attendent de cet hiver. Leur réponse tient en trois mots : du calme, du poisson et un quai éclairé. La mairie promet les lampadaires avant Noël.'];
const EN_TEXT = ['The harbour has settled into its winter rhythm. Boats leave later, the quay cafés open at eight and the harbour office prints its tide tables again every Monday morning.',
  'The footbridge, closed since March, reopens on Saturday. The engineers replaced the deck boards and added a higher railing, as the parents at the school next door had asked.'];
const sheet = (title, paragraphs) => `<table role="presentation" width="100%" bgcolor="#f2f0ea"><tr><td align="center"><table role="presentation" width="600" bgcolor="#ffffff" style="width:600px"><tr><td style="padding:24px 32px;font-family:Georgia,serif"><h1>${title}</h1>${paragraphs.map(text => `<p>${text}</p>`).join('')}<img src="https://pics.example/chart.png" width="64" height="40" alt="Harbour chart"></td></tr></table></td></tr></table>`;
export const NEWSLETTERS = [
  { from: 'La Lettre du Quai <bonjour@lettreduquai.example>', subject: 'Les marées d’automne, la nouvelle passerelle du port et ce que les pêcheurs de Selby attendent de cet hiver', ago: 2, headers: { ...list, 'List-Id': '<lettreduquai.example>' },
    html: `<p>Numéro 48</p><h1>Les marées d’automne, la nouvelle passerelle du port et ce que les pêcheurs de Selby attendent de cet hiver</h1>${FR_TEXT.map(text => `<p>${text}</p>`).join('')}` },
  { from: 'Tidewater Weekly <hello@tidewater.example>', subject: 'The tide tables are back, with the new footbridge, the winter ferry and what the Selby fishers want this year', ago: 3, headers: { ...list, 'List-Id': '<tidewater.example>' },
    html: sheet('The tide tables are back, with the new footbridge, the winter ferry and what the Selby fishers want this year', EN_TEXT) },
  { from: 'Le Petit Môle <info@petitmole.example>', subject: 'La passerelle du port rouvre le samedi matin dès sept heures', ago: 4, headers: { ...list, 'List-Id': '<petitmole.example>' }, html: `<p>${FR_TEXT[1]}</p>` },
  { from: 'Footbridge Notes <notes@footbridge.example>', subject: 'The harbour footbridge reopens on Saturday mornings at seven', ago: 6, headers: { ...list, 'List-Id': '<footbridge.example>' }, html: `<p>${EN_TEXT[1]}</p>` },
  { from: 'Cafés du Port <salut@cafes.example>', subject: 'Marées, cafés et quai', ago: 8, headers: { ...list, 'List-Id': '<cafes.example>' }, html: `<p>${FR_TEXT[0]}</p>` },
  { from: 'Harbour Teas <tea@harbourteas.example>', subject: 'Tide and harbour teas', ago: 9, headers: { ...list, 'List-Id': '<harbourteas.example>' }, html: `<p>${EN_TEXT[0]}</p>` },
];
const NEWS = new Set(NEWSLETTERS.map(({ subject }) => subject));
const long = 'The keeper checks the harbour clock each morning. The workshop keeps a record of every repair. A new spring was fitted in March. ';
export const STORIES = [
  { itemType: 'article', kind: 'reading', title: 'The new harbour clock keeps its own time', h: 1, picture: 'https://pics.example/a.png', body: long.repeat(12), score: 92 },
  { itemType: 'podcast', kind: 'podcast', sourceLabel: 'Tide Radio', title: 'Listening to the tide', h: 2, picture: 'https://pics.example/b.png', body: '0:00 At the clock\n2:10 By the water\n4:20 At the quay\n\nThe keeper checks the harbour clock each morning.\n\nSponsors: Use code HARBOUR.', media: { url: 'https://media.example/t.mp3', mimeType: 'audio/mpeg', durationSec: 960 }, score: 88 },
  { itemType: 'video', kind: 'video', title: 'A walk along the harbour wall', h: 3, picture: 'https://pics.example/c.png', extra: { avatar: 'https://pics.example/d.png' }, body: 'A walk along the harbour wall\n\nThe keeper checks the harbour clock each morning.', media: { url: 'https://media.example/w.mp4', mimeType: 'video/mp4', durationSec: 240, width: 360, height: 640 }, score: 60 },
  { itemType: 'newsletter', kind: 'reading', title: 'Dispatch from the quay', h: 4, extra: { edition: 'Edition 12' }, body: long.repeat(3), score: 58 },
  { itemType: 'post', kind: 'social', title: 'A note from the quay', h: 5, body: 'The harbour clock runs three minutes fast.', extra: { handle: '@rosa' }, score: 55 },
  ...Array.from({ length: 8 }, (_, i) => ({ itemType: 'article', kind: 'reading', title: `Harbour report number ${i + 1}`, h: 6 + i, body: long.repeat(4), score: 40 - i, ...(i % 2 ? {} : { picture: `https://pics.example/r${i}.png` }) })),
];
// The same stories with a 120-character headline and a 40-character author or host list, for cards that must keep
// their text inside. Pass them with `startParityWorld(t, { stories: LONG_STORIES })`.
const LONG_TITLE = 'Subscriber mail: debugging software, agents and personal finance, the “why not?” era, sports worries, watches & films';
const LONG_AUTHOR = 'Andrew Sharpe and Benedict Thompson-Hale';
export const LONG_STORIES = STORIES.map((story, index) => index < 5 ? { ...story, title: `${index + 1}. ${LONG_TITLE}`, author: LONG_AUTHOR, sourceLabel: LONG_AUTHOR,
  ...(story.itemType === 'post' ? { body: `${LONG_TITLE}. ${LONG_TITLE}.` } : {}) } : story);
function rankMail({ n, subject }) {
  if (/stall/.test(subject)) return {
    n, group: 'reply', ask: 'Say if you can', line: 'Friday, 13:00 to 16:00.',
    replies: [{ label: 'Thanks for asking.', text: 'Thanks for asking.' }],
  };
  if (/Keys|Shop/.test(subject)) return {
    n, group: 'reply', ask: 'Answer', line: 'A question.',
    replies: [{ label: 'Sunday is fine', text: 'Sunday is fine.' }],
  };
  if (/mending|week on/.test(subject) || NEWS.has(subject)) return { n, group: 'news', line: 'A letter.' };
  return {
    n, group: /hours/.test(subject) ? 'rest' : 'good', line: 'An update.',
    category: /parcel/i.test(subject) ? 'delivery' : /receipt/.test(subject) ? 'receipt' : 'notification',
  };
}

const answer = payload => ({ tokens: [20, 20], text: JSON.stringify(payload) });

export async function startParityWorld(t, { writer = 'ok', events = true, mails = MAILS, stories = STORIES } = {}) {
  const free = ['TRANSP:TRANSPARENT'];
  function ask({ prompt, schema }) {
    let request;
    try { request = JSON.parse(prompt); } catch { return answer({}); }
    if (schema?.properties?.sections) {
      if (writer === 'fail') return answer({ sections: [{ section: 'news', text: 'x', items: [999] }] });
      const sections = new Map();
      if (writer === 'rich') {
        // Up to two sources per paragraph and the one next step each section allows, like a full edition.
        const step = { mail: 'reply', news: 'explain', media: 'later', social: 'explain' };
        for (const item of request.items) {
          const row = sections.get(item.section);
          if (row?.items.length >= 2) continue;
          const text = item.text.split(/(?<=[.?!])\s/).slice(0, 2).join(' ');
          if (row) { row.text = `${row.text} ${text}`.slice(0, 700); row.items.push(item.n); continue; }
          sections.set(item.section, { section: item.section, text, items: [item.n], action: step[item.section] || 'none', target: step[item.section] ? item.n : 0 });
        }
        return answer({ sections: [...sections.values()] });
      }
      for (const item of request.items) {
        if (sections.has(item.section)) continue;
        sections.set(item.section, {
          section: item.section, text: item.text.split(/(?<=[.?!])\s/).slice(0, 3).join(' ').slice(0, 300),
          items: [item.n], action: 'none', target: item.n,
        });
      }
      return answer({ sections: [...sections.values()] });
    }
    if (request.mails) return answer({ items: request.mails.map(rankMail) });
    if (request.items) {
      return answer({ items: request.items.map(({ n, title, text }) => {
        const score = stories.find(story => story.title === title)?.score ?? 50;
        const summary = String(text || '').split(/(?<=\.)\s/).find(sentence => sentence.includes('keeper'));
        return { n, importance: score, ...(summary && { summary: summary.replace(/^.*\n/s, '') }),
          ...(score >= 55 && { why: 'The clock you follow changed this week.' }) };
      }) });
    }
    return answer({});
  }
  const seeder = {
    id: 'parity-seed',
    async start({ store }) {
      await store.upsertItems('saved:parity', stories.map(({ h, score, ...story }, index) => ({
        author: 'Rosa Bell', sourceLabel: 'Harbour Journal', ...story, externalId: `parity-${index}`, url: `https://paper.example/story-${index}`,
        publishedAt: Date.now() - h * HOUR,
      })));
      return {};
    },
  };
  const now = new Date(), m = now.getHours() * 60 + now.getMinutes();
  const dav = await startCalendarServer(t, { calendars: [{ path: 'home', name: 'Home', color: '#2c9065', events: Object.fromEntries(events ? [
    timed('Past: proof with the printer', 0, Math.max(0, m - 200), Math.max(30, m - 140), 'LOCATION:Video call'),
    timed('Current: kitchen plans', 0, Math.max(0, m - 20), Math.min(1438, m + 40), 'LOCATION:Workshop\\, 4 Mill Lane\\, Harbour Town\\, HT1 2AB'),
    timed('Future: swimming lesson', 0, Math.min(1400, m + 160), Math.min(1439, m + 205), 'LOCATION:East Pool\\, 4 River Road'),
    whole('Winter holiday', -2, 12, ...free), whole('House guests', -1, 4, ...free), whole('School term', 20, 60), whole('Birthday of Ines', 0, 1, ...free), timed('Collect the bike', 1, 840, 870), timed('Draft the letter', 2, 540, 660), timed('Dinner with Noor', 4, 1170, 1320),
  ] : []) }] });
  const server = await startMailPage({ withOffice: false, draftsOnly: true, home: mails, config: { interests: { status: 'chosen', topics: ['Harbour clock', 'Tide'] } },
    modules: [aiStandIn(ask), createCalendarModule({ credentials: fakeCredentials(), tickMs: 200, transport: dav.transport }), createRemindersModule({ tickMs: 200 }), seeder],
    fetchFn: async url => { const c = String(url).charCodeAt(String(url).length - 5); return /pics\.example/.test(url) ? { status: 200, url: String(url), headers: { 'content-type': 'image/png' }, body: png(900, 600, [900, 600], [[c, 60, 120], [140, c, 90], [60, 110, c]]) } : { status: 404, url: String(url), headers: {}, body: Buffer.alloc(0) }; } });
  t.after(() => server.close());
  await server.call('brief/choices', { name: 'Sam Wilder' });
  if (events) {
    await server.call('calendar/accounts', { kind: 'dav', ai: 'none', url: 'caldav.example.org', user: DAV_USER, password: DAV_PASSWORD, label: 'Ada' });
    await server.call('reminders/add', { title: 'Water the lemon tree', day: iso(0), note: 'Home', zone: ZONE });
    await server.call('reminders/add', { title: 'Pay the chimney sweep', day: iso(-3), zone: ZONE });
  }
  if (mails.length) await server.until(async () => (await server.call('items')).items.find(i => i.title === MAILS[0].subject)?.mail?.replies?.length);
  return server;
}
