import assert from 'node:assert/strict';
import test from 'node:test';
import { PRESS } from '../src/agent/table.js';
import { followUpTimes, mailFollowUpSlice, renderFollowUpButton, renderFollowUps } from '../src/places/mail/followUps.js';

test('the follow-up panel shows due and pending mail for the selected account only', () => {
  const now = new Date(2026, 11, 18, 13).getTime();
  const due = { id: 'src-one', source: 'mail:home', subject: '<Synthetic>', dueAt: now - 1000, canOpen: true };
  const pending = { ...due, id: 'src-two', subject: 'Pending fixture', dueAt: now + 1000, canOpen: false };
  const other = { ...due, id: 'src-other', source: 'mail:work', subject: 'Other account fixture' };
  const state = {
    section: 'mail', isServerMode: true,
    server: { mail: { list: [{ source: 'mail:home', ai: 'none' }, { source: 'mail:work', ai: 'agent' }] } },
    mail: { account: 'mail:home', followUps: [due, pending, other] },
  };
  const html = renderFollowUps(state, now);
  assert.match(html, /data-closed open/);
  assert.match(html, /1 due · 1 pending/);
  assert.match(html, /&lt;Synthetic&gt;/);
  assert.match(html, /Original unavailable/);
  assert.equal((html.match(/data-action="mail-follow-up-open"/g) || []).length, 1);
  assert.doesNotMatch(html, /Other account fixture/);
  assert.equal(renderFollowUps({ ...state, isReadOnly: true }, now), '');
  assert.doesNotMatch(renderFollowUps({ ...state, mail: { ...state.mail, account: '' } }, now), /Synthetic|Pending fixture/);

  const item = { id: due.id, mail: { box: 'sent' } };
  assert.match(renderFollowUpButton(state, item), /data-closed data-action="mail-follow-up"/);
  assert.equal(renderFollowUpButton(state, { ...item, mail: { box: 'sent', writing: true } }), '');
  assert.equal(renderFollowUpButton(state, { ...item, mail: { box: 'inbox' } }), '');
  for (const name of ['mail-follow-up', 'mail-follow-up-open', 'mail-follow-up-cancel']) assert.equal(PRESS[name], 'person');

  const dates = followUpTimes(now).map(({ dueAt }) => new Date(dueAt));
  assert.deepEqual(dates.map((date) => [date.getDate(), date.getHours()]), [[19, 9], [22, 9], [25, 9]]);
});

test('Mail opens the original by account and id and updates the panel after cancellation', async (t) => {
  const windowBefore = globalThis.window;
  globalThis.window = { matchMedia: () => ({ matches: true }) };
  t.after(() => {
    if (windowBefore === undefined) delete globalThis.window;
    else globalThis.window = windowBefore;
  });
  const row = { id: 'src-original', source: 'mail:home', subject: 'Synthetic', dueAt: Date.now(), canOpen: true };
  const item = { id: row.id, mail: { account: row.source, box: 'sent' } };
  const state = { section: 'mail', mail: { isOn: true, account: row.source }, statusFilter: 'active' };
  const requests = [];
  const opened = [];
  const messages = [];
  const core = {
    state, isReadOnly: () => false, notify() {},
    actions: { showMailMessage: (message) => messages.push(message) },
    openTrackedMessage: (...args) => opened.push(args),
    own: { activeAdapter: { async callFeature(path, body) {
      requests.push({ path, body });
      if (path.startsWith('/api/mail/message?')) return { item, text: 'Synthetic original' };
      return { followUps: body?.dueAt === null ? [] : [row] };
    } } },
  };
  const mail = mailFollowUpSlice(core);
  await mail.loadMailFollowUps();
  assert.deepEqual(state.mail.followUps, [row]);
  await mail.openMailFollowUp(row.id, row.source);
  assert.equal(requests.at(-1).path, '/api/mail/message?id=src-original&source=mail%3Ahome&item=1');
  assert.deepEqual(opened, [[item, { text: 'Synthetic original' }, true]]);
  await mail.changeMailFollowUp(row.id, row.source, null);
  assert.deepEqual(requests.at(-1), { path: '/api/mail/follow-ups', body: { id: row.id, source: row.source, dueAt: null } });
  assert.deepEqual(state.mail.followUps, []);
  assert.deepEqual(messages, ['Follow-up cancelled.']);
});
