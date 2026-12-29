/** The real server and page with two invented mailboxes on mail servers of our own. */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { CounterphaseError } from '../server/errors.mjs';
import { CONFIG_FORMAT, createConfigFile } from '../server/config.mjs';
import { createMailModule } from '../server/modules/mail/index.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { MODULES } from '../server/modules/index.mjs';
import { startServer } from '../server/run-server.mjs';
import { registerKeeper } from './approved-agent.mjs';
import { CLAUDE } from './server-ai-helpers.mjs';
import { imapTime, PASSWORD, startImap, USER } from './mail-server.mjs';
import { startSmtp } from './smtp-server.mjs';
import { fakeCredentials, message } from './server-mail-helpers.mjs';

export const HOUR = 3_600_000;
/** A real picture of 2 by 2 points. */
export const PICTURE = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGNkYPj/n4GBgYGJAQoAHgQCAWg1y+sAAAAASUVORK5CYII=';

/** @param {{ from: string, subject: string, ago: number, text?: string, html?: string, files?: { name: string, type: string, base64: string, cid?: string }[], headers?: object, seen?: boolean, flags?: string[] }} mail */
export function letter({ from, subject, ago, text = '', html, files = [], headers = {}, seen = false, flags = seen ? ['\\Seen'] : [] }, index, now = Date.now()) {
  const at = now - ago * HOUR;
  const shared = { From: from, To: USER, Subject: subject, Date: new Date(at).toUTCString(), 'Message-ID': `<${subject.replace(/\W/g, '')}.${index}@mail.example>`, 'MIME-Version': '1.0', ...headers };
  const body = html ? { type: 'text/html; charset=utf-8', data: html } : { type: 'text/plain; charset=utf-8', data: text };
  const raw = files.length
    ? message({ ...shared, 'Content-Type': 'multipart/mixed; boundary=part' }, [
      `--part\r\nContent-Type: ${body.type}\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${body.data}`,
      ...files.map(({ name, type, base64, cid }) => `--part\r\nContent-Type: ${type}; name="${name}"\r\nContent-Disposition: ${cid ? 'inline' : 'attachment'}; filename="${name}"\r\n${cid ? `Content-ID: <${cid}>\r\n` : ''}Content-Transfer-Encoding: base64\r\n\r\n${base64}`),
      '--part--\r\n',
    ].join('\r\n'))
    : message({ ...shared, 'Content-Type': body.type, 'Content-Transfer-Encoding': '8bit' }, body.data);
  return { uid: index + 1, at: imapTime(at), flags, raw };
}
const letters = (list) => list.map((one, index) => letter(one, index));

export const HOME = [
  { from: 'Odile Farrow <odile@farrow.example>', subject: 'Friday’s book stall: can you take the afternoon?', ago: 1, text: 'Morning!\n\nBram has a cold and can’t do the stall on Friday. Could you take 13:00 to 16:00? The boxes are already packed, so it is only tea and talking.\n\nI have to tell the hall by noon today, so a quick yes or no is perfect.\n\nOdile' },
  { from: 'Tomas Wrenfield <tomas@wrenfield.example>', subject: 'Kitchen plans, version 3', ago: 2, headers: { 'In-Reply-To': '<plans-sent@mail.example>', References: '<plans@mail.example> <plans-sent@mail.example>' },
    html: '<p>Hello,</p><p>Here is <b>version 3</b>. The sink moves under the window, with oak on both sides. I need a yes before we meet at 11:00.</p><ul><li>Sink under the window</li><li>Oak left and right</li><li>Two lamps instead of three</li></ul><p>See the <a href="https://wrenfield.example/plans/3">whole drawing</a>, or <a href="https://tracker.example/x">wrenfield.example</a>.</p><p>Tomas</p><blockquote><p>On Monday you wrote: could the sink go under the window?</p></blockquote>',
    files: [{ name: 'Kitchen v3.png', type: 'image/png', base64: PICTURE }, { name: 'Measurements.txt', type: 'text/plain', base64: Buffer.from('Window 120 cm\nSink 80 cm\nOak 2 x 40 cm\n').toString('base64') }] },
  { from: 'Greenway Dental <desk@greenway.example>', subject: 'Please confirm your check-up', ago: 22, seen: true, text: 'Your check-up is on 22 December at 10:15.\n\nPlease confirm by Thursday, or call us to move it.\n\nGreenway Dental' },
  { from: 'Harbour Library <desk@harbourlibrary.example>', subject: 'Your reservation is ready', ago: 3, text: '“The Salt Road” is at the front desk until Saturday 19 December.' },
  { from: 'East Pool <lessons@eastpool.example>', subject: 'Today’s lesson moves to lane 4', ago: 4, text: 'The lesson of 18:00 is in lane 4 today. The time stays the same.' },
  { from: 'The Slow Letter <post@slowletter.example>', subject: 'On mending things', ago: 7, headers: { 'List-Id': '<slow.example>', 'List-Unsubscribe': '<https://slowletter.example/off/1>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    html: '<h1>On mending things</h1><p>A chair with three legs is not broken. It is waiting.</p><p><img src="https://slowletter.example/chair.png" alt="A chair"></p><p><a href="https://slowletter.example/read">Read the whole letter</a></p><table><tr><td>Glue</td><td>4.20</td></tr><tr><td>Oak</td><td>11.00</td></tr></table><script>alert(1)</script>' },
  { from: 'Paper Tide <orders@papertide.example>', subject: 'Your order is on its way', ago: 26, seen: true, text: 'Order 2201: two notebooks. It arrives on Wednesday.' },
  { from: 'Nadia Corwell <nadia@corwell.example>', subject: 'Letter from the clinic', ago: 5, text: 'Hello,\n\nThe letter from the clinic came today. Shall I bring it on Sunday?\n\nNadia' },
];
export const highlightHome = [
  { ...HOME[0], text: 'Bram is unwell and cannot cover Friday’s stall.\n\nCould you confirm by noon today whether you can take 13:00 to 16:00?\n\n> Please send the old rota by Thursday.' },
  ...HOME.slice(1, 5),
];

export const OFFICE = [
  { from: 'Vera Solberg <vera@office.example>', subject: 'Agenda for Thursday', ago: 1, text: 'Hello,\n\nHere is the agenda for Thursday: budget, the lift, the summer rota.\n\nVera' },
  { from: 'Reception <desk@office.example>', subject: 'Parcel at the front desk', ago: 2, text: 'There is a parcel for you at the front desk. It is heavy.' },
  { from: 'Henrik Maas <henrik@office.example>', subject: 'Re: lift repair, second quote', ago: 3, text: 'The second quote is €3,120, two weeks earlier than the first. I would take it.\n\n> What did the second firm say?' },
  { from: 'Vera Solberg <vera@office.example>', subject: 'Minutes from Monday', ago: 25, seen: true, text: 'The minutes are attached. Please check point 4, I may have the date wrong.' },
  { from: 'Pay office <pay@office.example>', subject: 'Your December payslip', ago: 28, seen: true, text: 'Your December payslip is ready.' },
  { from: 'Building services <building@office.example>', subject: 'Heating off on Saturday morning', ago: 80, seen: true, text: 'The heating is off on Saturday from 07:00 to 11:00.' },
  { from: 'Henrik Maas <henrik@office.example>', subject: 'Summer rota, first try', ago: 150, seen: true, text: 'My first try at the summer rota is attached. August is thin.' },
  { from: 'Pay office <pay@office.example>', subject: 'Your November payslip', ago: 420, seen: true, text: 'Your November payslip is ready.' },
];

/** What a good AI would answer about this invented mail. */
const reply = (ask, hours, line, ...replies) => ({ group: 'reply', ask, hours, line, replies: replies.map(([label, text]) => ({ label, text })) });
export const SORTED = {
  'Friday’s book stall: can you take the afternoon?': reply('Answer by noon', 3, 'Friday, 13:00 to 16:00. The boxes are packed already.', ['Yes, I can', 'Yes, I can take 13:00 to 16:00 on Friday. See you there.'], ['Sorry, I can’t', 'Sorry, I can’t do Friday afternoon.'], ['Ask: who has the key?', 'I can probably do it. Who has the key of the hall?']),
  'Kitchen plans, version 3': reply('Before 11:00', 2, 'The sink moves under the window, with oak on both sides. Tomas needs a yes before you meet.', ['Yes, go ahead', 'Yes, version 3 is right. Go ahead.'], ['One question', 'Nearly. Can we talk about the lamps at 11:00?']),
  'Please confirm your check-up': reply('Confirm by Thursday', 70, 'Your check-up is on 22 December at 10:15.', ['Confirm', 'I confirm the check-up on 22 December at 10:15.']),
  'Your reservation is ready': { group: 'good', line: '“The Salt Road” is at the front desk until Saturday 19 December.' },
  'Today’s lesson moves to lane 4': { group: 'good', line: 'Same time, 18:00. Only the lane changes.' },
  'Letter from the clinic': reply('Say if Sunday is fine', undefined, 'Nadia has the letter and can bring it on Sunday.', ['Yes, Sunday', 'Yes, please bring it on Sunday.']),
  'On mending things': { group: 'news', line: 'About chairs, glue and patience.' },
  'Your order is on its way': { group: 'rest', line: 'Two notebooks arrive on Wednesday.' },
};
const stamp = (at) => new Date(at - new Date(at).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
function askStandIn({ prompt }) {
  const { mails } = JSON.parse(prompt);
  if (!mails) return { tokens: [10, 10], text: '{"items":[]}' };
  if (mails.some(({ from }) => from.includes('ada@'))) throw new Error('Sent mail is in no job.');
  return { tokens: [900, 300], text: JSON.stringify({ items: mails.map(({ n, subject }) => {
    const { hours, ...made } = SORTED[subject] || { group: 'good', line: 'An ordinary mail.' };
    return { n, ...made, ...(hours ? { due: stamp(Date.now() + hours * HOUR) } : {}) };
  }) }) };
}
const SUMMARY = { summary: 'Tomas sent version 3 of the kitchen plans. He waits for your yes before you meet.', points: ['The sink moves under the window.', 'Two lamps instead of three.'] };
export const aiStandIn = (ask = askStandIn, more = {}) => createAiModule({
  askClaude: async (request) => (request.systemPrompt.startsWith('You summarise one mail') ? { tokens: [900, 100], text: JSON.stringify(SUMMARY) } : ask(request)),
  credentials: fakeCredentials(), platform: 'darwin', tickMs: 50, quietMs: 0, minBatch: 1, settleMs: 0, detect: async () => ({ clis: [{ id: 'claude', label: 'Claude Code' }], local: [] }), ...more,
});

/** @param {{ port?: number, modules?: any[], withOffice?: boolean, folders?: object, config?: object, hasAgent?: boolean, baseModules?: string[], draftsOnly?: boolean }} [options] */
export async function startMailPage({ port = 0, modules = [aiStandIn()], withOffice = true, folders = {}, config = {}, hasAgent = true, home = HOME, fetchFn, writing = {}, baseModules, draftsOnly = false } = {}) {
  await using cleanup = new AsyncDisposableStack();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-mail-page-'));
  cleanup.defer(() => fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 }));
  await createConfigFile(dataDir).write({ format: CONFIG_FORMAT, ai: CLAUDE, interests: { status: 'chosen', topics: [] }, accounts: 'later', feeds: [], ...config });
  const sent = [letter({ from: `Ada <${USER}>`, subject: 'Re: Kitchen plans', ago: 20, text: 'Could the sink go under the window?', headers: { To: 'Tomas Wrenfield <tomas@wrenfield.example>', 'Message-ID': '<plans-sent@mail.example>', References: '<plans@mail.example>' }, seen: true }, 0)];
  const archived = [letter({ from: 'Ruben Alder <ruben@alder.example>', subject: 'Keys of the boat shed', ago: 24 * 20, text: `The keys hang behind the door. ${'Please bring them back. '.repeat(30)}`, seen: true }, 0)];
  const homeBox = await startImap(null, { messages: letters(home), folders: {
    Sent: { mark: '\\Sent', messages: sent }, Drafts: { mark: '\\Drafts', messages: [letter({ from: `Ada <${USER}>`, subject: 'Boat shed', ago: 30, text: 'Dear Ruben,', headers: { To: 'Ruben Alder <ruben@alder.example>' } }, 0)] },
    Archive: { mark: '\\Archive', messages: [...archived, letter({ from: 'Ruben Alder <ruben@alder.example>', subject: 'Paint for the hull', ago: 24 * 300, text: 'Two tins of blue are in the boat shed, behind the oars.', seen: true }, 1)] }, Trash: { mark: '\\Trash', messages: [] }, 'Choir': { messages: [letter({ from: 'Choir <sing@choir.example>', subject: 'Winter programme', ago: 60, text: 'We sing on the 20th.' }, 0)] }, ...folders,
  } });
  cleanup.defer(() => homeBox.stop());
  const office = withOffice ? await startImap(null, { messages: letters(OFFICE), folders: { Sent: { mark: '\\Sent' }, Archive: { mark: '\\Archive' } } }) : null;

  if (office) cleanup.defer(() => office.stop());

  const smtp = draftsOnly ? null : await startSmtp();
  if (smtp) cleanup.defer(() => smtp.stop());
  const credentials = fakeCredentials();
  const mail = createMailModule({ credentials, tickMs: 50, imapOptions: { plainLoopback: true }, sorting: { tickMs: 100, settleMs: 50 }, writing: { smtpOptions: { plainLoopback: true, answerMs: 2000, acceptMs: 2000 }, ...writing } });
  const connectBody = (label, box) => ({
    type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: box.port, password: PASSWORD, label,
    ...(smtp ? { smtpHost: '127.0.0.1', smtpPort: smtp.port } : {}),
  });
  let allowFixtureConnection = true;
  const own = [draftsOnly ? {
    ...mail,
    async start(ctx) {
      const feature = await mail.start(ctx);
      const routes = feature.routes.map((route) => {
        if (route.path === '/api/mail/accounts' && route.method === 'POST') {
          return { ...route, handle(request) {
            if (!allowFixtureConnection) throw new CounterphaseError('This trial uses a fictional mailbox.', 'not_allowed');
            return route.handle({ ...request, body: connectBody('Fictional Home', homeBox) });
          } };
        }
        if (route.path === '/api/mail/send' || route.path === '/api/mail/unsubscribe') {
          return { ...route, handle() { throw new CounterphaseError('Mail delivery is disabled in this trial.', 'not_allowed'); } };
        }
        return route;
      });
      return { ...feature, routes };
    },
  } : mail, ...modules];
  const replaced = new Set(['mail', 'calendar', 'phone', 'ai', ...modules.map(({ id }) => id)]);
  const kept = MODULES.filter(({ id }) => !replaced.has(id) && (!baseModules || baseModules.includes(id)));
  const server = await startServer({ dataDir, port, modules: [registerKeeper, ...kept, ...own], fetchFn: fetchFn || (async (url) => ({ status: 200, url: String(url), headers: { 'content-type': 'image/png' }, body: Buffer.from(PICTURE, 'base64') })) });
  cleanup.defer(() => server.close());
  const origin = new URL(server.url).origin;
  const session = await fetch(`${origin}/api/session`, { method: 'POST', headers: { Origin: origin, 'X-Counterphase-Launch': new URL(server.url).hash.slice('#cap='.length) } }).then((answer) => answer.json());
  const call = async (name, body) => {
    const answer = await fetch(`${origin}/api/${name}`, { method: body === undefined ? 'GET' : 'POST', headers: { Origin: origin, 'X-Counterphase-Token': session.token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const value = await answer.json();
    if (!answer.ok) throw Object.assign(new Error(value.message), { status: answer.status });
    return value;
  };
  const connect = (label, box) => call('mail/accounts', connectBody(label, box));
  await connect('Home', homeBox);
  allowFixtureConnection = false;
  const { accounts: [first] } = await call('mail/accounts');
  if (hasAgent) await call('choices/account', { account: first.id, ai: 'agent' });
  if (office) {
    await connect('Office', office);
    const { accounts } = await call('mail/accounts');
    await call('choices/account', { account: accounts.find(({ label }) => label === 'Office').id, ai: 'none' });
  }
  const resources = cleanup.move();
  return {
    server, origin, dataDir, home: homeBox, office, smtp, call, token: session.token, credentials,
    async until(check, timeoutMs = 25_000) {
      const end = Date.now() + timeoutMs;
      for (;;) {
        const value = await check();
        if (value) return value;
        if (Date.now() > end) throw new Error('Waited too long');
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    },
    close: () => resources.disposeAsync(),
  };
}
