// Test 6 walkthrough: from the start, "Another mail account" asked "What would you like to connect?" and the account
// form then asked the same words again. The start's question is which parts of Counterphase to use; the form's is what
// this one account is for, so a mail-only account need not give a calendar server. It now says so, ticked as chosen.
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderSignIn } from '../src/places/settings/accountForms.js';

test('from the start the form does not ask again: it carries what the start chose', () => {
  // Test 6 (CTO): the start asked Mail/Calendar, then the form asked with ticks again. Now it is asked once.
  const html = renderSignIn({ offers: ['mail', 'calendar'], wanted: ['mail'], asked: true });
  assert.doesNotMatch(html, /What would you like to connect\?|Use this account for|type="checkbox" name="part"/);
  assert.match(html, /<input type="hidden" name="part" value="mail" \/>/);
  assert.doesNotMatch(html, /value="calendar"/);
});

test('from Settings the form asks as before', () => {
  const html = renderSignIn({ offers: ['mail', 'calendar'], wanted: ['mail', 'calendar'] });
  assert.match(html, /What would you like to connect\?/);
});
