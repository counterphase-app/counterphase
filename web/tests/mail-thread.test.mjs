import assert from 'node:assert/strict';
import test from 'node:test';
import { renderMessageText } from '../src/places/mail/message.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { letter, startMailPage } from './mail-page-helpers.mjs';
import { USER } from './mail-server.mjs';

const earlier = 'Please book the small room.\n\nBring the printed agenda.';
const attribution = 'On 12 Dec 2026, at 09:27, Jules <jules@example.org> wrote:';

test('folds a repeated Apple Mail tail and keeps inline and forwarded text visible', () => {
  const conversation = [{ id: 'earlier', at: 1 }, { id: 'selected', at: 2 }];
  const state = {
    selectedItem: { id: 'selected', publishedAt: 2 },
    mail: { pictures: {}, details: { earlier: { text: earlier, isLoaded: true }, selected: { conversation } } },
  };
  const draw = (text) => renderMessageText(state, 'selected', { text });
  const marked = '> Please book the small room.\n>\n> Bring the printed agenda.';
  for (const quote of [earlier, marked]) {
    const rendered = draw(`Booked.\n\n${attribution}\n\n${quote}`);
    assert.match(rendered, /Booked\.<\/p><details class="mail-quote"><summary>Quoted history<\/summary>/);
    assert.match(rendered, /&lt;jules@example.org&gt; wrote:/);
    assert.match(rendered, /Bring the printed agenda\./);
  }
  const bareQuote = draw(`Booked.\n\n${marked}`);
  assert.match(bareQuote, /Quoted history/);
  const inline = draw(`Booked.\n\n${attribution}\n> Please book the small room.\nI spoke to reception.\n> Bring the printed agenda.`);
  assert.doesNotMatch(inline, /<details/);
  assert.match(inline, /I spoke to reception/);
  assert.doesNotMatch(draw(`For reference.\n\nBegin forwarded message:\n\n${attribution}\n${marked}`), /<details/);
  assert.doesNotMatch(draw(`Booked.\n\n${attribution}\nSomething new.`), /<details/);
  state.mail.details.earlier.hasRest = true;
  assert.doesNotMatch(draw(`Booked.\n\n${attribution}\n${marked}`), /<details/);
});

test('opens the selected message in a newest-first thread and reveals the newest safe HTML on request', { skip: NO_BROWSER }, async (t) => {
  const rootId = '<room-thread@example.org>';
  const sender = 'Jules <jules@example.org>';
  const subject = 'Workshop room';
  const selected = { from: sender, subject, ago: 3, text: earlier, headers: { 'Message-ID': rootId } };
  const sent = (index, body) => letter({
    from: `Ada <${USER}>`, subject: `Re: ${subject}`, ago: index < 12 ? 30 - index : 1,
    headers: { To: 'jules@example.org', References: rootId, 'In-Reply-To': rootId },
    ...body,
  }, index);
  const older = Array.from({ length: 12 }, (_, index) => sent(index, { text: `Earlier message ${index + 1}.` }));
  const quoted = earlier.split('\n\n').map((p) => `<p>${p}</p>`).join('');
  const newest = sent(12, {
    html: '<p>Booked the workshop.</p><div>On 12 Dec 2026, at 09:27, Jules &lt;jules@example.org&gt; wrote:</div><br>'
      + `<blockquote type="cite">${quoted}</blockquote><script>throw new Error("mail script")</script>`,
  });
  const app = await startMailPage({ home: [selected], folders: { Sent: { mark: '\\Sent', messages: [...older, newest] } }, withOffice: false });
  t.after(() => app.close());
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/mail`, { height: 680, before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')` });

  await page.until(() => document.querySelectorAll('.conversation > article').length === 14);
  const times = await page.run(() => Array.from(document.querySelectorAll('.conversation time'), (time) => time.dateTime));
  assert.deepEqual(times, [...times].sort().reverse());
  assert.equal(await page.run(() => document.querySelectorAll('.conversation [aria-expanded="false"]').length), 13);
  assert.match(await page.run(() => document.querySelector('.reader-in > .row').textContent), /Jules/);
  assert.match(await page.run(() => document.querySelector('.conversation [aria-current="true"]').textContent), /Please book/);
  assert.equal(await page.run(() => Boolean(document.querySelector('.conversation .past-mail.is-selected'))), false);
  assert.equal(await page.run(() => {
    const heading = document.querySelector('.mail-thread-current').getBoundingClientRect();
    return heading.top >= document.querySelector('[data-mail-toolbar]').getBoundingClientRect().bottom && heading.bottom <= innerHeight;
  }), true);

  const screenshot = process.env.CP_THREAD_SCREENSHOT;
  if (screenshot) await page.picture(`${screenshot}-selected.png`);
  await page.run(() => document.querySelector('[data-action="mail-thread-latest"]').focus({ preventScroll: true }));
  await page.press('Enter');
  await page.until(() => document.querySelector('iframe.mail-frame')?.contentDocument?.querySelector('details[data-cp-quoted-history]'));
  if (screenshot) await page.picture(`${screenshot}-quoted.png`);
  assert.deepEqual(await page.run(() => {
    const frame = document.querySelector('iframe.mail-frame');
    const details = frame.contentDocument.querySelector('details');
    return [document.activeElement.getAttribute('aria-expanded'), frame.sandbox.value, details.open,
      details.textContent.includes('Bring the printed agenda.'), frame.contentDocument.body.innerText.includes('Booked the workshop.'),
      frame.contentDocument.querySelectorAll('script').length];
  }), ['true', 'allow-same-origin', false, true, true, 0]);
  await page.run(() => document.querySelector('iframe.mail-frame').contentDocument.querySelector('summary').focus());
  await page.press(' ');
  await page.until(() => document.querySelector('iframe.mail-frame').contentDocument.querySelector('details').open);
  await page.resize(1024, 700);
  assert.equal(await page.run(() => document.querySelector('iframe.mail-frame').contentDocument.querySelector('details').open), true);
  await page.click('[data-mail-toolbar] [data-action="mail-answer"]');
  await page.until(() => document.querySelector('.compose-recipients .recipient-chip[title*="jules@example.org"]'));
});
