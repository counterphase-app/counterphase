/**
 * Run 4 — canonical field projection and private-marker non-leakage.
 * Synthetic data only. No real keychain, no network, no UI.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ALLOWED_EXTRA_KEYS,
  ALLOWED_MEDIA_KEYS,
  DEFAULT_FIELD_POLICY,
  isPermittedForProjection,
  normalizeFieldPolicy,
  previewFieldProjection,
  projectExtra,
  projectItemForAgent,
  projectMailForSorting,
  projectMedia,
  projectPlainExcerpt,
  stripQuotedAndSignatures,
} from '../server/modules/ai/field-projection.mjs';
import { buildMailPrompt } from '../server/modules/mail/sort-prompt.mjs';
import { createSorting } from '../server/modules/mail/sorting.mjs';
import { imapTime } from './mail-server.mjs';
import { message, PASSWORD, startImap, startModule, T0, tempDir, until, USER } from './server-mail-helpers.mjs';

const MINUTE = 60_000;

// ---- Marker set: each marker lives in exactly one disallowed field / record ----------------------
const PRIV = {
  SENDER: 'PRIV_MARKER_SENDER_7f3a',
  SUBJECT: 'PRIV_MARKER_SUBJECT_9c41',
  LINE3: 'PRIV_MARKER_LINE3_51bd',
  QUOTED: 'PRIV_MARKER_QUOTED_2e88',
  SIG: 'PRIV_MARKER_SIG_d019',
  EARLIER: 'PRIV_MARKER_EARLIER_1a62',
  ATTACH: 'PRIV_MARKER_ATTACH_8841',
  FILELINK: 'PRIV_MARKER_FILELINK_66c2',
  HEADER: 'PRIV_MARKER_HEADER_90f1',
  EXTRA: 'PRIV_MARKER_EXTRA_4d77',
  MEDIA: 'PRIV_MARKER_MEDIA_a3c8',
  LOCALLABEL: 'PRIV_MARKER_LOCALLABEL_7d12',
  DERIVED: 'PRIV_MARKER_DERIVED_c2b9',
  PRIVATE_ITEM: 'PRIV_MARKER_PRIVATE_ITEM_11aa',
  NOAI_ITEM: 'PRIV_MARKER_NOAI_ITEM_22bb',
  UNKNOWN_PERM: 'PRIV_MARKER_UNKNOWN_PERM_33cc',
  MIXED_THREAD: 'PRIV_MARKER_MIXED_THREAD_44dd',
};
const ALL_MARKERS = Object.values(PRIV);

const assertZeroMarkers = (text, where) => {
  assert.equal(typeof text, 'string', where);
  for (const marker of ALL_MARKERS) assert.ok(!text.includes(marker), `${where} leaked ${marker}`);
};

const mail = (uid, subject, { at = T0 - uid * MINUTE, headers = {}, body = `Text of ${subject}.`, from = 'Bo <bo@example.org>' } = {}) => ({
  uid,
  at: imapTime(at),
  raw: message({ From: from, To: USER, Subject: subject, 'Message-ID': `<m-${uid}-${subject.replace(/\W/g, '')}@example.org>`, ...headers }, body),
});

// ---- 1. Default mail sorting projection ---------------------------------------------------------

test('default mail sorting allows only sender, subject, and two clean plain-text lines', () => {
  const projected = projectMailForSorting({
    from: `Open Sender <sender@example.test>\u{E0041}`,
    title: `Open subject⁠`,
    at: T0,
    body: `First line file:///Users/example/${PRIV.FILELINK}\nSecond line\n${PRIV.LINE3}\n> ${PRIV.QUOTED}\nOn Mon, Alice wrote:\n-- \n${PRIV.SIG}\nhttps://example.test/${PRIV.EARLIER}`,
    isBulk: false,
  });
  assert.deepEqual(Object.keys(projected), ['from', 'title', 'at', 'text']);
  assert.equal(projected.from, 'Open Sender <sender@example.test>');
  assert.equal(projected.title, 'Open subject');
  assert.equal(projected.at, T0);
  assert.equal(projected.text, 'First line\nSecond line');
  assert.ok(projected.text.length <= 400);
  assertZeroMarkers(JSON.stringify(projected), 'projectMailForSorting');

  const prompt = JSON.parse(buildMailPrompt([projected], T0));
  assert.deepEqual(Object.keys(prompt), ['now', 'mails']);
  assert.deepEqual(Object.keys(prompt.mails[0]).sort(), ['from', 'n', 'received', 'subject', 'text']);
  assert.equal(prompt.mails[0].n, 1, 'opaque batch number, never an item id');
  assertZeroMarkers(JSON.stringify(prompt), 'buildMailPrompt');
});

test('projectPlainExcerpt strips quoted history, signatures, links, and invisible characters', () => {
  const raw = `Hello­ world​.\nOn Tue, 15 Dec 2026, Alice wrote:\nFrom: Alice <alice@example.test>\nSent: Tuesday\n> ${PRIV.QUOTED}\n-- \nBob ${PRIV.SIG}\nSent from my iPhone\nfile:///etc/passwd\nhttps://example.test/x\n/Users/alice/secret\nC:\\Users\\alice\\secret`;
  assert.equal(projectPlainExcerpt(raw, { maxLines: 10, maxChars: 400 }), 'Hello world.');
  assertZeroMarkers(stripQuotedAndSignatures(raw), 'stripQuotedAndSignatures');
});

test('projectPlainExcerpt honours maxLines and maxChars', () => {
  const raw = 'One\nTwo\nThree';
  assert.equal(projectPlainExcerpt(raw, { maxLines: 2, maxChars: 400 }), 'One\nTwo');
  assert.equal(projectPlainExcerpt(raw, { maxLines: 1, maxChars: 3 }), 'One');
  assert.equal(projectPlainExcerpt(raw, { maxLines: 0, maxChars: 400 }), '');
  assert.equal(projectPlainExcerpt(raw, { maxLines: 2, maxChars: 0 }), '');
});

// ---- 2. Custom policy & synthetic preview -------------------------------------------------------

test('normalizeFieldPolicy validates, clamps, and never widens the default', () => {
  assert.deepEqual(normalizeFieldPolicy(), { ...DEFAULT_FIELD_POLICY });
  assert.deepEqual(normalizeFieldPolicy({ sender: false, subject: false, excerptLines: 1, excerptChars: 50 }), {
    sender: false, subject: false, excerptLines: 1, excerptChars: 50, includeEarlier: false, includeAttachments: false, includeFileLinks: false, includeHiddenMetadata: false,
  });
  assert.deepEqual(normalizeFieldPolicy({ excerptLines: 99, excerptChars: 99_999 }), {
    sender: true, subject: true, excerptLines: 20, excerptChars: 1800, includeEarlier: false, includeAttachments: false, includeFileLinks: false, includeHiddenMetadata: false,
  });
  const forced = normalizeFieldPolicy({ includeEarlier: true, includeAttachments: true, includeFileLinks: true, includeHiddenMetadata: true });
  assert.equal(forced.includeEarlier, true, 'includeEarlier can be explicitly enabled');
  assert.equal(forced.includeAttachments, false, 'attachments can never be enabled');
  assert.equal(forced.includeFileLinks, false, 'file links can never be enabled');
  assert.equal(forced.includeHiddenMetadata, false, 'hidden metadata can never be enabled');
});

test('custom policy removes or shortens fields, and previewFieldProjection is synthetic and deterministic', () => {
  const source = { from: 'A', title: 'B', at: T0, body: 'First\nSecond\nThird' };
  const short = projectMailForSorting(source, { sender: false, subject: false, excerptLines: 1, excerptChars: 50 });
  assert.deepEqual(Object.keys(short).sort(), ['at', 'text']);
  assert.equal(short.text, 'First');
  assert.ok(short.text.length <= 50);

  const earlier = projectMailForSorting({ ...source, earlier: ['Earlier one.', 'Earlier two.'] }, { excerptLines: 20 });
  assert.equal('earlier' in earlier, false, 'earlier is off by default');
  const withEarlier = projectMailForSorting({ ...source, earlier: ['Earlier one.', 'Earlier two.'] }, { includeEarlier: true });
  assert.deepEqual(withEarlier.earlier, ['Earlier one.', 'Earlier two.']);

  const preview = previewFieldProjection();
  assert.deepEqual(preview, previewFieldProjection(), 'deterministic preview');
  assert.ok(Array.isArray(preview.sorting.fields) && Array.isArray(preview.intelligence.fields));
  assert.ok(preview.sorting.fields.includes('n') && preview.sorting.fields.includes('received') && preview.sorting.fields.includes('text'));
  assert.equal('earlier' in preview.sorting.example, false);
  assertZeroMarkers(JSON.stringify(preview), 'previewFieldProjection');
  assert.equal(preview.intelligence.example.extra.location, 'Synthetic location');
  assert.ok(!('secretToken' in preview.intelligence.example.extra));
  assert.ok(!('localPath' in preview.intelligence.example.media));

  const hidden = previewFieldProjection({ sender: false, subject: false });
  assert.ok(!hidden.sorting.fields.includes('from') && !hidden.sorting.fields.includes('subject'));
  assert.ok(!('from' in hidden.sorting.example) && !('title' in hidden.sorting.example));
});

// ---- 3. Private marker plantation in every field and derived record ------------------------------

test('private markers planted in every field never survive projection or prompt serialisation', () => {
  const markerMail = {
    from: 'Open Sender <sender@example.test>',
    title: 'Open subject',
    sender: PRIV.SENDER,
    subject: PRIV.SUBJECT,
    at: T0,
    body: `First line file:///Users/example/${PRIV.FILELINK}\nSecond line\n${PRIV.LINE3}\n> ${PRIV.QUOTED}\n-- \n${PRIV.SIG}`,
    isBulk: true,
    readRatio: { read: 2, finished: 3, avgRatio: 0.6, level: 'high', secret: PRIV.DERIVED },
    relationship: { important: true, family: false, notImportant: false, replyFrequency: 'often', secret: PRIV.DERIVED },
    earlier: [PRIV.EARLIER],
    id: 'mail-id-secret',
    sourceId: 'source-id-secret',
    attachments: [PRIV.ATTACH],
    attachmentNames: [PRIV.ATTACH],
    headers: { 'X-Secret': PRIV.HEADER },
    rawHeaders: PRIV.HEADER,
    fileLinks: [PRIV.FILELINK],
    extra: { secretToken: PRIV.EXTRA },
    media: { localPath: PRIV.MEDIA, url: 'file:///etc/passwd' },
    localLabels: { label: PRIV.LOCALLABEL },
    derivedSummary: PRIV.DERIVED,
    userNote: PRIV.DERIVED,
    private: false,
  };
  const projectedMail = projectMailForSorting(markerMail);
  assertZeroMarkers(JSON.stringify(projectedMail), 'projectMailForSorting marker sweep');
  assert.deepEqual(Object.keys(projectedMail).sort(), ['at', 'from', 'isBulk', 'readRatio', 'relationship', 'text', 'title'].sort());
  assert.equal(projectedMail.text, 'First line\nSecond line');
  assert.deepEqual(projectedMail.readRatio, { read: 2, finished: 3, avgRatio: 0.6, level: 'high' });
  assert.deepEqual(projectedMail.relationship, { important: true, family: false, notImportant: false, replyFrequency: 'often' });
  assertZeroMarkers(buildMailPrompt([projectedMail], T0), 'buildMailPrompt marker sweep');

  const markerItem = {
    id: 'item-open',
    kind: 'mail',
    title: 'Open item',
    author: 'Open Author',
    sourceLabel: 'Open Source',
    sourceUrl: 'https://example.test/open',
    publishedAt: T0,
    timestampLabel: 'Open when',
    status: 'active',
    read: false,
    saved: false,
    pinned: false,
    body: `Safe body file:///Users/example/${PRIV.FILELINK}`,
    excerpt: 'Safe excerpt',
    userNote: 'Safe note',
    sender: PRIV.SENDER,
    subject: PRIV.SUBJECT,
    attachments: [PRIV.ATTACH],
    attachmentNames: [PRIV.ATTACH],
    headers: { 'X-Secret': PRIV.HEADER },
    rawHeaders: PRIV.HEADER,
    fileLinks: [PRIV.FILELINK],
    localPath: PRIV.FILELINK,
    derivedSummary: PRIV.DERIVED,
    localLabels: { label: PRIV.LOCALLABEL },
    secret: PRIV.DERIVED,
    extra: { startsAt: '2026-12-16T10:00:00Z', location: 'Open location', secretToken: PRIV.EXTRA, rawHeaders: PRIV.HEADER },
    media: { thumbnail: 'https://img.example.test/thumb.jpg', localPath: PRIV.MEDIA, url: 'file:///etc/passwd' },
  };
  const projectedItem = projectItemForAgent(markerItem);
  const projectedItemWithBody = projectItemForAgent(markerItem, { includeBody: true });
  assert.ok(projectedItem && projectedItemWithBody);
  assertZeroMarkers(JSON.stringify(projectedItem), 'projectItemForAgent (cloud)');
  assertZeroMarkers(JSON.stringify(projectedItemWithBody), 'projectItemForAgent (local, with body)');
  assert.deepEqual(projectedItem.extra, { startsAt: '2026-12-16T10:00:00Z', location: 'Open location' });
  assert.deepEqual(projectedItem.media, { thumbnail: 'https://img.example.test/thumb.jpg' });
  assert.ok(!projectedItemWithBody.body.includes('file://'));
  assert.ok(!projectedItemWithBody.body.includes(PRIV.FILELINK));
  assert.ok(!('localLabels' in projectedItem) && !('attachments' in projectedItem) && !('headers' in projectedItem));

  // Private / No-AI / unknown-permission items fail closed.
  assert.equal(isPermittedForProjection(null), false);
  assert.equal(isPermittedForProjection('x'), false);
  assert.equal(isPermittedForProjection({ id: 'p', private: true }), false);
  assert.equal(isPermittedForProjection({ id: 'p', isPrivate: true }), false);
  assert.equal(isPermittedForProjection({ id: 'p', noAi: true }), false);
  assert.equal(isPermittedForProjection({ id: 'p', ai: 'none' }), false);
  assert.equal(isPermittedForProjection({ id: 'p', permission: 'private' }), false);
  assert.equal(isPermittedForProjection({ id: 'p', permission: 'agent' }), true);
  assert.equal(projectItemForAgent({ id: 'p', private: true, body: PRIV.PRIVATE_ITEM }), null);
  assert.equal(projectItemForAgent({ id: 'p', noAi: true, body: PRIV.NOAI_ITEM }), null);
  assert.equal(projectItemForAgent({ id: 'p', permission: 'unknown', body: PRIV.UNKNOWN_PERM }), null);

  // Doors and store privacy are re-checked.
  const door = { getItem: (id) => (id === 'ok' ? { id: 'ok' } : null) };
  assert.equal(isPermittedForProjection({ id: 'ok' }, { door }), true);
  assert.equal(isPermittedForProjection({ id: 'missing' }, { door }), false);
  const privacy = {
    isPrivate: (id) => id === 'private-id',
    isSourceOpen: (sourceId) => sourceId !== 'closed-source',
  };
  assert.equal(isPermittedForProjection({ id: 'private-id' }, { store: { privacy } }), false);
  assert.equal(isPermittedForProjection({ sourceId: 'closed-source' }, { store: { privacy } }), false);
  assert.equal(isPermittedForProjection({ sourceId: 'open-source' }, { store: { privacy } }), true);
});

// ---- 4. Nested allowlists for extra and media ----------------------------------------------------

test('projectExtra and projectMedia keep known public keys and drop secret/file-path keys', () => {
  assert.deepEqual(projectExtra({
    startsAt: '2026-12-16T10:00:00Z',
    endsAt: '2026-12-16T11:00:00Z',
    allDay: false,
    location: 'Room 1',
    calendar: 'Home',
    duration: 30,
    durationSeconds: 1800,
    wordCount: 120,
    readingMinutes: 4,
    language: 'en',
    status: 'active',
    kind: 'event',
    lane: 'recent',
    group: 'good',
    category: 'meeting',
    secretToken: PRIV.EXTRA,
    rawHeaders: PRIV.HEADER,
    unknown: 'drop',
    nested: { secret: true },
  }), {
    startsAt: '2026-12-16T10:00:00Z',
    endsAt: '2026-12-16T11:00:00Z',
    allDay: false,
    location: 'Room 1',
    calendar: 'Home',
    duration: 30,
    durationSeconds: 1800,
    wordCount: 120,
    readingMinutes: 4,
    language: 'en',
    status: 'active',
    kind: 'event',
    lane: 'recent',
    group: 'good',
    category: 'meeting',
  });
  assert.ok(ALLOWED_EXTRA_KEYS.includes('startsAt') && ALLOWED_EXTRA_KEYS.includes('location'));
  assert.ok(!ALLOWED_EXTRA_KEYS.includes('secretToken') && !ALLOWED_EXTRA_KEYS.includes('rawHeaders'));

  assert.deepEqual(projectMedia({
    type: 'image',
    kind: 'thumbnail',
    url: 'https://media.example.test/1.jpg',
    audioUrl: 'https://media.example.test/1.mp3',
    videoUrl: 'https://media.example.test/1.mp4',
    imageUrl: 'https://media.example.test/1.png',
    thumbnail: 'https://img.example.test/thumb.jpg',
    poster: 'https://img.example.test/poster.jpg',
    duration: 90,
    width: 640,
    height: 360,
    alt: 'Open picture',
    mimeType: 'image/jpeg',
    localPath: PRIV.MEDIA,
    secret: PRIV.MEDIA,
  }), {
    type: 'image',
    kind: 'thumbnail',
    url: 'https://media.example.test/1.jpg',
    audioUrl: 'https://media.example.test/1.mp3',
    videoUrl: 'https://media.example.test/1.mp4',
    imageUrl: 'https://media.example.test/1.png',
    thumbnail: 'https://img.example.test/thumb.jpg',
    poster: 'https://img.example.test/poster.jpg',
    duration: 90,
    width: 640,
    height: 360,
    alt: 'Open picture',
    mimeType: 'image/jpeg',
  });
  assert.deepEqual(projectMedia({ url: 'file:///etc/passwd', thumbnail: 'data:image/png;base64,AAAA' }), {});
  assert.ok(ALLOWED_MEDIA_KEYS.includes('thumbnail') && ALLOWED_MEDIA_KEYS.includes('url'));
  assert.ok(!ALLOWED_MEDIA_KEYS.includes('localPath') && !ALLOWED_MEDIA_KEYS.includes('secret'));
});

// ---- 5. Real mail/sorting integration captures every prompt --------------------------------------

test('real sorting and summary prompts never contain private, No-AI, or mixed-thread markers', async (t) => {
  const asked = [];
  const ai = {
    module: {
      id: 'ai',
      start: async () => ({
        askAs: async (job, request, options) => {
          asked.push({ job, ...request, options });
          const { mails } = JSON.parse(request.prompt);
          if (job === 'mailSummary') return { by: 'Stand-in', text: JSON.stringify({ summary: 'Synthetic summary.' }) };
          return { by: 'Stand-in', text: JSON.stringify({ items: mails.map((one) => ({ n: one.n, lane: 'recent', line: `About ${one.subject}` })) }) };
        },
      }),
    },
  };

  const openBody = `First line file:///Users/example/${PRIV.FILELINK}\nSecond line\n${PRIV.LINE3}\n> ${PRIV.QUOTED}\n-- \n${PRIV.SIG}`;
  const imap = await startImap(t, {
    messages: [
      mail(1, 'Open', { body: openBody }),
      mail(2, 'Keys', { headers: { 'Message-ID': '<a@example.org>' }, body: `Text of Keys. ${PRIV.MIXED_THREAD}` }),
      mail(3, 'Re: Keys', { headers: { 'Message-ID': '<b@example.org>', References: '<a@example.org>' }, body: 'Answer b.' }),
      mail(4, 'Clinic', { body: PRIV.PRIVATE_ITEM }),
      mail(5, 'Summary', { body: 'Summary body one.' }),
    ],
  });
  const noAiImap = await startImap(t, {
    messages: [mail(1, 'NoAI Mail', { body: PRIV.NOAI_ITEM })],
  });
  const app = await startModule(t, { dataDir: await tempDir(t), modules: [ai.module], sorting: { tickMs: 20, settleMs: 5 } });
  const { accounts: [openAccount] } = await app.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD, label: 'Open' });
  const afterNoAi = await app.call('accounts', { type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: noAiImap.port, password: PASSWORD, label: 'No AI' });
  const noAiAccount = afterNoAi.accounts.find((account) => account.id !== openAccount.id);
  assert.ok(noAiAccount, 'the No-AI account is connected separately');
  await until(() => app.items().length === 6, 'the mail');

  const of = (title) => app.items().find((item) => item.title === title);
  assert.ok(of('Open') && of('Keys') && of('Re: Keys') && of('Clinic') && of('Summary') && of('NoAI Mail'));

  // Mark the earlier thread message and the clinic message private before the account is open to AI.
  await app.choose('private', { id: of('Keys').id, private: true });
  await app.choose('private', { id: of('Clinic').id, private: true });
  await app.choose('account', { account: openAccount.id, ai: 'agent' });
  // The No-AI account is never opened.
  assert.equal(noAiAccount.id !== openAccount.id, true);

  await until(() => asked.length >= 1 && of('Open')?.mail.group && of('Re: Keys')?.mail.group && of('Summary')?.mail.group, 'sorting');
  assertZeroMarkers(JSON.stringify(asked), 'sorting prompts');

  // The open mail prompt is projected: no file link, quoted history, or signature markers.
  const sortPayload = asked.filter(({ job }) => job === 'mail').map(({ prompt }) => JSON.parse(prompt));
  assert.ok(sortPayload.length >= 1);
  assert.ok(sortPayload.every(({ mails }) => mails.every((one) => Number.isInteger(one.n) && !('id' in one) && !('attachments' in one) && !('earlier' in one))));

  // A summary of an open single message also captures the prompt and contains no private/No-AI markers.
  await app.call('summary', { id: of('Summary').id });
  assertZeroMarkers(JSON.stringify(asked), 'sorting + summary prompts');
  const summaryPayload = asked.find(({ job }) => job === 'mailSummary');
  assert.ok(summaryPayload);
  const summaryMails = JSON.parse(summaryPayload.prompt).mails;
  assert.deepEqual(summaryMails.map((one) => one.text), ['Summary body one.'], 'summary projects the permitted message text');
});

test('summarise filters a mixed thread so private and No-AI messages never reach the summary prompt', async () => {
  const asked = [];
  const openItem = { id: 'open-head', kind: 'mail', author: 'Open <open@example.test>', title: 'Open head', publishedAt: T0, body: 'Open text.' };
  const privateItem = { id: 'private-earlier', kind: 'mail', author: 'Private <private@example.test>', title: 'Private earlier', publishedAt: T0 - MINUTE, body: `Private text. ${PRIV.MIXED_THREAD}`, private: true };
  const noAiItem = { id: 'noai-earlier', kind: 'mail', author: 'NoAI <noai@example.test>', title: 'NoAI earlier', publishedAt: T0 - 2 * MINUTE, body: `NoAI text. ${PRIV.NOAI_ITEM}`, noAi: true };
  const itemsById = new Map([
    [openItem.id, openItem],
    [privateItem.id, privateItem],
    [noAiItem.id, noAiItem],
  ]);
  const rows = [
    { id: openItem.id, conversation: 'c1', role: 'inbox', at: T0, n: 1 },
    { id: privateItem.id, conversation: 'c1', role: 'inbox', at: T0 - MINUTE, n: 2 },
    { id: noAiItem.id, conversation: 'c1', role: 'inbox', at: T0 - 2 * MINUTE, n: 3 },
  ];
  const table = {
    byId: () => new Map(rows.map((row) => [row.id, [row]])),
    lightById: (id) => rows.filter((row) => row.id === id),
    conversationOf: () => rows,
    conversations: () => new Map([['c1', rows]]),
    read: () => ({ data: {} }),
    madeOf: () => ({}),
    keepMade: () => {},
    tidyMade: () => {},
    forgetMade: () => {},
  };
  const door = { getItem: (id) => itemsById.get(id) || null };
  // No id is listed as private here, so what keeps the two messages out is what they themselves say.
  const store = { touch: () => {}, events: { on: () => {}, off: () => {} }, privacy: { ids: () => new Set() } };
  const sorting = createSorting({
    table,
    store,
    door,
    now: () => T0,
    askAi: async (job, request, options) => {
      asked.push({ job, ...request, options });
      return { by: 'Stand-in', text: JSON.stringify({ summary: 'Mixed summary.' }) };
    },
    hasAi: () => true,
    isLearningOff: () => true,
    tickMs: 60_000,
    settleMs: 60_000,
  });
  try {
    await sorting.summarise(openItem.id);
  } finally {
    await sorting.stop();
  }
  assertZeroMarkers(JSON.stringify(asked), 'mixed-thread summary prompt');
  const summary = asked.find(({ job }) => job === 'mailSummary');
  assert.ok(summary);
  const mails = JSON.parse(summary.prompt).mails;
  assert.deepEqual(mails.map((one) => one.text), ['Open text.'], 'private and No-AI messages are excluded from the summary');
});
