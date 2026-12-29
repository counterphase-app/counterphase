/**
 * Domain collectors and action dispatchers for the extended phone protocol.
 * Only an app that knows the private mark gets here (see sync.mjs), so nothing is left out: what is private is marked.
 * Reads go through the phone's door, writes through the owning feature's own routes.
 */
import { isDeepStrictEqual } from 'node:util';
import { CounterphaseError } from '../../errors.mjs';
import { parseObject } from '../../phone/encoding.mjs';
import { PhoneLinkError } from '../../phone/errors.mjs';

const unsupportedAction = () => new PhoneLinkError('unsupported', 'This server does not support that action yet.');
const readPayload = (bytes) => {
  const obj = bytes.length ? parseObject(bytes) : {};
  if (!obj) throw new PhoneLinkError('bad_message', 'Expected a JSON object.');
  return obj;
};

/** The page also says by what something is private. The phone only has to know that it is. */
const marked = (one) => (one?.private ? { ...one, private: true } : one);

/** Server abilities advertised in its `device` record. */
export const SERVER_ABILITIES = Object.freeze([
  'undo',
  'sync',
  'private',
  'modules',
  'brief',
  'mail',
  'calendar',
  'reminders',
  'notes',
  'saved',
  'feed',
  'rules',
  'playback',
]);

// ---- Piece 1: Modules and their order ---------------------------------------------------------

async function collectModules({ ctx }) {
  const modules = ctx.store.choices.modules();
  return new Map([['current', { id: 'current', modules }]]);
}

async function actModules({ action, payload, door, ctx }) {
  if (action === 'set') {
    return ctx.request('POST', '/api/choices/modules', { modules: payload.modules }, 'person');
  }
  if (action === 'private') {
    if (typeof payload.id === 'string' && !door.getItem(payload.id)) {
      throw new CounterphaseError('This item is no longer here.', 'not_found');
    }
    return ctx.request('POST', '/api/choices/private', payload, 'person');
  }
  throw unsupportedAction();
}

// ---- Piece 2: The Brief's lines ---------------------------------------------------------------

async function visibleNeeds({ ctx, door }) {
  const [rawNeeds, status] = await Promise.all([
    ctx.listNeeds ? ctx.listNeeds(ctx.doors.person) : [],
    ctx.moduleStatus ? ctx.moduleStatus(ctx.doors.person) : {},
  ]);
  const reminderItems = new Map((status.reminders?.open || []).map((r) => [r.id, r.items || []]));
  const needs = [];
  for (const line of rawNeeds) {
    if (line.kind === 'question' || line.kind === 'alert') continue;
    if (line.item && !door.getItem(line.item)) continue;
    if (line.kind === 'reminder') {
      const linked = reminderItems.get(line.id.replace(/^reminder:/, '')) || [];
      if (!linked.every((id) => door.getItem(id))) continue;
      const isPrivate = linked.some((id) => ctx.store.privacy.isPrivate(id));
      needs.push({ ...line, ...(isPrivate ? { private: true } : {}) });
      continue;
    }
    const isPrivate = line.item ? ctx.store.privacy.isPrivate(line.item) : false;
    needs.push({ ...line, ...(isPrivate ? { private: true } : {}) });
  }
  return { needs, status };
}

async function collectBrief({ ctx, door }) {
  const { needs, status } = await visibleNeeds({ ctx, door });
  const b = status.brief || {};
  return new Map([['current', {
    id: 'current',
    greeting: b.greeting || '',
    glance: b.glance || [],
    weather: b.weather ?? null,
    bonsai: b.bonsai ?? null,
    choices: b.choices ?? {},
    needs,
  }]]);
}

async function actBrief({ action, payload, door, ctx }) {
  if (['choices', 'greeting', 'water', 'places'].includes(action)) {
    return ctx.request('POST', `/api/brief/${action}`, payload, 'person');
  }
  if (action === 'needAction') {
    const { path: actionPath, body } = payload;
    if (typeof actionPath !== 'string') throw new CounterphaseError('Expected an action path.', 'invalid_request');
    const { needs } = await visibleNeeds({ ctx, door });
    const allowed = needs.some((line) => (line.actions || []).some((a) => a.path === actionPath && isDeepStrictEqual(a.body, body)));
    if (!allowed) throw new CounterphaseError('That action is no longer available.', 'not_found');
    return ctx.request('POST', actionPath, body, 'person');
  }
  throw unsupportedAction();
}

// ---- Piece 3: Mail lists and opened mail ------------------------------------------------------

const mailVersion = (item) => {
  const s = item.state || item;
  return `${item.folder || ''}|${s.status || 'active'}|${s.read ? 1 : 0}|${s.saved ? 1 : 0}|${s.pinned ? 1 : 0}`;
};

function mailEntry(item, stored) {
  const folder = item.mail?.folder || item.folder || stored?.folder || '';
  const status = item.status || 'active';
  const read = Boolean(item.read);
  const saved = Boolean(item.saved);
  const pinned = Boolean(item.pinned);
  return {
    id: item.id,
    title: item.title || '',
    author: item.author || '',
    sender: item.sender || stored?.sender || '',
    excerpt: item.excerpt || stored?.excerpt || '',
    publishedAt: item.publishedAt,
    sourceLabel: item.sourceLabel || '',
    sourceId: item.sourceId || item.account || stored?.sourceId || '',
    folder,
    status,
    read,
    saved,
    pinned,
    sortOrder: item.sortOrder,
    version: mailVersion({ folder, status, read, saved, pinned }),
    ...(item.private ? { private: true } : {}),
    ...(item.gist ? { gist: item.gist } : {}),
    ...(item.why ? { why: item.why } : {}),
    ...(item.priority ? { priority: item.priority } : {}),
    ...(item.lowered ? { lowered: true } : {}),
    ...(item.hiddenBy ? { hiddenBy: item.hiddenBy } : {}),
    ...(item.extra ? { extra: item.extra } : {}),
  };
}

async function collectMail({ ctx, door }) {
  if (!ctx.store.choices.isOn('mail')) return new Map();
  const items = await ctx.listView(door);
  const entries = new Map();
  for (const item of items) {
    if (item.kind !== 'mail') continue;
    entries.set(item.id, mailEntry(item, door.getItem(item.id)));
  }
  return entries;
}

async function checkMailConflicts(ids, expected, { ctx, door }) {
  if (!expected || expected.version === undefined || !ids.length) return;
  const current = await collectMail({ ctx, door });
  for (const id of ids) {
    const entry = current.get(id);
    if (!entry) {
      if (!door.getItem(id)) throw new CounterphaseError('This mail is no longer here.', 'not_found');
      throw new CounterphaseError('This mail was changed somewhere else in the meantime.', 'conflict');
    }
    if (entry.version !== expected.version) {
      throw new CounterphaseError('This mail was changed somewhere else in the meantime.', 'conflict');
    }
  }
}

async function actMail({ action, payload, expected, door, ctx }) {
  if (!ctx.store.choices.isOn('mail')) throw new CounterphaseError('Mail is switched off.', 'conflict');
  const targetIds = Array.isArray(payload.ids) ? payload.ids : typeof payload.id === 'string' ? [payload.id] : [];
  if (action === 'state') {
    for (const id of targetIds) {
      if (!door.getItem(id)) throw new CounterphaseError('This mail is no longer here.', 'not_found');
    }
  }
  await checkMailConflicts(targetIds, expected, { ctx, door });
  if (action === 'state') {
    const { id, change } = payload;
    if (typeof id !== 'string' || !change || typeof change !== 'object') {
      throw new CounterphaseError('Expected mail id and change.', 'invalid_request');
    }
    return door.applyChanges({ changes: [{ id, ...change }] }, { by: 'person' });
  }
  if (['act', 'undo', 'later', 'noted', 'unsubscribe', 'private', 'settings', 'rest', 'pictures', 'file'].includes(action)) {
    return marked(await ctx.request('POST', `/api/mail/${action}`, payload, 'person'));
  }
  throw unsupportedAction();
}

// ---- Piece 4: Calendar ------------------------------------------------------------------------

const eventVersion = (item) => {
  const s = item.state || item;
  const ex = item.extra || {};
  return `${item.title || ''}|${ex.startsAt ?? item.start ?? ''}|${ex.endsAt ?? item.end ?? ''}|${ex.place ?? item.place ?? ''}|${s.status || 'active'}`;
};

async function collectCalendar({ ctx, door }) {
  if (!ctx.store.choices.isOn('calendar')) return new Map();
  const [items, status] = await Promise.all([
    ctx.listView(door),
    ctx.moduleStatus ? ctx.moduleStatus(ctx.doors.person) : {},
  ]);
  const entries = new Map();
  const calStatus = status.calendar || {};
  entries.set('meta', {
    id: 'meta',
    version: calStatus.version ?? 0,
    settings: calStatus.settings ?? null,
    calendars: calStatus.calendars || [],
  });
  for (const item of items) {
    if (item.kind !== 'event') continue;
    entries.set(item.id, {
      id: item.id,
      title: item.title || '',
      sourceLabel: item.sourceLabel || '',
      sourceId: item.sourceId || door.getItem(item.id)?.sourceId || '',
      publishedAt: item.publishedAt,
      status: item.status || 'active',
      extra: item.extra || {},
      version: eventVersion(item),
      ...(item.private ? { private: true } : {}),
    });
  }
  return entries;
}

async function actCalendar({ action, payload, expected, door, ctx }) {
  if (!ctx.store.choices.isOn('calendar')) throw new CounterphaseError('Calendar is switched off.', 'conflict');
  if (action === 'state') {
    const { id, change } = payload;
    if (typeof id !== 'string' || !change || typeof change !== 'object') {
      throw new CounterphaseError('Expected event id and change.', 'invalid_request');
    }
    const current = door.getItem(id);
    if (!current || current.kind !== 'event') throw new CounterphaseError('That event is no longer there.', 'not_found');
    if (expected?.version !== undefined && eventVersion(current) !== expected.version) {
      throw new CounterphaseError('This event was changed somewhere else in the meantime, so your change was not saved.', 'conflict');
    }
    return door.applyChanges({ changes: [{ id, ...change }] }, { by: 'person' });
  }
  if (action === 'change' && payload.action !== 'add' && expected?.version !== undefined) {
    const range = await ctx.request('POST', '/api/calendar/range', { from: expected.from ?? 0, to: expected.to ?? ctx.now() + 365 * 86_400_000, zone: payload.zone }, 'person');
    const found = (range.events || []).find((e) => e.calendar === payload.calendar && e.href === payload.href && (e.key ?? null) === (payload.key ?? null));
    if (!found || eventVersion(found) !== expected.version) {
      throw new CounterphaseError('This event was changed somewhere else in the meantime, so your change was not saved.', 'conflict');
    }
  }
  if (['change', 'undo', 'settings', 'dismiss', 'understand'].includes(action)) {
    return ctx.request('POST', `/api/calendar/${action}`, payload, 'person');
  }
  throw unsupportedAction();
}

// ---- Piece 5: Reminders -----------------------------------------------------------------------

async function collectReminders({ ctx, door }) {
  if (!ctx.store.choices.isOn('reminders')) return new Map();
  const status = ctx.moduleStatus ? await ctx.moduleStatus(ctx.doors.person) : {};
  const rem = status.reminders;
  if (!rem) return new Map();
  const entries = new Map();
  entries.set('meta', { id: 'meta', lists: rem.lists || [], suggestions: rem.suggestions || [] });
  for (const list of [rem.open || [], rem.done || []]) {
    for (const one of list) {
      const linked = one.items || [];
      if (!linked.every((id) => door.getItem(id))) continue;
      const isPrivate = linked.some((id) => ctx.store.privacy.isPrivate(id));
      entries.set(one.id, { ...one, ...(isPrivate ? { private: true } : {}) });
    }
  }
  return entries;
}

async function actReminders({ action, payload, door, ctx }) {
  if (!ctx.store.choices.isOn('reminders')) throw new CounterphaseError('Reminders are switched off. Switch them on first.', 'conflict');
  if (action === 'add' && Array.isArray(payload.items)) {
    if (!payload.items.every((id) => typeof id === 'string' && door.getItem(id))) {
      throw new CounterphaseError('That item is no longer there.', 'not_found');
    }
  }
  if (['add', 'change', 'done', 'snooze', 'remove', 'undo', 'settings', 'answer'].includes(action)) {
    return ctx.request('POST', `/api/reminders/${action}`, payload, 'person');
  }
  throw unsupportedAction();
}

// ---- Piece 6: Notes and highlights ------------------------------------------------------------

async function collectNotes({ ctx, door }) {
  const entries = new Map();
  if (ctx.store.choices.isOn('notes')) {
    const items = await ctx.listView(door);
    for (const item of items) {
      if (item.kind !== 'note') continue;
      entries.set(item.id, {
        id: item.id,
        type: 'note',
        title: item.title || '',
        body: item.body || '',
        excerpt: item.excerpt || '',
        publishedAt: item.publishedAt,
        status: item.status || 'active',
        saved: Boolean(item.saved),
        pinned: Boolean(item.pinned),
        ...(item.basedOn ? { basedOn: item.basedOn } : {}),
        ...(item.private ? { private: true } : {}),
      });
    }
  }
  try {
    const { highlights = [] } = await ctx.request('GET', '/api/reading/highlights', undefined, 'person');
    for (const hl of highlights) {
      const isPrivate = ctx.store.privacy.isPrivate(hl.item);
      // If the source item still exists but its module is off, hide the highlight too.
      if (ctx.store.hasItem(hl.item) && !door.getItem(hl.item)) continue;
      const key = `highlight:${hl.id}`;
      entries.set(key, {
        id: key,
        type: 'highlight',
        highlightId: hl.id,
        item: hl.item,
        quote: hl.quote,
        ...(hl.note ? { note: hl.note } : {}),
        ...(hl.block !== undefined ? { block: hl.block } : {}),
        title: hl.title || '',
        source: hl.source || '',
        ...(hl.url ? { url: hl.url } : {}),
        at: hl.at,
        ...(isPrivate ? { private: true } : {}),
      });
    }
  } catch (err) {
    if (!(err instanceof CounterphaseError && err.code === 'unavailable')) throw err;
  }
  return entries;
}

async function actNotes({ action, payload, door, ctx }) {
  if (action === 'saveNote') {
    if (!payload.note || typeof payload.note !== 'object') {
      throw new CounterphaseError('Expected a note object.', 'invalid_request');
    }
    return door.applyChanges({ notes: [payload.note] }, { by: 'person' });
  }
  if (action === 'highlight') {
    if (typeof payload.item !== 'string') throw new CounterphaseError('Expected an item id.', 'invalid_request');
    if (ctx.store.hasItem(payload.item) && !door.getItem(payload.item)) throw new CounterphaseError('That is no longer here.', 'not_found');
    return ctx.request('POST', '/api/reading/highlight', payload, 'person');
  }
  if (action === 'removeHighlight') {
    if (typeof payload.id !== 'string') throw new CounterphaseError('Expected a highlight id.', 'invalid_request');
    return ctx.request('POST', '/api/reading/highlight/remove', payload, 'person');
  }
  if (action === 'readPlace') {
    if (typeof payload.id !== 'string' || !door.getItem(payload.id)) throw new CounterphaseError('That is no longer here.', 'not_found');
    return ctx.request('POST', '/api/reading/place', payload, 'person');
  }
  throw unsupportedAction();
}

// ---- Piece 7: Saved (and paged Feed items) ----------------------------------------------------

const FEED_KINDS = new Set(['reading', 'podcast', 'video', 'social']);

const isStoredEdition = (value) => Boolean(value)
  && typeof value.key === 'string'
  && Number.isFinite(value.at)
  && Array.isArray(value.first) && value.first.every((id) => typeof id === 'string')
  && Array.isArray(value.rest) && value.rest.every((id) => typeof id === 'string');

function editionKeyOf(status, nowMs) {
  const fp = status?.ai?.frontPage;
  if (fp && typeof fp.id === 'string' && fp.id && !fp.preparing) return `page:${fp.id}`;
  return `day:${new Date(nowMs).toISOString().slice(0, 10)}`;
}

function isFirstInEdition(item) {
  return item.pagePlace !== undefined || item.priority === 'lifted' || (!item.private && !item.lowered && Boolean(item.why));
}

function buildFeedEdition(feedItems, { key, at }) {
  const sorted = [...feedItems].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  const onPage = sorted.filter((item) => item.pagePlace !== undefined).sort((a, b) => Number(a.pagePlace) - Number(b.pagePlace));
  const ordered = onPage.length ? [...onPage, ...sorted.filter((item) => item.pagePlace === undefined)] : sorted;
  const first = [];
  const rest = [];
  for (const item of ordered) {
    if (isFirstInEdition(item)) first.push(item.id);
    else rest.push(item.id);
  }
  return { key, at, first, rest };
}

function summarizeItem(item, door) {
  const stored = door?.getItem(item.id);
  return {
    id: item.id,
    kind: item.kind,
    module: item.module || 'feeds',
    title: item.title || '',
    author: item.author || '',
    sourceLabel: item.sourceLabel || '',
    ...(item.sourceUrl ? { sourceUrl: item.sourceUrl } : {}),
    excerpt: item.excerpt || stored?.excerpt || '',
    publishedAt: item.publishedAt,
    status: item.status || 'active',
    saved: Boolean(item.saved),
    ...(item.savedBucket ? { savedBucket: item.savedBucket } : {}),
    pinned: Boolean(item.pinned),
    read: Boolean(item.read),
    ...(item.userNote ? { userNote: item.userNote } : {}),
    ...(item.gist ? { gist: item.gist } : {}),
    ...(item.why ? { why: item.why } : {}),
    ...(item.priority ? { priority: item.priority } : {}),
    ...(item.keyPoints ? { keyPoints: item.keyPoints } : {}),
    ...(item.lowered ? { lowered: true } : {}),
    ...(item.hiddenBy ? { hiddenBy: item.hiddenBy } : {}),
    ...(item.pagePlace !== undefined ? { pagePlace: item.pagePlace } : {}),
    ...(item.groupLead ? { groupLead: item.groupLead } : {}),
    ...(item.alsoIn ? { alsoIn: item.alsoIn } : {}),
    ...(item.readMinutes ? { readMinutes: item.readMinutes } : {}),
    ...(item.readPlace ? { readPlace: item.readPlace } : {}),
    ...(item.durationSec ? { durationSec: item.durationSec } : {}),
    ...(item.positionSec ? { positionSec: item.positionSec } : {}),
    ...(item.playSpeed ? { playSpeed: item.playSpeed } : {}),
    ...(item.media ? { media: item.media } : {}),
    ...(item.extra ? { extra: item.extra } : {}),
    ...(item.private ? { private: true } : {}),
    sortOrder: item.sortOrder,
  };
}

async function collectSaved({ ctx, door }) {
  const items = await ctx.listView(door);
  const entries = new Map();
  for (const item of items) {
    if (!item.saved && item.status !== 'later') continue;
    entries.set(item.id, summarizeItem(item, door));
  }
  return entries;
}

async function collectFeed({ ctx, door, state, save }) {
  const items = await ctx.listView(door);
  const entries = new Map();
  const feedItems = [];
  for (const item of items) {
    if (!FEED_KINDS.has(item.kind)) continue;
    feedItems.push(item);
    entries.set(item.id, summarizeItem(item, door));
  }
  if (feedItems.length) {
    const status = ctx.moduleStatus ? await ctx.moduleStatus(ctx.doors.person) : {};
    const key = editionKeyOf(status, ctx.now());
    let edition = isStoredEdition(state?.feedEdition) && state.feedEdition.key === key ? state.feedEdition : null;
    if (!edition) {
      edition = buildFeedEdition(feedItems, { key, at: ctx.now() });
      if (state) {
        state.feedEdition = edition;
        await save?.();
      }
    }
    const first = edition.first.filter((id) => entries.has(id));
    const rest = edition.rest.filter((id) => entries.has(id));
    entries.set('edition', { id: 'edition', key: edition.key, at: edition.at, first, rest });
  }
  return entries;
}

async function forwardVisit(payload, door, ctx) {
  if (typeof payload?.id !== 'string' || !payload.id) {
    throw new CounterphaseError('That visit is not valid.', 'invalid_request');
  }
  if (!door.getItem(payload.id)) {
    throw new CounterphaseError('This item is no longer here.', 'not_found');
  }
  // `learnt` tells the web page to ask for the list again. The phone looks by itself, and its answer is documented without it.
  const { learnt: _learnt, ...answer } = await ctx.request('POST', '/api/ai/visit', payload, 'person');
  return answer;
}

async function actFeed({ action, payload, door, ctx, state, save }) {
  if (action === 'renewEdition') {
    const items = await ctx.listView(door);
    const feedItems = items.filter((item) => FEED_KINDS.has(item.kind));
    const status = ctx.moduleStatus ? await ctx.moduleStatus(ctx.doors.person) : {};
    const key = editionKeyOf(status, ctx.now());
    const edition = buildFeedEdition(feedItems, { key, at: ctx.now() });
    if (state) {
      state.feedEdition = edition;
      await save?.();
    }
    return { edition: { id: 'edition', ...edition } };
  }
  return actItemState({ action, payload, door, ctx });
}

async function actItemState({ action, payload, door, ctx }) {
  if (action === 'visit') return forwardVisit(payload, door, ctx);
  if (action !== 'state') throw unsupportedAction();
  const list = Array.isArray(payload.changes)
    ? payload.changes
    : typeof payload.id === 'string' && payload.change && typeof payload.change === 'object'
      ? [{ id: payload.id, ...payload.change }]
      : null;
  if (!list || !list.length) throw new CounterphaseError('Expected item changes.', 'invalid_request');
  for (const one of list) {
    if (typeof one?.id !== 'string' || !door.getItem(one.id)) {
      throw new CounterphaseError('That item is no longer here.', 'not_found');
    }
  }
  return door.applyChanges({ changes: list }, { by: 'person' });
}

// ---- Piece 8: Rules and More/Less -------------------------------------------------------------

async function collectRules({ ctx }) {
  const entries = new Map();
  const { rules, layout = null } = ctx.moduleStatus ? await ctx.moduleStatus(ctx.doors.person) : {};
  for (const rule of rules?.list || []) {
    const id = `rule:${rule.id}`;
    entries.set(id, { ...rule, id, ruleId: rule.id });
  }
  entries.set('meta', {
    id: 'meta',
    felt: rules?.felt || [],
    proposals: rules?.proposals || [],
    interests: layout?.interests || [],
    less: layout?.less || [],
    ...(layout ? { layout } : {}),
  });
  return entries;
}

async function actRules({ action, payload, door, ctx }) {
  if (['feel', 'refined', 'forget', 'show'].includes(action)) {
    const ids = Array.isArray(payload.ids) ? payload.ids : typeof payload.id === 'string' ? [payload.id] : [];
    for (const id of ids) {
      if (!door.getItem(id)) throw new CounterphaseError('That item is no longer here.', 'not_found');
    }
  }
  if (['feel', 'refined', 'forget', 'draft', 'look', 'save', 'change', 'show', 'undo', 'decline'].includes(action)) {
    return ctx.request('POST', `/api/rules/${action}`, payload, 'person');
  }
  const layoutRoutes = {
    layoutChange: '/api/layout/change',
    layoutUndo: '/api/layout/undo',
    acceptSuggestion: '/api/layout/suggestions/add',
    declineSuggestion: '/api/layout/suggestions/decline',
  };
  if (Object.hasOwn(layoutRoutes, action)) {
    return ctx.request('POST', layoutRoutes[action], payload, 'person');
  }
  throw unsupportedAction();
}

// ---- Piece 9: What plays and where it stopped -------------------------------------------------

const PLAYABLE_KINDS = new Set(['podcast', 'video']);

async function collectPlayback({ ctx, door }) {
  const [items, status] = await Promise.all([
    ctx.listView(door),
    ctx.moduleStatus ? ctx.moduleStatus(ctx.doors.person) : {},
  ]);
  const entries = new Map();
  const queue = (status.reading?.queue || []).filter((id) => door.getItem(id));
  entries.set('meta', { id: 'meta', queue });
  for (const item of items) {
    if (!PLAYABLE_KINDS.has(item.kind)) continue;
    if (!item.positionSec && item.playSpeed === undefined) continue;
    entries.set(item.id, {
      id: item.id,
      kind: item.kind,
      title: item.title || '',
      ...(item.positionSec ? { positionSec: item.positionSec } : {}),
      ...(item.playSpeed !== undefined ? { playSpeed: item.playSpeed } : {}),
      ...(item.durationSec ? { durationSec: item.durationSec } : {}),
      ...(item.media ? { media: item.media } : {}),
      ...(item.private ? { private: true } : {}),
    });
  }
  return entries;
}

async function actPlayback({ action, payload, door, ctx }) {
  if (action === 'visit') return forwardVisit(payload, door, ctx);
  if (action === 'position') {
    if (typeof payload.id !== 'string' || !door.getItem(payload.id)) {
      throw new CounterphaseError('That episode is no longer in your feed.', 'not_found');
    }
    return ctx.request('POST', '/api/sources/position', payload, 'person');
  }
  if (action === 'queue') {
    if (payload.add !== undefined && (typeof payload.add !== 'string' || !door.getItem(payload.add))) {
      throw new CounterphaseError('That episode is no longer in your feed.', 'not_found');
    }
    return ctx.request('POST', '/api/reading/queue', payload, 'person');
  }
  if (action === 'speed') {
    if (typeof payload.id !== 'string' || !door.getItem(payload.id)) {
      throw new CounterphaseError('That episode is no longer in your feed.', 'not_found');
    }
    return ctx.request('POST', '/api/reading/speed', payload, 'person');
  }
  throw unsupportedAction();
}

export function createDomainRpcs({ ctx, requireAbility }) {
  return {
    'sources.chapters': async (payloadBytes, deviceID) => {
      const { door } = requireAbility(deviceID, 'playback');
      const { id } = readPayload(payloadBytes);
      if (typeof id !== 'string' || !id) throw new PhoneLinkError('bad_message', 'Expected episode id.');
      if (!door.getItem(id)) return { ok: false, code: 'not_found', message: 'That episode is no longer in your feed.' };
      try {
        const res = await ctx.request('GET', `/api/sources/chapters?id=${encodeURIComponent(id)}`, undefined, 'person');
        return { ok: true, chapters: res.chapters || [] };
      } catch (err) {
        if (err instanceof CounterphaseError) return { ok: false, code: err.code, message: err.message };
        throw err;
      }
    },
    'reading.article': async (payloadBytes, deviceID) => {
      const access = requireAbility(deviceID, ['saved', 'feed']);
      const { id } = readPayload(payloadBytes);
      if (typeof id !== 'string' || !id) throw new PhoneLinkError('bad_message', 'Expected item id.');
      const item = access.door.getItem(id);
      if (!item || (!access.abilities.includes('saved') && !FEED_KINDS.has(item.kind))) {
        return { ok: false, code: 'not_found', message: 'That is no longer here.' };
      }
      try {
        const article = await ctx.request('GET', `/api/reading/article?id=${encodeURIComponent(id)}`, undefined, 'person');
        return { ok: true, article };
      } catch (err) {
        if (err instanceof CounterphaseError) return { ok: false, code: err.code, message: err.message };
        throw err;
      }
    },
    'calendar.range': async (payloadBytes, deviceID) => {
      requireAbility(deviceID, 'calendar');
      const payload = readPayload(payloadBytes);
      if (!ctx.store.choices.isOn('calendar')) {
        return { ok: true, from: 0, to: 0, calendars: [], events: [], waiting: [], isCut: false };
      }
      try {
        const range = await ctx.request('POST', '/api/calendar/range', payload, 'person');
        const isClosed = new Map((range.calendars || []).map((cal) => [cal.id, !ctx.store.privacy.isSourceOpen(`calendar:${cal.account}`)]));
        const calendars = (range.calendars || []).map((cal) => ({ ...cal, ...(isClosed.get(cal.id) ? { private: true } : {}) }));
        const events = (range.events || []).map((e) => ({ ...e, version: eventVersion(e), ...(isClosed.get(e.calendar) ? { private: true } : {}) }));
        return { ok: true, ...range, calendars, events };
      } catch (err) {
        if (err instanceof CounterphaseError) return { ok: false, code: err.code, message: err.message };
        throw err;
      }
    },
    'mail.open': async (payloadBytes, deviceID) => {
      const { door } = requireAbility(deviceID, 'mail');
      const { id } = readPayload(payloadBytes);
      if (typeof id !== 'string' || !id) throw new PhoneLinkError('bad_message', 'Expected mail id.');
      if (!ctx.store.choices.isOn('mail')) return { ok: false, code: 'not_found', message: 'This mail is no longer here.' };
      try {
        const message = await ctx.request('GET', `/api/mail/message?id=${encodeURIComponent(id)}`, undefined, 'person');
        return { ok: true, message: marked(message) };
      } catch (err) {
        if (err instanceof CounterphaseError && err.code === 'unavailable') {
          const item = door.getItem(id);
          if (!item || item.kind !== 'mail') return { ok: false, code: 'not_found', message: 'This mail is no longer here.' };
          return { ok: true, message: { id: item.id, title: item.title, author: item.author, text: item.body || item.excerpt || '', at: item.publishedAt, ...(ctx.store.privacy.isPrivate(id) ? { private: true } : {}) } };
        }
        if (err instanceof CounterphaseError) return { ok: false, code: err.code, message: err.message };
        throw err;
      }
    },
    'mail.list': async (payloadBytes, deviceID) => {
      requireAbility(deviceID, 'mail');
      const payload = readPayload(payloadBytes);
      if (!ctx.store.choices.isOn('mail')) return { ok: true, items: [], hasMore: false };
      const qs = new URLSearchParams();
      for (const key of ['box', 'account', 'folder', 'before', 'beforeId', 'cursor']) {
        if (payload[key] !== undefined && payload[key] !== null) qs.set(key, String(payload[key]));
      }
      try {
        const result = await ctx.request('GET', `/api/mail/list?${qs.toString()}`, undefined, 'person');
        return { ok: true, ...result, items: (result.items || []).map(marked) };
      } catch (err) {
        if (err instanceof CounterphaseError) return { ok: false, code: err.code, message: err.message };
        throw err;
      }
    },
    'mail.folders': async (_payloadBytes, deviceID) => {
      requireAbility(deviceID, 'mail');
      if (!ctx.store.choices.isOn('mail')) return { ok: true, accounts: [] };
      try {
        const result = await ctx.request('GET', '/api/mail/folders', undefined, 'person');
        return { ok: true, ...result };
      } catch (err) {
        if (err instanceof CounterphaseError) return { ok: false, code: err.code, message: err.message };
        throw err;
      }
    },
  };
}

export const SYNC_COLLECTORS = {
  modules: collectModules,
  brief: collectBrief,
  mail: collectMail,
  calendar: collectCalendar,
  reminders: collectReminders,
  notes: collectNotes,
  saved: collectSaved,
  feed: collectFeed,
  rules: collectRules,
  playback: collectPlayback,
};

export function createSyncCollectors({ state, save } = {}) {
  return {
    ...SYNC_COLLECTORS,
    feed: (env) => collectFeed({ ...env, state, save }),
  };
}

// ---- A23: Newest choice wins (chosenAt comparison & deterministic tie-breaking) ---------------

const CHOICE_CLOCK_MS = 30 * 86_400_000;
const MAX_CHOICE_CLOCKS = 5000;
/** Server/web edits without a phone tie key beat an exact-millisecond phone tie, and lose to any strictly newer chosenAt. */
export const SERVER_TIE = '\uffff';

/**
 * Total, deterministic order on `(at, tie)` where larger `at` wins and equal `at` breaks lexicographically on `tie`.
 * Returns > 0 if `incoming` beats `current`, < 0 if `current` beats `incoming`, 0 if identical.
 * @param {{ at: number, tie: string }} incoming
 * @param {{ at: number, tie: string }} current
 */
export function compareChoice(incoming, current) {
  if (incoming.at !== current.at) return incoming.at - current.at;
  if (incoming.tie === current.tie) return 0;
  return incoming.tie > current.tie ? 1 : -1;
}

function pruneChoiceClocks(clocks, nowMs) {
  const cut = nowMs - CHOICE_CLOCK_MS;
  const keys = Object.keys(clocks);
  if (keys.length <= MAX_CHOICE_CLOCKS) {
    for (const k of keys) if (clocks[k].appliedAt < cut) delete clocks[k];
    return;
  }
  keys.sort((a, b) => clocks[b].appliedAt - clocks[a].appliedAt);
  for (const [index, k] of keys.entries()) {
    if (index >= MAX_CHOICE_CLOCKS || clocks[k].appliedAt < cut) delete clocks[k];
  }
}

async function reminderChangedAt(ctx, id) {
  if (!ctx?.moduleStatus) return 0;
  const status = await ctx.moduleStatus(ctx.doors.person);
  const rem = status?.reminders;
  if (!rem) return 0;
  for (const list of [rem.open || [], rem.done || []]) {
    const found = list.find((one) => one.id === id);
    if (found) return Number(found.changedAt ?? found.createdAt) || 0;
  }
  return 0;
}

function targetsOf(kind, action, payload, { ctx, door }) {
  const itemAt = (id) => () => Number(door?.getItem?.(id)?.state?.updatedAt) || 0;
  if (kind === 'reminders') {
    if (['done', 'change', 'snooze', 'remove'].includes(action) && typeof payload.id === 'string') {
      return [{ key: `reminders:${payload.id}`, entityAt: () => reminderChangedAt(ctx, payload.id) }];
    }
    if (action === 'settings') return [{ key: 'reminders:settings', entityAt: () => 0 }];
    if (action === 'answer' && typeof payload.id === 'string') return [{ key: `reminders:answer:${payload.id}`, entityAt: () => 0 }];
    return [];
  }
  if (kind === 'mail') {
    if (['state', 'act', 'later', 'private', 'noted'].includes(action)) {
      const ids = Array.isArray(payload.ids) ? payload.ids.filter((id) => typeof id === 'string') : typeof payload.id === 'string' ? [payload.id] : [];
      return ids.map((id) => ({ key: `mail:${id}`, entityAt: itemAt(id) }));
    }
    if (action === 'settings') return [{ key: 'mail:settings', entityAt: () => 0 }];
    return [];
  }
  if (kind === 'calendar') {
    if (action === 'state' && typeof payload.id === 'string') return [{ key: `calendar:${payload.id}`, entityAt: itemAt(payload.id) }];
    if (action === 'change' && payload.action !== 'add') {
      return [{ key: `calendar:${payload.calendar || ''}:${payload.href || ''}:${payload.key ?? ''}`, entityAt: () => 0 }];
    }
    if (action === 'settings') return [{ key: 'calendar:settings', entityAt: () => 0 }];
    return [];
  }
  if (kind === 'notes') {
    if (action === 'saveNote' && typeof payload.note?.id === 'string') {
      const id = payload.note.id;
      return [{ key: `note:${id}`, entityAt: () => Number(door?.listAll?.().get(id)?.at) || 0 }];
    }
    if (action === 'removeHighlight' && typeof payload.id === 'string') return [{ key: `highlight:${payload.id}`, entityAt: () => 0 }];
    if (action === 'readPlace' && typeof payload.id === 'string') return [{ key: `readPlace:${payload.id}`, entityAt: () => 0 }];
    return [];
  }
  if (kind === 'saved' || kind === 'feed') {
    if (action === 'state') {
      const ids = Array.isArray(payload.changes)
        ? payload.changes.map((one) => one?.id).filter((id) => typeof id === 'string')
        : typeof payload.id === 'string' ? [payload.id] : [];
      return ids.map((id) => ({ key: `item:${id}`, entityAt: itemAt(id) }));
    }
    return [];
  }
  if (kind === 'modules') {
    if (action === 'set') return [{ key: 'modules:list', entityAt: () => 0 }];
    if (action === 'private' && typeof payload.id === 'string') return [{ key: `private:${payload.id}`, entityAt: () => 0 }];
    return [];
  }
  if (kind === 'brief') {
    if (['choices', 'greeting', 'water', 'places'].includes(action)) return [{ key: `brief:${action}`, entityAt: () => 0 }];
    if (action === 'needAction' && typeof payload.path === 'string') {
      if (payload.path.startsWith('/api/reminders/') && typeof payload.body?.id === 'string') {
        return [{ key: `reminders:${payload.body.id}`, entityAt: () => reminderChangedAt(ctx, payload.body.id) }];
      }
      if (payload.path.startsWith('/api/mail/')) {
        const ids = Array.isArray(payload.body?.ids) ? payload.body.ids.filter((id) => typeof id === 'string') : typeof payload.body?.id === 'string' ? [payload.body.id] : [];
        return ids.map((id) => ({ key: `mail:${id}`, entityAt: itemAt(id) }));
      }
    }
    return [];
  }
  if (kind === 'playback') {
    if (action === 'position' && typeof payload.id === 'string') return [{ key: `playback:position:${payload.id}`, entityAt: () => 0 }];
    if (action === 'speed' && typeof payload.id === 'string') return [{ key: `playback:speed:${payload.id}`, entityAt: () => 0 }];
    if (action === 'queue') return [{ key: 'playback:queue', entityAt: () => 0 }];
    return [];
  }
  if (kind === 'rules') {
    if (['change', 'show', 'forget'].includes(action) && typeof payload.id === 'string') return [{ key: `rules:${payload.id}`, entityAt: () => 0 }];
    return [];
  }
  return [];
}

function withChoiceOrder(kind, handler) {
  return async (input) => {
    const { action, payload = {}, chosenAt, changeId, deviceID, door, ctx, state } = input;
    const targets = targetsOf(kind, action, payload, { ctx, door });
    const incomingTie = `${deviceID || 'phone'}:${changeId || ''}`;
    if (chosenAt !== undefined && targets.length) {
      for (const target of targets) {
        const entityAt = Number(await target.entityAt()) || 0;
        const recorded = state?.choiceClocks?.[target.key];
        const current = recorded && entityAt <= recorded.appliedAt
          ? { at: recorded.chosenAt, tie: recorded.tie }
          : entityAt > 0
            ? { at: entityAt, tie: SERVER_TIE }
            : null;
        if (current && compareChoice({ at: chosenAt, tie: incomingTie }, current) <= 0) {
          throw new CounterphaseError('A newer change was made since this choice, so your older choice was not applied.', 'conflict');
        }
      }
    }
    const result = await handler(input);
    if (state && targets.length) {
      state.choiceClocks ??= {};
      const nowMs = typeof ctx?.now === 'function' ? ctx.now() : Date.now();
      const effectiveAt = chosenAt !== undefined ? chosenAt : nowMs;
      for (const target of targets) {
        const afterAt = Number(await target.entityAt()) || 0;
        state.choiceClocks[target.key] = { chosenAt: effectiveAt, tie: incomingTie, appliedAt: Math.max(afterAt, nowMs) };
      }
      pruneChoiceClocks(state.choiceClocks, nowMs);
    }
    return result;
  };
}

export const ACTION_HANDLERS = {
  modules: withChoiceOrder('modules', actModules),
  brief: withChoiceOrder('brief', actBrief),
  mail: withChoiceOrder('mail', actMail),
  calendar: withChoiceOrder('calendar', actCalendar),
  reminders: withChoiceOrder('reminders', actReminders),
  notes: withChoiceOrder('notes', actNotes),
  saved: withChoiceOrder('saved', actItemState),
  feed: withChoiceOrder('feed', actFeed),
  rules: withChoiceOrder('rules', actRules),
  playback: withChoiceOrder('playback', actPlayback),
};
