#!/usr/bin/env node
/**
 * Release-readiness long-term accumulation generator and benchmark (Part A).
 *
 * Generates realistic synthetic profiles through Counterphase's REAL stores (not raw SQL that skips rules):
 *   - 1 week (7 days)
 *   - 12 months (365 days)
 *   - 36 months (1,095 days)
 *
 * Heavy user profile per day:
 *   - 150 RSS/newsletter feeds (~2 items/feed/day = 300/day)
 *   - 3 mail accounts x 150 mails/day = 450 mails/day (15% INBOX, 80% Archive, 5% Sent)
 *   - 10 podcasts (~3 episodes/day)
 *   - X (~15 posts/day) + Bluesky (~25 posts/day)
 *   - Daily AI sorting/summary attempts, mail_made, itemSummaries, local_labels, history,
 *     changes, tracker_state, ask_conversations, reminders, work, messages, agent_events,
 *     article cache, picture cache, draft attachments, playback history.
 *
 * Uses ONLY scratch temp dirs under os.tmpdir() with a fake HOME. Never touches real profiles or records/.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { CONFIG_FORMAT, createConfigFile } from '../../server/config.mjs';
import { EVENTS } from '../../server/contract.mjs';
import { DATABASE_FILE, inTransaction, openDatabase } from '../../server/database.mjs';
import { openFeedStore } from '../../server/feed-store.mjs';
import { itemIdOf } from '../../server/item-id.mjs';
import { openAgentEventsBook } from '../../server/modules/agent-events/book.mjs';
import { openAttempts } from '../../server/modules/ai/attempts.mjs';
import { openConversations } from '../../server/modules/ask/book.mjs';
import { openBackups } from '../../server/modules/keep/backups.mjs';
import { folderSize } from '../../server/modules/keep/space.mjs';
import { openMailLearning } from '../../server/modules/mail/learning-state.mjs';
import { openOutgoingTable } from '../../server/modules/mail/outgoing-table.mjs';
import { itemsOf as mailItemsOf } from '../../server/modules/mail/sync.mjs';
import { openMessages } from '../../server/modules/messages/book.mjs';
import { openReminders } from '../../server/modules/reminders/book.mjs';
import { openTrackerStateStore } from '../../server/modules/tracking/store.mjs';
import { openWork } from '../../server/modules/work/book.mjs';
import { NO_BROWSER, openBrowser } from '../browser.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHILD_SCRIPT = path.join(HERE, 'measure-server-child.mjs');
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

const TOPICS = ['Energy', 'Shipping', 'Aviation', 'Climate', 'Computing', 'Railways', 'Architecture', 'Biotech', 'Policy', 'Economics'];
const SENDERS = [
  ['Clara Lind', 'clara@northbank.example'],
  ['Tomas Wren', 'tomas@wrenfield.example'],
  ['Nadia Corwell', 'nadia@corwell.example'],
  ['Henrik Maas', 'henrik@estuary.example'],
  ['Odile Farrow', 'odile@farrow.example'],
  ['Bram Novak', 'bram@harbour.example'],
  ['Soren Hald', 'soren@tidal.example'],
  ['Mira Kest', 'mira@granite.example'],
  ['Billing Desk', 'billing@utility-grid.example'],
  ['Dispatch Alerts', 'orders@parcel-line.example'],
  ['Weekly Digest', 'digest@maritime-letter.example'],
  ['Release Notes', 'news@open-tools.example'],
];
const WORDS_POOL = [
  'invoice', 'harbour', 'turbine', 'schedule', 'contract', 'shipment', 'battery', 'budget',
  'protocol', 'archive', 'maintenance', 'quarterly', 'inspection', 'corridor', 'freight', 'blueprint',
  'telemetry', 'renewable', 'substation', 'timetable', 'proposal', 'deliverable', 'milestone', 'inventory',
];

const hashHex = (text, len = 24) => crypto.createHash('sha256').update(text).digest('hex').slice(0, len);
const fmtMB = (b) => `${(b / (1024 * 1024)).toFixed(2)} MB`;

function buildFeedsConfig() {
  const feeds = [];
  for (let i = 0; i < 150; i += 1) {
    feeds.push({
      url: `https://feed-${String(i + 1).padStart(3, '0')}.example/rss.xml`,
      title: `Source ${i + 1} · ${TOPICS[i % TOPICS.length]}`,
    });
  }
  for (let i = 0; i < 10; i += 1) {
    feeds.push({
      url: `https://podcast-${String(i + 1).padStart(2, '0')}.example/feed.xml`,
      title: `Podcast ${i + 1} · ${TOPICS[i % TOPICS.length]}`,
      kind: 'podcast',
    });
  }
  return feeds;
}

const ACCOUNTS = [
  { id: 'aaaa11110001', type: 'mail', label: 'Home' },
  { id: 'aaaa11110002', type: 'mail', label: 'Work' },
  { id: 'aaaa11110003', type: 'mail', label: 'Projects' },
];

function makeMailBody(dayIndex, seq, topic, keyword) {
  return [
    `Hello,`,
    `Following up on the ${topic.toLowerCase()} ${keyword} review for day ${dayIndex}, batch item ${seq}.`,
    `The engineering summary notes three pending milestones across the north corridor, revised capacity estimates of ${120 + (seq % 80)} MW, and updated delivery timing for Thursday afternoon.`,
    `Please confirm whether the attached figures match your ledger before the weekly briefing closes.`,
    `Additional context: reference code CP-${dayIndex}-${seq}, station sector ${(seq % 14) + 1}, verification note ${WORDS_POOL[(dayIndex + seq) % WORDS_POOL.length]} ${WORDS_POOL[(dayIndex * 3 + seq) % WORDS_POOL.length]}.`,
    `Best regards,`,
    `Operations team`,
  ].join('\n\n');
}

function makeMailRow(source, accIdx, dayIndex, localIdx, ts, folderRole) {
  const uid = dayIndex * 200 + localIdx + 1;
  const sender = SENDERS[(dayIndex + localIdx + accIdx * 3) % SENDERS.length];
  const topic = TOPICS[(dayIndex + localIdx) % TOPICS.length];
  const keyword = WORDS_POOL[(dayIndex + localIdx * 5) % WORDS_POOL.length];
  const isSearchTarget = localIdx === 0 && (dayIndex % 30 === 0 || dayIndex < 3);
  const subject = isSearchTarget
    ? `Quarterly ${topic} invoice confirmation #${dayIndex}-${accIdx}`
    : `${topic} ${keyword} update #${dayIndex}-${localIdx}`;
  const text = makeMailBody(dayIndex, localIdx, topic, isSearchTarget ? 'invoice' : keyword);
  const excerpt = text.replace(/\s+/g, ' ').slice(0, 220);
  const externalId = `m-${hashHex(`${source}:${folderRole}:${uid}`, 32)}`;
  const id = itemIdOf(source, externalId);
  const threadRoot = hashHex(`thread:${accIdx}:${Math.floor(dayIndex / 2)}:${localIdx % 35}`, 24);
  const messageId = `<msg-${accIdx}-${uid}@mail.example>`;
  const isArchive = folderRole === 'archive';
  const isSent = folderRole === 'sent';
  const from = isSent ? { name: 'Alex Reader', address: `alex-${accIdx}@user.example` } : { name: sender[0], address: sender[1] };
  const to = isSent ? [{ name: sender[0], address: sender[1] }] : [{ name: 'Alex Reader', address: `alex-${accIdx}@user.example` }];
  const isNewsletter = localIdx % 7 === 0;
  return {
    uid,
    id,
    at: ts,
    isSeen: isArchive || isSent || dayIndex > 1 || localIdx >= 10,
    isAnswered: isSent || localIdx % 11 === 0,
    thread: [threadRoot],
    ...(isArchive ? { words: text } : {}),
    data: {
      externalId,
      title: subject,
      author: `${from.name} <${from.address}>`,
      from,
      to,
      cc: [],
      excerpt,
      messageId,
      replyTo: [],
      refs: [],
      files: localIdx % 15 === 0 ? [{ n: 1, name: `report-${dayIndex}-${localIdx}.pdf`, type: 'application/pdf', size: 184_320 }] : [],
      ...(isArchive
        ? {}
        : {
            text,
            html: `<p>${text.replace(/\n\n/g, '</p><p>')}</p>`,
          }),
      ...(isNewsletter ? { isBulk: true, isList: true } : {}),
    },
  };
}

async function populateProfile(dataDir, totalDays, nowMs) {
  const tStart = performance.now();
  await fs.mkdir(path.join(dataDir, 'modules'), { recursive: true, mode: 0o700 });
  const feeds = buildFeedsConfig();
  await createConfigFile(dataDir).write({
    format: CONFIG_FORMAT,
    ai: { provider: 'claude', model: 'sonnet' },
    interests: { status: 'chosen', topics: ['Energy', 'Aviation', 'Climate'] },
    accounts: 'connected',
    feeds,
  });

  // Account book (3 mail accounts)
  await fs.writeFile(
    path.join(dataDir, 'modules', 'mail.json'),
    JSON.stringify({ format: 'counterphase-mail-1', accounts: ACCOUNTS }),
    { mode: 0o600 },
  );

  // Use a controllable synthetic clock so keeping/history/changes rules run authentically as days pass.
  let simNow = nowMs - totalDays * DAY_MS;
  let totalMailsInserted = 0;
  const store = await openFeedStore({ dataDir, now: () => simNow });
  let lastAddedIds = [];
  store.events.on(EVENTS.itemsAdded, ({ ids }) => { lastAddedIds = ids; });
  const fetchAndGetIds = async (feedUrl, entries, status, opts) => {
    lastAddedIds = [];
    await store.recordFetch(feedUrl, entries, status, opts);
    return [...lastAddedIds];
  };

  try {
    // 1. Register mail folders for all 3 accounts via real store.mail.saveFolders
    for (const acc of ACCOUNTS) {
      const source = `mail:${acc.id}`;
      store.mail.saveFolders(source, [
        { path: 'INBOX', name: 'Inbox', role: 'inbox' },
        { path: 'Archive', name: 'Archive', role: 'archive' },
        { path: 'Sent', name: 'Sent', role: 'sent' },
        { path: 'Trash', name: 'Trash', role: 'bin' },
      ]);
    }

    // 2. Populate mail across all `totalDays` via real store.mail.add() + store.mail.keepMadeMany()
    // 3 accounts x 150 mails/day = 450 mails/day.
    // Realistic folder distribution:
    //   - Days 0..6 (newest week): 25% INBOX, 70% Archive, 5% Sent
    //   - Older days: 12% INBOX (kept in inbox), 83% Archive, 5% Sent
    const batchSizeDays = 10;
    const itemSummaries = {};
    const localLabels = {};
    const aiResults = {};
    const aiSignals = {};
    const trackerRecords = {};

    for (let dStart = totalDays - 1; dStart >= 0; dStart -= batchSizeDays) {
      const dEnd = Math.max(0, dStart - batchSizeDays + 1);
      const madeBatch = [];
      for (let accIdx = 0; accIdx < ACCOUNTS.length; accIdx += 1) {
        const source = `mail:${ACCOUNTS[accIdx].id}`;
        const inboxRows = [];
        const archiveRows = [];
        const sentRows = [];

        for (let dayAge = dStart; dayAge >= dEnd; dayAge -= 1) {
          const dayTsBase = nowMs - dayAge * DAY_MS;
          const inboxCount = dayAge < 7 ? 38 : 18;
          const sentCount = 8;
          const archiveCount = 150 - inboxCount - sentCount;

          for (let i = 0; i < inboxCount; i += 1) {
            const ts = dayTsBase - i * 180_000;
            const row = makeMailRow(source, accIdx, dayAge, i, ts, 'inbox');
            inboxRows.push(row);
            madeBatch.push({
              id: row.id,
              kind: 'sort',
              at: ts + 60_000,
              from: [],
              value: {
                group: i % 5 === 0 ? 'reply' : i % 3 === 0 ? 'good' : i % 7 === 0 ? 'news' : 'rest',
                line: `${row.data.title}: key points noted for follow-up.`,
              },
            });
            // Product bug check: itemSummaries & localLabels never prune old mail/feed entries!
            if (i < 6) {
              itemSummaries[row.id] = {
                key: hashHex(row.id, 16),
                base: hashHex(row.id, 16),
                full: false,
                overview: `${row.data.title} — ${row.data.excerpt.slice(0, 95)}`,
                at: ts + 90_000,
                by: 'Claude',
              };
            }
          }
          for (let i = 0; i < archiveCount; i += 1) {
            const localIdx = inboxCount + i;
            const ts = dayTsBase - localIdx * 180_000;
            const row = makeMailRow(source, accIdx, dayAge, localIdx, ts, 'archive');
            archiveRows.push(row);
            madeBatch.push({
              id: row.id,
              kind: 'sort',
              at: ts + 60_000,
              from: [],
              value: {
                group: localIdx % 7 === 0 ? 'news' : 'rest',
                line: `Archived summary for ${row.data.title}.`,
              },
            });
          }
          for (let i = 0; i < sentCount; i += 1) {
            const localIdx = inboxCount + archiveCount + i;
            const ts = dayTsBase - localIdx * 180_000;
            sentRows.push(makeMailRow(source, accIdx, dayAge, localIdx, ts, 'sent'));
          }
        }

        if (inboxRows.length) store.mail.add(source, 'INBOX', inboxRows);
        if (archiveRows.length) store.mail.add(source, 'Archive', archiveRows);
        if (sentRows.length) store.mail.add(source, 'Sent', sentRows);
        totalMailsInserted += inboxRows.length + archiveRows.length + sentRows.length;
      }
      store.mail.keepMadeMany(madeBatch);
      store.mail.flushMade();
      // Checkpoint periodically during multi-year generation so WAL stays bounded as in real multi-month use.
      if (dStart % 90 === 0) await store.maintain();
    }

    // 3. Populate mail_changes (30/day over last 35 days, then tidy to 30 days)
    // Note: mail_outgoing & ai_attempts are populated right after store.close() through the REAL
    // openOutgoingTable() and openAttempts() modules inside monthly transactions so we obey every
    // module rule without spending 10 minutes on 200k individual macOS F_FULLFSYNC flushes.
    const changeDays = Math.min(totalDays, 35);
    for (let d = changeDays - 1; d >= 0; d -= 1) {
      const at = nowMs - d * DAY_MS;
      for (let c = 0; c < 10; c += 1) {
        store.mail.changes.record({
          source: `mail:${ACCOUNTS[c % 3].id}`,
          at: at - c * 60_000,
          state: 'done',
          kind: 'archive',
          title: `Archived mail ${d}-${c}`,
          count: 1,
          account: ACCOUNTS[c % 3].label,
          mails: [{ n: c + 1, id: itemIdOf(`mail:${ACCOUNTS[c % 3].id}`, `ext-${d}-${c}`), at, externalId: `ext-${d}-${c}`, messageId: `<c-${d}-${c}@mail.example>` }],
        });
      }
    }
    store.mail.changes.tidy(nowMs - 30 * DAY_MS);

    // 4. Populate Feeds (150 feeds, 10 podcasts, X + Bluesky) through real store.recordFetch + store.upsertItems
    // Simulate historical days (every day's saved item + history + labels + itemSummaries)
    // plus full active last 14 days of feeds so keeping.sort() genuinely prunes the 11..14 day old items!
    const feedUrls = feeds.slice(0, 150);
    const podcastFeeds = feeds.slice(150);

    // 4b. Historical saved feed items (1 saved/day across totalDays -> kept forever by keeping rules!)
    // plus historical history/itemSummaries/localLabels for expired feed items.
    // Batch in 30-day windows so we exercise real recordFetch + applyChanges + keeping/maintain rules without O(N) full-table re-saves per day.
    for (let windowStart = totalDays - 1; windowStart >= 14; windowStart -= 30) {
      const windowEnd = Math.max(14, windowStart - 29);
      simNow = nowMs - windowEnd * DAY_MS;
      const savedBatch = [];
      const histBatch = [];
      const feed = feedUrls[windowStart % feedUrls.length];
      for (let dayAge = windowStart; dayAge >= windowEnd; dayAge -= 1) {
        const dayTs = nowMs - dayAge * DAY_MS;
        const topic = TOPICS[dayAge % TOPICS.length];
        savedBatch.push({
          guid: `saved-${dayAge}`,
          url: `${feed.url.replace('/rss.xml', '')}/article-saved-${dayAge}`,
          title: `${topic} deep dive on grid resilience (day -${dayAge})`,
          author: SENDERS[dayAge % SENDERS.length][0],
          publishedAt: dayTs - 1000,
          excerpt: `A detailed technical examination of ${topic.toLowerCase()} infrastructure, supply bottlenecks and quarterly benchmarks for day ${dayAge}.`,
          body: `Full article text on ${topic.toLowerCase()} systems and quarterly invoice planning. ${'Paragraph detail about network throughput and regional resilience. '.repeat(8)}`,
          kind: 'reading',
        });
        if (dayAge < 400) {
          histBatch.push({
            guid: `hist-${dayAge}`,
            url: `${feed.url.replace('/rss.xml', '')}/article-hist-${dayAge}`,
            title: `Opened ${topic} report (day -${dayAge})`,
            author: SENDERS[(dayAge + 2) % SENDERS.length][0],
            publishedAt: dayTs - 2000,
            excerpt: `Opened report covering ${topic.toLowerCase()} performance metrics.`,
            body: `Body text for opened report ${dayAge}.`,
            kind: 'reading',
          });
        }
        // Simulate ~40 expired feed items per historical day leaving orphaned itemSummaries & localLabels
        // (mirroring real product where results.prune() never prunes itemSummaries or local_labels!)
        for (let e = 0; e < 40; e += 1) {
          const expId = `feed-${hashHex(`expired:${dayAge}:${e}`, 24)}`;
          if (e < 12) {
            itemSummaries[expId] = {
              key: hashHex(expId, 16),
              base: hashHex(expId, 16),
              full: false,
              overview: `Overview of expired ${topic} story ${dayAge}-${e} covering quarterly operations.`,
              at: dayTs + 10_000,
              by: 'Claude',
            };
          }
          if (e < 20) {
            localLabels[expId] = {
              label: e % 3 === 0 ? 'work' : 'news',
              confidence: 0.86,
              action: 'local',
              at: dayTs + 5_000,
            };
          }
        }
      }
      const addedSaved = await fetchAndGetIds(feed.url, savedBatch, { lastSuccessAt: simNow });
      if (addedSaved.length) {
        await store.applyChanges({ changes: addedSaved.map((id) => ({ id, saved: true, read: true })) });
        for (const id of addedSaved) {
          store.noteUse(id, 'saved');
          itemSummaries[id] = {
            key: hashHex(id, 16),
            base: hashHex(id, 16),
            full: true,
            overview: `Saved summary for ${id}.`,
            summary: 'Key findings on infrastructure reliability and operating margins.',
            points: ['Point one on capacity', 'Point two on cost', 'Point three on timing'],
            at: simNow + 30_000,
            by: 'Claude',
          };
        }
      }
      if (histBatch.length) {
        const addedHist = await fetchAndGetIds(feedUrls[(windowStart + 1) % feedUrls.length].url, histBatch, { lastSuccessAt: simNow });
        for (const id of addedHist) store.noteUse(id, 'opened');
      }
      await store.maintain();
    }

    // 4c. Recent 14 days of all 150 feeds + 10 podcasts + X + Bluesky (days 13..0)
    const recentDays = Math.min(totalDays, 14);
    simNow = nowMs;
    // Project current inbox mail into store.items at simNow = nowMs via real mail/sync.mjs itemsOf()
    // (mirrors live mail sync running today so lastSeenAt is current and not evicted by MAX_UNSEEN_MS).
    for (const acc of ACCOUNTS) {
      const source = `mail:${acc.id}`;
      await store.upsertItems(source, mailItemsOf(store.mail, source, acc.label, nowMs), { complete: true });
    }
    for (let fIdx = 0; fIdx < feedUrls.length; fIdx += 1) {
      const feed = feedUrls[fIdx];
      const entries = [];
      for (let d = recentDays - 1; d >= 0; d -= 1) {
        const dayTs = nowMs - d * DAY_MS;
        for (let k = 0; k < 2; k += 1) {
          const topic = TOPICS[(fIdx + d + k) % TOPICS.length];
          const isSearchHit = fIdx < 5 && d === 1 && k === 0;
          entries.push({
            guid: `f-${fIdx}-d${d}-k${k}`,
            url: `${feed.url.replace('/rss.xml', '')}/post-${d}-${k}`,
            title: isSearchHit
              ? `${topic} invoice and harbour capacity briefing (${feed.title})`
              : `${topic} dispatch: ${WORDS_POOL[(fIdx + d + k) % WORDS_POOL.length]} report ${d}-${k}`,
            author: SENDERS[(fIdx + k) % SENDERS.length][0],
            publishedAt: dayTs - (k * 6 + (fIdx % 6)) * HOUR_MS,
            excerpt: `Summary excerpt about ${topic.toLowerCase()} developments, supply chain schedules, and quarterly ${isSearchHit ? 'invoice' : 'benchmark'} outcomes.`,
            body: `Full feed entry body for ${feed.title}. ${'Detailed reporting on regional networks, engineering reviews and seasonal forecasts. '.repeat(6)}`,
            kind: 'reading',
          });
        }
      }
      const added = await fetchAndGetIds(feed.url, entries, { lastSuccessAt: nowMs });
      // Add AI results & summaries for active items
      for (let j = 0; j < added.length; j += 1) {
        const id = added[j];
        aiResults[id] = {
          titleHash: hashHex(id, 12),
          at: nowMs - (j % 5) * HOUR_MS,
          state: 'ok',
          revision: 1,
          score: 35 + ((fIdx * 7 + j * 13) % 60),
          topic: TOPICS[(fIdx + j) % TOPICS.length],
          summary: `Concise AI overview for ${feed.title} item ${j}.`,
          subjects: [TOPICS[(fIdx + j) % TOPICS.length], WORDS_POOL[(fIdx + j) % WORDS_POOL.length]],
        };
        if (j < 4) {
          itemSummaries[id] = {
            key: hashHex(id, 16),
            base: hashHex(id, 16),
            full: false,
            overview: `Overview line for ${feed.title} recent story ${j}.`,
            at: nowMs - HOUR_MS,
            by: 'Claude',
          };
        }
      }
    }

    // 10 podcasts (12 episodes each -> keeping retains newest 10 per show)
    for (let pIdx = 0; pIdx < podcastFeeds.length; pIdx += 1) {
      const pod = podcastFeeds[pIdx];
      const eps = [];
      for (let e = 0; e < 12; e += 1) {
        eps.push({
          guid: `pod-${pIdx}-ep-${e}`,
          url: `${pod.url.replace('/feed.xml', '')}/ep-${e}`,
          title: `${pod.title} · Episode ${100 + e}: ${TOPICS[(pIdx + e) % TOPICS.length]}`,
          author: SENDERS[pIdx % SENDERS.length][0],
          publishedAt: nowMs - e * 3 * DAY_MS,
          excerpt: `Episode ${100 + e} explores ${TOPICS[(pIdx + e) % TOPICS.length].toLowerCase()} engineering with field guests.`,
          body: `Show notes for episode ${100 + e}.\n00:00 Intro\n05:30 Main topic\n18:45 Deep dive\n34:10 Closing`,
          kind: 'podcast',
          media: { url: `https://cdn.example/pod-${pIdx}-ep-${e}.mp3`, type: 'audio/mpeg', durationSec: 2700 },
        });
      }
      await store.recordFetch(pod.url, eps, { lastSuccessAt: nowMs });
    }

    // X + Bluesky social posts via store.upsertItems
    const socialItems = [];
    for (let d = Math.min(totalDays, 10) - 1; d >= 0; d -= 1) {
      for (let x = 0; x < 15; x += 1) {
        socialItems.push({
          externalId: `x-${d}-${x}`,
          sourceId: 'x:grok',
          sourceLabel: 'X',
          kind: 'social',
          title: `X post on ${TOPICS[(d + x) % TOPICS.length]} (${d}-${x})`,
          author: `@analyst_${x}`,
          url: `https://x.example/analyst_${x}/status/${d * 100 + x}`,
          publishedAt: nowMs - d * DAY_MS - x * 1200_000,
          excerpt: `Quick take on ${TOPICS[(d + x) % TOPICS.length].toLowerCase()} data published today.`,
          body: `Quick take on ${TOPICS[(d + x) % TOPICS.length].toLowerCase()} data published today with reference figures.`,
        });
      }
      for (let b = 0; b < 25; b += 1) {
        socialItems.push({
          externalId: `bsky-${d}-${b}`,
          sourceId: 'bluesky:acct1',
          sourceLabel: 'Bluesky',
          kind: 'social',
          title: `Bluesky note on ${TOPICS[(d + b) % TOPICS.length]} (${d}-${b})`,
          author: `writer-${b}.bsky.example`,
          url: `https://bsky.example/profile/writer-${b}/post/${d * 100 + b}`,
          publishedAt: nowMs - d * DAY_MS - b * 900_000,
          excerpt: `Thread on ${TOPICS[(d + b) % TOPICS.length].toLowerCase()} fieldwork and open metrics.`,
          body: `Thread on ${TOPICS[(d + b) % TOPICS.length].toLowerCase()} fieldwork and open metrics.`,
        });
      }
    }
    await store.upsertItems('x:grok', socialItems.filter((i) => i.sourceId === 'x:grok'));
    await store.upsertItems('bluesky:acct1', socialItems.filter((i) => i.sourceId === 'bluesky:acct1'));

    // 5. AI state, signals (capped 2000), results, local_labels, daily usage buckets (62 days)
    const signalCount = Math.min(2000, totalDays * 15);
    for (let s = 0; s < signalCount; s += 1) {
      aiSignals[`feed-${hashHex(`sig:${s}`, 24)}`] = {
        sourceKey: feedUrls[s % feedUrls.length].url,
        source: feedUrls[s % feedUrls.length].title,
        topic: TOPICS[s % TOPICS.length],
        did: s % 4 === 0 ? 'saved' : 'read',
        at: nowMs - (s % 180) * DAY_MS,
      };
    }
    const usageDays = {};
    for (let u = 0; u < Math.min(totalDays, 62); u += 1) {
      const key = `usage-${new Date(nowMs - u * DAY_MS).toISOString().slice(0, 10)}`;
      usageDays[key] = { day: key.slice(6), calls: 90, items: 320, tokensIn: 108_000, tokensOut: 28_800, cost: 0.36 };
    }
    const recentIds = Object.keys(aiResults).slice(0, 12);
    const writtenEdition = {
      slot: nowMs - HOUR_MS,
      at: nowMs - HOUR_MS,
      cutoff: nowMs - HOUR_MS,
      writer: 'Claude',
      paragraphs: [
        { section: 'news', text: 'Regional energy and shipping briefings highlight steady grid capacity and scheduled maintenance across northern corridors.', ids: recentIds.slice(0, 3) },
        { section: 'media', text: 'New podcast episodes examine aviation scheduling and railway electrification milestones.', ids: recentIds.slice(3, 5) },
      ],
      refs: recentIds.slice(0, 5).map((id) => ({ id, version: hashHex(id, 32) })),
      history: [],
    };
    store.saveRecords({
      ai_state: {
        settings: { mode: 'background', dailyItems: 120, dailyOpened: 40, usageLevel: { preset: 'high', limit: 144 } },
        progress: {
          itemSummaries,
          writtenEdition,
          page: { id: 'brief-1', at: nowMs - HOUR_MS, top: recentIds.slice(0, 6), more: recentIds.slice(6, 12), pool: recentIds, isSorted: true },
          untaught: [],
          leaving: [],
          arrived: [],
          finished: {},
          judged: [],
        },
        ...usageDays,
      },
      ai_results: aiResults,
      ai_signals: aiSignals,
      local_labels: localLabels,
    });

    // 6. Other stores through their real modules
    // 6a. Tracker state (~2 parcels/week -> never age-pruned)
    const trackerStore = openTrackerStateStore({ store, now: () => nowMs, flushMs: 0 });
    const parcels = Math.max(2, Math.round((totalDays / 7) * 2));
    for (let p = 0; p < parcels; p += 1) {
      const msgId = `mail-${hashHex(`parcel:${p}`, 24)}`;
      trackerRecords[`agent|${msgId}`] = {
        state: 'delivered',
        at: Math.floor((nowMs - p * 3.5 * DAY_MS) / 1000),
        meta: { msgId, sourceId: `mail:${ACCOUNTS[0].id}`, carrier: 'DHL', trackingNumber: `TRK${100000 + p}`, item: `Order #${p}` },
      };
      trackerStore.set(`agent|${msgId}`, 'delivered', trackerRecords[`agent|${msgId}`].at, trackerRecords[`agent|${msgId}`].meta);
    }
    trackerStore.flush();

    // 6b. Ask conversations (capped at 300 by openConversations)
    const askBook = openConversations({ store, now: () => nowMs, onChange: () => {} });
    const convCount = Math.min(310, Math.max(5, Math.floor(totalDays / 2)));
    for (let c = 0; c < convCount; c += 1) {
      const conv = askBook.start({ text: `Question about ${TOPICS[c % TOPICS.length]} briefing #${c}` });
      conv.turns.push({
        id: `t-${c}`,
        at: nowMs - c * DAY_MS,
        viewer: 'v1',
        text: `What changed in ${TOPICS[c % TOPICS.length]}?`,
        state: 'done',
        answer: `Summary answer #${c} referencing the latest quarterly reports and schedule milestones.`,
        receipts: [],
        cards: [],
        sources: [],
        changed: 0,
      });
      askBook.changed(conv);
    }

    // 6c. Reminders (open + done over last year)
    const reminders = openReminders({ store, now: () => nowMs, here: () => 'UTC', onChange: () => {} });
    for (let r = 0; r < Math.min(totalDays, 120); r += 1) {
      const { id } = reminders.add({ title: `Follow up on ${TOPICS[r % TOPICS.length]} item #${r}` }, []);
      if (r >= 20) reminders.tick(id);
    }

    // 6d. Agent work & messages & agent-events
    const work = openWork({ store, now: () => nowMs, here: () => 'UTC', onChange: () => {} });
    for (let w = 0; w < Math.min(totalDays, 80); w += 1) {
      work.add({ title: `Review ${TOPICS[w % TOPICS.length]} spec #${w}` });
    }
    const messages = openMessages({ store, now: () => nowMs, onChange: () => {} });
    const agentObj = { id: 'agent-1', name: 'Builder' };
    for (let m = 0; m < Math.min(totalDays, 12); m += 1) {
      messages.send(agentObj, {
        id: `m-${m}`, kind: 'result', title: `Completed check #${m}`, text: `Synthetic run #${m} completed cleanly.`,
      });
    }
    const agentEvents = openAgentEventsBook({ store, now: () => nowMs });
    for (let e = 0; e < Math.min(totalDays * 2, 150); e += 1) {
      agentEvents.recordEvent(
        { source: 'claude', sessionId: `sess-${e}`, turnId: `t-${e}`, event: 'turn_end', at: nowMs - e * HOUR_MS },
        { projectId: `proj-${e % 5}`, projectRoot: `/tmp/proj-${e % 5}`, projectName: `Project ${e % 5}`, folder: `/tmp/proj-${e % 5}`, branch: 'main' },
      );
    }

    // 6e. Mail learning state (`modules/mail-learning.json`)
    const mailLearning = await openMailLearning({ dataDir, now: () => nowMs });
    for (let u = 0; u < Math.min(totalDays * 2, 600); u += 1) {
      mailLearning.markSenderUncertain(`sender-${u}@newsletter.example`, { at: nowMs - u * DAY_MS });
    }
    await mailLearning.flush();

    // 6f. Playback history in `modules/sources.json` (capped at 500)
    const positions = {};
    const positionsAt = {};
    const history = {};
    const playCount = Math.min(500, totalDays * 2);
    for (let p = 0; p < playCount; p += 1) {
      const id = `feed-${hashHex(`pod:${p}`, 24)}`;
      positions[id] = 420 + (p % 1500);
      positionsAt[id] = nowMs - p * HOUR_MS;
      history[id] = { positionSec: positions[id], lastPlayedAt: positionsAt[id], finished: p >= 20, durationSec: 2700 };
    }
    await fs.writeFile(
      path.join(dataDir, 'modules', 'sources.json'),
      JSON.stringify({ feeds: [], removedFeeds: [], accounts: [], positions, positionsAt, watched: [], history, favourites: ['Source 1 · Energy'], favouritesRankHigher: true, prepareTranscripts: [] }),
      { mode: 0o600 },
    );

    // 6g. Reading highlights & places (`modules/reading.json`)
    const highlights = [];
    for (let h = 0; h < Math.min(totalDays, 300); h += 1) {
      highlights.push({
        id: `hl-${hashHex(`hl:${h}`, 16)}`,
        item: `feed-${hashHex(`saved:${h}`, 24)}`,
        quote: `Quoted passage #${h} on ${TOPICS[h % TOPICS.length]} infrastructure and quarterly reliability.`,
        before: '',
        note: h % 3 === 0 ? `User note on passage #${h}` : '',
        at: nowMs - h * DAY_MS,
        title: `Saved article #${h}`,
        source: `Source ${(h % 150) + 1}`,
      });
    }
    await fs.writeFile(path.join(dataDir, 'modules', 'reading.json'), JSON.stringify({ places: {}, highlights, queue: [], speeds: {} }), { mode: 0o600 });

    // 6h. Disk caches: articles/ (capped at 400 files), pictures/ (up to realistic 400 thumbs), attachments/
    const articlesDir = path.join(dataDir, 'articles');
    const picturesDir = path.join(dataDir, 'pictures');
    const attachDir = path.join(dataDir, 'attachments');
    await Promise.all([
      fs.mkdir(articlesDir, { recursive: true, mode: 0o700 }),
      fs.mkdir(picturesDir, { recursive: true, mode: 0o700 }),
      fs.mkdir(attachDir, { recursive: true, mode: 0o700 }),
    ]);
    const activeFeedIds = [...store.listItems(feeds).filter((i) => i.kind === 'reading').slice(0, 400).map((i) => i.id)];
    const articleBlob = JSON.stringify({
      format: 1,
      url: 'https://feed-001.example/article',
      final: 'https://feed-001.example/article',
      cache: { until: nowMs + 7 * DAY_MS },
      at: nowMs,
      minutes: 6,
      pictures: [],
      blocks: Array.from({ length: 18 }, (_, i) => ({
        type: 'p',
        runs: [{ text: `Paragraph ${i + 1}: ` + 'Synthetic cached article content measuring realistic article folder footprint. '.repeat(9) }],
      })),
    });
    const fakeJpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(48 * 1024, 0x42)]);
    await Promise.all(activeFeedIds.slice(0, Math.min(400, totalDays * 12)).map(async (id, idx) => {
      await fs.writeFile(path.join(articlesDir, `${id}.json`), articleBlob, { mode: 0o600 });
      await fs.writeFile(path.join(picturesDir, `${id}-${hashHex(`pic:${idx}`, 12)}-small.jpg`), fakeJpg, { mode: 0o600 });
    }));
    // 5 draft attachments (~250 KB each)
    const fakeAttach = Buffer.alloc(256 * 1024, 0x2a);
    for (let a = 0; a < 5; a += 1) {
      await fs.writeFile(path.join(attachDir, `att-${hashHex(`a:${a}`, 16)}`), fakeAttach, { mode: 0o600 });
    }

    // Final maintain at nowMs to settle active keeping rules before measurements
    simNow = nowMs;
    await store.maintain();
  } finally {
    await store.close();
  }

  // Populate ai_attempts (90/day) and mail_outgoing (5 settled sent/day, matching sent-copies.mjs:56)
  // through the REAL openAttempts() and openOutgoingTable() modules batched in monthly transactions.
  const { db } = await openDatabase({ dataDir, now: () => nowMs });
  try {
    const attempts = openAttempts(db, (work) => work());
    const outgoing = openOutgoingTable(db, (work) => work());
    const jobs = ['read', 'mail', 'itemSummary', 'brief'];
    for (let dayStart = totalDays - 1; dayStart >= 0; dayStart -= 30) {
      const dayEnd = Math.max(0, dayStart - 29);
      inTransaction(db, () => {
        for (let dayAge = dayStart; dayAge >= dayEnd; dayAge -= 1) {
          const dayTs = nowMs - dayAge * DAY_MS;
          const dayKey = new Date(dayTs).toISOString().slice(0, 10);
          for (let r = 0; r < 90; r += 1) {
            const attId = `att-${dayAge}-${r}`;
            const job = r >= 87 ? 'brief' : jobs[r % 3];
            attempts.reserve({
              id: attId,
              day: dayKey,
              at: dayTs - r * 300_000,
              limit: null,
              automatic: true,
              job,
              role: 'sorting',
              origin: 'automatic',
              share: 'fresh',
            });
            attempts.settle(attId, { outcome: 'answered', tokens: [1200, 320], cost: 0.004 });
          }
          for (let s = 0; s < 5; s += 1) {
            const idx = dayAge * 5 + s;
            const acc = ACCOUNTS[idx % ACCOUNTS.length];
            const at = dayTs - s * 3600_000;
            const id = `out-${hashHex(`sent:${idx}`, 16)}`;
            // Mirrors sent-copies.mjs:56 (settled sent copy clears raw/body/subject, leaving tombstone in state='sent')
            outgoing.add({
              id,
              source: `mail:${acc.id}`,
              at,
              data: { to: '', cc: '', subject: '', text: '', hasQuote: false, messageId: `<out-${idx}@user.example>`, sentAt: at + 5000, createdAt: at, copy: 'done' },
            });
            outgoing.step(id, { from: ['draft'] }, { state: 'sent' }, at + 5000);
          }
        }
      });
    }
    db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
  } finally {
    db.close();
  }

  const genMs = Math.round(performance.now() - tStart);
  return { genMs, totalMailsInserted, feedsCount: feeds.length };
}

async function measureDiskAndDb(dataDir) {
  const fileSize = async (rel) => (await fs.stat(path.join(dataDir, rel)).catch(() => null))?.size || 0;
  const dbBytes = await fileSize(DATABASE_FILE);
  const walBytes = await fileSize(`${DATABASE_FILE}-wal`);
  const shmBytes = await fileSize(`${DATABASE_FILE}-shm`);
  const backupDbBytes = await fileSize('counterphase.backup.db');
  const backupsBytes = await folderSize(path.join(dataDir, 'backups'));
  const articlesBytes = await folderSize(path.join(dataDir, 'articles'));
  const picturesBytes = await folderSize(path.join(dataDir, 'pictures'));
  const attachmentsBytes = await folderSize(path.join(dataDir, 'attachments'));
  const modulesBytes = await folderSize(path.join(dataDir, 'modules'));
  const totalBytes = await folderSize(dataDir);

  const db = new DatabaseSync(path.join(dataDir, DATABASE_FILE), { readOnly: true });
  let integrityOk = false;
  let integrityMs = 0;
  const tables = {};
  let pageCount = 0;
  let pageSize = 0;
  let freelistCount = 0;
  try {
    const tInt = performance.now();
    const res = db.prepare('PRAGMA integrity_check').all();
    integrityMs = Math.round(performance.now() - tInt);
    integrityOk = res.length === 1 && res[0].integrity_check === 'ok';
    pageCount = Number(db.prepare('PRAGMA page_count').get().page_count);
    pageSize = Number(db.prepare('PRAGMA page_size').get().page_size);
    freelistCount = Number(db.prepare('PRAGMA freelist_count').get().freelist_count);

    const tableNames = [
      'items', 'states', 'notes', 'feeds',
      'mail_messages', 'mail_made', 'mail_changes', 'mail_outgoing', 'mail_folders', 'mail_follow_ups', 'mail_later',
      'ai_results', 'ai_signals', 'ai_state', 'ai_attempts', 'ai_attempt_days',
      'local_labels', 'label_priorities', 'taste_things', 'taste_links',
      'history', 'changes', 'deleted', 'gone', 'based_on', 'choices',
      'ask_conversations', 'reminders', 'work', 'messages', 'agent_events', 'tracker_state',
      'search_content', 'search_data', 'mail_search_content', 'mail_search_data',
    ];
    for (const name of tableNames) {
      try {
        const count = Number(db.prepare(`SELECT COUNT(*) AS c FROM "${name}"`).get().c);
        let payloadBytes = null;
        try {
          const cols = db.prepare(`PRAGMA table_info("${name}")`).all().map((c) => c.name);
          const colExpr = cols.map((c) => `COALESCE(LENGTH(CAST("${c}" AS BLOB)), 0)`).join(' + ');
          payloadBytes = Number(db.prepare(`SELECT COALESCE(SUM(${colExpr}), 0) AS b FROM "${name}"`).get().b);
        } catch {}
        tables[name] = { count, payloadBytes };
      } catch {
        // Table absent or FTS internal shadow table absent
      }
    }
  } finally {
    db.close();
  }

  return {
    files: { dbBytes, walBytes, shmBytes, backupDbBytes, backupsBytes, articlesBytes, picturesBytes, attachmentsBytes, modulesBytes, totalBytes },
    sqlite: { pageCount, pageSize, freelistCount, dbAllocatedBytes: pageCount * pageSize, freelistBytes: freelistCount * pageSize, integrityOk, integrityMs },
    tables,
  };
}

async function measureStoreMicroQueries(dataDir, nowMs) {
  const feeds = buildFeedsConfig();
  // Remove any daily backup created by startServer()'s boot chore so we measure a fresh daily backup honestly.
  await fs.rm(path.join(dataDir, 'backups', 'daily'), { recursive: true, force: true });
  const store = await openFeedStore({ dataDir, now: () => nowMs });
  try {
    const time = (fn) => {
      const t0 = performance.now();
      const val = fn();
      return { ms: Number((performance.now() - t0).toFixed(2)), val };
    };
    const mailAllCold = time(() => store.mail.all().length);
    const mailAllWarm = time(() => store.mail.all().length);
    const inboxHeadsCold = time(() => store.mail.folderHeads({ box: 'inbox' }).length);
    const archiveHeadsCold = time(() => store.mail.folderHeads({ box: 'archive' }).length);
    const mailPeople = time(() => store.mail.people().length);
    const mailSearch = time(() => store.mail.search('invoice').length);
    const mailWordsWarm = time(() => {
      store.mail.words.warm();
      return store.mail.words.lookup('invoic', true).size;
    });
    const mailMadeAll = time(() => {
      const first = store.mail.all()[0];
      return first ? Object.keys(store.mail.madeOf(first.id)).length : 0;
    });
    const feedList = time(() => store.listItems(feeds).length);
    const feedFind = time(() => store.findKept('invoice').length);
    const aiStateRead = time(() => {
      const rec = store.readRecords('ai_state');
      const serialized = JSON.stringify(rec);
      return Buffer.byteLength(serialized);
    });
    const measureSpace = time(() => store.measure());

    // Measure a real fresh daily backup size & time
    const backups = await openBackups({ dataDir, store, now: () => nowMs });
    const tBak = performance.now();
    const bakOk = await backups.daily();
    const backupMs = Math.round(performance.now() - tBak);
    const backupFolderBytes = await folderSize(path.join(dataDir, 'backups'));

    // Measure store.maintain() at current time
    const beforeItemsNow = store.listItems(feeds).length;
    const tMaint = performance.now();
    await store.maintain();
    const maintainMs = Math.round(performance.now() - tMaint);
    const afterItemsNow = store.listItems(feeds).length;

    return {
      queries: {
        mailAllColdMs: mailAllCold.ms,
        mailRows: mailAllCold.val,
        mailAllWarmMs: mailAllWarm.ms,
        inboxHeadsColdMs: inboxHeadsCold.ms,
        inboxHeadsCount: inboxHeadsCold.val,
        archiveHeadsColdMs: archiveHeadsCold.ms,
        archiveHeadsCount: archiveHeadsCold.val,
        mailPeopleMs: mailPeople.ms,
        mailPeopleCount: mailPeople.val,
        mailSearchMs: mailSearch.ms,
        mailSearchHits: mailSearch.val,
        mailWordsWarmMs: mailWordsWarm.ms,
        mailWordsHits: mailWordsWarm.val,
        mailMadeLoadMs: mailMadeAll.ms,
        feedListMs: feedList.ms,
        feedItemsCount: feedList.val,
        feedFindMs: feedFind.ms,
        aiStateSerializeMs: aiStateRead.ms,
        aiStateBytes: aiStateRead.val,
        keepMeasureMs: measureSpace.ms,
      },
      backup: { ok: bakOk, ms: backupMs, folderBytes: backupFolderBytes },
      maintain: { ms: maintainMs, beforeItems: beforeItemsNow, afterItems: afterItemsNow },
    };
  } finally {
    await store.close();
  }
}

async function measureCleanupAfterAging(dataDir, nowMs) {
  // Advance clock by +15 days (triggers holiday grace delay cleanUpTime > GAP_MS = 3d),
  // then +16d+2h (past the 24h holiday grace window) so store.maintain() runs full expiry + VACUUM check.
  const countTable = (name) => {
    const db = new DatabaseSync(path.join(dataDir, DATABASE_FILE), { readOnly: true });
    try { return Number(db.prepare(`SELECT COUNT(*) AS c FROM "${name}"`).get().c); } finally { db.close(); }
  };
  let clock = nowMs + 15 * DAY_MS;
  const store = await openFeedStore({ dataDir, now: () => clock });
  try {
    const beforeItemsTable = countTable('items');
    const beforeMails = store.mail.all().length;
    const tGrace = performance.now();
    await store.maintain();
    const graceMs = Math.round(performance.now() - tGrace);
    const afterGraceItems = countTable('items');

    clock = nowMs + 16 * DAY_MS + 2 * HOUR_MS;
    const t0 = performance.now();
    await store.maintain();
    const ms = Math.round(performance.now() - t0);
    const afterItemsTable = countTable('items');
    const afterMails = store.mail.all().length;
    return {
      graceMs,
      removedDuringHolidayGrace: beforeItemsTable - afterGraceItems,
      ms,
      beforeItems: beforeItemsTable,
      afterItems: afterItemsTable,
      removedFeedItems: beforeItemsTable - afterItemsTable,
      beforeMails,
      afterMails,
      removedMails: beforeMails - afterMails,
    };
  } finally {
    await store.close();
  }
}

async function measureServerAndBrowser(dataDir, fakeHome) {
  const child = spawn(process.execPath, [CHILD_SCRIPT, dataDir], {
    env: { ...process.env, HOME: fakeHome, COUNTERPHASE_DATA_DIR: dataDir },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  let childExit = null;
  child.stderr.on('data', (d) => { stderr += d; });
  child.once('exit', (code, signal) => { childExit = { code, signal }; });

  const waitMessage = (expectedType, timeoutMs = 120_000) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Child timeout waiting for ${expectedType}: ${stderr}`)), timeoutMs);
    let buf = '';
    const onData = (chunk) => {
      buf += chunk.toString('utf8');
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const raw of lines) {
        if (!raw.trim()) continue;
        const msg = JSON.parse(raw);
        if (msg.type === expectedType) {
          clearTimeout(timer);
          child.stdout.off('data', onData);
          resolve(msg);
          return;
        }
      }
    };
    child.stdout.on('data', onData);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Child exited (${code}) before ${expectedType}: ${stderr}`));
    });
  });

  const askMem = async (label) => {
    const p = waitMessage('mem', 120_000);
    child.stdin.write(`${JSON.stringify({ type: 'mem', label })}\n`);
    return (await p).memory;
  };

  let browser;
  try {
    const ready = await waitMessage('ready', 120_000);
    const origin = new URL(ready.url).origin;
    const cap = new URL(ready.url).hash.slice('#cap='.length);
    const session = await fetch(`${origin}/api/session`, {
      method: 'POST',
      headers: { Origin: origin, 'X-Counterphase-Launch': cap },
    }).then((r) => r.json());
    const token = session.token;
    const memAtRest = await askMem('rest');

    // Measure direct HTTP endpoint latencies too
    const apiTime = async (apiPath, body) => {
      const t0 = performance.now();
      const res = await fetch(`${origin}${apiPath}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          Origin: origin,
          'X-Counterphase-Token': token,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const json = await res.json();
      return { ms: Math.round(performance.now() - t0), status: res.status, json };
    };

    if (NO_BROWSER) {
      return { startMs: ready.startMs, memAtRest, browserSkipped: NO_BROWSER };
    }

    browser = await openBrowser({
      flags: [
        '--disable-background-networking',
        '--host-resolver-rules=EXCLUDE 127.0.0.1, MAP * ~NOTFOUND',
        '--proxy-server=http://127.0.0.1:1',
        '--proxy-bypass-list=127.0.0.1;localhost',
      ],
    });

    const waitUntil = async (page, fn, timeoutMs = 120_000, label = 'waitUntil', ...args) => {
      const end = Date.now() + timeoutMs;
      for (;;) {
        const val = await page.run(fn, ...args).catch(() => null);
        if (val) return val;
        if (Date.now() > end) {
          const diag = await page.run(() => ({
            hash: location.hash,
            activeNav: document.querySelector('[data-action="nav"][aria-current="page"]')?.dataset?.section || null,
            bodyText: (document.body?.innerText || '').slice(0, 300),
            itemCount: document.querySelectorAll('.item[data-id], .mcard[data-id], [data-action="select-item"][data-id]').length,
          })).catch(() => null);
          throw new Error(`${label} timed out after ${timeoutMs}ms; diag=${JSON.stringify(diag)}; childStderr=${stderr.slice(-500)}`);
        }
        await new Promise((r) => setTimeout(r, 40));
      }
    };

    // 1. First page ready (loads default landing with server snapshot)
    console.error(`  [live] server ready in ${ready.startMs}ms (rss=${fmtMB(memAtRest.rssBytes)}). Opening first page...`);
    const tFirstPage = performance.now();
    const page = await browser.page(`${origin}/#feed`, {
      width: 1440,
      height: 900,
      before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(token)});`,
    });
    await waitUntil(page, () => Boolean(document.querySelector('[data-action="nav"][data-section="feed"]')) && Boolean(document.querySelector('.row, .item, [data-id], [data-item-id]')), 120_000, 'firstPage');
    const firstPageReadyMs = Math.round(performance.now() - tFirstPage);
    const memAfterFeed = await askMem('feed');
    console.error(`  [live] firstPage=${firstPageReadyMs}ms (rss=${fmtMB(memAfterFeed.rssBytes)}). Opening Brief...`);

    // 2. Open Brief
    const tBrief = performance.now();
    await page.run(() => document.querySelector('[data-action="nav"][data-section="today"]')?.click());
    await waitUntil(page, () => Boolean(document.querySelector('[data-action="nav"][data-section="today"][aria-current="page"]')), 120_000, 'openBrief');
    await page.run(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const openBriefMs = Math.round(performance.now() - tBrief);
    const memAfterBrief = await askMem('brief');
    console.error(`  [live] openBrief=${openBriefMs}ms (rss=${fmtMB(memAfterBrief.rssBytes)}). Opening Feed...`);

    // 3. Open Feed (from Brief -> Feed)
    const tFeed = performance.now();
    await page.run(() => document.querySelector('[data-action="nav"][data-section="feed"]')?.click());
    await waitUntil(page, () => Boolean(document.querySelector('[data-action="nav"][data-section="feed"][aria-current="page"]')) && Boolean(document.querySelector('.row, .item, [data-id^="feed-"], [data-item-id^="feed-"]')), 120_000, 'openFeed');
    await page.run(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const openFeedMs = Math.round(performance.now() - tFeed);
    console.error(`  [live] openFeed=${openFeedMs}ms. Opening Mail...`);

    // 4. Open Mail
    const tMail = performance.now();
    await page.run(() => document.querySelector('[data-action="nav"][data-section="mail"]')?.click());
    await waitUntil(page, () => Boolean(document.querySelector('[data-action="nav"][data-section="mail"][aria-current="page"]')) && Boolean(document.querySelector('.item[data-id], .mcard[data-id], [data-action="select-item"][data-id]')), 120_000, 'openMail');
    await page.run(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const openMailMs = Math.round(performance.now() - tMail);
    const memAfterMail = await askMem('mail');
    // 5. Search ("invoice") — real /api/search/open + /api/search/find, /api/keep/find, AND browser Find dialog
    console.error(`  [live] openMail=${openMailMs}ms (rss=${fmtMB(memAfterMail.rssBytes)}). Running Search...`);
    const searchOpenApi = await apiTime('/api/search/open', { zone: 'UTC' });
    const searchApi = await apiTime('/api/search/find', { query: 'invoice', zone: 'UTC' });
    const keepFindApi = await apiTime('/api/keep/find?q=invoice');
    const tSearchBrowser = performance.now();
    await page.run(() => document.querySelector('[data-action="open-find"]')?.click());
    await waitUntil(page, () => Boolean(document.querySelector('#find-input')), 30_000, 'openFind');
    await page.run(() => {
      const inp = document.querySelector('#find-input');
      inp.focus();
      inp.value = 'invoice';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await waitUntil(page, () => Boolean(document.querySelector('.find-row')), 60_000, 'findResults');
    const searchBrowserMs = Math.round(performance.now() - tSearchBrowser);
    await page.run(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    const memAfterSearch = await askMem('search');
    console.error(`  [live] searchApi=${searchApi.ms}ms, searchBrowser=${searchBrowserMs}ms (rss=${fmtMB(memAfterSearch.rssBytes)}). Archiving mail...`);

    // 6. Archive one mail (real browser archive click + direct /api/mail/act latency)
    const archiveDomInfo = await page.run(() => {
      const ids = [...document.querySelectorAll('[data-action="select-item"][data-id], [data-action="done"][data-id], .item[data-id], .mcard[data-id]')]
        .map((el) => el.dataset.id)
        .filter((id) => typeof id === 'string' && id.startsWith('src-'));
      return [...new Set(ids)].slice(0, 2);
    });
    let archiveMailBrowserMs = null;
    let archiveMailApiMs = null;
    let archiveMailError = null;
    if (archiveDomInfo.length) {
      const firstId = archiveDomInfo[0];
      try {
        const apiRes = await apiTime('/api/mail/act', { ids: [firstId], to: 'archive' });
        archiveMailApiMs = apiRes.ms;
        const secondId = archiveDomInfo[1] || firstId;
        const tArchBrowser = performance.now();
        await page.run((id) => {
          const doneBtn = document.querySelector(`[data-action="done"][data-id="${id}"]`);
          if (doneBtn) { doneBtn.click(); return; }
          const row = document.querySelector(`[data-action="select-item"][data-id="${id}"]`);
          if (row) row.click();
        }, secondId);
        // If we clicked the row to open it, click mail-archive-message in reader
        await page.run((id) => {
          const archBtn = document.querySelector(`[data-action="mail-archive-message"][data-id="${id}"]`);
          if (archBtn) archBtn.click();
        }, secondId);
        await waitUntil(page, (id) => !document.querySelector(`[data-action="select-item"][data-id="${id}"]`), 30_000, 'archiveMailBrowser', secondId).catch(() => {});
        archiveMailBrowserMs = Math.round(performance.now() - tArchBrowser);
      } catch (err) {
        await new Promise((r) => setTimeout(r, 300));
        archiveMailError = {
          message: err?.message || String(err),
          cause: err?.cause?.code || err?.cause?.message || null,
          childExit,
          childStderr: stderr.slice(-1200),
        };
        console.error(`  [live] archive failed: ${archiveMailError.message} (cause=${archiveMailError.cause}, exit=${JSON.stringify(childExit)})`);
      }
    }

    await page.close();
    return {
      startMs: ready.startMs,
      firstPageReadyMs,
      openFeedMs,
      openMailMs,
      openBriefMs,
      searchOpenApiMs: searchOpenApi.ms,
      searchApiMs: searchApi.ms,
      searchApiCount: searchApi.json?.results?.length || 0,
      keepFindApiMs: keepFindApi.ms,
      keepFindApiCount: keepFindApi.json?.results?.length || 0,
      searchBrowserMs,
      archiveMailApiMs,
      archiveMailBrowserMs,
      ...(archiveMailError ? { archiveMailError } : {}),
      memory: {
        rest: memAtRest,
        afterFeed: memAfterFeed,
        afterBrief: memAfterBrief,
        afterMail: memAfterMail,
        afterSearch: memAfterSearch,
      },
    };
  } finally {
    if (browser) await browser.close().catch(() => {});
    try {
      const stopped = waitMessage('stopped', 15_000);
      child.stdin.write(`${JSON.stringify({ type: 'stop' })}\n`);
      await stopped.catch(() => {});
    } catch {}
    if (child.exitCode === null) child.kill('SIGTERM');
  }
}

async function runProfile(name, days, baseTemp, nowMs) {
  const profileDir = path.join(baseTemp, name);
  const dataDir = path.join(profileDir, 'data');
  const fakeHome = path.join(profileDir, 'home');
  await fs.mkdir(fakeHome, { recursive: true, mode: 0o700 });
  console.error(`\n[${name}] Generating ${days} days of heavy synthetic use...`);
  const gen = await populateProfile(dataDir, days, nowMs);
  console.error(`[${name}] Generated in ${(gen.genMs / 1000).toFixed(1)}s (${gen.totalMailsInserted} mails). Measuring disk & DB...`);
  const diskBefore = await measureDiskAndDb(dataDir);
  console.error(`[${name}] DB=${fmtMB(diskBefore.files.dbBytes)}, total=${fmtMB(diskBefore.files.totalBytes)}, integrity=${diskBefore.sqlite.integrityOk} (${diskBefore.sqlite.integrityMs}ms). Running server + browser benchmarks...`);
  const live = await measureServerAndBrowser(dataDir, fakeHome);
  console.error(`[${name}] Live start=${live.startMs}ms, firstPage=${live.firstPageReadyMs}ms, mail=${live.openMailMs}ms, archiveApi=${live.archiveMailApiMs}ms, searchApi=${live.searchApiMs}ms. Running store micro-timings + backup + maintain...`);
  const micro = await measureStoreMicroQueries(dataDir, nowMs);
  const cleanupAged = await measureCleanupAfterAging(dataDir, nowMs);
  const diskAfter = await measureDiskAndDb(dataDir);
  console.error(`[${name}] Backup=${fmtMB(micro.backup.folderBytes)} (${micro.backup.ms}ms), maintain=${micro.maintain.ms}ms, agedCleanup removedFeed=${cleanupAged.removedFeedItems} removedMail=${cleanupAged.removedMails} (${cleanupAged.ms}ms), DB after=${fmtMB(diskAfter.files.dbBytes)}.`);
  return { name, days, gen, diskBefore, live, micro, cleanupAged, diskAfter };
}

const keepTemp = process.argv.includes('--keep-temp');
const onlyArg = process.argv.find((a) => a.startsWith('--only='));
const requested = onlyArg ? onlyArg.slice('--only='.length).split(',') : ['1-week', '12-months', '36-months'];
const PROFILES = [
  { name: '1-week', days: 7 },
  { name: '12-months', days: 365 },
  { name: '36-months', days: 1095 },
].filter((p) => requested.includes(p.name));

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-long-use-audit-'));
const nowMs = Date.now();
try {
  const results = [];
  for (const profile of PROFILES) {
    results.push(await runProfile(profile.name, profile.days, tempRoot, nowMs));
  }
  const report = {
    machine: {
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      cpus: os.cpus().length,
      cpuModel: os.cpus()[0]?.model,
      totalMemBytes: os.totalmem(),
    },
    generatedAt: new Date(nowMs).toISOString(),
    results,
  };
  console.log(JSON.stringify(report, null, 2));
} finally {
  if (!keepTemp) {
    await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  } else {
    console.error(`Kept scratch directory: ${tempRoot}`);
  }
}
