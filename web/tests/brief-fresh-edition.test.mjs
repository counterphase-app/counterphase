import test from 'node:test';
import assert from 'node:assert/strict';

import { editionDisagreement, FRESH_AWAY_MS, watchBriefReturn } from '../src/places/brief/freshEdition.js';

// Test 8.1, item 8 (Marc's decision (b)): on return to the Brief after 30 minutes or more away, if the written edition
// no longer agrees with Waiting for you, one fresh edition; at most one in 30 minutes, never in the background, never
// while the person reads or has a row open.
const NOW = new Date(2026, 11, 22, 9).getTime();
const MINUTE = 60_000;
const mail = (id, minutesAgo, more = {}) => ({ id, kind: 'mail', status: 'active', title: id, publishedAt: NOW - minutesAgo * MINUTE,
  ...more, mail: { box: 'inbox', group: 'reply', conversation: `c-${id}`, account: 'mail:home', ...more.mail } });
const edition = { state: 'ready', slot: NOW - 120 * MINUTE, at: NOW - 60 * MINUTE, cutoff: NOW - 60 * MINUTE,
  paragraphs: [{ section: 'mail', text: 'Cora and Jonah wait for you.', ids: ['cora', 'jonah'] }, { section: 'news', text: 'A story.', ids: ['f1'] }] };
/** Agreement of the edition with Waiting as the view has it. */
const disagreement = (v) => editionDisagreement(v, v.waitingMail, NOW);
const cora = mail('cora', 90);
const jonah = mail('jonah', 80);
const older = mail('older', 200);
const view = ({ items = [cora, jonah, older], waiting, ...more } = {}) => ({
  section: 'today', isServerMode: true, items, waitingMail: waiting ?? items.filter((item) => item.status === 'active'),
  server: { brief: { edition } }, mail: { drafts: {}, replied: {} }, ...more,
});

test('the edition agrees with Waiting while what it names still waits and nothing newer needs the person', () => {
  assert.equal(disagreement(view()), '');
  assert.equal(editionDisagreement(view(), view().waitingMail, NOW), '');
  // A mail that came before the edition was written was there to be named: no reason.
  assert.equal(editionDisagreement(view(), [cora, older, jonah], NOW), '');
  // No written edition: nothing to freshen.
  assert.equal(editionDisagreement({ ...view(), server: { brief: { edition: { ...edition, paragraphs: [] } } } }, [], NOW), '');
});

test('a mail it names was archived', () => {
  const archived = { ...jonah, status: 'done' };
  assert.equal(editionDisagreement(view({ items: [cora, archived, older] }), [cora, older], NOW), 'archived');
  assert.equal(editionDisagreement(view({ items: [cora, older] }), [cora, older], NOW), 'archived', 'gone from the inbox');
  assert.equal(editionDisagreement(view({ items: [cora, { ...jonah, mail: { ...jonah.mail, box: 'archive' } }, older] }), [cora, older], NOW), 'archived');
});

test('a mail it names was replied to, from another device or from here', () => {
  const answered = { ...jonah, mail: { ...jonah.mail, isAnswered: true } };
  assert.equal(editionDisagreement(view({ items: [cora, answered, older] }), [cora, older], NOW), 'replied');
  // A reply sent from the Brief, confirmed, before the next mailbox check (item 7).
  assert.equal(editionDisagreement({ ...view(), mail: { drafts: {}, replied: { jonah: NOW - MINUTE } } }, [cora, older], NOW), 'replied');
});

test('a new mail that needs the person arrived in a conversation it names', () => {
  const again = mail('jonah2', 5, { mail: { conversation: 'c-jonah' } });
  // Last in Waiting, below all it names: still a reason, because it is the same conversation.
  assert.equal(disagreement(view({ items: [cora, jonah, older, again], waiting: [cora, jonah, older, again] })), 'conversation');
});

test('a new mail that needs the person outranks what it names', () => {
  const urgent = mail('urgent', 5);
  assert.equal(disagreement(view({ items: [urgent, cora, jonah], waiting: [cora, urgent, jonah] })), 'outranks');
  // Below everything it names, in another conversation: the edition still says what matters most.
  assert.equal(disagreement(view({ items: [urgent, cora, jonah], waiting: [cora, jonah, urgent] })), '');
  // An edition that names no mail, and now a mail needs the person.
  const noMail = { ...view({ items: [urgent], waiting: [urgent] }), server: { brief: { edition: { ...edition, paragraphs: [edition.paragraphs[1]] } } } };
  assert.equal(disagreement(noMail), 'outranks');
});

/** A clock, the watcher and what it asked. */
function watcher() {
  const clock = { at: NOW };
  const asked = [];
  const look = watchBriefReturn({ now: () => clock.at, ask: (reason) => asked.push([clock.at, reason]) });
  const after = (minutes) => { clock.at += minutes * MINUTE; };
  return { clock, asked, look, after };
}
const away = { ...view(), section: 'mail' };
const archivedJonah = () => view({ items: [cora, { ...jonah, status: 'done' }, older], waiting: [cora, older] });

test('a return after 30 minutes or more away, with a disagreement, asks once; staying asks no more', () => {
  const { asked, look, after } = watcher();
  look(view());
  assert.deepEqual(asked, [], 'opening the app on the Brief is no return');
  look(away);
  after(FRESH_AWAY_MS / MINUTE);
  look(archivedJonah());
  assert.deepEqual(asked.map(([, reason]) => reason), ['archived']);
  after(1);
  look(archivedJonah());
  after(40);
  look(archivedJonah());
  assert.equal(asked.length, 1, 'only on the return');
});

test('less than 30 minutes away is no return', () => {
  const { asked, look, after } = watcher();
  look(view());
  look(away);
  after(29);
  look(archivedJonah());
  assert.deepEqual(asked, []);
});

test('never in the background: away from the Brief, or with the tab hidden, nothing is asked', () => {
  const { asked, look, after } = watcher();
  look(view());
  look(away);
  after(120);
  look(away);
  look({ ...archivedJonah(), section: 'mail' });
  assert.deepEqual(asked, []);
  // The Brief in a hidden tab is not looked at: the time away counts, and the return is when the tab shows again.
  look(archivedJonah(), { isVisible: false });
  after(60);
  look(archivedJonah(), { isVisible: false });
  assert.deepEqual(asked, []);
  look(archivedJonah());
  assert.equal(asked.length, 1);
});

test('never while the person reads or has a row open: the return waits until they are done', () => {
  for (const reading of [{ briefOpenId: 'cora' }, { briefReplyId: 'cora' }, { briefLonger: true }, { mobileDetailOpen: true }]) {
    const { asked, look, after } = watcher();
    look(view());
    look(away);
    after(45);
    look({ ...archivedJonah(), ...reading });
    after(2);
    look({ ...archivedJonah(), ...reading });
    assert.deepEqual(asked, [], JSON.stringify(reading));
    look(archivedJonah());
    assert.equal(asked.length, 1, JSON.stringify(reading));
  }
});

test('an edition that still agrees spends the return: nothing is asked later without another return', () => {
  const { asked, look, after } = watcher();
  look(view());
  look(away);
  after(45);
  look(view());
  after(5);
  look(archivedJonah());
  assert.deepEqual(asked, []);
});

test('at most one fresh edition in 30 minutes, whatever the returns', () => {
  const { asked, look, after } = watcher();
  look(view());
  look(away);
  after(30);
  look(archivedJonah());
  assert.equal(asked.length, 1);
  // Away and back again 30 minutes later counts; a second return within 30 minutes of the last ask does not.
  look(away);
  after(29);
  look(archivedJonah());
  assert.equal(asked.length, 1);
  look(away);
  after(30);
  look(archivedJonah());
  assert.equal(asked.length, 2);
  assert.ok(asked[1][0] - asked[0][0] >= 30 * MINUTE);
});
