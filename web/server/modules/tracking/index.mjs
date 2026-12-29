/**
 * Parcel tracking server module: agent-first delivery recognition with Trackers.swift rules fallback,
 * local tracker state (`tracker_state`), archive survival, privacy gating, and Brief-on-the-day data.
 */
import { EVENTS } from '../../contract.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { withoutSignInCodes } from '../../sign-in-codes.mjs';
import { readZone } from '../calendar/wanted.mjs';
import { createTrackerAgent, isMailOpenForAgent, mailContentHash, makeMailboxPrivacyCause, privacyCauseOfMail } from './agent.mjs';
import {
  buildTrackingView,
  collectTrackers,
  hasOrderEvidence,
  parseTracker,
  WINDOW_DAYS,
} from './rules.mjs';
import { Namespace, openTrackerStateStore } from './store.mjs';
import { activeParcelsByMail, attachActiveParcelToMail, displayEntryOf, filterActiveForDisplay, isNoAiMail, publicEntry } from './display.mjs';

const DAY_MS = 86_400_000;
const ARCHIVE_MAIL_LIMIT = 200;
const MAX_RENAME_CHARS = 80;

const invalid = (message) => new CounterphaseError(message, 'invalid_request');

/**
 * Cheap, deterministic fingerprint of the mailbox rows that affect tracking and privacy (count,
 * source, id, role, folder, thread). A same-count folder move changes it, so the cached view and
 * the scan revision are invalidated safely without re-reading every mail.
 */
function mailboxSignature(mailbox) {
  if (!mailbox) return '';
  if (typeof mailbox.contentVersion === 'function') return String(mailbox.contentVersion());
  if (typeof mailbox.all !== 'function') return '';
  const rows = mailbox.all();
  let h = 0x811c9dc5;
  const mix = (text) => {
    for (let i = 0; i < text.length; i += 1) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
  };
  mix(`${rows.length}\u0000`);
  for (const row of rows) {
    mix(`${row.source || ''}\u0000${row.id || ''}\u0000${row.role || ''}\u0000${row.folder || ''}`);
    for (const key of Array.isArray(row.thread) ? row.thread : []) mix(`${key}\u0001`);
    mix('\u0002');
  }
  return String(h >>> 0);
}

/** Parse `"Name <addr>"` or `"addr"` into `{ name, addr }`. */
function splitAuthor(author, sender = '') {
  const cleanSender = String(sender || '').trim().toLowerCase();
  const str = String(author || '').trim();
  const m = /^(.*?)\s*<([^<>@\s]+@[^<>@\s]+)>\s*$/.exec(str);
  if (m) {
    return {
      name: m[1].replace(/^["']|["']$/g, '').trim(),
      addr: (cleanSender || m[2]).trim().toLowerCase(),
    };
  }
  if (str.includes('@')) {
    return { name: '', addr: (cleanSender || str).toLowerCase() };
  }
  return { name: str, addr: cleanSender };
}

/**
 * @param {{ archived?: boolean, agentFirst?: any, timeoutMs?: number, timeZone?: string }} [options]
 * @returns {import('../../contract.mjs').ServerModule}
 */
export function createTrackingModule({ archived = false, agentFirst, timeoutMs, timeZone: fixedZone } = {}) {
  return { id: 'tracking', start: (ctx) => startTracking(ctx, { archived, agentFirst, timeoutMs, fixedZone }) };
}
export default createTrackingModule();

/** @param {import('../../contract.mjs').ModuleContext & { mailbox?: any, hasAi?: () => boolean, getAgentFirst?: () => any }} ctx */
async function startTracking(ctx, { archived, agentFirst, timeoutMs, fixedZone } = {}) {
  const { store, doors, mailbox, now, askAi, hasAi, getAgentFirst } = ctx;
  const savedSettings = archived ? null : await ctx.settings.read();
  let zone = fixedZone || readZone(savedSettings?.zone) || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  let isStopped = false;
  let running = null;
  let lastScanRevision = '';

  let displayVersion = 0;
  let display = null;
  /** Bounded LRU of immutable per-row parsed tracking fields keyed by row and id, avoiding repeated SQLite JSON reads on every mail change. */
  const MAX_TRACKER_ROW_CACHE = 3000;
  const trackerRowCache = new Map();
  const parsedTrackerCache = new Map();
  /** With the id: SQLite gives the number of a removed row to the next one. */
  const rowKeyOf = (row) => `${row.n}|${row.id}`;
  function readTrackerRowData(row) {
    if (row.n !== undefined) {
      const hit = trackerRowCache.get(rowKeyOf(row));
      if (hit !== undefined) {
        trackerRowCache.delete(rowKeyOf(row));
        trackerRowCache.set(rowKeyOf(row), hit);
        return hit;
      }
    }
    let full;
    try {
      full = mailbox.read(row.n);
    } catch {
      return null;
    }
    const data = full?.data;
    if (!data) return null;
    const fromName = data.from?.name || splitAuthor(data.author).name;
    const fromAddr = (data.from?.address || splitAuthor(data.author).addr || '').toLowerCase();
    const parsed = {
      fromName,
      fromAddr,
      subject: data.title || '',
      snippet: data.excerpt || '',
      text: data.text || data.excerpt || '',
      html: typeof data.html === 'string' ? data.html : '',
      trackLink: data.trackLink || null,
      markup: data.parcelMarkup || null,
    };
    if (row.n !== undefined) {
      if (trackerRowCache.size >= MAX_TRACKER_ROW_CACHE) trackerRowCache.delete(trackerRowCache.keys().next().value);
      trackerRowCache.set(rowKeyOf(row), parsed);
    }
    return parsed;
  }
  const trackerStore = openTrackerStateStore({
    store,
    now,
    onChange: () => {
      displayVersion += 1;
      store.touch();
    },
  });

  const agent = createTrackerAgent({
    askAi,
    hasAi: typeof hasAi === 'function' ? hasAi : () => false,
    doors,
    store,
    trackerStore,
    now,
    getAgentFirst,
    agentFirst,
    timeoutMs,
  });

  const isMailOn = () => (store?.choices?.isOn ? store.choices.isOn('mail') : true);

  /**
   * Collect recent mail within WINDOW_DAYS from mailbox (inbox + bounded archive, excluding bin/trash/junk/sent/drafts)
   * and from doors.person mail items (for direct/synthetic store items not in mailbox).
   */
  function collectTrackerMails(nowMs = now()) {
    if (!isMailOn()) return [];
    const cutoffMs = nowMs - WINDOW_DAYS * DAY_MS;
    const byId = new Map();
    const excludedIds = new Set();

    // Person items first: they carry the per-message private/noAi/ai flags that mailbox rows lose.
    const personById = new Map();
    try {
      if (doors?.person?.listAll) {
        for (const entry of doors.person.listAll().values()) {
          if (!entry || !entry.isHere || entry.kind !== 'mail') continue;
          if ((entry.at || 0) < cutoffMs) continue;
          const item = doors.person.getItem?.(entry.id);
          if (item) personById.set(item.id, item);
        }
      } else {
        const items = doors?.person?.listItems ? doors.person.listItems([]) : [];
        for (const listed of items) {
          if (!listed || listed.kind !== 'mail') continue;
          if ((listed.publishedAt || 0) < cutoffMs) continue;
          // `listItems` is a client projection without the mail's thread/folder/sender/sourceId;
          // read the raw item through the person door (which sees private mail too) so a same-account
          // conversation sibling is still recognised by its current mailbox location.
          const item = doors?.person?.getItem?.(listed.id) || listed;
          personById.set(item.id, item);
        }
      }
    } catch {
      // Fall back to mailbox rows only.
    }

    if (mailbox && (typeof mailbox.recentForTracking === 'function' || typeof mailbox.all === 'function')) {
      const allRows = typeof mailbox.recentForTracking === 'function'
        ? mailbox.recentForTracking(cutoffMs, ARCHIVE_MAIL_LIMIT)
        : mailbox.all();
      let archiveCount = 0;
      for (const row of allRows) {
        if (row.role === 'bin' || row.role === 'trash' || row.role === 'junk' || row.role === 'spam') {
          excludedIds.add(row.id);
          continue;
        }
        if (row.role !== 'inbox' && row.role !== 'archive') continue;
        if (row.at < cutoffMs) continue;
        if (row.role === 'archive') {
          if (archiveCount >= ARCHIVE_MAIL_LIMIT) continue;
          archiveCount += 1;
        }
        const existing = byId.get(row.id);
        if (existing && existing.role === 'inbox') continue;

        const parsed = readTrackerRowData(row);
        if (!parsed) continue;
        const { fromName, fromAddr, subject, snippet, text, html, trackLink, markup } = parsed;
        const made = typeof mailbox.madeOf === 'function' ? mailbox.madeOf(row.id) : {};
        const category = made?.sort?.category || null;
        const person = personById.get(row.id);
        byId.set(row.id, {
          _n: row.n,
          id: row.id,
          sourceId: row.source || '',
          role: row.role,
          isArchived: row.role === 'archive',
          fromName,
          fromAddr,
          sender: fromAddr,
          folder: row.role === 'inbox' ? 'INBOX' : (row.folder || ''),
          thread: Array.isArray(row.thread) ? [...row.thread] : [],
          subject,
          snippet,
          text,
          html,
          ts: Math.floor(row.at / 1000),
          junk: false,
          private: Boolean(person?.private),
          noAi: Boolean(person?.noAi),
          ai: person?.ai,
          category,
          trackLink,
          markup,
        });
      }
    }

    // Include mail items from doors.person that are not already loaded from mailbox (and not binned).
    for (const item of personById.values()) {
      if (!item || item.kind !== 'mail') continue;
      if (excludedIds.has(item.id) || byId.has(item.id)) continue;
      const { name, addr } = splitAuthor(item.author, item.sender);
      byId.set(item.id, {
        id: item.id,
        // The person's item list carries the account as `account`, not `sourceId`.
        sourceId: item.sourceId || item.account || '',
        role: item.folder === 'Archive' ? 'archive' : 'inbox',
        isArchived: item.folder === 'Archive',
        fromName: name,
        fromAddr: addr,
        sender: addr,
        folder: item.folder || 'INBOX',
        thread: Array.isArray(item.thread) ? [...item.thread] : [],
        subject: item.title || '',
        snippet: item.excerpt || '',
        text: item.body || item.excerpt || '',
        html: typeof item.extra?.html === 'string' ? item.extra.html : '',
        ts: Math.floor((item.publishedAt || 0) / 1000),
        junk: false,
        private: Boolean(item.private),
        noAi: Boolean(item.noAi),
        ai: item.ai,
        category: item.extra?.category || item.extra?.mailCategory || null,
        trackLink: typeof item.extra?.trackLink === 'string' ? item.extra.trackLink : null,
        markup: item.extra?.parcelMarkup || null,
      });
    }

    return [...byId.values()];
  }

  /**
   * Whether a cached agent extraction for `mail` is still permitted to be used.
   * Revoked when the mail becomes private or its account becomes No AI.
   */
  function isCachedAgentPermitted(mail, causeOf = (m) => privacyCauseOfMail(m, store)) {
    if (!mail) return false;
    if (mail.private || mail.isPrivate) return false;
    if (store?.privacy?.isPrivate?.(mail.id)) return false;
    if (causeOf(mail)) return false;
    if (mail.sourceId && store?.privacy?.isSourceOpen && !store.privacy.isSourceOpen(mail.sourceId)) return false;
    return true;
  }

  let lastViewKey = '';
  let lastView = null;

  /** Build the current tracking view synchronously from mail + cached agent extractions + rules fallback. */
  function computeView(nowMs = now(), { cache = true, onlyOpen = false } = {}) {
    // The scanning path keeps its existing lookup. The browser display has its own cache.
    const key = cache ? [
      doors?.person?.revision?.() || '', mailboxSignature(mailbox),
      Math.floor(nowMs / 60_000), zone, agent.hasAi() ? 1 : 0,
    ].join('|') : null;
    if (cache && lastView && lastViewKey === key) return lastView;

    const nowSec = Math.floor(nowMs / 1000);
    const everyMail = collectTrackerMails(nowMs);
    const causeOf = makeMailboxPrivacyCause(everyMail, store).causeOf;
    // For an agent, a parcel is made from open mail alone, so a private mail adds no status, name or count to it.
    const mails = onlyOpen ? everyMail.filter((mail) => isMailOpenForAgent(mail, { door: doors?.agents, store, privacyCause: causeOf })) : everyMail;
    const mailsById = new Map(mails.map((m) => [m.id, m]));

    const parser = (m, text, tz) => {
      if (isCachedAgentPermitted(m, causeOf)) {
        const cached = agent.readCachedExtraction(m);
        if (cached?.decided) {
          if (!cached.isDelivery) return null;
          if (cached.tracker) {
            // Answers kept from before are held to the present evidence rule too.
            return {
              ...cached.tracker,
              // Its tracking number was already found in the mail's text.
              weak: !cached.tracker.trackingNumber && !hasOrderEvidence(m),
              subject: cached.tracker.subject || m.subject || '',
              msgId: m.id,
              isArchived: Boolean(m.isArchived),
              sourceId: m.sourceId || '',
            };
          }
        }
      }
      let fallback;
      if (m._n !== undefined) {
        const pKey = `${m._n}|${m.id}|${m.category || ''}|${tz}`;
        const hit = parsedTrackerCache.get(pKey);
        if (hit !== undefined) {
          parsedTrackerCache.delete(pKey);
          parsedTrackerCache.set(pKey, hit);
          fallback = hit;
        } else {
          fallback = parseTracker(m, text, tz) || null;
          if (parsedTrackerCache.size >= MAX_TRACKER_ROW_CACHE) parsedTrackerCache.delete(parsedTrackerCache.keys().next().value);
          parsedTrackerCache.set(pKey, fallback);
        }
      } else {
        fallback = parseTracker(m, text, tz);
      }
      if (!fallback) return null;
      return {
        ...fallback,
        isArchived: Boolean(m.isArchived),
        sourceId: m.sourceId || '',
      };
    };

    const rawTrackers = collectTrackers(mails, nowSec, zone, parser);
    const marks = trackerStore.all();
    const view = buildTrackingView(rawTrackers, marks, {
      nowSec,
      timeZone: zone,
      hasAi: agent.hasAi(),
      askingKeys: agent.askingKeys,
      askedKeys: agent.askedIds,
    });

    const displayEntries = view.cards.map((card) => displayEntryOf(card, {
      nowSec,
      timeZone: zone,
      // Fail closed: a parcel whose account cannot be shown to be open, or whose mail is marked
      // No AI, is treated as No AI so its details never reach a model.
      privacyOf: (msgId, sourceId) => {
        const mail = mailsById.get(msgId);
        // A reference we cannot resolve is unknown: it must never reach a model.
        if (!mail) return { unknown: true };
        return {
          isPrivate: Boolean(mail.private || mail.isPrivate || causeOf(mail) || store?.privacy?.isPrivate?.(msgId)),
          isNoAI: isNoAiMail(mail, sourceId, store?.privacy?.isSourceOpen),
        };
      },
    }));
    const activeDisplay = filterActiveForDisplay(displayEntries);

    const view2 = {
      ...view,
      rawTrackers,
      mails,
      mailsById,
      // `activeDisplay` carries mailRefs and privacy flags for internal joining only; never serialised.
      activeDisplay,
      display: {
        active: activeDisplay.map(publicEntry),
        byMail: activeParcelsByMail(activeDisplay),
      },
      fallback: agent.fallback(),
      undo: trackerStore.lastUndo(),
      timeZone: zone,
    };
    if (cache) {
      lastViewKey = key;
      lastView = view2;
    }
    return view2;
  }

  /** Run agent-first extraction and item naming for eligible mail (serialised so scans never overlap). */
  async function scan({ force = false } = {}) {
    if (isStopped || !isMailOn()) return computeView();
    if (running) {
      await running.catch(() => {});
      if (!force) return computeView();
    }
    const work = (async () => {
      // Live, revalidatable current-mailbox privacy gate shared by analyse and nameMissing. The
      // stable `liveCauseOf` reads whatever snapshot `revalidate` last rebuilt, so async boundaries
      // re-check the CURRENT mailbox and permissions without re-scanning the whole mailbox per item.
      let mails = collectTrackerMails();
      let causeOf = makeMailboxPrivacyCause(mails, store).causeOf;
      const liveCauseOf = (mail) => causeOf(mail);
      const revalidate = () => {
        mails = collectTrackerMails();
        causeOf = makeMailboxPrivacyCause(mails, store).causeOf;
        return new Map(mails.map((m) => [m.id, m]));
      };

      const eligible = mails.filter((m) => isMailOpenForAgent(m, { door: doors?.agents, store, privacyCause: liveCauseOf }));
      let analyseOk = true;
      if (eligible.length) {
        const { askedCount, results, fallback } = await agent.analyse(eligible, { timeZone: zone, force, privacyCause: liveCauseOf, revalidate });
        if (askedCount > 0) store.touch();
        if (fallback?.active || (askedCount > 0 && results.size === 0)) analyseOk = false;
      }
      const view = computeView();
      if (analyseOk && view.rawTrackers.length) {
        await agent.nameMissing(view.rawTrackers, view.mailsById, liveCauseOf, revalidate);
      }
      trackerStore.flush();
      return computeView();
    })();
    running = work;
    try {
      return await work;
    } finally {
      if (running === work) running = null;
    }
  }

  function wake() {
    if (isStopped || !isMailOn() || !agent.hasAi() || running) return;
    const mailRev = store.getMailDisplayRevision ? store.getMailDisplayRevision() : (doors?.person?.revision?.() || '');
    const rev = `${mailRev}:${mailboxSignature(mailbox)}`;
    if (rev === lastScanRevision) return;
    lastScanRevision = rev;
    void scan().catch(() => {});
  }

  // ---- Privacy & lifecycle event listeners --------------------------------------------------------

  function purgePrivacy({ ids = [], sourceId = '' } = {}) {
    displayVersion += 1;
    // What was read from mail that is gone, and the last view that was made of it.
    trackerRowCache.clear();
    parsedTrackerCache.clear();
    display = null;
    if (archived && !trackerStore.hasAgentData()) return;
    const sourceIds = sourceId ? [sourceId] : [];
    // Current mail (mailbox rows + person items) so a cached extraction whose mail is gone or has
    // since become private — by account, rule, mark or thread sibling — is dropped too, fail closed.
    const mails = collectTrackerMails();
    const mailsById = new Map(mails.map((m) => [m.id, m]));
    const causeOf = makeMailboxPrivacyCause(mails, store).causeOf;
    const changed = trackerStore.purgeAgentFor({
      itemIds: ids,
      sourceIds,
      isRevoked: (msgId, src) => {
        if (msgId && store?.privacy?.isPrivate?.(msgId)) return true;
        if (src && store?.privacy?.isSourceOpen && !store.privacy.isSourceOpen(src)) return true;
        const mail = mailsById.get(msgId);
        // A reference we cannot resolve as still open is unknown: fail closed and purge it.
        if (!mail) return true;
        return Boolean(causeOf(mail));
      },
    });
    const runner = getAgentFirst?.();
    if (runner) {
      for (const id of ids) runner.forgetItem?.(id);
      // Forget the runner's in-memory cache for mails now private by their *current mailbox*
      // location — not only what the agents' item door (which can still say INBOX) still exposes.
      const revoked = new Set(mails.filter((m) => isMailOpenForAgent(m, { door: doors?.agents, store, privacyCause: causeOf }) === false).map((m) => m.id));
      runner.forgetWhere?.((entry) => entry.id && revoked.has(entry.id));
      if (sourceId || !ids.length) runner.pruneUnavailable?.(doors?.agents);
    }
    agent.resetSession();
    lastScanRevision = '';
    if (changed) store.touch();
  }

  const listeners = {
    [EVENTS.madePrivate]: ({ ids = [] } = {}) => purgePrivacy({ ids }),
    [EVENTS.sourceRemoved]: ({ sourceId = '', ids = [] } = {}) => purgePrivacy({ ids, sourceId }),
    [EVENTS.choicesChanged]: () => purgePrivacy({}),
  };
  if (!archived) listeners[EVENTS.itemsAdded] = () => { lastScanRevision = ''; };
  for (const [event, fn] of Object.entries(listeners)) store.events?.on?.(event, fn);

  async function stop() {
    isStopped = true;
    for (const [event, fn] of Object.entries(listeners)) store.events?.off?.(event, fn);
    if (running) await running.catch(() => {});
    trackerStore.flush();
  }

  // A privacy change can still revoke model-derived data kept from older Drafts.
  if (archived) return { stop };

  // ---- Person-only routes -------------------------------------------------------------------------

  function viewForDisplay() {
    if (!store.getMailDisplayRevision) return computeView();
    const at = now();
    const fallback = agent.fallback();
    const inputs = [
      store.getMailDisplayRevision(), mailbox?.contentVersion?.() ?? mailbox?.all?.(), mailbox?.madeVersion?.(), displayVersion,
      Math.floor(at / 60_000), zone, isMailOn(), agent.hasAi(),
      JSON.stringify(fallback), [...agent.askingKeys].join(' '), [...agent.askedIds].join(' '),
    ];
    if (!display || inputs.some((input, index) => input !== display.inputs[index])) {
      display = { inputs, view: computeView(at, { cache: false }) };
    }
    return display.view;
  }

  const publicView = (full = viewForDisplay()) => ({
    groups: full.groups,
    cards: full.cards,
    dueToday: full.dueToday,
    closedMailIds: full.closedMailIds || [],
    checking: full.checking,
    tabLabel: full.tabLabel,
    counts: full.counts,
    fallback: full.fallback,
    undo: full.undo,
    timeZone: full.timeZone,
    display: full.display,
  });

  function requireKey(body) {
    const key = typeof body?.key === 'string' ? body.key.trim() : '';
    if (!key || key.length > 200) throw invalid('Choose a parcel first.');
    return key;
  }

  async function updateZone(rawZone) {
    if (!rawZone || fixedZone) return;
    const next = readZone(rawZone);
    if (next && next !== zone) {
      zone = next;
      await ctx.settings.write({ zone });
    }
  }

  /**
   * For a connected agent. Without the pickup code and the link of the carrier, which open the parcel to whoever has them.
   */
  function parcelsForAgent() {
    if (!isMailOn()) return [];
    const { cards, mailsById } = computeView(now(), { cache: false, onlyOpen: true });
    const clean = (value) => withoutSignInCodes(String(value || ''));
    return cards.map(({ tracker, group, title, late, etaPhrase, briefDay }) => ({
      title: clean(title), shop: clean(tracker.merchant), carrier: clean(tracker.carrier), status: clean(tracker.status), group,
      ...(/^\d{4}-\d{2}-\d{2}/.test(tracker.eta || '') ? { expected: tracker.eta.slice(0, 10) } : {}), ...(etaPhrase ? { expectedWords: clean(etaPhrase) } : {}),
      ...(late ? { isLate: true } : {}), ...(briefDay === 'collect' ? { isReadyToCollect: true } : {}),
      order: clean(tracker.order), trackingNumber: clean(tracker.trackingNumber),
      mails: [...new Set([tracker.msgId, ...(tracker.msgIds || [])])].filter((id) => mailsById.has(id)),
    }));
  }

  const post = (name, work) => ({
    method: /** @type {const} */ ('POST'),
    path: `/api/tracking/${name}`,
    door: /** @type {const} */ ('person'),
    async handle({ body }) {
      const extra = await work(body || {});
      return { body: { ok: true, ...extra, tracking: publicView() } };
    },
  });

  return {
    routes: [
      { method: 'GET', path: '/api/tracking/open', door: 'agents', handle: async () => ({ body: { parcels: parcelsForAgent() } }) },
      {
        method: 'GET',
        path: '/api/tracking/list',
        door: 'person',
        async handle({ query }) {
          await updateZone(query.get('zone'));
          wake();
          return { body: { ok: true, tracking: publicView() } };
        },
      },
      post('received', async (body) => {
        const key = requireKey(body);
        const undo = trackerStore.applyMarked([{ key, state: 'received' }], 'Marked delivered');
        return { undo };
      }),
      post('not-arrived', async (body) => {
        const key = requireKey(body);
        const undo = trackerStore.applyMarked([{ key, state: 'not_arrived' }], 'Moved back to On the way');
        return { undo };
      }),
      post('hide', async (body) => {
        const key = requireKey(body);
        const undo = trackerStore.applyMarked([{ key, state: 'hidden' }], 'Removed');
        return { undo };
      }),
      post('clear-delivered', async () => {
        const view = computeView();
        const delivered = view.cards.filter((c) => c.group === 'delivered').map((c) => c.id);
        if (!delivered.length) return { cleared: 0, undo: null };
        const label = delivered.length === 1 ? 'Cleared 1 delivered' : `Cleared ${delivered.length} delivered`;
        const undo = trackerStore.applyMarked(
          delivered.map((key) => ({ key, state: 'hidden' })),
          label,
        );
        return { cleared: delivered.length, undo };
      }),
      post('not-a-delivery', async (body) => {
        const key = requireKey(body);
        const view = computeView();
        const card = view.cards.find((c) => c.id === key);
        const sender = (typeof body?.sender === 'string' && body.sender.trim().toLowerCase()) || card?.tracker?.sender || '';
        if (!sender) {
          const undo = trackerStore.applyMarked([{ key, state: 'hidden' }], 'Removed');
          return { undo };
        }
        const undo = trackerStore.applyMarked(
          [{ key: Namespace.sender(sender), state: 'not_delivery' }],
          `Won’t show mail from ${sender} here.`,
        );
        return { undo };
      }),
      post('rename', async (body) => {
        const key = requireKey(body);
        const raw = typeof body?.name === 'string' ? body.name.replace(/[\r\n]+/g, ' ').trim().slice(0, MAX_RENAME_CHARS) : '';
        const undo = trackerStore.applyMarked(
          [{ key: Namespace.rename(key), state: raw || null }],
          raw ? `Renamed to ${raw}` : 'Name reset',
        );
        return { undo };
      }),
      post('undo', async (body) => {
        const undone = trackerStore.undo(typeof body?.id === 'string' ? body.id : '');
        return { undone };
      }),
      {
        method: 'POST',
        path: '/api/tracking/refresh',
        door: 'person',
        async handle({ body }) {
          await updateZone(body?.timeZone || body?.zone);
          const view = await scan({ force: body?.force === true });
          return { body: { ok: true, tracking: publicView(view) } };
        },
      },
    ],
    /**
     * Attach the active-parcel display projection to mail items for the person and the phone, so a
     * mail row can show carrier, status and expected day without a second scan. The agents' door is
     * left alone: `activeParcel` is display-only and `agentItem` strips it anyway, but private and
     * No-AI parcel details must never ride along on an item an agent reads.
     */
    decorate(items, door) {
      if (!Array.isArray(items) || door?.name === 'agents') return items;
      const { activeDisplay } = viewForDisplay();
      return attachActiveParcelToMail({ mailItems: items, activeDisplayEntries: activeDisplay });
    },
    status(door) {
      if (door?.name !== 'person') return undefined;
      wake();
      return publicView();
    },
    stop,
  };
}
