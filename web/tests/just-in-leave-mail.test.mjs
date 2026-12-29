// Test 6 walkthrough fault: after looking at the inbox for two seconds, going to the Brief ran out of stack.
// Leaving marked the inbox as looked at; the store told its listeners at once, `update` saw the page still entered and
// left again, without end. The real store notifies synchronously, as this one does.
import assert from 'node:assert/strict';
import test from 'node:test';
import { watchJustIn } from '../src/places/mail/justIn.js';

function fakeStore(state) {
  const listeners = new Set();
  const calls = { looked: 0, seen: [] };
  const notify = () => { for (const fn of [...listeners]) fn(state); };
  return {
    calls,
    getState: () => state,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    set(change) { Object.assign(state, change); notify(); },
    markInboxLooked(at = Date.now()) { calls.looked += 1; state.mail = { ...state.mail, lookedAt: at }; notify(); },
    markJustInSeen(id) { calls.seen.push(id); notify(); },
  };
}

test('leaving Mail after a look marks it once and returns', (t) => {
  const listeners = [];
  globalThis.document = { visibilityState: 'visible', addEventListener: (name, fn) => listeners.push(fn), removeEventListener() {} };
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const store = fakeStore({ section: 'mail', statusFilter: 'active', query: '', openedId: null, mail: { isOn: true, lookedAt: 1 }, server: { mail: { list: [] } } });
  const stop = watchJustIn({ store });
  t.after(() => { stop(); delete globalThis.document; });
  now += 3000;
  assert.doesNotThrow(() => store.set({ section: 'today' }));
  assert.equal(store.calls.looked, 1);

  // Opening an item in Mail marks it seen once, also though marking notifies at once.
  store.set({ section: 'mail' });
  assert.doesNotThrow(() => store.set({ openedId: 'mail-1' }));
  assert.deepEqual(store.calls.seen, ['mail-1']);
});
