/**
 * Report a problem (`GET /api/diagnostics`, person-only, Settings › About UI):
 * - Proves person-only access guard (403 for agents, 200 for person).
 * - Proves a profile seeded with marker strings in mail, feeds, notes, account names,
 *   and home/custom paths produces a plain-text report containing NONE of them.
 * - Verifies home paths shorten to `~`, error log caps at 50 entries with codes+times only,
 *   and Settings › About shows exact plain text with Copy and Save as file and destination constant.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { buildDiagnostics, createErrorLog, MAX_RECENT_ERRORS, shortenHomePath } from '../server/diagnostics.mjs';
import { itemIdOf } from '../server/item-id.mjs';
import { createMailModule } from '../server/modules/mail/index.mjs';
import { createUpdatesModule } from '../server/modules/updates/index.mjs';
import keep from '../server/modules/keep/index.mjs';
import { CUSTOM_CONTROLS } from '../src/places/settings/customControls.js';
import { REPORT_DESTINATION } from '../src/shared/updates.js';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const MARKERS = {
  mailSubject: 'QUARTZ_MARKER_SUBJECT_9182',
  senderName: 'ZEPPELIN_SENDER_NAME_4410',
  emailAddr: 'secret-inbox-7721@private-marker.example',
  mailBody: 'CONFIDENTIAL_BODY_PAYLOAD_3301',
  feedTitle: 'VELVET_FEED_TITLE_6612',
  feedUrl: 'https://cobalt-feed-5519.example/rss.xml',
  articleTitle: 'AMBER_STORY_HEADLINE_8820',
  accountLabel: 'OBSIDIAN_ACCOUNT_LABEL_2044',
  noteTitle: 'TOPAZ_PRIVATE_NOTE_7190',
  noteBody: 'EMERALD_NOTE_CONTENT_6109',
  homeUser: 'MARIGOLD_HOME_USER_5521',
  outsideDir: 'CRIMSON_CUSTOM_VOLUME_8192',
};

test('shortenHomePath shortens home paths to ~ and redacts paths outside home', () => {
  const fakeHome = `/Users/${MARKERS.homeUser}`;
  const inside = `${fakeHome}/Library/Application Support/Counterphase`;
  const outside = `/Volumes/${MARKERS.outsideDir}/data`;

  const shortInside = shortenHomePath(inside, fakeHome);
  assert.equal(shortInside, '~/Library/Application Support/Counterphase');
  assert.ok(!shortInside.includes(MARKERS.homeUser));

  assert.equal(shortenHomePath(fakeHome, fakeHome), '~');
  const shortOutside = shortenHomePath(outside, fakeHome);
  assert.equal(shortOutside, '(outside home folder)');
  assert.ok(!shortOutside.includes(MARKERS.outsideDir));
});

test('error log ring buffer caps at 50 entries and records only safe codes and HTTP statuses', () => {
  let clock = 1_765_800_000_000;
  const log = createErrorLog(() => (clock += 1000));
  for (let i = 0; i < 65; i += 1) {
    log.record(`err_code_${i}`, 400 + (i % 5));
  }
  const entries = log.list();
  assert.equal(entries.length, MAX_RECENT_ERRORS);
  assert.equal(entries[0].code, 'err_code_15');
  assert.equal(entries.at(-1).code, 'err_code_64');

  // Arbitrary free-form text containing private strings is replaced with 'unexpected'.
  log.record(`Failed reading ${MARKERS.emailAddr}`, 500);
  assert.equal(log.list().at(-1).code, 'unexpected');
});

test('GET /api/diagnostics is person-only and leaks zero seeded markers from mail, feeds, notes, accounts, or paths', async (t) => {
  const dir = await tempDir(t);
  const fakeHome = path.join(dir, MARKERS.homeUser);
  const dataDir = path.join(fakeHome, 'Library', 'Application Support', 'Counterphase');
  const logFile = path.join(fakeHome, 'Library', 'Application Support', 'Counterphase Program', 'logs', 'server.log');
  await fs.mkdir(path.join(dataDir, 'modules'), { recursive: true });
  await fs.mkdir(path.dirname(logFile), { recursive: true });
  await fs.writeFile(logFile, 'sample log bytes\n');

  // Seed a mail account with a marker label.
  const accId = 'aaaa11110001';
  const mailSource = `mail:${accId}`;
  await fs.writeFile(
    path.join(dataDir, 'modules', 'mail.json'),
    JSON.stringify({ format: 'counterphase-mail-1', accounts: [{ id: accId, type: 'mail', label: MARKERS.accountLabel }] }),
  );

  const credentials = fakeCredentials();
  const app = await openReaders(t, {
    dataDir,
    feeds: [{ url: MARKERS.feedUrl, title: MARKERS.feedTitle }],
    modules: [
      createMailModule({ credentials, tickMs: 600_000, sorting: { tickMs: 600_000, settleMs: 600_000 } }),
      createUpdatesModule({ currentVersion: '0.1.0', autoStart: false }),
      keep,
    ],
    seed: async (store) => {
      // Seed feed item with markers.
      await store.recordFetch(MARKERS.feedUrl, [{
        guid: 'marker-story-1',
        url: 'https://cobalt-feed-5519.example/story-1',
        title: MARKERS.articleTitle,
        author: MARKERS.senderName,
        publishedAt: Date.now() - 3600_000,
        excerpt: MARKERS.mailBody,
        body: MARKERS.mailBody,
      }], { lastSuccessAt: Date.now() });

      // Seed mail row + mail item with markers.
      store.mail.saveFolders(mailSource, [{ path: 'INBOX', name: 'Inbox', role: 'inbox' }]);
      const extId = 'm-marker-1';
      store.mail.add(mailSource, 'INBOX', [{
        uid: 1,
        id: itemIdOf(mailSource, extId),
        at: Date.now() - 1800_000,
        isSeen: false,
        isAnswered: false,
        thread: ['t-marker'],
        data: {
          externalId: extId,
          title: MARKERS.mailSubject,
          author: `${MARKERS.senderName} <${MARKERS.emailAddr}>`,
          from: { name: MARKERS.senderName, address: MARKERS.emailAddr },
          to: [{ name: 'Owner', address: MARKERS.emailAddr }],
          cc: [],
          excerpt: MARKERS.mailBody,
          text: MARKERS.mailBody,
          files: [],
        },
      }]);

      // Seed user note with markers.
      await store.applyChanges({
        notes: [{ id: 'note-local-marker1', title: MARKERS.noteTitle, body: MARKERS.noteBody }],
      });
    },
  });

  // Agent must be denied (403 person-only).
  const agentRes = await app.agent('/api/diagnostics');
  assert.equal(agentRes.status, 403, `Expected 403 for agent on /api/diagnostics, got ${agentRes.status}`);

  // Trigger a known CounterphaseError so at least one error code is recorded in the ring buffer.
  const badRes = await app.person('/api/keep/caches/clear', { id: 'nonexistent-cache' });
  assert.equal(badRes.status, 400);

  // Person receives the plain-text diagnostic report.
  const res = await app.person('/api/diagnostics');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.destination, REPORT_DESTINATION);
  assert.equal(REPORT_DESTINATION, 'Send it to: hello@counterphase.app, or open a report at https://github.com/counterphase-app/counterphase/issues');
  assert.match(res.body.filename, /^counterphase-report-\d{4}-\d{2}-\d{2}\.txt$/);

  const reportText = res.body.text;
  assert.ok(reportText.includes(REPORT_DESTINATION));
  assert.match(reportText, /== System ==/);
  assert.match(reportText, /== Modules & State ==/);
  assert.match(reportText, /== Store Counts & Sizes ==/);
  assert.match(reportText, /== Recent Errors \(last 50\) ==/);
  assert.match(reportText, /invalid_request \(HTTP 400\)/);

  // Also test buildDiagnostics directly with fakeHome to verify ~/ path shortening on the same seeded store.
  const homeReport = await buildDiagnostics({
    version: '0.1.0',
    dataDir,
    logFile,
    home: fakeHome,
  });
  assert.match(homeReport.text, /Data folder: ~\/Library\/Application Support\/Counterphase/);
  assert.match(homeReport.text, /Log file: ~\/Library\/Application Support\/Counterphase Program\/logs\/server\.log/);

  // Every single private marker must be completely absent from BOTH reports.
  for (const [label, marker] of Object.entries(MARKERS)) {
    assert.ok(!reportText.includes(marker), `Live /api/diagnostics leaked marker ${label}: ${marker}`);
    assert.ok(!homeReport.text.includes(marker), `Home-shortened report leaked marker ${label}: ${marker}`);
  }
});

test('Settings About renders Report a problem with exact plain text, destination line, Copy and Save as file', () => {
  const closedHtml = CUSTOM_CONTROLS.about({ server: { updates: { applicable: false } }, updates: { reportOpen: false } });
  assert.match(closedHtml, /data-action="report-problem-open"/);
  assert.ok(!closedHtml.includes('template=bug_report'), 'Report a problem should open the in-app report view, not link externally');
  assert.ok(closedHtml.includes('href="https://github.com/counterphase-app/counterphase/issues/new?template=feature_idea.yml" target="_blank"'));
  assert.ok(closedHtml.includes('href="mailto:hello@counterphase.app?subject=Feature%20request"'));

  const sampleReport = `Counterphase diagnostic report\n${REPORT_DESTINATION}\nVersion: 0.1.0\n`;
  const openHtml = CUSTOM_CONTROLS.about({
    server: { updates: { applicable: false } },
    updates: { reportOpen: true, reportLoading: false, reportText: sampleReport, reportCopied: false },
  });
  assert.ok(openHtml.includes(REPORT_DESTINATION));
  assert.match(openHtml, /Nothing is sent automatically/);
  assert.match(openHtml, /Counterphase diagnostic report/);
  assert.match(openHtml, /data-action="report-problem-copy"/);
  assert.match(openHtml, /data-action="report-problem-save"/);
  assert.match(openHtml, /data-action="report-problem-close"/);
  assert.ok(openHtml.includes('href="https://github.com/counterphase-app/counterphase/issues/new?template=bug_report.yml" target="_blank"'));
  assert.ok(openHtml.includes('href="mailto:hello@counterphase.app?subject=Problem%20report"'));
});
