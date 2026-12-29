/** A server with an invented week, and its calendar page in a real browser. */
import { createCalendarModule } from '../server/modules/calendar/index.mjs';
import { createRemindersModule } from '../server/modules/reminders/index.mjs';
import briefPart from '../server/modules/brief/index.mjs';
import { openBrowser } from './browser.mjs';
import { DAV_PASSWORD, DAV_USER, startCalendarServer, vcalendar, vevent } from './server-calendar-helpers.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

export const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const two = (number) => String(number).padStart(2, '0');
/** A day from today on the clock of this computer. */
export function dayFrom(count) {
  const date = new Date();
  date.setDate(date.getDate() + count);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}
const stamp = (count, time) => `${dayFrom(count).replaceAll('-', '')}T${time.replace(':', '')}00`;
let seq = 0;
const timed = (title, count, from, to, ...more) => [`e${(seq += 1)}`, vcalendar(vevent(`UID:${title.replace(/\W/g, '')}`, 'DTSTAMP:20260101T000000Z', `DTSTART;TZID=${ZONE}:${stamp(count, from)}`, `DTEND;TZID=${ZONE}:${stamp(count, to)}`, `SUMMARY:${title}`, ...more))];
const whole = (title, count, length = 1, ...more) => [`e${(seq += 1)}`, vcalendar(vevent(`UID:${title.replace(/\W/g, '')}`, 'DTSTAMP:20260101T000000Z', `DTSTART;VALUE=DATE:${dayFrom(count).replaceAll('-', '')}`, `DTEND;VALUE=DATE:${dayFrom(count + length).replaceAll('-', '')}`, `SUMMARY:${title}`, ...more))];

const CALENDARS = () => [
  { path: 'work', name: 'Work', color: '#3f80d8', events: Object.fromEntries([
    timed('Leaflet proof with Pressroom', 0, '09:30', '10:00', 'LOCATION:Video call', 'DESCRIPTION:The last round. https://meet.example.org/leaflet'),
    timed('Kitchen plans with Tomas', 0, '11:00', '12:00', 'LOCATION:Workshop\\, Mill Lane 4'),
    timed('Collect the bike', 1, '14:00', '14:30'), timed('Draft the winter letter', 2, '09:00', '11:00'), timed('Call with the printer', 2, '10:00', '11:30'),
    timed('Weekly round', -7, '13:00', '13:45', 'RRULE:FREQ=WEEKLY'), timed('Back to work: plan the month', 21, '09:00', '10:00'),
  ]) },
  { path: 'home', name: 'Home', color: '#2c9065', events: Object.fromEntries([
    timed('Swimming lesson', 0, '16:30', '17:15', 'LOCATION:East Pool\\, lane 4'), timed('Lantern walk', 3, '17:30', '19:00'), timed('Dinner with Noor', 4, '19:30', '22:00'),
    whole('Cabin week', 13, 7), whole('Parents visit', 5, 2),
  ]) },
  { path: 'days', name: 'Birthdays', color: '#d1533f', readOnly: true, events: Object.fromEntries([whole('Birthday of Ines', 1), whole('Christmas Eve dinner', 10), whole('Winter market', 54)]) },
];

/** @param {any} t */
export async function openCalendarServer(t, { hasAccount = true, hasReminders = true, modules = [], ...more } = {}) {
  const dav = await startCalendarServer(t, { calendars: CALENDARS() });
  const running = await openReaders(t, { accounts: [], ...more, modules: [...modules, createCalendarModule({ credentials: fakeCredentials(), tickMs: 200, transport: dav.transport }), createRemindersModule({ tickMs: 200 }), briefPart] });
  const post = async (path, body) => {
    const { status, body: answer, text } = await running.person(`/api/${path}`, body);
    if (status !== 200) throw new Error(`${path}: ${status} ${text}`);
    return answer;
  };
  if (hasAccount) await post('calendar/accounts', { kind: 'dav', ai: 'none', url: 'caldav.example.org', user: DAV_USER, password: DAV_PASSWORD, label: 'Ada' });
  if (hasReminders) {
    await post('reminders/add', { title: 'Pay the chimney sweep', day: dayFrom(-3), zone: ZONE });
    await post('reminders/add', { title: 'Water the lemon tree', day: dayFrom(0), note: 'Home', zone: ZONE });
    await post('reminders/add', { title: 'Return library books', day: dayFrom(1), time: '18:00', zone: ZONE });
    await post('reminders/add', { title: 'Sort the draughty window', zone: ZONE });
  }
  return { ...running, dav, post };
}

/** @param {any} t @param {{ origin: string, token: string }} server */
export async function openCalendarPage(t, { origin, token }, { path = '/calendar', view = '', theme = '', ...size } = {}) {
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(origin + path, { ...size, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(token)})` });
  await page.until(() => document.querySelector('.cal, .item-card, .settings-body, .need'));
  if (view) await chooseCalendarView(page, view);
  return page;
}

export async function chooseCalendarView(page, id) {
  await page.until(() => document.querySelector('.cal-pick'));
  const label = id[0].toUpperCase() + id.slice(1);
  await page.run((name) => {
    document.querySelector('.cal-pick').click();
    [...document.querySelectorAll('.pop[aria-label="View"] button')]
      .find((button) => button.textContent.trim() === name).click();
  }, label);
  await page.until((name) => document.querySelector(`.cal.is-${name}`), id);
}
