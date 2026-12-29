/**
 * The Brief page: a same-day `.pkpass` ticket renders on a laptop and a phone, and the two wallet
 * actions are person-only reads from the mailbox that happen only when the person clicks. Synthetic
 * loopback IMAP and a temp HOME only; nothing leaves this computer.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { zip } from '../server/zip.mjs';
import { APPLE_PASS_CONTENT_TYPE } from '../server/modules/brief/tickets-wallet.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { startMailPage } from './mail-page-helpers.mjs';

const browser = { skip: NO_BROWSER, timeout: 120_000 };

/** @param {object} pass @param {{ withManifest?: boolean, withSignature?: boolean }} [options] */
function pkpass(pass, { withManifest = true, withSignature = true } = {}) {
  const files = [{ name: 'pass.json', text: JSON.stringify(pass) }];
  if (withManifest) files.push({ name: 'manifest.json', text: JSON.stringify({ 'pass.json': 'sha', 'icon.png': 'sha' }) });
  if (withSignature) files.push({ name: 'signature', bytes: Buffer.from('signed-bytes') });
  return zip(files);
}

/** A signed, same-day comedy ticket with a QR barcode, as the sender would attach it. The date and
 * time in the text are the present instant, so the Brief places it on today's local day wherever it runs. */
function ticketMail() {
  const now = new Date();
  const day = now.toLocaleDateString('en-CA');
  const time = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const bytes = pkpass({
    description: 'Comedy Night',
    organizationName: 'Funny Events',
    passTypeIdentifier: 'pass.com.example.comedy',
    serialNumber: 'SN-1001',
    relevantDate: now.toISOString(),
    eventTicket: { primaryFields: [{ key: 'event', value: 'Comedy Night' }] },
    locations: [{ relevantText: 'The Apollo Theatre' }],
    barcodes: [{ format: 'PKBarcodeFormatQR', message: 'QR-CODE-123', messageEncoding: 'iso-8859-1' }],
  });
  return {
    bytes,
    mail: {
      from: 'Funny Events <tickets@funny.example>',
      subject: 'Your tickets for Comedy Night',
      ago: 0,
      text: `Your tickets for Comedy Night. Venue: The Apollo Theatre. ${day} at ${time}, Section A, Row 1, Seat 4.`,
      files: [{ name: 'comedy.pkpass', type: APPLE_PASS_CONTENT_TYPE, base64: bytes.toString('base64') }],
    },
  };
}

/** A real server on a temp HOME with the loopback mailbox, and the Brief page in a real browser. */
async function openTicketPage(t, size = {}) {
  const { bytes, mail } = ticketMail();
  const app = await startMailPage({ withOffice: false, hasAgent: false, home: [mail] });
  t.after(() => app.close());

  const chrome = await openBrowser();
  t.after(() => chrome.close());
  const page = await chrome.page(`${app.origin}/`, {
    width: 1440, height: 900, ...size,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})`,
  });
  await page.call('Network.enable');
  const requests = [];
  page.on('Network.requestWillBeSent', ({ request }) => requests.push(request.url));
  // Load once more with the network observed, so every request is seen.
  await page.goTo(`${app.origin}/`);
  await page.until(() => document.querySelector('.brief-ticket'));
  return { app, page, requests, bytes };
}

test('the Brief page renders the same-day ticket with both wallet actions on a laptop and a phone, without the barcode or external calls', browser, async (t) => {
  const { app, page, requests } = await openTicketPage(t, { width: 1440, height: 900 });

  assert.equal(await page.run(() => document.querySelector('.brief-ticket .item-title')?.textContent.trim()), 'Your tickets for Comedy Night');
  const card = await page.run(() => document.querySelector('.brief-ticket')?.innerText.replace(/\s+/g, ' '));
  assert.match(card, /The Apollo Theatre/);
  assert.match(card, /QR code/);
  assert.match(card, /Download Apple Wallet pass/);
  assert.ok(await page.run(() => Boolean(document.querySelector('.brief-ticket [data-action="brief-ticket-pass"][data-source-mail-id]'))));
  assert.ok(await page.run(() => Boolean(document.querySelector('.brief-ticket [data-action="brief-ticket-qr"][data-ticket-index="0"]'))));

  // The barcode payload is never in the HTML before the person asks for it.
  assert.equal(await page.run(() => document.body.innerHTML.includes('QR-CODE-123')), false);

  // The same card stands on a phone.
  await page.resize(390, 844);
  assert.ok(await page.run(() => Boolean(document.querySelector('.brief-ticket [data-action="brief-ticket-pass"]'))));

  // Nothing outside the loopback server is ever called, and the page policy allows only the local server.
  assert.ok(requests.length > 0, 'some requests were observed');
  const outside = requests.filter((url) => !url.startsWith(app.origin));
  assert.deepEqual(outside, [], `external requests: ${outside.join(', ')}`);
  assert.match(await page.run(() => document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content || ''), /connect-src 'self'/);
  assert.deepEqual(page.problems.filter((one) => !one.includes('favicon')), []);
});

test('the pass action downloads the sender-supplied bytes as a .pkpass Blob, and only on the click', browser, async (t) => {
  const { app, page, requests, bytes } = await openTicketPage(t, { width: 1440, height: 900 });

  // Nothing reads the attachment part in the background, and no wallet route is asked for yet.
  assert.equal(app.home.commands.filter((command) => /BODY\.PEEK\[2\]/.test(command)).length, 0);
  assert.equal(requests.some((url) => url.includes('/api/brief/ticket-wallet/')), false);

  // Catch the Blob the action hands to the browser, without touching the download itself.
  await page.run((type) => {
    window.__ticketPassBlobs = [];
    const original = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob) => {
      if (blob && blob.type === type) window.__ticketPassBlobs.push(blob);
      return original(blob);
    };
  }, APPLE_PASS_CONTENT_TYPE);

  await page.click('.brief-ticket [data-action="brief-ticket-pass"]');
  await page.until(() => Array.isArray(window.__ticketPassBlobs) && window.__ticketPassBlobs.length > 0);

  const saved = await page.run(async () => {
    const blob = window.__ticketPassBlobs[0];
    const view = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let i = 0; i < view.length; i += 1) binary += String.fromCharCode(view[i]);
    return { type: blob.type, base64: btoa(binary) };
  });
  assert.equal(saved.type, APPLE_PASS_CONTENT_TYPE, 'the Blob carries the Apple Wallet MIME type');
  assert.equal(saved.base64, bytes.toString('base64'), 'the Blob keeps the exact sender bytes');

  // The click is the first person-only read of the pass, from the mailbox now, not before.
  assert.ok(requests.some((url) => url.includes('/api/brief/ticket-wallet/pkpass')), 'the click fetches the person-only pass route');
  assert.ok(app.home.commands.some((command) => /BODY\.PEEK\[2\]/.test(command)), 'the pass bytes are read from the mailbox on demand');
});

test('the QR action fetches the barcode on demand and draws it as a real canvas or SVG', browser, async (t) => {
  const { app, page, requests } = await openTicketPage(t, { width: 1440, height: 900 });
  assert.equal(app.home.commands.filter((command) => /BODY\.PEEK\[2\]/.test(command)).length, 0);

  await page.click('.brief-ticket [data-action="brief-ticket-qr"]');
  await page.until(() => document.querySelector('.brief-ticket .brief-ticket-qr'));

  // The barcode is read from the mailbox only now, and only through the person-only route.
  assert.ok(requests.some((url) => url.includes('/api/brief/ticket-wallet/qr')), 'the click fetches the person-only QR route');
  assert.ok(app.home.commands.some((command) => /BODY\.PEEK\[2\]/.test(command)), 'the barcode is read from the mailbox on demand');

  // The scannable code must be a real drawing, not a text dump of the payload.
  const hasDrawing = await page.run(() => Boolean(document.querySelector('.brief-ticket-qr canvas, .brief-ticket-qr svg')));
  assert.ok(hasDrawing, 'the QR action renders a real canvas or SVG');
});
