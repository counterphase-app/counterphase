import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertAdapter, VALID_KINDS } from '../src/adapter/contract.js';
import { createDemoAdapter } from '../src/adapter/demoAdapter.js';
import { createSnapshotAdapter } from '../src/adapter/snapshotAdapter.js';
import {
  MAX_SNAPSHOT_BYTES,
  parseCounterphaseSnapshot,
  sanitizeExternalUrl,
  SnapshotImportError,
} from '../src/adapter/snapshotImport.js';
import { DEMO_ITEMS } from '../src/data/demoFixtures.js';
import {
  CUSTOMIZATION_FORMAT,
  CUSTOMIZATION_VERSION,
  CustomizationConfigError,
  DEFAULT_SECTION_IDS,
  DEFAULT_THEME_ID,
  diffCustomization,
  MAX_CONFIG_BYTES,
  normalizeSavedSectionIds,
  parseCustomizationConfig,
  THEME_LABELS,
} from '../src/state/customization.js';
import {
  computeInterestMatches,
  matchItemAgainstInterests,
  MAX_INTEREST_LENGTH,
  MAX_INTERESTS,
  normalizeInterestsList,
} from '../src/state/interests.js';
import {
  createStore,
  DEMO_INTERESTS_STORAGE_KEY,
  DEMO_SECTIONS_STORAGE_KEY,
  groupVisibleItems,
  SECTIONS,
} from '../src/state/store.js';
import { handleKeydown, isTypingTarget } from '../src/ui/keyboard.js';
import { escapeHtml, formatTime, renderAppHtml } from '../src/ui/render.js';
import { createStaticServer } from '../serve.mjs';
import { IN_REPO_CHECKOUT, REPO_ONLY_SKIP, REPO_ROOT } from './repo-checkout.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, '..');
const SYNC_GOLDEN_DIR = path.join(
  REPO_ROOT,
  'Packages',
  'ToplineKit',
  'Tests',
  'CounterphaseSyncTests',
  'Golden',
);

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
  };
}

test('synthetic fixtures cover mail, reading, podcast, and note with zero real domains', () => {
  const kinds = new Set(DEMO_ITEMS.map((i) => i.kind));
  for (const kind of VALID_KINDS) {
    assert.ok(kinds.has(kind), `Missing fixture kind: ${kind}`);
  }
  for (const item of DEMO_ITEMS) {
    assert.ok(item.id && item.title && item.gist && item.body);
    if (item.authorHandle) {
      assert.match(
        item.authorHandle,
        /\.example\.(org|com)$/,
        `Fixture handle must use synthetic .example domain: ${item.authorHandle}`,
      );
    }
  }
});

test('demo adapter implements replaceable contract, persists locally, and declares non-live mode', async () => {
  const storage = createMemoryStorage();
  const adapter = assertAdapter(createDemoAdapter({ storage }));

  const info = adapter.getInfo();
  assert.equal(info.mode, 'demo');
  assert.equal(info.isLive, false);

  const snap1 = await adapter.load();
  assert.equal(snap1.items.length, DEMO_ITEMS.length);

  // Mutating returned snapshot must not corrupt adapter state
  snap1.items[0].title = 'Mutated in caller';
  const snap2 = await adapter.load();
  assert.notEqual(snap2.items[0].title, 'Mutated in caller');

  // Persisting and reloading via a fresh adapter instance sharing storage
  snap2.items[0].saved = !snap2.items[0].saved;
  await adapter.saveItems(snap2.items);

  const adapterReloaded = createDemoAdapter({ storage });
  const snap3 = await adapterReloaded.load();
  assert.equal(snap3.items[0].saved, snap2.items[0].saved);

  // Reset restores original synthetic fixtures
  const resetSnap = await adapterReloaded.reset();
  assert.equal(resetSnap.items[0].saved, DEMO_ITEMS[0].saved);
});

test('store supports Today grouping, source navigation, filtering, save, done, later, pin, and undo', async () => {
  const storage = createMemoryStorage();
  const adapter = createDemoAdapter({ storage });
  const store = createStore(adapter, { themeStorage: storage });

  await store.init();
  let s = store.getState();
  assert.equal(s.section, 'today');
  assert.ok(s.visibleItems.length > 0);
  assert.ok(s.selectedItem);

  // The legacy grouping supplies pins, priority items, and the remaining queue.
  const groups = groupVisibleItems(s.section, s.statusFilter, s.visibleItems);
  const groupIds = groups.map((g) => g.id);
  assert.ok(groupIds.includes('pinned'));
  assert.ok(groupIds.includes('matters'));
  assert.ok(groupIds.includes('queue'));

  // Navigate through each source section
  for (const sec of SECTIONS) {
    store.setSection(sec.id);
    const cur = store.getState();
    assert.equal(cur.section, sec.id);
    if (['mail', 'reading', 'podcast', 'note'].includes(sec.id)) {
      assert.ok(cur.visibleItems.every((i) => i.kind === sec.id));
    } else if (sec.id === 'saved') {
      assert.ok(cur.visibleItems.every((i) => i.saved));
    }
  }

  // Save + Undo flow on a mail item
  store.setSection('mail');
  const mailItem = store.getState().visibleItems.find((i) => i.id === 'mail-class-trip');
  assert.ok(mailItem);
  assert.equal(mailItem.saved, false);

  store.toggleSave(mailItem.id);
  assert.equal(store.getState().items.find((i) => i.id === mailItem.id).saved, true);
  assert.equal(store.getState().canUndo, true);
  assert.equal(store.getState().toast.canUndo, true);

  store.undo();
  assert.equal(store.getState().items.find((i) => i.id === mailItem.id).saved, false);

  // Done + Later + Pin + multi-step Undo
  store.toggleDone(mailItem.id);
  assert.equal(store.getState().items.find((i) => i.id === mailItem.id).status, 'done');
  store.undo();
  assert.equal(store.getState().items.find((i) => i.id === mailItem.id).status, 'active');

  store.toggleLater(mailItem.id);
  assert.equal(store.getState().items.find((i) => i.id === mailItem.id).status, 'later');
  store.undo();
  assert.equal(store.getState().items.find((i) => i.id === mailItem.id).status, 'active');

  store.togglePin(mailItem.id);
  assert.equal(store.getState().items.find((i) => i.id === mailItem.id).pinned, true);
  store.undo();
  assert.equal(store.getState().items.find((i) => i.id === mailItem.id).pinned, false);
});

test('notes creation, editing, per-item notes, and search filtering work with undo', async () => {
  const storage = createMemoryStorage();
  const store = createStore(createDemoAdapter({ storage }), { themeStorage: storage });
  await store.init();

  // Create a new local note
  store.setSection('note');
  const beforeCount = store.getState().items.length;
  const noteId = store.createNote({
    title: 'Pack for coastal walk',
    body: 'Bring thermos and map.',
    pin: true,
  });
  assert.equal(store.getState().items.length, beforeCount + 1);
  assert.equal(store.getState().selectedId, noteId);

  // Edit note content
  store.updateNoteContent(noteId, {
    title: 'Pack for coastal walk (updated)',
    body: 'Bring thermos, map, and rain shell.',
  });
  assert.match(store.getState().items.find((i) => i.id === noteId).body, /rain shell/);

  // Undo edit, then undo creation
  store.undo();
  assert.doesNotMatch(store.getState().items.find((i) => i.id === noteId).body, /rain shell/);
  store.undo();
  assert.equal(store.getState().items.length, beforeCount);

  // Per-item personal note + search finds it
  store.setSection('today');
  store.saveUserNote('read-quiet-software', 'Mention calm undo in demo notes');
  store.setQuery('calm undo');
  assert.equal(store.getState().visibleItems.length, 1);
  assert.equal(store.getState().visibleItems[0].id, 'read-quiet-software');
});

test('podcast simulated local playback controls advance, seek, skip, and clamp safely', async () => {
  const storage = createMemoryStorage();
  const store = createStore(createDemoAdapter({ storage }), { themeStorage: storage });
  await store.init();

  store.setSection('podcast');
  const podId = 'pod-patient-pour';
  store.selectItem(podId);

  store.seekPodcast(podId, 100);
  assert.equal(store.getState().items.find((i) => i.id === podId).positionSec, 100);

  store.skipPodcast(podId, 30);
  assert.equal(store.getState().items.find((i) => i.id === podId).positionSec, 130);

  store.togglePodcastPlay(podId);
  assert.equal(store.getState().podcast.playingId, podId);
  store.cyclePodcastSpeed(); // 1.25x
  store.tickPodcast(4); // +5s
  assert.equal(store.getState().items.find((i) => i.id === podId).positionSec, 135);

  store.seekPodcast(podId, -50);
  assert.equal(store.getState().items.find((i) => i.id === podId).positionSec, 0);
});

test('keyboard shortcuts respect Counterphase grammar and strict typing guard', async () => {
  const storage = createMemoryStorage();
  const store = createStore(createDemoAdapter({ storage }), { themeStorage: storage });
  await store.init();

  assert.equal(isTypingTarget({ tagName: 'INPUT' }), true);
  assert.equal(isTypingTarget({ tagName: 'TEXTAREA' }), true);
  assert.equal(isTypingTarget({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(isTypingTarget({ tagName: 'BODY' }), false);

  let searchFocused = false;
  const hooks = {
    focusSearch: () => {
      searchFocused = true;
    },
    focusNote: () => {},
    blurActive: () => {},
  };

  // Typing inside an input must NOT trigger archive/section shortcuts
  const initialId = store.getState().selectedId;
  const handledWhileTyping = handleKeydown(
    { key: 'e', target: { tagName: 'INPUT' } },
    store,
    hooks,
  );
  assert.equal(handledWhileTyping, false);
  assert.equal(store.getState().items.find((i) => i.id === initialId).status, 'active');

  // Outside input: J moves selection down, K moves back up
  handleKeydown({ key: 'j', target: { tagName: 'BODY' } }, store, hooks);
  const secondId = store.getState().selectedId;
  assert.notEqual(secondId, initialId);
  handleKeydown({ key: 'k', target: { tagName: 'BODY' } }, store, hooks);
  assert.equal(store.getState().selectedId, initialId);

  // Number keys switch sources
  handleKeydown({ key: '2', target: { tagName: 'BODY' } }, store, hooks);
  assert.equal(store.getState().section, 'mail');

  // B saves, Z undoes
  const mailId = store.getState().selectedId;
  const wasSaved = store.getState().items.find((i) => i.id === mailId).saved;
  handleKeydown({ key: 'b', target: { tagName: 'BODY' } }, store, hooks);
  assert.equal(store.getState().items.find((i) => i.id === mailId).saved, !wasSaved);
  handleKeydown({ key: 'z', target: { tagName: 'BODY' } }, store, hooks);
  assert.equal(store.getState().items.find((i) => i.id === mailId).saved, wasSaved);

  // Slash focuses search
  handleKeydown({ key: '/', target: { tagName: 'BODY' } }, store, hooks);
  assert.equal(searchFocused, true);

  // Enter opens mobile detail, Escape closes it
  handleKeydown({ key: 'Enter', target: { tagName: 'BODY' } }, store, hooks);
  assert.equal(store.getState().mobileDetailOpen, true);
  handleKeydown({ key: 'Escape', target: { tagName: 'BODY' } }, store, hooks);
  assert.equal(store.getState().mobileDetailOpen, false);
});

test('XSS escaping, time formatting, zero external services, and local HTTP serving smoke test', async () => {
  assert.equal(escapeHtml('<script>"a&b"</script>'), '&lt;script&gt;&quot;a&amp;b&quot;&lt;/script&gt;');
  assert.equal(formatTime(130), '2:10');
  assert.equal(formatTime(0), '0:00');

  // Verify zero external URLs (http:// or https://) in shipped HTML/CSS/JS runtime assets
  const isShipped = (name) => /\.(?:js|css)$/.test(name);
  const runtimeFiles = [
    'index.html',
    'styles.css',
    ...(await fs.readdir(path.join(WEB_ROOT, 'src'), { recursive: true })).filter(isShipped).map((name) => path.join('src', name)),
    'customization/catalogue.json',
    'customization/example.json',
  ];
  for (const rel of runtimeFiles) {
    let content = await fs.readFile(path.join(WEB_ROOT, rel), 'utf8');
    // The one exception: a YouTube video that the person plays. The demo has none, and its page does not allow it.
    if (rel === path.join('src', 'player', 'youtube.js')) content = content.replace("'https://www.youtube-nocookie.com'", '');
    // Where the links to report a problem or ask for a feature lead. Nothing is loaded from there.
    if (rel === path.join('src', 'shared', 'updates.js')) content = content.replace("'https://github.com/counterphase-app/counterphase'", '');
    // Where the person makes an app password. Nothing is loaded from there.
    if (rel === path.join('src', 'shared', 'mailHelp.js')) {
      for (const link of ['https://myaccount.google.com/apppasswords', 'https://myaccount.google.com/signinoptions/twosv', 'https://account.apple.com/account/manage']) content = content.replace(`'${link}'`, '');
    }
    // Canonical X post addresses are validated locally. The original loads only by request.
    if (rel === path.join('src', 'shared', 'xPost.js')) {
      for (const literal of [
        '`https://x.com/<handle>/status/<id>`',
        '`https://x.com/i/web/status/<id>`',
        'return `https://x.com/i/web/status/${parts[3]}`;',
        'return `https://x.com/i/web/status/${parts[2]}`;',
        'return `https://x.com/${parts[0]}/status/${parts[2]}`;',
      ]) content = content.replace(literal, '');
    }
    // A link the person may follow, and plain text describing accepted link schemes.
    if (rel === path.join('src', 'places', 'settings', 'grokUsage.js')) content = content.replace('href="https://console.x.ai/"', '');
    if (rel === path.join('src', 'places', 'mail', 'bodyEditor.js')) {
      content = content.replace("'Enter a web address beginning with https:// or http://.'", '');
    }
    assert.doesNotMatch(
      content,
      /https?:\/\/(?!127\.0\.0\.1|localhost)/i,
      `Unexpected external URL in ${rel}`,
    );
  }

  // Verify static server serves index.html, styles.css, and src/main.js cleanly
  const server = createStaticServer(WEB_ROOT);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const checks = [
      ['/', 'text/html'],
      ['/styles.css', 'text/css'],
      ['/src/frame/shell.css', 'text/css'],
      ['/src/main.js', 'text/javascript'],
      ['/src/adapter/demoAdapter.js', 'text/javascript'],
      ['/src/adapter/snapshotImport.js', 'text/javascript'],
      ['/src/adapter/snapshotAdapter.js', 'text/javascript'],
      ['/src/state/customization.js', 'text/javascript'],
      ['/src/state/interests.js', 'text/javascript'],
      ['/src/state/stagedProposal.js', 'text/javascript'],
      ['/customization/catalogue.json', 'application/json'],
      ['/customization/example.json', 'application/json'],
    ];
    for (const [urlPath, expectedMime] of checks) {
      const res = await fetch(`http://127.0.0.1:${port}${urlPath}`);
      assert.equal(res.status, 200, `Expected 200 for ${urlPath}`);
      assert.match(res.headers.get('content-type') || '', new RegExp(expectedMime));
    }
    const missing = await fetch(`http://127.0.0.1:${port}/does-not-exist`);
    assert.equal(missing.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('snapshot importer parses real CounterphaseSync golden snapshots cleanly', { skip: REPO_ONLY_SKIP }, async () => {
  const briefRaw = await fs.readFile(path.join(SYNC_GOLDEN_DIR, 'brief-v1.json'), 'utf8');
  const briefSnap = parseCounterphaseSnapshot(briefRaw, { fileName: 'brief-v1.json' });
  assert.equal(briefSnap.format, 'brief-snapshot');
  assert.equal(briefSnap.greeting, 'Good morning, Alex');
  assert.ok(briefSnap.items.some((i) => i.kind === 'mail' && i.title === 'Venue' && i.priority === 'lifted'));
  assert.ok(briefSnap.items.some((i) => i.kind === 'mail' && i.title === 'Shipped'));
  assert.ok(briefSnap.items.some((i) => i.kind === 'note' && i.title === 'Design review'));
  assert.ok(briefSnap.items.some((i) => i.kind === 'note' && i.title === 'Renew insurance'));
  assert.ok(briefSnap.items.some((i) => i.kind === 'note' && i.title === 'Which train?'));

  const phase0Raw = await fs.readFile(path.join(SYNC_GOLDEN_DIR, 'brief-snapshot-phase0.json'), 'utf8');
  const phase0Snap = parseCounterphaseSnapshot(phase0Raw, { fileName: 'brief-snapshot-phase0.json' });
  assert.equal(phase0Snap.format, 'brief-snapshot');
  assert.equal(phase0Snap.greeting, 'Good morning, Alex');

  const mailRaw = await fs.readFile(path.join(SYNC_GOLDEN_DIR, 'mail-v1.json'), 'utf8');
  const mailSnap = parseCounterphaseSnapshot(mailRaw, { fileName: 'mail-v1.json' });
  assert.equal(mailSnap.format, 'mail-snapshot');
  assert.equal(mailSnap.items.length, 3);
  assert.equal(mailSnap.items.filter((i) => i.kind === 'mail').length, 3);
  assert.equal(mailSnap.items[0].priority, 'lifted');
  assert.match(mailSnap.items[0].body, /pick one of the two by Friday/);

  const readingRaw = await fs.readFile(path.join(SYNC_GOLDEN_DIR, 'reading-v1.json'), 'utf8');
  const readingSnap = parseCounterphaseSnapshot(readingRaw, { fileName: 'reading-v1.json' });
  assert.equal(readingSnap.format, 'reading-snapshot');
  assert.equal(readingSnap.items.length, 2);
  const article = readingSnap.items.find((i) => i.title === 'Quiet mornings');
  assert.ok(article);
  assert.equal(article.saved, true);
  assert.equal(article.readTimeLabel, '6 min read');
  assert.equal(article.sourceUrl, 'https://example.com/a');
});

test('snapshot importer parses counterphase-snapshot-1 bundle, deduplicates mail, and drops secret/unknown cards', () => {
  const bundle = {
    format: 'counterphase-snapshot-1',
    schema: 1,
    exportedAt: 1796370000000,
    source: "Alex's Mac",
    brief: {
      composed: 1796370000000,
      device: 'mac-1',
      greeting: 'Good morning, Alex',
      mail: [
        {
          id: 'dup-mail',
          from: 'Sam Rivera',
          subject: 'Venue',
          line: 'Brief copy',
          place: 'needsYou',
          received: 1796369400000,
          needsReply: true,
          unread: true,
        },
      ],
      questions: [
        {
          id: 'q-ok',
          agent: 'Trip planner',
          question: 'Pick train?',
          choices: ['08:12', '09:40'],
          asked: 1796369700000,
          kind: 'question',
        },
        {
          id: 'q-sec',
          agent: 'Vault helper',
          question: 'Enter passphrase',
          asked: 1796369700000,
          kind: 'secret',
          detail: 'MUST-NOT-RENDER',
        },
      ],
      outThere: ['read-picked'],
    },
    mail: {
      composed: 1796370000000,
      device: 'mac-1',
      needsYou: [
        {
          id: 'dup-mail',
          from: 'Sam Rivera',
          subject: 'Venue',
          line: 'MailSnapshot richer copy',
          excerpt: 'Could you pick one by Friday?',
          place: 'needsYou',
          received: 1796369400000,
          needsReply: true,
          unread: true,
        },
      ],
      worthReading: [],
      held: [],
      heldTotal: 4,
    },
    reading: {
      composed: 1796370000000,
      device: 'mac-1',
      items: [
        {
          id: 'read-picked',
          kind: 'article',
          shelf: 'feeds',
          title: 'Calm tools',
          source: 'Slow Notes',
          gist: 'Short essay.',
          minutes: 5,
          saved: 1796369000000,
          url: 'https://slownotes.example.org/calm',
        },
        {
          id: 'read-unknown',
          kind: 'article',
          shelf: 'unknown',
          title: 'Should be skipped',
          source: 'Future shelf',
          saved: 1796369000000,
        },
      ],
    },
  };

  const snap = parseCounterphaseSnapshot(JSON.stringify(bundle), { fileName: 'bundle.json' });
  assert.equal(snap.format, 'counterphase-snapshot-1');
  assert.equal(snap.greeting, 'Good morning, Alex');
  assert.match(snap.briefDateLabel, /Alex's Mac/);

  // Duplicate mail id deduplicated, preferring MailSnapshot's richer excerpt
  const mailItems = snap.items.filter((i) => i.kind === 'mail');
  assert.equal(mailItems.length, 1);
  assert.match(mailItems[0].body, /pick one by Friday/);

  // Secret agent question dropped; non-secret question kept
  assert.equal(snap.items.some((i) => i.title.includes('passphrase') || i.body.includes('MUST-NOT-RENDER')), false);
  assert.equal(snap.items.some((i) => i.title === 'Pick train?'), true);

  // Unknown shelf dropped; outThere item lifted
  const readingItems = snap.items.filter((i) => i.kind === 'reading');
  assert.equal(readingItems.length, 1);
  assert.equal(readingItems[0].title, 'Calm tools');
  assert.equal(readingItems[0].priority, 'lifted');
});

test('snapshot importer rejects malformed, oversized, encrypted, keyring, settings export, and secret payloads', () => {
  const expectCode = (raw, expectedCode, opts = {}) => {
    assert.throws(
      () => parseCounterphaseSnapshot(raw, opts),
      (err) => err instanceof SnapshotImportError && err.code === expectedCode,
    );
  };

  expectCode('', 'empty_file');
  expectCode('{not-json', 'invalid_json');
  expectCode('[]', 'invalid_root');
  expectCode('{"composed":1796370000000,"items":[]}', 'file_too_large', {
    byteLength: MAX_SNAPSHOT_BYTES + 1,
  });

  // Encrypted CounterphaseSync Envelope
  expectCode(
    JSON.stringify({
      kind: 'brief',
      recordID: 'current',
      schema: 2,
      keyVersion: 1,
      sealedAt: 1796370000000,
      sealed: 'AAAA',
    }),
    'encrypted_envelope',
  );

  // SyncKeyring JSON
  expectCode(
    JSON.stringify({ format: 1, keys: [{ version: 1, key: 'c2VjcmV0' }] }),
    'secret_rejected',
  );

  // Settings / write-log export (`counterphase-export-1`)
  expectCode(
    JSON.stringify({ format: 'counterphase-export-1', exported_at: 1796370000, settings: {} }),
    'settings_export_unsupported',
  );

  // Unsupported format and future schema
  expectCode(
    JSON.stringify({ format: 'unknown-format-9', schema: 1, exportedAt: 1796370000000 }),
    'unsupported_format',
  );
  expectCode(
    JSON.stringify({ format: 'counterphase-snapshot-1', schema: 99, exportedAt: 1796370000000 }),
    'unsupported_schema',
  );

  // Secret-bearing key anywhere in tree
  expectCode(
    JSON.stringify({ composed: 1796370000000, greeting: 'Hi', apiKey: 'sk-synthetic-123' }),
    'secret_rejected',
  );

  // Prototype pollution own property
  expectCode('{"composed":1796370000000,"items":[],"__proto__":{"polluted":true}}', 'unsafe_key');

  // URL sanitization rejects unsafe schemes & embedded credentials
  assert.equal(sanitizeExternalUrl('javascript:alert(1)'), undefined);
  assert.equal(sanitizeExternalUrl('data:text/html,<script>alert(1)</script>'), undefined);
  assert.equal(sanitizeExternalUrl('file:///etc/passwd'), undefined);
  assert.equal(sanitizeExternalUrl('https://user:pass@example.org/private'), undefined);
  assert.equal(sanitizeExternalUrl('https://slownotes.example.org/post'), 'https://slownotes.example.org/post');
});

test('untrusted snapshot HTML/XSS payloads render safely escaped and without unsafe URLs', async () => {
  const storage = createMemoryStorage();
  const store = createStore(createDemoAdapter({ storage }), { themeStorage: storage });
  await store.init();

  const hostile = {
    format: 'counterphase-snapshot-1',
    schema: 1,
    exportedAt: 1796370000000,
    source: '<script>alert("src")</script>',
    brief: {
      composed: 1796370000000,
      device: 'mac-1',
      greeting: '<img src=x onerror=alert(1)>Hello',
      mail: [
        {
          id: '"><script>evil()</script>',
          from: '<b>Attacker</b>',
          subject: '<script>alert("subj")</script>',
          line: 'Summary <svg onload=alert(1)>',
          excerpt: 'Line 1\u0000\u202E\n\n<iframe src="javascript:alert(1)"></iframe>',
          place: 'needsYou',
          received: 1796369400000,
          needsReply: true,
          unread: true,
        },
      ],
    },
    reading: {
      composed: 1796370000000,
      device: 'mac-1',
      items: [
        {
          id: 'r-xss',
          kind: 'article',
          shelf: 'readingList',
          title: 'Safe <script>bad()</script> title',
          source: 'Feed',
          gist: 'Gist',
          saved: 1796369000000,
          url: 'javascript:alert(document.cookie)',
        },
      ],
    },
  };

  const result = await store.importSnapshotText(JSON.stringify(hostile), {
    fileName: '<img src=x onerror=alert(2)>.json',
  });
  assert.equal(result.ok, true);

  const html = renderAppHtml(store.getState());
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /<iframe/i);
  assert.doesNotMatch(html, /<img\b/i);
  assert.doesNotMatch(html, /<svg[^>]+onload/i);
  assert.doesNotMatch(html, /href=["']?\s*javascript:/i);
  assert.equal(html.includes('\u0000'), false);
  assert.equal(html.includes('\u202E'), false);
  assert.match(html, /&lt;script&gt;/);
  store.setSection('mail');
  const mailHtml = renderAppHtml(store.getState());
  assert.match(mailHtml, /&lt;svg onload=alert\(1\)&gt;/);
  assert.doesNotMatch(mailHtml, /<script|<iframe|<img\b|<svg[^>]+onload|href=["']?\s*javascript:/i);
  store.setSection('today');

  // Reading item with javascript: URL must have its sourceUrl stripped
  const readingItem = store.getState().items.find((i) => i.kind === 'reading');
  assert.equal(readingItem.sourceUrl, undefined);
});

test('snapshot mode stays strictly in memory, isolates local demo actions, never overwrites demo, and returns cleanly to demo', { skip: REPO_ONLY_SKIP }, async () => {
  const storage = createMemoryStorage();
  const demoAdapter = createDemoAdapter({ storage });
  const store = createStore(demoAdapter, { themeStorage: storage });
  await store.init();

  // Mutate demo state so localStorage has distinct user demo data before import
  store.toggleSave('mail-class-trip');
  store.saveUserNote('mail-class-trip', 'Demo note kept across snapshot');
  const demoStorageBefore = storage.getItem('counterphase.web.demo.items.v1');
  assert.ok(demoStorageBefore);
  assert.match(demoStorageBefore, /Demo note kept across snapshot/);

  // Create a mock browser File object (browser File API shape)
  const mailGolden = await fs.readFile(path.join(SYNC_GOLDEN_DIR, 'mail-v1.json'), 'utf8');
  const mockFile = {
    name: 'mail-v1.json',
    size: Buffer.byteLength(mailGolden, 'utf8'),
    async text() {
      return mailGolden;
    },
  };

  const imported = await store.importSnapshotFile(mockFile);
  assert.equal(imported.ok, true);
  assert.equal(imported.count, 3);

  let state = store.getState();
  assert.equal(state.isSnapshotMode, true);
  assert.equal(state.isReadOnly, true);
  assert.equal(state.info.mode, 'snapshot');
  assert.equal(state.items.length, 3);

  // Snapshot adapter itself implements contract and never persists
  const snapAdapter = assertAdapter(createSnapshotAdapter(parseCounterphaseSnapshot(mailGolden)));
  assert.equal(snapAdapter.getInfo().readOnly, true);

  // Demo storage must be completely untouched and contain ZERO imported snapshot strings
  const storageDuring = storage.getItem('counterphase.web.demo.items.v1');
  assert.equal(storageDuring, demoStorageBefore);
  assert.doesNotMatch(storageDuring, /The Weekly Field Notes/);

  // Rendered snapshot UI shows banner & Return to demo, and isolates local demo action controls
  const snapHtml = renderAppHtml(state);
  assert.match(snapHtml, /Local snapshot · Read-only in memory/);
  assert.match(snapHtml, /data-action="return-to-demo"/);
  assert.doesNotMatch(snapHtml, /data-action="reset-demo"/);
  assert.doesNotMatch(snapHtml, /data-action="done"/);
  assert.doesNotMatch(snapHtml, /data-action="later"/);
  assert.doesNotMatch(snapHtml, /data-action="save"/);
  assert.doesNotMatch(snapHtml, /data-action="pin"/);
  assert.doesNotMatch(snapHtml, /data-action="add-item-note"/);

  // Attempting local demo mutations via store API or keyboard shortcuts must be isolated (no-ops)
  const firstId = state.items[0].id;
  store.toggleDone(firstId);
  store.toggleLater(firstId);
  store.toggleSave(firstId);
  store.togglePin(firstId);
  store.saveUserNote(firstId, 'Should not stick');
  assert.equal(store.createNote({ title: 'Blocked', body: 'Blocked' }), null);
  await store.resetDemo();

  assert.equal(handleKeydown({ key: 'e', target: { tagName: 'BODY' } }, store), false);
  assert.equal(handleKeydown({ key: 'l', target: { tagName: 'BODY' } }, store), false);
  assert.equal(handleKeydown({ key: 'b', target: { tagName: 'BODY' } }, store), false);
  assert.equal(handleKeydown({ key: 'p', target: { tagName: 'BODY' } }, store), false);
  assert.equal(handleKeydown({ key: 'n', target: { tagName: 'BODY' } }, store), false);
  assert.equal(handleKeydown({ key: 'z', target: { tagName: 'BODY' } }, store), false);

  // Navigation still works in read-only snapshot mode
  assert.equal(handleKeydown({ key: 'j', target: { tagName: 'BODY' } }, store), true);
  assert.notEqual(store.getState().selectedId, firstId);

  // Snapshot items remain unchanged and demo storage remains untouched
  assert.equal(store.getState().items.length, 3);
  assert.equal(store.getState().items[0].status, 'active');
  assert.equal(store.getState().items[0].saved, false);
  assert.equal(store.getState().items[0].userNote, '');
  assert.equal(storage.getItem('counterphase.web.demo.items.v1'), demoStorageBefore);

  // Failed import does not corrupt current state
  const badRes = await store.importSnapshotText('{"apiKey":"nope"}', { fileName: 'bad.json' });
  assert.equal(badRes.ok, false);
  assert.ok(store.getState().snapshotError);
  assert.equal(store.getState().items.length, 3);
  store.clearSnapshotError();
  assert.equal(store.getState().snapshotError, null);

  // Return to demo restores untouched demo state and clears snapshot
  const returned = await store.returnToDemo();
  assert.equal(returned, true);
  state = store.getState();
  assert.equal(state.isSnapshotMode, false);
  assert.equal(state.isReadOnly, false);
  assert.equal(state.info.mode, 'demo');
  assert.equal(state.items.length, DEMO_ITEMS.length);
  const restoredMail = state.items.find((i) => i.id === 'mail-class-trip');
  assert.equal(restoredMail.saved, true);
  assert.equal(restoredMail.userNote, 'Demo note kept across snapshot');
  assert.equal(state.items.some((i) => i.author === 'The Weekly Field Notes'), false);
});

test('deterministic topic interest matching avoids false substrings, scores precisely, and enforces caps/dedup', () => {
  // Normalization: trims, collapses whitespace, strips control chars, deduplicates case-insensitively, caps at MAX_INTERESTS
  const normalized = normalizeInterestsList([
    '  Design ',
    'design',
    'Quiet   Software\u0000',
    '---',
    '',
    'coffee',
    'compost',
    'harbour',
    'rituals',
    'extra-over-cap',
  ]);
  assert.deepEqual(normalized, [
    'Design',
    'Quiet Software',
    'coffee',
    'compost',
    'harbour',
    'rituals',
  ]);
  assert.equal(normalized.length, MAX_INTERESTS);

  // Whole-word precision: "art" must NOT match "tart" ("pear tart") or "Starting"
  const dinnerMail = DEMO_ITEMS.find((i) => i.id === 'mail-dinner-saturday');
  const swimMail = DEMO_ITEMS.find((i) => i.id === 'mail-swim-gala');
  assert.equal(matchItemAgainstInterests(dinnerMail, ['art']), null);
  assert.equal(matchItemAgainstInterests(swimMail, ['art']), null);

  // Multi-word topic matches title even when words are separated in the same field
  const compostPod = DEMO_ITEMS.find((i) => i.id === 'pod-compost-myths');
  const compostMatch = matchItemAgainstInterests(compostPod, ['winter compost']);
  assert.ok(compostMatch);
  assert.equal(compostMatch.score, 4); // title weight
  assert.match(compostMatch.explanation, /Matches "winter compost" in title/);

  // Exact repeatability across calls and zero mutation of input item
  const beforeJson = JSON.stringify(DEMO_ITEMS);
  const run1 = computeInterestMatches(DEMO_ITEMS, ['Design', 'coffee', 'compost']);
  const run2 = computeInterestMatches(DEMO_ITEMS, ['Design', 'coffee', 'compost']);
  assert.deepEqual([...run1.entries()], [...run2.entries()]);
  assert.equal(JSON.stringify(DEMO_ITEMS), beforeJson);
});

test('Today surfaces matching items below Pinned and Matters now with strict deduplication, filter preservation, and reversible remove/reset', async () => {
  const storage = createMemoryStorage();
  const store = createStore(createDemoAdapter({ storage }), {
    themeStorage: storage,
    interestStorage: storage,
  });
  await store.init();

  // Capture original Pinned and Matters now orders before adding any interests
  const baseline = store.getState();
  const baselineGroups = groupVisibleItems(
    baseline.section,
    baseline.statusFilter,
    baseline.visibleItems,
    baseline.interestMatchesById,
  );
  const baselinePinnedIds = baselineGroups.find((g) => g.id === 'pinned').items.map((i) => i.id);
  const baselineMattersIds = baselineGroups.find((g) => g.id === 'matters').items.map((i) => i.id);

  // Add topics matching:
  // - Pinned item (note-weekend-errands: "coffee", "harbour")
  // - Lifted/urgent item (read-quiet-software: "Design")
  // - Normal active items (pod-compost-myths: "compost", note-web-client-ideas: "Design", mail-harbour-dental: "harbour")
  // - Deferred ('later') item (read-ferry-notes: "harbour") -> MUST stay hidden under active filter!
  assert.equal(store.addInterest('compost').ok, true);
  assert.equal(store.addInterest('Design').ok, true);
  assert.equal(store.addInterest('harbour').ok, true);
  assert.equal(store.addInterest('coffee').ok, true);

  // Duplicate case-insensitive add rejected cleanly
  assert.deepEqual(store.addInterest('  DESIGN  '), { ok: false, added: [], reason: 'duplicate' });

  const state = store.getState();
  const groups = groupVisibleItems(
    state.section,
    state.statusFilter,
    state.visibleItems,
    state.interestMatchesById,
  );
  const groupIds = groups.map((g) => g.id);
  assert.deepEqual(groupIds, ['pinned', 'matters', 'interests', 'queue']);

  // 1. Pinned and Matters now priorities & exact orders are strictly preserved
  assert.deepEqual(
    groups.find((g) => g.id === 'pinned').items.map((i) => i.id),
    baselinePinnedIds,
  );
  assert.deepEqual(
    groups.find((g) => g.id === 'matters').items.map((i) => i.id),
    baselineMattersIds,
  );

  // 2. Normal matching items surface in 'interests' in deterministic score order:
  //    pod-compost-myths (title match = 4), note-web-client-ideas (tag match = 3), mail-harbour-dental (source/author = 2)
  const surfacedIds = groups.find((g) => g.id === 'interests').items.map((i) => i.id);
  assert.deepEqual(surfacedIds, ['pod-compost-myths', 'note-web-client-ideas', 'mail-harbour-dental']);

  // 3. Strict deduplication across all groups: every visible item appears exactly once
  const allGroupedIds = groups.flatMap((g) => g.items.map((i) => i.id));
  assert.equal(allGroupedIds.length, state.visibleItems.length);
  assert.equal(new Set(allGroupedIds).size, allGroupedIds.length);
  assert.deepEqual(allGroupedIds, state.visibleItems.map((i) => i.id));

  // Pinned & lifted items that also matched an interest are NOT duplicated into 'interests'
  assert.equal(surfacedIds.includes('note-weekend-errands'), false);
  assert.equal(surfacedIds.includes('read-quiet-software'), false);
  assert.equal(surfacedIds.includes('pod-patient-pour'), false);

  // 4. Active status filter is preserved: 'later' item (read-ferry-notes) does NOT appear in Active Today
  assert.equal(allGroupedIds.includes('read-ferry-notes'), false);
  store.setStatusFilter('later');
  assert.equal(store.getState().visibleItems.some((i) => i.id === 'read-ferry-notes'), true);
  store.setStatusFilter('active');

  // Search filter still narrows items cleanly
  store.setQuery('compost');
  assert.deepEqual(
    store.getState().visibleItems.map((i) => i.id),
    ['pod-compost-myths'],
  );
  store.setQuery('');

  // 5. Keyboard J/K walks in exact grouped visual order and Escape closes interests editor
  store.toggleInterestsEditor(true);
  assert.equal(store.getState().interestsEditorOpen, true);
  assert.equal(handleKeydown({ key: 'Escape', target: { tagName: 'BODY' } }, store), true);
  assert.equal(store.getState().interestsEditorOpen, false);

  // Rendered HTML includes control, precise Why this? explanations, and XSS-safe escaping
  store.addInterest('<script>alert(1)</script>');
  const html = renderAppHtml(store.getState());
  assert.match(html, /For your interests/);
  assert.equal(state.interestMatchesById.get('pod-compost-myths').explanation, 'Matches "compost" in title and body');
  assert.match(html, /Matches your interest in compost\./);
  assert.doesNotMatch(html, /<script/i);
  store.openSetting('you.topics');
  assert.match(renderAppHtml(store.getState()), /Your content\. Your algorithm\.[\s\S]*&lt;script&gt;/);
  store.setSection('today');

  // 6. Reversible remove & reset via undoInterests()
  assert.equal(store.removeInterest('<script>alert(1)</script>'), true);
  assert.equal(store.removeInterest('compost'), true);
  assert.equal(store.getState().interests.includes('compost'), false);
  assert.equal(store.undoInterests(), true);
  assert.equal(store.getState().interests.includes('compost'), true);

  const beforeReset = [...store.getState().interests];
  assert.equal(store.resetInterests(), true);
  assert.deepEqual(store.getState().interests, []);
  assert.equal(store.getState().canUndoInterests, true);
  assert.equal(store.undoInterests(), true);
  assert.deepEqual(store.getState().interests, beforeReset);
});

test('demo interests persist separately while snapshot interests stay session-only, clear on exit/reimport, and never mutate imported content', async () => {
  const demoItemStorage = createMemoryStorage();
  let interestWrites = 0;
  let interestRemovals = 0;
  const rawInterestMap = new Map();
  const spyInterestStorage = {
    getItem(k) {
      return rawInterestMap.has(k) ? rawInterestMap.get(k) : null;
    },
    setItem(k, v) {
      interestWrites += 1;
      rawInterestMap.set(k, String(v));
    },
    removeItem(k) {
      interestRemovals += 1;
      rawInterestMap.delete(k);
    },
  };

  const store = createStore(createDemoAdapter({ storage: demoItemStorage }), {
    themeStorage: createMemoryStorage(),
    interestStorage: spyInterestStorage,
  });
  await store.init();

  // Add demo interests: persisted ONLY under DEMO_INTERESTS_STORAGE_KEY, demo items storage untouched
  assert.equal(store.addInterest('Design').ok, true);
  assert.equal(store.addInterest('compost').ok, true);
  assert.equal(demoItemStorage.getItem('counterphase.web.demo.items.v1'), null);
  assert.deepEqual(JSON.parse(spyInterestStorage.getItem(DEMO_INTERESTS_STORAGE_KEY)), [
    'Design',
    'compost',
  ]);

  // Fresh demo store sharing interestStorage restores demo preferences cleanly
  const reloadedStore = createStore(createDemoAdapter({ storage: demoItemStorage }), {
    themeStorage: createMemoryStorage(),
    interestStorage: spyInterestStorage,
  });
  await reloadedStore.init();
  assert.deepEqual(reloadedStore.getState().interests, ['Design', 'compost']);

  // Import first synthetic snapshot with lifted + normal items
  const snap1 = {
    format: 'counterphase-snapshot-1',
    schema: 1,
    exportedAt: 1796370000000,
    source: "Alex's Mac",
    mail: {
      composed: 1796370000000,
      device: 'mac-1',
      needsYou: [
        {
          id: 'snap-urgent',
          from: 'Sam Rivera',
          subject: 'Confirm venue by noon',
          line: 'Needs an answer today.',
          place: 'needsYou',
          received: 1796369400000,
          needsReply: true,
          unread: true,
        },
      ],
      worthReading: [
        {
          id: 'snap-normal-alpha',
          from: 'Harbour Club',
          subject: 'Monthly bulletin',
          line: 'General club announcements.',
          place: 'worthReading',
          received: 1796369300000,
          needsReply: false,
          unread: false,
        },
        {
          id: 'snap-normal-beta',
          from: 'Field Botany',
          subject: 'Alpine botanical garden notes',
          line: 'Seasonal alpine plants and seed swaps.',
          place: 'worthReading',
          received: 1796369200000,
          needsReply: false,
          unread: false,
        },
      ],
      held: [],
      heldTotal: 0,
    },
  };

  const writesBeforeSnap = interestWrites;
  const removalsBeforeSnap = interestRemovals;
  const res1 = await store.importSnapshotText(JSON.stringify(snap1), { fileName: 'snap-1.json' });
  assert.equal(res1.ok, true);

  // Demo interests MUST NOT leak into snapshot mode
  assert.deepEqual(store.getState().interests, []);
  const importedItemsBefore = JSON.stringify(store.getState().items);

  // Set session-only interests in snapshot mode
  assert.equal(store.addInterest('alpine').ok, true);
  let snapState = store.getState();
  assert.deepEqual(snapState.interests, ['alpine']);

  // Matching normal item surfaces below Matters now without mutating imported items
  const snapGroups = groupVisibleItems(
    snapState.section,
    snapState.statusFilter,
    snapState.visibleItems,
    snapState.interestMatchesById,
  );
  assert.deepEqual(
    snapGroups.map((g) => g.id),
    ['matters', 'interests', 'queue'],
  );
  assert.equal(snapGroups.find((g) => g.id === 'matters').items[0].title, 'Confirm venue by noon');
  assert.equal(
    snapGroups.find((g) => g.id === 'interests').items[0].title,
    'Alpine botanical garden notes',
  );
  assert.equal(JSON.stringify(snapState.items), importedItemsBefore);

  // Rendered snapshot UI shows why, and that topics only last for this session
  const snapHtml = renderAppHtml(snapState);
  assert.match(snapHtml, /Matches &quot;alpine&quot; in title and summary/);
  store.openSetting('you.topics');
  assert.match(renderAppHtml(store.getState()), /Session only/);
  store.setSection('today');

  // Reversible remove/reset works in snapshot mode without touching storage or items
  assert.equal(store.resetInterests(), true);
  assert.deepEqual(store.getState().interests, []);
  assert.equal(store.undoInterests(), true);
  assert.deepEqual(store.getState().interests, ['alpine']);
  assert.equal(JSON.stringify(store.getState().items), importedItemsBefore);

  // ZERO storage writes/removals occurred during snapshot mode!
  assert.equal(interestWrites, writesBeforeSnap);
  assert.equal(interestRemovals, removalsBeforeSnap);
  assert.equal(demoItemStorage.getItem('counterphase.web.demo.items.v1'), null);

  // Failed re-import must NOT corrupt current snapshot session interests
  const failedImport = await store.importSnapshotText('{"apiKey":"bad"}', { fileName: 'bad.json' });
  assert.equal(failedImport.ok, false);
  assert.deepEqual(store.getState().interests, ['alpine']);

  // Re-importing another valid snapshot MUST clear session interests & snapshot undo stack
  const res2 = await store.importSnapshotText(JSON.stringify(snap1), { fileName: 'snap-2.json' });
  assert.equal(res2.ok, true);
  assert.deepEqual(store.getState().interests, []);
  assert.equal(store.getState().canUndoInterests, false);

  // Add another session interest before exit, then Return to demo -> clears session interest & restores demo interests
  assert.equal(store.addInterest('botanical').ok, true);
  assert.deepEqual(store.getState().interests, ['botanical']);
  assert.equal(interestWrites, writesBeforeSnap);

  assert.equal(await store.returnToDemo(), true);
  assert.deepEqual(store.getState().interests, ['Design', 'compost']);
  assert.equal(store.getState().interests.includes('botanical'), false);
  assert.equal(store.getState().canUndoInterests, false);
  assert.deepEqual(JSON.parse(spyInterestStorage.getItem(DEMO_INTERESTS_STORAGE_KEY)), [
    'Design',
    'compost',
  ]);
});

test('machine-readable customization catalogue and example match runtime allowlists and validate cleanly', async () => {
  const catalogueRaw = await fs.readFile(
    path.join(WEB_ROOT, 'customization', 'catalogue.json'),
    'utf8',
  );
  const catalogue = JSON.parse(catalogueRaw);

  assert.equal(catalogue.format, CUSTOMIZATION_FORMAT);
  assert.equal(catalogue.version, CUSTOMIZATION_VERSION);
  assert.equal(catalogue.constraints.maxBytes, MAX_CONFIG_BYTES);
  assert.equal(catalogue.constraints.maxInterests, MAX_INTERESTS);
  assert.equal(catalogue.constraints.maxInterestLength, MAX_INTEREST_LENGTH);
  assert.equal(catalogue.constraints.strictAllowlist, true);

  assert.deepEqual(catalogue.defaults.sections, [...DEFAULT_SECTION_IDS]);
  assert.equal(catalogue.defaults.theme, DEFAULT_THEME_ID);
  assert.deepEqual(catalogue.defaults.interests, []);

  assert.deepEqual(
    catalogue.catalogues.sections.map((s) => s.id),
    SECTIONS.map((s) => s.id),
  );
  assert.deepEqual(
    catalogue.catalogues.themes.map((t) => t.id),
    Object.keys(THEME_LABELS),
  );
  assert.deepEqual(catalogue.fields.sections.enum, SECTIONS.map((s) => s.id));
  assert.deepEqual(catalogue.fields.theme.enum, Object.keys(THEME_LABELS));

  // Example JSON parses cleanly through the strict validator
  const exampleRaw = await fs.readFile(
    path.join(WEB_ROOT, 'customization', 'example.json'),
    'utf8',
  );
  const parsed = parseCustomizationConfig(exampleRaw);
  assert.equal(parsed.format, CUSTOMIZATION_FORMAT);
  assert.equal(parsed.version, CUSTOMIZATION_VERSION);
  assert.deepEqual(parsed.sections, ['today', 'reading', 'mail', 'saved']);
  assert.equal(parsed.theme, 'mocha');
  assert.deepEqual(parsed.interests, ['quiet software', 'design', 'harbour']);
});

test('agent customization review/apply, persistence, stable routing/keyboard numbering, undo, and reset work in demo mode', async () => {
  const itemStorage = createMemoryStorage();
  const themeStorage = createMemoryStorage();
  const interestStorage = createMemoryStorage();
  const customizationStorage = createMemoryStorage();

  const store = createStore(createDemoAdapter({ storage: itemStorage }), {
    themeStorage,
    interestStorage,
    customizationStorage,
  });
  await store.init();

  // Sensible defaults on first load
  let state = store.getState();
  assert.deepEqual(state.visibleSectionIds, [...DEFAULT_SECTION_IDS]);
  assert.deepEqual(
    state.visibleSections.map((s) => `${s.shortcut}:${s.id}`),
    ['1:today', '2:mail', '3:reading', '4:podcast', '5:note', '6:saved'],
  );
  assert.equal(state.theme, 'computer');
  assert.deepEqual(state.interests, []);
  assert.equal(state.isCustomized, false);

  // Navigate to Podcasts (which the incoming config will hide)
  store.setSection('podcast');
  assert.equal(store.getState().section, 'podcast');

  // Cannot apply before explicit review
  assert.equal(store.applyCustomization().ok, false);

  // Open modal and review a custom agent config via File API shape
  assert.equal(store.toggleCustomization(true), true);
  const customJson = JSON.stringify({
    format: 'counterphase-web-config-1',
    version: 1,
    title: 'Reading focus',
    summary: 'Put Reading first, keep Today and Saved, use Graphite.',
    sections: ['reading', 'today', 'saved'],
    theme: 'graphite',
    interests: ['design', 'harbour'],
  });
  const mockConfigFile = {
    name: 'reading-focus.json',
    size: Buffer.byteLength(customJson, 'utf8'),
    async text() {
      return customJson;
    },
  };

  const slowRead = store.reviewCustomizationFile(mockConfigFile);
  store.setCustomizationDraft('newer edit');
  assert.equal((await slowRead).code, 'superseded');
  assert.equal(store.getState().customizationDraftText, 'newer edit');
  assert.equal(store.getState().customizationReview, null);
  const dismissedRead = store.reviewCustomizationFile(mockConfigFile);
  store.toggleCustomization(false);
  assert.equal((await dismissedRead).code, 'superseded');
  assert.equal(store.getState().customizationOpen, false);

  store.toggleCustomization(true);
  const reviewed = await store.reviewCustomizationFile(mockConfigFile);
  assert.equal(reviewed.ok, true);
  assert.equal(reviewed.diff.hasChanges, true);
  assert.equal(reviewed.diff.changes.length, 3);
  assert.match(reviewed.diff.notes[0], /Podcasts.*switch to Brief/i);

  // Review alone MUST NOT mutate applied layout, theme, or storage
  assert.deepEqual(store.getState().visibleSectionIds, [...DEFAULT_SECTION_IDS]);
  assert.equal(store.getState().theme, 'computer');
  assert.deepEqual(store.getState().interests, []);
  assert.equal(customizationStorage.getItem(DEMO_SECTIONS_STORAGE_KEY), null);

  // Review modal HTML shows validated summary and Apply button
  const reviewHtml = renderAppHtml(store.getState());
  assert.match(reviewHtml, /Reading focus/);
  assert.match(reviewHtml, /data-action="apply-customization"/);
  assert.match(reviewHtml, /Same as this device → Graphite/);

  // Explicit Apply applies sections, theme, interests, persists locally, and falls back active section safely
  const applied = store.applyCustomization();
  assert.equal(applied.ok, true);
  assert.equal(applied.changed, true);

  state = store.getState();
  assert.equal(state.customizationOpen, false);
  assert.equal(state.isCustomized, true);
  assert.equal(state.canUndoCustomization, true);
  assert.deepEqual(state.visibleSectionIds, ['reading', 'today', 'saved']);
  assert.deepEqual(
    state.visibleSections.map((s) => `${s.shortcut}:${s.id}`),
    ['1:reading', '2:today', '3:saved'],
  );
  // Previously active 'podcast' was hidden -> deterministic fallback to 'today'
  assert.equal(state.section, 'today');
  assert.equal(state.theme, 'graphite');
  assert.deepEqual(state.interests, ['design', 'harbour']);

  // Stable routing: attempting to route to a hidden section is ignored
  store.setSection('podcast');
  assert.equal(store.getState().section, 'today');

  // Stable keyboard numbering: 1 -> Feed with the articles, 2 -> Brief, 3 -> Saved; 4..6 ignored (never routes to hidden)
  assert.equal(handleKeydown({ key: '1', target: { tagName: 'BODY' } }, store), true);
  assert.equal(store.getState().section, 'feed');
  assert.equal(handleKeydown({ key: '3', target: { tagName: 'BODY' } }, store), true);
  assert.equal(store.getState().section, 'saved');
  assert.equal(handleKeydown({ key: '4', target: { tagName: 'BODY' } }, store), false);
  assert.equal(store.getState().section, 'saved');
  assert.equal(handleKeydown({ key: '6', target: { tagName: 'BODY' } }, store), false);
  assert.equal(store.getState().section, 'saved');

  // Rendered sidebar, mobile nav, and shortcuts modal reflect exact customized sections & 1-3 range
  store.toggleShortcuts(true);
  const customHtml = renderAppHtml(store.getState());
  assert.match(customHtml, /<kbd>1<\/kbd><\/dt><dd>Feed<[\s\S]*<kbd>2<\/kbd><\/dt><dd>Brief<[\s\S]*<kbd>3<\/kbd><\/dt><dd>Saved</);
  assert.doesNotMatch(customHtml, /<kbd>4<\/kbd>/);
  assert.doesNotMatch(customHtml, /data-section="podcast"/);
  assert.doesNotMatch(customHtml, /data-section="mail"/);
  assert.match(customHtml, /data-action="undo-customization"/);
  store.toggleShortcuts(false);

  // Partial config (omitting sections & interests) updates ONLY theme, preserving sections & interests
  const partialReview = store.reviewCustomization(
    JSON.stringify({
      format: 'counterphase-web-config-1',
      version: 1,
      theme: 'black',
    }),
  );
  assert.equal(partialReview.ok, true);
  assert.deepEqual(
    partialReview.diff.changes.map((c) => c.field),
    ['theme'],
  );
  assert.equal(store.applyCustomization().ok, true);
  assert.equal(store.getState().theme, 'black');
  assert.deepEqual(store.getState().visibleSectionIds, ['reading', 'today', 'saved']);
  assert.deepEqual(store.getState().interests, ['design', 'harbour']);

  // Persistence: a fresh demo store sharing storage restores sections, theme, and interests
  const reloaded = createStore(createDemoAdapter({ storage: itemStorage }), {
    themeStorage,
    interestStorage,
    customizationStorage,
  });
  await reloaded.init();
  assert.deepEqual(reloaded.getState().visibleSectionIds, ['reading', 'today', 'saved']);
  assert.equal(reloaded.getState().theme, 'black');
  assert.deepEqual(reloaded.getState().interests, ['design', 'harbour']);

  // Corrupted persisted section storage falls back cleanly to sensible defaults
  const brokenStorage = createMemoryStorage();
  brokenStorage.setItem(DEMO_SECTIONS_STORAGE_KEY, JSON.stringify(['nonexistent', 'today']));
  const fallbackStore = createStore(createDemoAdapter({ storage: createMemoryStorage() }), {
    themeStorage: createMemoryStorage(),
    interestStorage: createMemoryStorage(),
    customizationStorage: brokenStorage,
  });
  await fallbackStore.init();
  assert.deepEqual(fallbackStore.getState().visibleSectionIds, [...DEFAULT_SECTION_IDS]);
  assert.deepEqual(normalizeSavedSectionIds('not-an-array'), [...DEFAULT_SECTION_IDS]);

  // Multi-step Undo reverts theme-only change, then reverts full layout back to defaults
  assert.equal(store.undoCustomization(), true);
  assert.equal(store.getState().theme, 'graphite');
  assert.deepEqual(store.getState().visibleSectionIds, ['reading', 'today', 'saved']);

  assert.equal(store.undoCustomization(), true);
  assert.deepEqual(store.getState().visibleSectionIds, [...DEFAULT_SECTION_IDS]);
  assert.equal(store.getState().theme, 'computer');
  assert.deepEqual(store.getState().interests, []);
  assert.equal(store.getState().isCustomized, false);

  // Re-apply config without Today while on Today -> deterministic fallback to first visible section ('mail')
  store.setSection('today');
  const noTodayReview = store.reviewCustomization(
    JSON.stringify({
      format: 'counterphase-web-config-1',
      version: 1,
      sections: ['mail', 'saved'],
      theme: 'mocha',
      interests: ['coffee'],
    }),
  );
  assert.equal(noTodayReview.ok, true);
  assert.ok(noTodayReview.diff.notes.some((n) => /Brief.*switch to Mail/i.test(n)));
  assert.ok(noTodayReview.diff.notes.some((n) => /Brief is hidden/i.test(n)));
  assert.equal(store.applyCustomization().ok, true);
  assert.equal(store.getState().section, 'mail');

  assert.equal(store.resetCustomization(), true);
  assert.deepEqual(store.getState().visibleSectionIds, [...DEFAULT_SECTION_IDS]);
  assert.equal(store.getState().theme, 'computer');
  assert.deepEqual(store.getState().interests, []);
  assert.equal(store.getState().canUndoCustomization, true);

  // Even Reset defaults is undoable
  assert.equal(store.undoCustomization(), true);
  assert.deepEqual(store.getState().visibleSectionIds, ['mail', 'saved']);
  assert.equal(store.getState().theme, 'mocha');
  assert.deepEqual(store.getState().interests, ['coffee']);

  // Escape closes customization modal cleanly (even when focus is on a modal input/select)
  store.toggleCustomization(true);
  assert.equal(store.getState().customizationOpen, true);
  // While modal is open, background single-key shortcuts do not leak to the feed
  assert.equal(handleKeydown({ key: '1', target: { tagName: 'BODY' } }, store), false);
  assert.equal(handleKeydown({ key: ' ', target: { tagName: 'BUTTON' } }, store), false);
  assert.equal(handleKeydown({ key: 'Enter', target: { tagName: 'BUTTON' } }, store), false);
  assert.equal(handleKeydown({ key: 'Escape', target: { tagName: 'INPUT' } }, store), true);
  assert.equal(store.getState().customizationOpen, false);
});

test('demo native layout controls reuse live section/theme UI with reversible storage, collapsed Advanced JSON, and keyboard safety', async () => {
  const itemStorage = createMemoryStorage();
  const themeStorage = createMemoryStorage();
  const interestStorage = createMemoryStorage();
  const customizationStorage = createMemoryStorage();

  const store = createStore(createDemoAdapter({ storage: itemStorage }), {
    themeStorage,
    interestStorage,
    customizationStorage,
  });
  await store.init();

  // The dialog in the demo only looks at a layout from an agent. The list in Settings arranges the menu.
  assert.equal(store.toggleCustomization(true), true);
  let modalHtml = renderAppHtml(store.getState());
  assert.match(modalHtml, /Layout from your agent/);
  assert.match(modalHtml, /<details id="customization-advanced" class="customization-advanced"\s*>/);
  assert.doesNotMatch(modalHtml, /<details id="customization-advanced" class="customization-advanced" open>/);

  // Toggling Advanced opens manual JSON form; closing modal resets Advanced to collapsed
  assert.equal(store.toggleCustomizationAdvanced(true), true);
  assert.match(
    renderAppHtml(store.getState()),
    /<details id="customization-advanced" class="customization-advanced" open>/,
  );
  store.toggleCustomization(false);
  assert.equal(store.getState().customizationAdvancedOpen, false);
  store.toggleCustomization(true);

  // Reorder Reading up, hide Podcasts, and switch theme via native controls -> persisted & reversible
  assert.equal(store.setLayoutSections(['reading', 'today', 'mail', 'podcast', 'note', 'saved']).ok, true);
  assert.deepEqual(store.getState().visibleSectionIds, [
    'reading',
    'today',
    'mail',
    'podcast',
    'note',
    'saved',
  ]);
  assert.deepEqual(JSON.parse(customizationStorage.getItem(DEMO_SECTIONS_STORAGE_KEY)), [
    'reading',
    'today',
    'mail',
    'podcast',
    'note',
    'saved',
  ]);

  assert.equal(store.setLayoutSections(['reading', 'today', 'mail', 'note', 'saved']).ok, true);
  assert.equal(store.getState().visibleSectionIds.includes('podcast'), false);
  assert.equal(store.setTheme('mocha', { recordUndo: true }), true);
  assert.equal(store.getState().theme, 'mocha');
  assert.equal(store.getState().isCustomized, true);
  assert.equal(store.getState().canUndoCustomization, true);

  // Fresh store sharing storage restores native demo section order & theme
  const reloaded = createStore(createDemoAdapter({ storage: itemStorage }), {
    themeStorage,
    interestStorage,
    customizationStorage,
  });
  await reloaded.init();
  assert.deepEqual(reloaded.getState().visibleSectionIds, ['reading', 'today', 'mail', 'note', 'saved']);
  assert.equal(reloaded.getState().theme, 'mocha');

  // Undo reverts theme, then restores Podcasts
  assert.equal(store.undoCustomization(), true);
  assert.equal(store.getState().theme, 'computer');
  assert.equal(store.undoCustomization(), true);
  assert.equal(store.getState().visibleSectionIds.includes('podcast'), true);

  // Cannot hide the last remaining demo section
  assert.equal(store.setLayoutSections(['reading']).ok, true);
  assert.equal(store.setLayoutSections([]).ok, false);
  store.openSetting('modules.list');
  assert.match(renderAppHtml(store.getState()), /id="module-feeds"[^>]*aria-checked="true"[^>]* disabled/);

  // Reset defaults restores all 6 sections and removes custom storage key; undo restores previous state
  assert.equal(store.resetCustomization(), true);
  assert.deepEqual(store.getState().visibleSectionIds, [...DEFAULT_SECTION_IDS]);
  assert.equal(customizationStorage.getItem(DEMO_SECTIONS_STORAGE_KEY), null);
  assert.equal(store.undoCustomization(), true);
  assert.deepEqual(store.getState().visibleSectionIds, ['reading']);

  // Invalid manual JSON opens Advanced automatically so validation error is visible
  store.toggleCustomizationAdvanced(false);
  const badRes = store.reviewCustomization('{broken');
  assert.equal(badRes.ok, false);
  assert.equal(store.getState().customizationAdvancedOpen, true);
  assert.match(
    renderAppHtml(store.getState()),
    /<details id="customization-advanced" class="customization-advanced" open>/,
  );
});

test('customization parser strictly rejects malformed, oversized, unknown-field, secret, and unsafe payloads and escapes XSS', async () => {
  const expectError = (raw, expectedCode, opts = {}) => {
    assert.throws(
      () => parseCustomizationConfig(raw, opts),
      (err) => err instanceof CustomizationConfigError && err.code === expectedCode,
    );
  };

  expectError('', 'empty_config');
  expectError('   ', 'empty_config');
  expectError('{broken json', 'invalid_json');
  expectError('[]', 'invalid_root');
  expectError('"hello"', 'invalid_root');
  expectError('{"format":"counterphase-web-config-1","version":1,"theme":"mocha"}', 'config_too_large', {
    byteLength: MAX_CONFIG_BYTES + 1,
  });

  // Prototype pollution keys rejected
  expectError(
    '{"format":"counterphase-web-config-1","version":1,"theme":"mocha","__proto__":{"polluted":true}}',
    'unsafe_key',
  );
  expectError(
    '{"format":"counterphase-web-config-1","version":1,"constructor":{}}',
    'unsafe_key',
  );

  // Disallowed / secret / CSS / script / URL fields rejected by strict allowlist
  expectError(
    JSON.stringify({ format: 'counterphase-web-config-1', version: 1, theme: 'mocha', apiKey: 'sk-123' }),
    'unknown_field',
  );
  expectError(
    JSON.stringify({ format: 'counterphase-web-config-1', version: 1, theme: 'mocha', customCss: 'body{}' }),
    'unknown_field',
  );
  expectError(
    JSON.stringify({ format: 'counterphase-web-config-1', version: 1, theme: 'mocha', script: 'alert(1)' }),
    'unknown_field',
  );
  expectError(
    JSON.stringify({ format: 'counterphase-web-config-1', version: 1, theme: 'mocha', endpoint: 'https://evil.example' }),
    'unknown_field',
  );

  // Format and version checks
  expectError(JSON.stringify({ format: 'wrong-format', version: 1, theme: 'mocha' }), 'unsupported_format');
  expectError(JSON.stringify({ format: 'counterphase-web-config-1', version: 2, theme: 'mocha' }), 'unsupported_version');
  expectError(JSON.stringify({ format: 'counterphase-web-config-1', version: '1', theme: 'mocha' }), 'unsupported_version');

  // Must include at least one configurable field
  expectError(JSON.stringify({ format: 'counterphase-web-config-1', version: 1, title: 'No settings' }), 'empty_changes');

  // Sections validation
  expectError(JSON.stringify({ format: 'counterphase-web-config-1', version: 1, sections: 'today' }), 'invalid_sections');
  expectError(JSON.stringify({ format: 'counterphase-web-config-1', version: 1, sections: [] }), 'empty_sections');
  expectError(JSON.stringify({ format: 'counterphase-web-config-1', version: 1, sections: ['today', 'inbox'] }), 'invalid_section_id');
  expectError(JSON.stringify({ format: 'counterphase-web-config-1', version: 1, sections: ['today', 'today'] }), 'duplicate_section_id');

  // Theme validation
  expectError(JSON.stringify({ format: 'counterphase-web-config-1', version: 1, theme: 'neon' }), 'invalid_theme');

  // Interests validation
  expectError(JSON.stringify({ format: 'counterphase-web-config-1', version: 1, interests: 'design' }), 'invalid_interests');
  expectError(
    JSON.stringify({
      format: 'counterphase-web-config-1',
      version: 1,
      interests: ['a', 'b', 'c', 'd', 'e', 'f', 'g'],
    }),
    'too_many_interests',
  );
  expectError(JSON.stringify({ format: 'counterphase-web-config-1', version: 1, interests: ['---'] }), 'invalid_interest_item');
  expectError(
    JSON.stringify({ format: 'counterphase-web-config-1', version: 1, interests: ['Design', 'design'] }),
    'duplicate_interest',
  );
  expectError(
    JSON.stringify({ format: 'counterphase-web-config-1', version: 1, title: 42, theme: 'light' }),
    'invalid_title',
  );

  // XSS payloads in title, summary, and interests are strictly escaped when rendered in review UI
  const store = createStore(createDemoAdapter({ storage: createMemoryStorage() }), {
    themeStorage: createMemoryStorage(),
    interestStorage: createMemoryStorage(),
    customizationStorage: createMemoryStorage(),
  });
  await store.init();
  store.toggleCustomization(true);
  const xssRes = store.reviewCustomization(
    JSON.stringify({
      format: 'counterphase-web-config-1',
      version: 1,
      title: '<script>alert("t")</script>',
      summary: '<img src=x onerror=alert(1)>',
      interests: ['<b>bold</b>'],
    }),
  );
  assert.equal(xssRes.ok, true);
  const html = renderAppHtml(store.getState());
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /<img\b/i);
  assert.match(html, /&lt;script&gt;alert\(&quot;t&quot;\)&lt;\/script&gt;/);

  // Diff helper reports no changes when config matches current state
  const sameDiff = diffCustomization(
    { sections: [...DEFAULT_SECTION_IDS], theme: 'light', interests: [], activeSection: 'today' },
    parseCustomizationConfig(
      JSON.stringify({ format: 'counterphase-web-config-1', version: 1, theme: 'light' }),
    ),
  );
  assert.equal(sameDiff.hasChanges, false);
});

test('snapshot mode stays strictly isolated from agent customization and never persists snapshot preferences', { skip: REPO_ONLY_SKIP }, async () => {
  const createSpyStorage = () => {
    const map = new Map();
    let writes = 0;
    let removals = 0;
    return {
      get writes() {
        return writes;
      },
      get removals() {
        return removals;
      },
      getItem(k) {
        return map.has(k) ? map.get(k) : null;
      },
      setItem(k, v) {
        writes += 1;
        map.set(k, String(v));
      },
      removeItem(k) {
        removals += 1;
        map.delete(k);
      },
    };
  };

  const itemStorage = createSpyStorage();
  const themeStorage = createSpyStorage();
  const interestStorage = createSpyStorage();
  const customizationStorage = createSpyStorage();

  const store = createStore(createDemoAdapter({ storage: itemStorage }), {
    themeStorage,
    interestStorage,
    customizationStorage,
  });
  await store.init();

  // Apply a demo customization first
  assert.equal(store.loadCustomizationExample().ok, true);
  assert.equal(store.applyCustomization().ok, true);
  assert.deepEqual(store.getState().visibleSectionIds, ['today', 'reading', 'mail', 'saved']);
  assert.equal(store.getState().theme, 'mocha');
  assert.deepEqual(store.getState().interests, ['quiet software', 'design', 'harbour']);

  // Open customization modal before snapshot import to verify it closes on import
  store.toggleCustomization(true);
  assert.equal(store.getState().customizationOpen, true);

  const itemWritesBefore = itemStorage.writes;
  const themeWritesBefore = themeStorage.writes;
  const interestWritesBefore = interestStorage.writes;
  const customWritesBefore = customizationStorage.writes;
  const customRemovalsBefore = customizationStorage.removals;

  // Import a real golden snapshot
  const mailGolden = await fs.readFile(path.join(SYNC_GOLDEN_DIR, 'mail-v1.json'), 'utf8');
  const imported = await store.importSnapshotText(mailGolden, { fileName: 'mail-v1.json' });
  assert.equal(imported.ok, true);

  // Snapshot mode MUST use full canonical sections (1..6), empty interests, closed modal, and hide customization UI
  const snapState = store.getState();
  assert.equal(snapState.isSnapshotMode, true);
  assert.deepEqual(snapState.visibleSectionIds, [...DEFAULT_SECTION_IDS]);
  assert.deepEqual(
    snapState.visibleSections.map((s) => `${s.shortcut}:${s.id}`),
    ['1:today', '2:mail', '3:reading', '4:podcast', '5:note', '6:saved'],
  );
  assert.deepEqual(snapState.interests, []);
  assert.equal(snapState.customizationOpen, false);
  assert.equal(snapState.isCustomized, false);
  assert.equal(snapState.canUndoCustomization, false);

  const snapHtml = renderAppHtml(snapState);
  assert.doesNotMatch(snapHtml, /data-action="toggle-customization"/);
  assert.doesNotMatch(snapHtml, /customization-modal/);

  // All customization operations are blocked in snapshot mode
  assert.equal(store.toggleCustomization(true), false);
  assert.equal(store.setLayoutSections(['today']).ok, false);
  assert.equal(store.loadCustomizationExample().ok, false);
  assert.equal(
    store.reviewCustomization(
      JSON.stringify({ format: 'counterphase-web-config-1', version: 1, sections: ['today'] }),
    ).ok,
    false,
  );
  assert.equal(store.applyCustomization().ok, false);
  assert.equal(store.undoCustomization(), false);
  assert.equal(store.resetCustomization(), false);

  // Changing theme and interests in snapshot mode works in memory ONLY and NEVER persists to storage
  store.setTheme('black');
  assert.equal(store.getState().theme, 'black');
  assert.equal(store.addInterest('field').ok, true);
  assert.deepEqual(store.getState().interests, ['field']);

  assert.equal(itemStorage.writes, itemWritesBefore);
  assert.equal(themeStorage.writes, themeWritesBefore);
  assert.equal(interestStorage.writes, interestWritesBefore);
  assert.equal(customizationStorage.writes, customWritesBefore);
  assert.equal(customizationStorage.removals, customRemovalsBefore);

  // Returning to demo discards snapshot theme/interests and cleanly restores demo customization
  assert.equal(await store.returnToDemo(), true);
  const restored = store.getState();
  assert.equal(restored.isSnapshotMode, false);
  assert.deepEqual(restored.visibleSectionIds, ['today', 'reading', 'mail', 'saved']);
  assert.equal(restored.theme, 'mocha');
  assert.deepEqual(restored.interests, ['quiet software', 'design', 'harbour']);
  assert.equal(restored.isCustomized, true);
  assert.equal(themeStorage.writes, themeWritesBefore);
  assert.equal(customizationStorage.writes, customWritesBefore);
});
