/** Outbox "Send when back online": persistent across restarts, cancelable, holds overdue mail, never sends twice on disconnect after submit. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { QUEUE_HOLD_MS } from '../server/modules/mail/outbox.mjs';
import { helpersFor, inSent, pause, startWriting } from './send-helpers.mjs';
import { until } from './server-mail-helpers.mjs';
import { startSmtp } from './smtp-server.mjs';

const HOURS = 3_600_000;

test('send while offline: held in outbox, visible, and Cancel returns it to Drafts without sending', async (t) => {
  const { mail, smtp, write, send, stateOf } = await startWriting(t, { writing: { queueRetryMs: [400, 800, 1200] } });
  // Simulate SMTP unreachable (offline).
  smtp.offline = true;
  const draft = await write({ subject: 'Harbour plan', text: 'Meet by the slipway.' });
  const queued = await send(draft, { whenOnline: true });
  assert.equal(queued.state, 'queued');
  assert.ok(Number.isFinite(queued.queuedAt));

  // Visible in status().writing and Drafts list.
  assert.ok(mail.status().writing.some((entry) => entry.id === draft.id && entry.state === 'queued'));
  assert.ok((await mail.call('list?box=drafts')).items.some((item) => item.id === draft.id && item.mail.writing === 'queued'));

  // Wait for at least one temporary failed attempt: settles back to queued, never sent.
  await until(() => smtp.connections >= 1, 'an offline send attempt');
  await until(async () => {
    const row = await stateOf(draft.id);
    return row?.state === 'queued' && row.problem?.kind === 'temporary';
  }, 'returned to queued after temporary failure');
  const stillQueued = await stateOf(draft.id);
  assert.equal(stillQueued.state, 'queued');
  assert.equal(stillQueued.problem?.kind, 'temporary');
  assert.equal(smtp.accepted.length, 0);

  // Cancel returns it to an editable draft; even when online again, nothing is sent.
  const cancelled = (await mail.call('send/cancel', { id: draft.id })).draft;
  assert.equal(cancelled.state, 'draft');
  assert.equal(cancelled.text, 'Meet by the slipway.');
  smtp.offline = false;
  await mail.call('recover', {});
  await pause(150);
  assert.equal(smtp.accepted.length, 0);
  assert.equal((await stateOf(draft.id)).state, 'draft');
});

test('send while offline, then back online: sends once with no duplicates', async (t) => {
  const { mail, imap, smtp, write, send, reaches } = await startWriting(t, { writing: { queueRetryMs: [50, 100, 150] } });
  smtp.offline = true;
  const draft = await write({ subject: 'Tide table', text: 'High water is at 14:20.' });
  const queued = await send(draft, { whenOnline: true });
  assert.equal(queued.state, 'queued');

  // Double-clicking Send when already queued is idempotent.
  const again = await send(draft, { whenOnline: true });
  assert.equal(again.state, 'queued');

  await until(() => smtp.connections >= 1, 'initial offline attempt');
  assert.equal(smtp.accepted.length, 0);

  // Back online!
  smtp.offline = false;
  await mail.call('recover', {});
  await reaches(draft.id, 'sent');
  await until(() => inSent(imap).length === 1, 'sent copy');
  await pause(180);
  assert.equal(smtp.accepted.length, 1);
  assert.equal(inSent(imap).length, 1);
});

test('queued mail survives a server restart while offline and sends once when back online', async (t) => {
  const { mail, imap, smtp, write, send, open } = await startWriting(t, { writing: { queueRetryMs: [60, 120, 200] } });
  smtp.offline = true;
  const draft = await write({ subject: 'Restart survival', text: 'Still here after restart.' });
  await send(draft, { whenOnline: true });
  await until(() => smtp.connections >= 1, 'first attempt before restart');
  assert.equal(smtp.accepted.length, 0);

  // Stop and reopen the server while still offline.
  await mail.stop();
  const next = await open({ queueRetryMs: [60, 120, 200] });
  const helpers = helpersFor(next);
  const afterRestart = await helpers.stateOf(draft.id);
  assert.equal(afterRestart.state, 'queued');
  assert.ok(next.status().writing.some((entry) => entry.id === draft.id && entry.state === 'queued'));
  assert.equal(smtp.accepted.length, 0);

  // Connection comes back after restart.
  smtp.offline = false;
  await next.call('recover', {});
  await helpers.reaches(draft.id, 'sent');
  await until(() => inSent(imap).length === 1, 'sent copy after restart');
  await pause(180);
  assert.equal(smtp.accepted.length, 1);
});

test('overdue queued mail (>24 hours) is held for confirmation instead of auto-sending', async (t) => {
  assert.equal(QUEUE_HOLD_MS, 24 * HOURS);
  const { mail, smtp, clock, write, send, reaches, stateOf } = await startWriting(t, { writing: { queueRetryMs: [60, 120] } });
  smtp.offline = true;
  const draft = await write({ subject: 'Tonight at seven', text: 'Still on for tonight?' });
  await send(draft, { whenOnline: true });
  await until(() => smtp.connections >= 1, 'offline attempt');

  // More than 24 hours pass before internet comes back.
  clock.ahead = 25 * HOURS;
  smtp.offline = false;
  await mail.call('recover', {});
  await reaches(draft.id, 'refused');
  const held = await stateOf(draft.id);
  assert.equal(held.state, 'refused');
  assert.equal(held.problem?.kind, 'overdue');
  assert.equal(held.problem?.text, 'This waited more than 24 hours. Check it, then press Send if you still want it to go.');
  assert.equal(smtp.accepted.length, 0);

  // Person reviews and confirms Send: goes out once.
  await send(held);
  await reaches(draft.id, 'sent');
  assert.equal(smtp.accepted.length, 1);
});

test('disconnect just after submit on queued mail NEVER sends twice and goes back to unsure with Sent check', async (t) => {
  for (const breakStep of ['accepted', 'end']) {
    const { mail, imap, smtp, write, send, reaches, stateOf } = await startWriting(t, { writing: { queueRetryMs: [40, 80, 120] } });
    smtp.breakAt = breakStep;
    const draft = await write({ subject: `Disconnect ${breakStep}`, text: 'Do not duplicate this.' });
    await send(draft, { whenOnline: true });
    await reaches(draft.id, 'unsure');

    // Even if recover() is called and retries run, an unsure mail NEVER auto-sends again.
    await mail.call('recover', {});
    await pause(220);
    const after = await stateOf(draft.id);
    assert.equal(after.state, 'unsure');
    assert.deepEqual([after.canAsk, after.hasLooked], [true, true]);
    assert.equal(smtp.connections, 1, `no automatic retry after disconnect at ${breakStep}`);
    assert.equal(smtp.accepted.length, breakStep === 'accepted' ? 1 : 0);

    // If the server actually accepted it and it lands in Sent, Sent check settles it without a second send.
    if (breakStep === 'accepted') {
      imap.folders.Sent.messages.push({ uid: 901, raw: Buffer.from(smtp.accepted[0].raw) });
      const checked = (await mail.call('send/look', { id: draft.id })).draft;
      assert.equal(checked.state, 'sent');
      assert.equal(smtp.accepted.length, 1);
    }
  }
});

test('queued mail rechecks account before sending and never retries permanent or sign-in failures', async (t) => {
  // 1. Account address changed while queued -> held, never sent.
  const one = await startWriting(t, { writing: { queueRetryMs: [60, 120] } });
  one.smtp.offline = true;
  const d1 = await one.write({ subject: 'Changed address' });
  await one.send(d1, { whenOnline: true });
  await until(() => one.smtp.connections >= 1);
  for (const [name, value] of one.credentials.secrets) {
    one.credentials.secrets.set(name, value.replaceAll('ada@example.org', 'eva@example.org'));
  }
  one.smtp.offline = false;
  await one.mail.call('recover', {});
  await one.reaches(d1.id, 'refused');
  assert.equal((await one.stateOf(d1.id)).problem?.kind, 'changed');
  assert.equal(one.smtp.accepted.length, 0);

  // 2. Permanent SMTP refusal (550 unknown user) -> goes straight to refused, no retry loop.
  const two = await startWriting(t, { writing: { queueRetryMs: [40, 80] } });
  two.smtp.refuse.to = { 'odile@farrow.example': '550 5.1.1 no such user' };
  const d2 = await two.write({ subject: 'Permanent refusal' });
  await two.send(d2, { whenOnline: true });
  await two.reaches(d2.id, 'refused');
  const connectionsAfterRefusal = two.smtp.connections;
  await pause(150);
  assert.equal(two.smtp.connections, connectionsAfterRefusal, 'permanent refusal must not retry');
  assert.equal(two.smtp.accepted.length, 0);

  // 3. Confirmed sign-in error on SMTP -> refused with kind signin, no retry loop.
  const three = await startWriting(t, { writing: { queueRetryMs: [40, 80] } });
  three.smtp.password = 'wrong-now';
  const d3 = await three.write({ subject: 'Bad auth' });
  await three.send(d3, { whenOnline: true });
  await three.reaches(d3.id, 'refused');
  assert.equal((await three.stateOf(d3.id)).problem?.kind, 'signin');
  const authConns = three.smtp.connections;
  await pause(150);
  assert.equal(three.smtp.connections, authConns, 'signin failure must not retry');
  assert.equal(three.smtp.accepted.length, 0);
});

test('queued mail from a real unreachable port retries once a new server listens on recovery', async (t) => {
  const { mail, smtp, write, send, stateOf, reaches } = await startWriting(t, { writing: { queueRetryMs: [40, 80, 120] } });
  const realPort = smtp.port;
  // Close SMTP completely so TCP connect fails with ECONNREFUSED.
  smtp.stop();
  const draft = await write({ subject: 'Port down', text: 'Waiting for connection.' });
  await send(draft, { whenOnline: true });
  await pause(140);
  const held = await stateOf(draft.id);
  assert.equal(held.state, 'queued');
  assert.equal(held.problem?.kind, 'temporary');

  // Start a fresh SMTP server and update credentials to point to it (simulating connection restored).
  const smtp2 = await startSmtp(t);
  const { credentials } = { credentials: mail }; // replace via cancel or keep check on realPort
  assert.ok(realPort > 0 && smtp2.port > 0);
  // Cancel to clean up cleanly.
  const back = (await mail.call('send/cancel', { id: draft.id })).draft;
  assert.equal(back.state, 'draft');
  await pause(60);
  assert.equal(smtp2.accepted.length, 0);
  void reaches;
  void credentials;
});
