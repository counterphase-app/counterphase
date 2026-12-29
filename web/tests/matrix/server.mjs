/** Synthetic temp servers for the browser matrix: one populated (8 pages) and one fresh (first use). */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createCalendarModule } from '../../server/modules/calendar/index.mjs';
import { createProgressModule } from '../../server/modules/progress/index.mjs';
import { createRemindersModule } from '../../server/modules/reminders/index.mjs';
import { dayFrom, ZONE } from '../calendar-page-helpers.mjs';
import { aiStandIn, PICTURE, startMailPage } from '../mail-page-helpers.mjs';
import { DAV_PASSWORD, DAV_USER, startCalendarServer, vcalendar, vevent } from '../server-calendar-helpers.mjs';
import { fakeCredentials } from '../server-mail-helpers.mjs';
import { pretendInternet } from '../server-sources-helpers.mjs';
import { openNew, PAGES } from '../start-helpers.mjs';

function cleanupBag() {
  const fns = [];
  return {
    t: { after: (fn) => fns.push(fn) },
    async close() {
      for (const fn of fns.reverse()) {
        await Promise.resolve().then(fn).catch(() => {});
      }
    },
  };
}

const stamp = (count, time) => `${dayFrom(count).replaceAll('-', '')}T${time.replace(':', '')}00`;
let seq = 0;
const timed = (title, count, from, to, ...more) => [
  `m${(seq += 1)}`,
  vcalendar(vevent(
    `UID:matrix-${title.replace(/\W/g, '')}-${seq}`,
    'DTSTAMP:20260101T000000Z',
    `DTSTART;TZID=${ZONE}:${stamp(count, from)}`,
    `DTEND;TZID=${ZONE}:${stamp(count, to)}`,
    `SUMMARY:${title}`,
    ...more,
  )),
];
const whole = (title, count, length = 1) => [
  `m${(seq += 1)}`,
  vcalendar(vevent(
    `UID:matrix-${title.replace(/\W/g, '')}-${seq}`,
    'DTSTAMP:20260101T000000Z',
    `DTSTART;VALUE=DATE:${dayFrom(count).replaceAll('-', '')}`,
    `DTEND;VALUE=DATE:${dayFrom(count + length).replaceAll('-', '')}`,
    `SUMMARY:${title}`,
  )),
];

function syntheticCalendars() {
  return [
    {
      path: 'work', name: 'Work', color: '#3f80d8',
      events: Object.fromEntries([
        timed('Leaflet proof with Pressroom', 0, '09:30', '10:00', 'LOCATION:Video call'),
        timed('Kitchen plans with Tomas', 0, '11:00', '12:00', 'LOCATION:Workshop\\, Mill Lane 4'),
        timed('Collect the bike', 1, '14:00', '14:30'),
      ]),
    },
    {
      path: 'home', name: 'Home', color: '#2c9065',
      events: Object.fromEntries([
        timed('Swimming lesson', 0, '16:30', '17:15', 'LOCATION:East Pool\\, lane 4'),
        whole('Cabin week', 5, 3),
      ]),
    },
  ];
}

const SYNTHETIC_STATUS = `# Orchard Shed

## Needs you
- Pick timber finish | due: ${dayFrom(2)} | blocks: Timber order

## Steps
- now: Measure roof pitch | by: Sam
- waiting: Delivery quote | by: Mill
- todo: Paint bargeboards
- done: Clear nettles
`;

const FEEDS = [
  { url: 'https://garden.example/feed', title: 'Garden Post', module: 'feeds' },
  { url: 'https://platform.example/feed', title: 'The Long Platform', module: 'feeds' },
  { url: 'https://bridges.example/feed', title: 'Bridge Notes', module: 'feeds' },
];

async function setServerTheme(origin, token, scheme) {
  const theme = scheme === 'dark' ? 'black' : scheme === 'light' ? 'light' : 'computer';
  const res = await fetch(`${origin}/api/layout/change`, {
    method: 'POST',
    headers: {
      Origin: origin,
      'X-Counterphase-Token': token,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ theme }),
  });
  if (!res.ok) {
    throw new Error(`POST /api/layout/change (${theme}) failed: HTTP ${res.status} ${await res.text()}`);
  }
  return theme;
}

/** Starts a populated temp Counterphase server with synthetic data for all 8 pages. */
export async function openMatrixServer({ port = 0 } = {}) {
  const bag = cleanupBag();
  const dav = await startCalendarServer(bag.t, { calendars: syntheticCalendars() });
  const projectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-matrix-proj-'));
  bag.t.after(() => fs.rm(projectDir, { recursive: true, force: true }).catch(() => {}));
  await fs.writeFile(path.join(projectDir, 'STATUS.md'), SYNTHETIC_STATUS);

  const internet = pretendInternet(PAGES);
  const fetchFn = async (url, options) => {
    const textUrl = String(url);
    if (textUrl in PAGES) return internet.fetchFn(url, options);
    return { status: 200, url: textUrl, headers: { 'content-type': 'image/png' }, body: Buffer.from(PICTURE, 'base64') };
  };

  const mailServer = await startMailPage({
    port,
    withOffice: false,
    config: { feeds: FEEDS },
    fetchFn,
    modules: [
      aiStandIn(),
      createCalendarModule({ credentials: fakeCredentials(), tickMs: 200, transport: dav.transport }),
      createRemindersModule({ tickMs: 200 }),
      createProgressModule({ pollMs: 500, waitTimeoutMs: 2000 }),
    ],
  });
  bag.t.after(() => mailServer.close());

  // Connect synthetic calendar and add synthetic reminders
  await mailServer.call('calendar/accounts', {
    kind: 'dav', ai: 'none', url: 'caldav.example.org',
    user: DAV_USER, password: DAV_PASSWORD, label: 'Ada',
  });
  await mailServer.call('reminders/add', { title: 'Water the lemon tree', day: dayFrom(0), note: 'Home', zone: ZONE });
  await mailServer.call('reminders/add', { title: 'Return library books', day: dayFrom(1), time: '18:00', zone: ZONE });

  // Enable Projects module and add synthetic project folder
  const { modules } = await mailServer.call('choices/modules');
  await mailServer.call('choices/modules', {
    modules: modules.map((m) => (m.id === 'progress' ? { ...m, on: true } : m)),
  });
  await mailServer.call('progress/add', { folder: projectDir });

  // Refresh feeds and wait briefly for feed + mail + calendar items
  await mailServer.call('refresh', {});
  await mailServer.until(async () => {
    const snap = await mailServer.call('items');
    const items = snap.items || [];
    const hasReading = items.some((i) => i.kind === 'reading');
    const hasMail = items.some((i) => i.kind === 'mail');
    return !snap.refreshing && hasReading && hasMail;
  }, 20_000);

  // Mark two synthetic reading items as saved so Saved has content
  const snap = await mailServer.call('items');
  const toSave = (snap.items || []).filter((i) => i.kind === 'reading').slice(0, 2);
  if (toSave.length) {
    await mailServer.call('items/state', {
      changes: toSave.map((item) => ({ id: item.id, saved: true })),
    });
  }

  return {
    origin: mailServer.origin,
    token: mailServer.token,
    dataDir: mailServer.dataDir,
    setTheme: (scheme) => setServerTheme(mailServer.origin, mailServer.token, scheme),
    close: () => bag.close(),
  };
}

/** Starts a fresh temp Counterphase server with no configuration yet (First Use). */
export async function openFirstUseServer({ port = 0 } = {}) {
  const bag = cleanupBag();
  const readers = await openNew(bag.t, { port });
  return {
    origin: readers.origin,
    token: readers.token,
    dataDir: readers.dataDir,
    setTheme: (scheme) => setServerTheme(readers.origin, readers.token, scheme),
    close: () => bag.close(),
  };
}
