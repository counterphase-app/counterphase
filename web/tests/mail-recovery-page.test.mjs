import assert from 'node:assert/strict';
import test from 'node:test';

import { createServerAdapter } from '../src/adapter/serverAdapter.js';
import { renderAppHtml } from '../src/frame/app.js';
import { createStore } from '../src/state/store.js';

const chosen = { sources: {}, modules: [{ id: 'mail', on: true }] };
const account = { id: 'a', source: 'mail:a', label: 'Synthetic Mail', state: 'ok', checkedAt: 1, ai: 'none' };

async function openMail(mail, options = {}) {
  let responseStatus = options.status || 200;
  const adapter = createServerAdapter({
    token: 'synthetic',
    fetchFn: async () => new Response(JSON.stringify({
      format: 'counterphase-server-snapshot-1', revision: 'synthetic', items: [], chosen, modules: { mail },
    }), { status: responseStatus }),
  });
  const store = createStore(adapter, { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();
  store.setSection('mail');
  return { html: () => renderAppHtml(store.getState()), recover: () => { responseStatus = 200; return store.syncServer(); } };
}

test('Mail distinguishes missing settings, a failed snapshot, and a genuinely empty Inbox', async () => {
  const stored = await openMail({ list: [], missingAccounts: true });
  assert.match(stored.html(), /Mail account settings are missing/);
  assert.match(stored.html(), /data-action="connect-mail"[^>]*>Open Mail accounts/);
  assert.doesNotMatch(stored.html(), /No conversations|id="first-source"|class="detail-col/);

  const disconnected = await openMail({ list: [account] }, { status: 503 });
  assert.match(disconnected.html(), /Couldn’t load Mail/);
  assert.match(disconnected.html(), /data-action="mail-reload"/);
  assert.doesNotMatch(disconnected.html(), /No conversations|Connect your mail/);
  assert.equal((await disconnected.recover()).ok, true);
  assert.match(disconnected.html(), /Nothing waiting/);
  assert.doesNotMatch(disconnected.html(), /class="detail-col/);
  assert.match(disconnected.html(), /id="search-input"[^>]*aria-label="Filter mail"/);
});

test('credential store trouble and missing Mail module are actionable', async () => {
  const locked = await openMail({ list: [{ ...account, state: 'waiting', credentialStoreUnavailable: true }] });
  assert.match(locked.html(), /Unlock it, then refresh Mail/);
  assert.doesNotMatch(locked.html(), /No conversations|Connect your mail/);
  const unavailable = await openMail(undefined);
  assert.match(unavailable.html(), /Restart Counterphase, then open Mail again/);
  assert.doesNotMatch(unavailable.html(), /No conversations|Connect your mail/);
});
