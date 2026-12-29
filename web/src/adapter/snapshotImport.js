/**
 * Strict, offline validator and mapper for user-selected Counterphase local snapshot files.
 *
 * Supported real Counterphase formats (matching `Packages/ToplineKit/Sources/CounterphaseSync/`):
 *   1. `counterphase-snapshot-1` (`LocalSnapshotExport` bundle wrapping `brief`, `mail`, `reading`)
 *   2. Standalone `BriefSnapshot` JSON (`brief-v1.json`, `brief-snapshot-phase0.json`)
 *   3. Standalone `MailSnapshot` JSON (`mail-v1.json`)
 *   4. Standalone `ReadingSnapshot` JSON (`reading-v1.json`)
 *
 * Security boundaries:
 *   - Strictly synchronous/pure in-memory parsing — zero network, zero storage writes.
 *   - Refuses oversized files, sealed encrypted envelopes, keyrings, secret-bearing fields,
 *     and `counterphase-export-1` settings/write-log exports with clear user messages.
 *   - Sanitises untrusted text, drops `.secret` agent cards, allowlists UI tones/enums,
 *     and accepts only credential-free `http:` / `https:` URLs.
 */
import { initialsOf } from '../shared/initials.js';


export const SNAPSHOT_BUNDLE_FORMAT = 'counterphase-snapshot-1';
export const SUPPORTED_BUNDLE_SCHEMA = 1;
export const MAX_SNAPSHOT_BYTES = 5 * 1024 * 1024; // 5 MiB
export const MAX_IMPORT_ITEMS = 500;
const MAX_JSON_DEPTH = 12;
const MAX_RAW_ARRAY_LENGTH = 5000;
const MAX_TREE_NODES = 25000;

const ALLOWED_AVATAR_TONES = new Set(['amber', 'teal', 'violet', 'blue', 'coral', 'green', 'rose']);
const ALLOWED_CHIP_TONES = new Set(['amber', 'teal', 'violet', 'blue', 'coral', 'green', 'grey']);
const POLLUTION_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SECRET_KEY_NAMES = new Set([
  'password',
  'passwd',
  'secret',
  'apikey',
  'api_key',
  'accesstoken',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'privatekey',
  'private_key',
  'keyring',
  'authtoken',
  'auth_token',
  'bearer',
  'sessiontoken',
  'session_token',
  'clientsecret',
  'client_secret',
  'passphrase',
]);

export class SnapshotImportError extends Error {
  /**
   * @param {string} message
   * @param {string} code
   */
  constructor(message, code) {
    super(message);
    this.name = 'SnapshotImportError';
    this.code = code;
  }
}

/**
 * Parse, validate, sanitise, and map a user-selected Counterphase snapshot JSON string
 * into an in-memory `AdapterSnapshot`.
 *
 * @param {string} rawText
 * @param {{ fileName?: string, byteLength?: number }} [options]
 * @returns {{
 *   format: 'counterphase-snapshot-1' | 'brief-snapshot' | 'mail-snapshot' | 'reading-snapshot',
 *   formatLabel: string,
 *   fileName: string,
 *   sourceLabel: string,
 *   greeting: string,
 *   briefDateLabel: string,
 *   atAGlance: string,
 *   items: import('./contract.js').CounterphaseItem[],
 *   truncated: boolean,
 * }}
 */
export function parseCounterphaseSnapshot(rawText, options = {}) {
  const fileName = cleanSingleLine(options.fileName || 'snapshot.json', 120) || 'snapshot.json';

  if (typeof options.byteLength === 'number' && options.byteLength > MAX_SNAPSHOT_BYTES) {
    throw new SnapshotImportError(
      `File is too large (${formatBytes(options.byteLength)}). Local snapshot imports are limited to ${formatBytes(MAX_SNAPSHOT_BYTES)}.`,
      'file_too_large',
    );
  }

  if (typeof rawText !== 'string' || rawText.trim().length === 0) {
    throw new SnapshotImportError('The selected file is empty. Choose a Counterphase JSON snapshot.', 'empty_file');
  }

  const utf8Bytes = new TextEncoder().encode(rawText).byteLength;
  if (utf8Bytes > MAX_SNAPSHOT_BYTES) {
    throw new SnapshotImportError(
      `File is too large (${formatBytes(utf8Bytes)}). Local snapshot imports are limited to ${formatBytes(MAX_SNAPSHOT_BYTES)}.`,
      'file_too_large',
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new SnapshotImportError(
      'Could not read JSON from this file. Choose a valid Counterphase snapshot (.json) file.',
      'invalid_json',
    );
  }

  if (!isPlainObject(parsed)) {
    throw new SnapshotImportError(
      'Snapshot JSON must be an object. Choose a Counterphase snapshot (.json) file.',
      'invalid_root',
    );
  }

  inspectObjectSafety(parsed);

  // Explicit rejections for known non-snapshot Counterphase files
  if (isSealedEnvelope(parsed)) {
    throw new SnapshotImportError(
      'Encrypted Counterphase sync envelopes cannot be imported in the browser (encryption keys stay on your Mac). Export a local snapshot instead.',
      'encrypted_envelope',
    );
  }

  if (isKeyringPayload(parsed)) {
    throw new SnapshotImportError(
      'Refused to import: keyring files contain encryption keys and must never be loaded in the browser.',
      'secret_rejected',
    );
  }

  if (parsed.format === 'counterphase-export-1') {
    throw new SnapshotImportError(
      'This is a Counterphase settings and write-log export (counterphase-export-1), which contains no mail or reading items. Choose a Counterphase snapshot JSON file.',
      'settings_export_unsupported',
    );
  }

  // Detect supported Counterphase snapshot format
  const detected = detectFormat(parsed);
  const { brief, mail, reading, exportedAtMs, sourceDevice } = extractSections(parsed, detected);

  const mapped = mapSectionsToItems({ brief, mail, reading });
  const timestampMs =
    exportedAtMs ??
    finiteNumber(brief?.composed) ??
    finiteNumber(mail?.composed) ??
    finiteNumber(reading?.composed) ??
    null;

  const sourceName =
    cleanSingleLine(sourceDevice || brief?.device || mail?.device || reading?.device || '', 60) || '';

  const isLive = Boolean(options.isLive);
  const greeting =
    cleanSingleLine(brief?.greeting || '', 140) ||
    (isLive
      ? 'Live Counterphase reader'
      : detected.format === 'mail-snapshot'
        ? 'Imported mail snapshot'
        : detected.format === 'reading-snapshot'
          ? 'Imported reading snapshot'
          : 'Imported Counterphase snapshot');

  const datePart = timestampMs !== null ? formatEpochMsDate(timestampMs) : isLive ? 'Live snapshot' : 'Local file';
  const briefDateLabel = [
    datePart,
    sourceName ? `From ${sourceName}` : '',
    isLive ? 'Live from Mac (read-only in memory)' : 'Local snapshot (in memory only)',
  ]
    .filter(Boolean)
    .join(' · ');

  const atAGlance = buildAtAGlance({
    counts: mapped.counts,
    heldCount: Math.max(
      finiteNonNegInt(mail?.heldTotal),
      finiteNonNegInt(brief?.held),
    ),
    truncated: mapped.truncated,
    fileName,
    isLive,
  });

  return {
    format: detected.format,
    formatLabel: detected.label,
    fileName,
    sourceLabel: sourceName,
    greeting,
    briefDateLabel,
    atAGlance,
    items: mapped.items,
    truncated: mapped.truncated,
  };
}

/**
 * Walk parsed JSON tree to enforce depth/size bounds and refuse secret-bearing or
 * prototype-pollution keys anywhere in the payload.
 */
function inspectObjectSafety(root) {
  let visited = 0;

  function walk(node, depth) {
    visited += 1;
    if (visited > MAX_TREE_NODES) {
      throw new SnapshotImportError(
        'Snapshot file is too complex to import safely.',
        'payload_too_complex',
      );
    }
    if (depth > MAX_JSON_DEPTH) {
      throw new SnapshotImportError(
        'Snapshot JSON is nested too deeply to import safely.',
        'payload_too_deep',
      );
    }
    if (Array.isArray(node)) {
      if (node.length > MAX_RAW_ARRAY_LENGTH) {
        throw new SnapshotImportError(
          `Snapshot contains an array larger than ${MAX_RAW_ARRAY_LENGTH} entries.`,
          'array_too_large',
        );
      }
      for (let i = 0; i < node.length; i += 1) {
        walk(node[i], depth + 1);
      }
      return;
    }
    if (node && typeof node === 'object') {
      for (const key of Object.keys(node)) {
        if (POLLUTION_KEYS.has(key)) {
          throw new SnapshotImportError(
            'Refused to import: snapshot contains unsafe property names.',
            'unsafe_key',
          );
        }
        if (SECRET_KEY_NAMES.has(key.toLowerCase())) {
          throw new SnapshotImportError(
            'Refused to import: this file appears to contain credentials, tokens, or secrets.',
            'secret_rejected',
          );
        }
        walk(node[key], depth + 1);
      }
    }
  }

  walk(root, 0);
}

function isSealedEnvelope(obj) {
  return (
    typeof obj.sealed === 'string' &&
    typeof obj.kind === 'string' &&
    typeof obj.keyVersion === 'number'
  );
}

function isKeyringPayload(obj) {
  return (
    obj.format === 1 &&
    Array.isArray(obj.keys) &&
    obj.keys.some((entry) => isPlainObject(entry) && typeof entry.key === 'string')
  );
}

function detectFormat(obj) {
  if ('format' in obj) {
    if (obj.format !== SNAPSHOT_BUNDLE_FORMAT) {
      throw new SnapshotImportError(
        `Unsupported snapshot format "${cleanSingleLine(String(obj.format), 60)}". Expected "${SNAPSHOT_BUNDLE_FORMAT}" or a Counterphase Brief, Mail, or Reading snapshot.`,
        'unsupported_format',
      );
    }
    if (!Number.isInteger(obj.schema) || obj.schema < 1 || obj.schema > SUPPORTED_BUNDLE_SCHEMA) {
      throw new SnapshotImportError(
        `Unsupported snapshot schema version (${cleanSingleLine(String(obj.schema), 24)}). This client supports schema ${SUPPORTED_BUNDLE_SCHEMA}.`,
        'unsupported_schema',
      );
    }
    return { format: SNAPSHOT_BUNDLE_FORMAT, label: 'Counterphase snapshot bundle' };
  }

  if (!isFiniteTimestamp(obj.composed)) {
    throw new SnapshotImportError(
      'Unrecognised JSON format. Choose a Counterphase snapshot bundle (counterphase-snapshot-1) or a Brief, Mail, or Reading snapshot.',
      'unrecognised_format',
    );
  }

  if (isMailSnapshotObject(obj)) {
    return { format: 'mail-snapshot', label: 'MailSnapshot' };
  }
  if (isReadingSnapshotObject(obj)) {
    return { format: 'reading-snapshot', label: 'ReadingSnapshot' };
  }
  if (isBriefSnapshotObject(obj)) {
    return { format: 'brief-snapshot', label: 'BriefSnapshot' };
  }

  throw new SnapshotImportError(
    'Unrecognised Counterphase snapshot structure. Expected BriefSnapshot, MailSnapshot, ReadingSnapshot, or counterphase-snapshot-1.',
    'unrecognised_format',
  );
}

function isMailSnapshotObject(obj) {
  if (!isPlainObject(obj) || !isFiniteTimestamp(obj.composed)) return false;
  return Array.isArray(obj.needsYou) || Array.isArray(obj.worthReading) || Array.isArray(obj.held);
}

function isReadingSnapshotObject(obj) {
  if (!isPlainObject(obj) || !isFiniteTimestamp(obj.composed)) return false;
  return Array.isArray(obj.items);
}

function isBriefSnapshotObject(obj) {
  if (!isPlainObject(obj) || !isFiniteTimestamp(obj.composed)) return false;
  return (
    typeof obj.greeting === 'string' ||
    Array.isArray(obj.mail) ||
    Array.isArray(obj.triage) ||
    Array.isArray(obj.events) ||
    Array.isArray(obj.reminders) ||
    Array.isArray(obj.questions)
  );
}

function extractSections(obj, detected) {
  if (detected.format === SNAPSHOT_BUNDLE_FORMAT) {
    const brief = obj.brief == null ? null : obj.brief;
    const mail = obj.mail == null ? null : obj.mail;
    const reading = obj.reading == null ? null : obj.reading;

    if (brief !== null && !isBriefSnapshotObject(brief)) {
      throw new SnapshotImportError('Invalid "brief" section in counterphase-snapshot-1 file.', 'invalid_section');
    }
    if (mail !== null && !isMailSnapshotObject(mail)) {
      throw new SnapshotImportError('Invalid "mail" section in counterphase-snapshot-1 file.', 'invalid_section');
    }
    if (reading !== null && !isReadingSnapshotObject(reading)) {
      throw new SnapshotImportError('Invalid "reading" section in counterphase-snapshot-1 file.', 'invalid_section');
    }
    if (!brief && !mail && !reading) {
      throw new SnapshotImportError(
        'Snapshot bundle contains no brief, mail, or reading sections.',
        'empty_snapshot',
      );
    }

    return {
      brief,
      mail,
      reading,
      exportedAtMs: isFiniteTimestamp(obj.exportedAt) ? obj.exportedAt : null,
      sourceDevice: typeof obj.source === 'string' ? obj.source : '',
    };
  }

  if (detected.format === 'brief-snapshot') {
    return { brief: obj, mail: null, reading: null, exportedAtMs: null, sourceDevice: '' };
  }
  if (detected.format === 'mail-snapshot') {
    return { brief: null, mail: obj, reading: null, exportedAtMs: null, sourceDevice: '' };
  }
  return { brief: null, mail: null, reading: obj, exportedAtMs: null, sourceDevice: '' };
}

function mapSectionsToItems({ brief, mail, reading }) {
  /** @type {import('./contract.js').CounterphaseItem[]} */
  const items = [];
  const usedIds = new Set();
  const outThereIds = new Set(
    Array.isArray(brief?.outThere)
      ? brief.outThere.filter((v) => typeof v === 'string' && v.trim().length > 0)
      : [],
  );

  let sortOrder = 0;
  let truncated = false;
  const counts = { mail: 0, reading: 0, events: 0, reminders: 0, questions: 0 };

  function pushItem(item, categoryKey) {
    if (items.length >= MAX_IMPORT_ITEMS) {
      truncated = true;
      return;
    }
    items.push(item);
    if (categoryKey in counts) {
      counts[categoryKey] += 1;
    }
  }

  function uniqueId(prefix, rawId) {
    const cleaned = cleanSingleLine(String(rawId ?? ''), 80)
      .replace(/[^a-zA-Z0-9._:-]+/g, '_')
      .replace(/^_+|_+$/g, '');
    const base = `${prefix}:${cleaned || `item-${sortOrder + 1}`}`;
    if (!usedIds.has(base)) {
      usedIds.add(base);
      return base;
    }
    let n = 2;
    while (usedIds.has(`${base}-${n}`)) n += 1;
    const next = `${base}-${n}`;
    usedIds.add(next);
    return next;
  }

  // 1. Collect & deduplicate MailCards (MailSnapshot takes precedence over BriefSnapshot duplicates)
  const mailCardsById = new Map();
  const orderedMailInputs = [];

  if (mail) {
    for (const [list, fallbackPlace] of [
      [mail.needsYou, 'needsYou'],
      [mail.worthReading, 'worthReading'],
      [mail.held, 'held'],
    ]) {
      if (!Array.isArray(list)) continue;
      for (const raw of list) {
        if (!isPlainObject(raw)) continue;
        orderedMailInputs.push({ raw, fallbackPlace });
      }
    }
  }

  if (brief) {
    for (const [list, fallbackPlace] of [
      [brief.mail, 'needsYou'],
      [brief.triage, 'worthReading'],
    ]) {
      if (!Array.isArray(list)) continue;
      for (const raw of list) {
        if (!isPlainObject(raw)) continue;
        orderedMailInputs.push({ raw, fallbackPlace });
      }
    }
  }

  for (const { raw, fallbackPlace } of orderedMailInputs) {
    const rawKey = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : null;
    if (rawKey && mailCardsById.has(rawKey)) {
      continue;
    }
    if (rawKey) mailCardsById.set(rawKey, true);
    const mappedMail = mapMailCard(raw, fallbackPlace, sortOrder, uniqueId);
    sortOrder += 1;
    pushItem(mappedMail, 'mail');
  }

  // 2. Map ReadingSnapshot items (skipping unknown shelves, matching CounterphaseSync.ReadingSnapshot)
  if (reading && Array.isArray(reading.items)) {
    for (const raw of reading.items) {
      if (!isPlainObject(raw)) continue;
      if (raw.shelf === 'unknown') continue;
      const mappedReading = mapReadingItem(raw, outThereIds, sortOrder, uniqueId);
      sortOrder += 1;
      pushItem(mappedReading, 'reading');
    }
  }

  // 3. Map BriefSnapshot contextual cards (non-secret agent questions, events, reminders) as read-only brief notes
  if (brief && Array.isArray(brief.questions)) {
    for (const raw of brief.questions) {
      if (!isPlainObject(raw)) continue;
      // Never surface secret requests in browser view
      if (raw.kind === 'secret') continue;
      const mappedQuestion = mapAgentQuestionCard(raw, sortOrder, uniqueId);
      sortOrder += 1;
      pushItem(mappedQuestion, 'questions');
    }
  }

  if (brief && Array.isArray(brief.events)) {
    for (const raw of brief.events) {
      if (!isPlainObject(raw)) continue;
      const mappedEvent = mapEventCard(raw, sortOrder, uniqueId);
      sortOrder += 1;
      pushItem(mappedEvent, 'events');
    }
  }

  if (brief && Array.isArray(brief.reminders)) {
    for (const raw of brief.reminders) {
      if (!isPlainObject(raw)) continue;
      const mappedReminder = mapReminderCard(raw, sortOrder, uniqueId);
      sortOrder += 1;
      pushItem(mappedReminder, 'reminders');
    }
  }

  return { items, counts, truncated };
}

function mapMailCard(card, fallbackPlace, sortOrder, uniqueId) {
  const place =
    card.place === 'needsYou' || card.place === 'worthReading' || card.place === 'held'
      ? card.place
      : fallbackPlace;

  const author = cleanSingleLine(card.from || '', 120) || 'Unknown sender';
  const title = cleanSingleLine(card.subject || '', 240) || '(No subject)';
  const line = cleanSingleLine(card.line || '', 400);
  const why = cleanSingleLine(card.why || '', 300);
  const excerpt = cleanMultiline(card.excerpt || '', 2000);
  const needsReply = Boolean(card.needsReply);
  const unread = card.unread === undefined ? true : Boolean(card.unread);

  const sourceLabel =
    place === 'needsYou'
      ? 'Mail · Needs you'
      : place === 'worthReading'
        ? 'Mail · Worth reading'
        : place === 'held'
          ? 'Mail · Held back'
          : 'Mail';

  const avatarTone = safeAvatarTone(
    place === 'needsYou' ? 'amber' : place === 'worthReading' ? 'blue' : 'teal',
  );

  const chips = [];
  if (place === 'needsYou') chips.push(safeChip('Needs you', 'coral'));
  else if (place === 'worthReading') chips.push(safeChip('Worth reading', 'violet'));
  else if (place === 'held') chips.push(safeChip('Held back', 'grey'));
  if (needsReply) chips.push(safeChip('Needs reply', 'amber'));
  if (unread) chips.push(safeChip('Unread', 'blue'));
  if (Array.isArray(card.replies) && card.replies.length > 0) {
    const n = Math.min(card.replies.length, 2);
    chips.push(safeChip(n === 1 ? '1 reply draft' : `${n} reply drafts`, 'grey'));
  }

  const body =
    excerpt ||
    line ||
    'Snapshot summary only (full email body stays on your Mac).';

  return {
    id: uniqueId('mail', card.id),
    kind: 'mail',
    sourceLabel,
    author,
    avatarInitials: makeInitials(author, 'M'),
    avatarTone,
    title,
    gist: line || why || 'Imported mail card from Counterphase snapshot.',
    why: why || (needsReply ? 'Needs a reply' : undefined),
    body,
    timestampLabel: isFiniteTimestamp(card.received) ? formatEpochMsShort(card.received) : 'Snapshot',
    sortOrder,
    priority: place === 'needsYou' || needsReply ? 'lifted' : 'normal',
    status: 'active',
    saved: false,
    pinned: false,
    chips: chips.slice(0, 4),
    userNote: '',
  };
}

function mapReadingItem(raw, outThereIds, sortOrder, uniqueId) {
  const shelf =
    raw.shelf === 'readingList' || raw.shelf === 'forYou' || raw.shelf === 'feeds' || raw.shelf === 'x'
      ? raw.shelf
      : 'readingList';
  const kindRaw =
    raw.kind === 'article' || raw.kind === 'video' || raw.kind === 'mail' || raw.kind === 'post'
      ? raw.kind
      : 'article';

  const source = cleanSingleLine(raw.source || '', 120) || shelfDisplayLabel(shelf);
  const handle = cleanSingleLine(raw.handle || '', 120);
  const author = cleanSingleLine(raw.author || '', 120) || handle || source;
  const title = cleanSingleLine(raw.title || '', 240) || 'Untitled reading item';
  const gist = cleanSingleLine(raw.gist || '', 400);
  const why = cleanSingleLine(raw.why || '', 300);
  const text = cleanMultiline(raw.text || '', 20000);
  const minutes = finitePositiveInt(raw.minutes);
  const readTimeLabel = minutes ? `${minutes} min read` : undefined;
  const sourceUrl = sanitizeExternalUrl(raw.url);
  const isOutThere = typeof raw.id === 'string' && outThereIds.has(raw.id);

  const avatarTone = safeAvatarTone(
    shelf === 'readingList' ? 'violet' : shelf === 'forYou' ? 'green' : shelf === 'x' ? 'blue' : 'teal',
  );

  const chips = [];
  if (readTimeLabel) chips.push(safeChip(readTimeLabel, 'blue'));
  chips.push(safeChip(shelfDisplayLabel(shelf), shelf === 'readingList' ? 'violet' : 'teal'));
  if (kindRaw !== 'article') {
    chips.push(safeChip(capitalize(kindRaw), 'grey'));
  }

  const body =
    text ||
    gist ||
    'Snapshot metadata only (offline article text was not included in this snapshot).';

  return {
    id: uniqueId('reading', raw.id),
    kind: 'reading',
    sourceLabel: source,
    author,
    authorHandle: handle || undefined,
    avatarInitials: makeInitials(author || source, 'R'),
    avatarTone,
    title,
    gist: gist || why || `${shelfDisplayLabel(shelf)} item from Counterphase snapshot.`,
    why: why || (isOutThere ? 'Picked in Brief · Out there' : undefined),
    body,
    sourceUrl,
    readTimeLabel,
    timestampLabel: isFiniteTimestamp(raw.saved) ? formatEpochMsShort(raw.saved) : 'Snapshot',
    sortOrder,
    priority: isOutThere || shelf === 'forYou' ? 'lifted' : 'normal',
    status: 'active',
    saved: shelf === 'readingList',
    savedBucket: shelf === 'readingList' ? 'top-picks' : undefined,
    pinned: false,
    chips: chips.slice(0, 4),
    userNote: '',
  };
}

function mapEventCard(raw, sortOrder, uniqueId) {
  const title = cleanSingleLine(raw.title || '', 240) || 'Calendar event';
  const location = cleanSingleLine(raw.location || '', 120);
  const prep = cleanMultiline(raw.prep || '', 4000);
  const rangeLabel = formatEventTimeRange(raw.start, raw.end);

  const chips = [safeChip('Event', 'blue')];
  if (rangeLabel) chips.push(safeChip(rangeLabel, 'teal'));
  if (location) chips.push(safeChip(location, 'grey'));

  const bodyParts = [];
  if (rangeLabel) bodyParts.push(`Time: ${rangeLabel}`);
  if (location) bodyParts.push(`Location: ${location}`);
  if (prep) bodyParts.push(prep);
  if (bodyParts.length === 0) bodyParts.push('Calendar event imported from Brief snapshot.');

  return {
    id: uniqueId('event', raw.id),
    kind: 'note',
    sourceLabel: 'Brief · Calendar',
    author: 'Calendar',
    avatarInitials: 'EV',
    avatarTone: 'blue',
    title,
    gist: [rangeLabel, location].filter(Boolean).join(' · ') || 'Upcoming event from Brief snapshot.',
    why: 'From Brief agenda',
    body: bodyParts.join('\n\n'),
    timestampLabel: isFiniteTimestamp(raw.start) ? formatEpochMsShort(raw.start) : 'Today',
    sortOrder,
    priority: 'normal',
    status: 'active',
    saved: false,
    pinned: false,
    chips: chips.slice(0, 4),
    userNote: '',
  };
}

function mapReminderCard(raw, sortOrder, uniqueId) {
  const title = cleanSingleLine(raw.title || '', 240) || 'Reminder';
  const list = cleanSingleLine(raw.list || '', 80) || 'Reminders';
  const dueLabel = isFiniteTimestamp(raw.due) ? formatEpochMsShort(raw.due) : '';

  const chips = [safeChip('Reminder', 'teal')];
  if (dueLabel) chips.push(safeChip(`Due ${dueLabel}`, 'amber'));

  return {
    id: uniqueId('reminder', raw.id),
    kind: 'note',
    sourceLabel: `Brief · ${list}`,
    author: list,
    avatarInitials: makeInitials(list, 'RM'),
    avatarTone: 'teal',
    title,
    gist: dueLabel ? `Due ${dueLabel} · ${list}` : `Open reminder in ${list}.`,
    body: dueLabel ? `${title}\n\nList: ${list}\nDue: ${dueLabel}` : `${title}\n\nList: ${list}`,
    timestampLabel: dueLabel || 'Reminder',
    sortOrder,
    priority: 'normal',
    status: 'active',
    saved: false,
    pinned: false,
    chips: chips.slice(0, 4),
    userNote: '',
  };
}

function mapAgentQuestionCard(raw, sortOrder, uniqueId) {
  const agent = cleanSingleLine(raw.agent || '', 80) || 'Agent';
  const question = cleanSingleLine(raw.question || '', 240) || 'Waiting question';
  const project = cleanSingleLine(raw.project || '', 80);
  const detail = cleanMultiline(raw.detail || '', 2000);
  const choices = Array.isArray(raw.choices)
    ? raw.choices
        .filter((c) => typeof c === 'string')
        .map((c) => cleanSingleLine(c, 80))
        .filter(Boolean)
        .slice(0, 8)
    : [];

  const isApproval = raw.kind === 'approval';
  const chips = [safeChip(isApproval ? 'Approval (Mac only)' : 'Agent question', 'violet')];
  if (project) chips.push(safeChip(project, 'grey'));

  const bodyParts = [question];
  if (choices.length > 0) {
    bodyParts.push(`Offered choices: ${choices.join(' · ')}`);
  }
  if (detail) {
    bodyParts.push(detail);
  }
  bodyParts.push('Answering or approving agents stays on your Mac.');

  return {
    id: uniqueId('question', raw.id),
    kind: 'note',
    sourceLabel: project ? `Brief · ${agent} (${project})` : `Brief · ${agent}`,
    author: agent,
    avatarInitials: makeInitials(agent, 'AG'),
    avatarTone: 'violet',
    title: question,
    gist:
      choices.length > 0
        ? `${agent} is waiting on your choice (${choices.slice(0, 3).join(', ')}).`
        : `${agent} is waiting on your Mac.`,
    why: isApproval ? 'Approval required on Mac' : 'Waiting on your input',
    body: bodyParts.join('\n\n'),
    timestampLabel: isFiniteTimestamp(raw.asked) ? formatEpochMsShort(raw.asked) : 'Waiting',
    sortOrder,
    priority: 'lifted',
    status: 'active',
    saved: false,
    pinned: false,
    chips: chips.slice(0, 4),
    userNote: '',
  };
}

function buildAtAGlance({ counts, heldCount, truncated, fileName, isLive = false }) {
  const parts = [];
  if (counts.mail > 0) parts.push(`${counts.mail} mail ${counts.mail === 1 ? 'card' : 'cards'}`);
  if (counts.reading > 0) {
    parts.push(`${counts.reading} reading ${counts.reading === 1 ? 'item' : 'items'}`);
  }
  if (counts.events > 0) parts.push(`${counts.events} ${counts.events === 1 ? 'event' : 'events'}`);
  if (counts.reminders > 0) {
    parts.push(`${counts.reminders} ${counts.reminders === 1 ? 'reminder' : 'reminders'}`);
  }
  if (counts.questions > 0) {
    parts.push(`${counts.questions} agent ${counts.questions === 1 ? 'question' : 'questions'}`);
  }

  const summary = isLive
    ? parts.length > 0
      ? `Live snapshot: ${parts.join(', ')} from Counterphase on this Mac.`
      : 'Live snapshot from Counterphase on this Mac is currently empty.'
    : parts.length > 0
      ? `Loaded ${parts.join(', ')} from "${fileName}".`
      : `Loaded an empty Counterphase snapshot from "${fileName}".`;

  const extras = [];
  if (heldCount > 0) extras.push(`${heldCount} held back on Mac`);
  if (truncated) extras.push(`capped at ${MAX_IMPORT_ITEMS} items`);
  extras.push('read-only in browser memory; nothing is saved to browser storage');

  return `${summary} (${extras.join(' · ')}).`;
}

/**
 * Strip ASCII control chars and Unicode bidi overrides, normalize line endings, cap length.
 */
export function cleanMultiline(value, maxLen = 4000) {
  if (typeof value !== 'string') return '';
  const stripped = value
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, '')
    .trim();
  return stripped.length > maxLen ? `${stripped.slice(0, maxLen - 1)}…` : stripped;
}

export function cleanSingleLine(value, maxLen = 200) {
  const multi = cleanMultiline(value, maxLen * 2);
  const single = multi.replace(/\s+/g, ' ').trim();
  return single.length > maxLen ? `${single.slice(0, maxLen - 1)}…` : single;
}

/**
 * Allow ONLY credential-free http/https URLs; reject javascript:, data:, file:, etc.
 * @param {unknown} value
 * @returns {string | undefined}
 */
export function sanitizeExternalUrl(value) {
  if (typeof value !== 'string') return undefined;
  const trimmed = cleanSingleLine(value, 2000);
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return undefined;
    }
    if (parsed.username || parsed.password) {
      return undefined;
    }
    return parsed.href;
  } catch {
    return undefined;
  }
}

function safeAvatarTone(tone) {
  return ALLOWED_AVATAR_TONES.has(tone) ? tone : 'teal';
}

function safeChip(label, tone = 'grey') {
  return {
    label: cleanSingleLine(label, 48) || 'Item',
    tone: ALLOWED_CHIP_TONES.has(tone) ? tone : 'grey',
  };
}

function makeInitials(text, fallback = 'CP') {
  return initialsOf(cleanSingleLine(text, 80)) || fallback;
}

function shelfDisplayLabel(shelf) {
  switch (shelf) {
    case 'readingList':
      return 'Reading list';
    case 'forYou':
      return 'For you';
    case 'feeds':
      return 'Feeds';
    case 'x':
      return 'X';
    default:
      return 'Reading';
  }
}

function capitalize(str) {
  return str ? str[0].toUpperCase() + str.slice(1) : '';
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isFiniteTimestamp(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 8.64e15;
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function finiteNonNegInt(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function finitePositiveInt(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

function formatEpochMsShort(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return 'Snapshot';
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm} UTC`;
}

function formatEpochMsDate(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return 'Local file';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const day = d.getUTCDate();
  const mon = months[d.getUTCMonth()];
  const year = d.getUTCFullYear();
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${day} ${mon} ${year} · ${hh}:${mm} UTC`;
}

function formatEventTimeRange(startMs, endMs) {
  if (!isFiniteTimestamp(startMs)) return '';
  const start = formatEpochMsShort(startMs);
  if (!isFiniteTimestamp(endMs)) return start;
  return `${start}–${formatEpochMsShort(endMs)}`;
}

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}
