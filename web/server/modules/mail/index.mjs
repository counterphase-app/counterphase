/** Mail accounts: connecting them, reading them, and what the page shows of them. */
import { rememberSignInCode, signInMail } from '../../sign-in-codes.mjs';
import { instantFacts } from './instant.mjs';
import path from 'node:path';

import { sourceOfAccount } from '../../account-book.mjs';
import { startAccounts } from '../../accounts.mjs';
import { EVENTS } from '../../contract.mjs';
import { createCredentialStore } from '../../credentials.mjs';
import { AccountError } from '../../account-error.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { JsonFile } from '../../storage.mjs';
import { openAttachmentStore } from './attachments.mjs';
import { createAgentMail } from './agent-mail.mjs';
import { createChanges } from './changes.mjs';
import { classifyCategory } from './classify.mjs';
import { followUpRoutes } from './follow-ups.mjs';
import { createFinding } from './finding.mjs';
import { openMailbox } from './imap.mjs';
import { createReader, readMailForm, readSignedInMail, withoutFolders } from './mail-account.mjs';
import { createMarking } from './marking.mjs';
import { openMailLearning } from './learning-state.mjs';
import { mailNeeds } from './needs.mjs';
import { openPreferences } from './preferences.mjs';
import { createReading, readable } from './reading.mjs';
import { collectIncomingRows, collectTableSentHeaders, DAY_MS, matchSentHeaders, recordOutboxSend, scanSentHeaders, SENT_HISTORY_DAYS } from './sent-evidence.mjs';
import { typeFacts } from './sender-type.mjs';
import { createSorting } from './sorting.mjs';
import { itemsOf, syncMailbox } from './sync.mjs';
import { createUnsubscribe } from './unsubscribe.mjs';
import { createWriting } from './writing.mjs';
import { stripQuotedAndSignatures } from '../ai/field-projection.mjs';
import { createSignatures } from './signature.mjs';
import { MAX_WHOLE_MAIL_CHARS, sentText } from './sort-prompt.mjs';
import { attachActiveParcelFromMap } from '../tracking/display.mjs';

const TYPE = { name: /** @type {const} */ ('mail'), title: 'Mail', everyMs: 5 * 60_000, readForm: readMailForm };
const ASK_MS = 60_000;
const SEND_MS = 5 * 60_000;
/** How old the last reading of mail may be while the person has Mail open, or another part of Counterphase. */
const WATCHED_MS = 8_000;
const GLANCED_MS = 45_000;
/** How long a new conversation counts as just arrived for the page, while Intelligence places it. */
const ARRIVED_MS = 15 * 60_000;

/**
 * @param {{ credentials?: ReturnType<typeof createCredentialStore>, tickMs?: number, imapOptions?: object, sorting?: object, changes?: object, writing?: object, people?: any, isIdle?: () => boolean | Promise<boolean> }} [options]  For tests
 * @returns {import('../../contract.mjs').ServerModule}
 */
/** Sign-in codes by mail and content, so that listing does not search every mail again. */
const codes = new Map();
function codeIn(item) {
  const key = `${item.id}|${item.title?.length}|${item.body?.length}|${item.gist?.length}`;
  if (!codes.has(key)) {
    if (codes.size > 2000) codes.delete(codes.keys().next().value);
    codes.set(key, signInMail({ subject: item.title, text: item.body || item.gist || item.excerpt })?.code || null);
  }
  return codes.get(key);
}
function codeOf(item) {
  const code = codeIn(item);
  // The last door before any model removes it too, whatever path the text takes (ai/jobs.mjs).
  if (code) rememberSignInCode(code);
  return code;
}

export function createMailModule({ credentials, tickMs = 15_000, imapOptions, sorting, changes, writing, people, isIdle } = {}) {
  return { id: 'mail', start: (ctx) => startMail(ctx, { credentials: credentials || createCredentialStore({ dataDir: ctx.dataDir }), tickMs, imapOptions, sorting, changes, writing, people, isIdle }) };
}
export default createMailModule();

/** @param {import('../../contract.mjs').ModuleContext} ctx */
async function startMail(ctx, options) {
  const { store, mailbox: table, now, fetchFn } = ctx;
  // Keep preferences apart from the shared Mail and Calendar account book (modules/mail.json).
  const preferences = await openPreferences(new JsonFile(path.join(ctx.dataDir, 'modules', 'mail-preferences.json'), { now }), ctx.settings, now);
  const learning = await openMailLearning({ dataDir: ctx.dataDir, now, privacy: store.privacy });
  const attachments = openAttachmentStore(ctx.dataDir);
  const days = () => preferences.get().days;
  const fullInbox = () => preferences.get().fullInbox;
  const pruneAttachments = () => {
    const keep = new Set();
    for (const row of table.outgoing.all()) {
      for (const f of [...(row.data.files || []), ...(row.data.removedFiles || [])]) keep.add(f.id);
    }
    return attachments.prune(keep);
  };
  /** Reading a mailbox and changing it wait for each other, so that neither sees half of the other. */
  const busy = new Map();
  function alone(source, work) {
    const turn = (busy.get(source) || Promise.resolve()).then(work);
    busy.set(source, turn.catch(() => {}));
    return turn;
  }
  // Only the cleaned text that the summary pass can use. The reader's full message remains temporary.
  const summaryBodies = new Map();
  /** @type {ReturnType<typeof createAgentMail> | null} */
  let agentMail = null;
  const forgetSummaryBodies = ids => { for (const id of ids) { summaryBodies.delete(id); agentMail?.forget(id); } };
  let peopleProvider = options.people || null;
  const selfAddresses = new Map();
  const wasOpen = new Map(ctx.accounts.list('mail').map((account) => [sourceOfAccount(account), store.privacy.isSourceOpen(sourceOfAccount(account))]));
  let wasLearningInactive = false;

  const allMailSources = () => ctx.accounts.list('mail').map(sourceOfAccount);
  const missingMailIds = () => {
    const known = new Set(allMailSources());
    return table.folderSources().filter((source) => /^mail:[0-9a-f]{12}$/.test(source) && !known.has(source)).map((source) => source.slice(5));
  };
  const hasMissingAccounts = () => missingMailIds().length > 0;

  /** Match local Sent rows >= learnSince against permitted incoming mail (never backfills skipped history or gaps). */
  function ingestSentEvidence(source, selfAddress = '') {
    if (!peopleProvider?.recordEvidence || !store.privacy.isSourceOpen(source)) return;
    if (peopleProvider.effectiveMode?.(now())?.mode !== 'on') return;
    const minAt = learning.getLearnSince(source);
    if (!Number.isFinite(minAt)) return;
    const sentHeaders = collectTableSentHeaders(table, source, minAt);
    if (!sentHeaders.length) return;
    const incomingRows = collectIncomingRows(table, source);
    const knownSelf = [selfAddress, selfAddresses.get(source)].filter(Boolean);
    const result = matchSentHeaders({
      sentHeaders,
      incomingRows,
      source,
      selfAddresses: knownSelf,
      privacy: store.privacy,
      peopleApi: peopleProvider,
      now: now(),
      minAt,
    });
    if (result.recorded > 0) store.touch();
  }

  const readAiSettings = () => (store.readRecord ? store.readRecord('ai_state', 'settings') : store.readRecords?.('ai_state')?.settings);
  const isLearningOff = () => {
    if (peopleProvider?.effectiveMode?.(now())?.mode === 'off') return true;
    try {
      const aiSettings = readAiSettings();
      return aiSettings?.learningOff === true || aiSettings?.learningMode === 'off';
    } catch {
      return false;
    }
  };
  const isLearningPaused = () => {
    if (peopleProvider?.effectiveMode?.(now())?.mode === 'paused') return true;
    try {
      const pause = readAiSettings()?.learningPause;
      return Boolean(pause && (pause.until === null || pause.until > now()));
    } catch {
      return false;
    }
  };

  /** Record L4 Focus reading ratio for a permitted newsletter mail item (never personal mail, never seen flag). */
  function recordNewsletterReading({ id, report, at = now() } = {}) {
    if (!id || !report || isLearningOff() || isLearningPaused() || ctx.doors.agents.storyMembers(id).length > 1) return;
    const row = table.lightById(id)?.[0];
    if (!row || !store.privacy.isSourceOpen(row.source)) return;
    const full = table.read(row.n);
    const data = full?.data;
    if (!data) return;
    const made = table.madeOf(id);
    const isBulk = Boolean(data.isBulk || data.unsubscribe);
    const category = made.sort?.category || classifyCategory({
      from: data.from,
      author: data.author,
      title: data.title,
      excerpt: data.excerpt,
      isBulk,
      hasUnsubscribe: Boolean(data.unsubscribe),
    });
    const isNewsletter = category === 'newsletter' && (isBulk || made.sort?.group === 'news');
    if (!isNewsletter) return;
    const folder = row.role === 'inbox' ? 'INBOX' : row.folder;
    const res = learning.recordNewsletterVisit({
      id,
      sender: data.from?.address || data.author,
      sourceId: row.source,
      folder,
      thread: row.thread,
      body: data.text || data.excerpt || '',
      report,
      at,
    });
    if (res.recorded) {
      decorateCache.clear();
      store.touch();
    }
  }

  /** New conversations by id, with when they arrived. @type {Map<string, number>} */
  const justArrived = new Map();
  const mailListeners = {
    'people-changed': (provider) => { peopleProvider = provider || options.people || null; },
    'mail-visit': recordNewsletterReading,
    [EVENTS.rulesChanged]: ({ feedback }) => {
      decorateCache.clear();
      if (!feedback?.size) return;
      const collecting = !isLearningOff() && !isLearningPaused();
      for (const [id, wish] of feedback) {
        if (!wish || !collecting) {
          learning.recordSenderFeedback(id, null);
          continue;
        }
        const row = table.lightById(id)?.[0];
        if (!row || !store.privacy.isSourceOpen(row.source) || store.privacy.isPrivate(id)) continue;
        const data = table.read(row.n)?.data;
        if (!data) continue;
        learning.recordSenderFeedback(id, {
          ...wish, sender: data.from?.address || data.author, sourceId: row.source, folder: row.folder, thread: row.thread,
        });
      }
    },
    'learning-reset': () => {
      decorateCache.clear();
      void learning.advanceLearnSince(allMailSources(), now()).catch(() => {});
      void learning.resetNewsletters().catch(() => {});
    },
    'people-reset': () => {
      decorateCache.clear();
      void learning.advanceLearnSince(allMailSources(), now()).catch(() => {});
    },
    'learning-changed': ({ off, paused } = {}) => {
      decorateCache.clear();
      if (off || paused) {
        wasLearningInactive = true;
      } else if (wasLearningInactive) {
        wasLearningInactive = false;
        void learning.advanceLearnSince(allMailSources(), now()).catch(() => {});
      }
    },
    'people-mode-changed': ({ mode } = {}) => {
      if (mode === 'off' || mode === 'paused') {
        wasLearningInactive = true;
      } else if (mode === 'on' && wasLearningInactive) {
        wasLearningInactive = false;
        void learning.advanceLearnSince(allMailSources(), now()).catch(() => {});
      }
    },
    [EVENTS.choicesChanged]: () => {
      for (const source of allMailSources()) {
        const openNow = store.privacy.isSourceOpen(source);
        const openBefore = wasOpen.get(source);
        if (openNow && openBefore === false) {
          void learning.advanceLearnSince([source], now()).catch(() => {});
        }
        wasOpen.set(source, openNow);
      }
      if (learning.purgePrivate() > 0) store.touch();
    },
    [EVENTS.madePrivate]: ({ ids = [], basedOn = [] } = {}) => {
      const revoked = [...ids, ...basedOn.map((entry) => entry.id)];
      forgetSummaryBodies(revoked);
      if (learning.purgePrivate({ itemIds: revoked }) > 0) store.touch();
    },
    [EVENTS.sourceRemoved]: ({ sourceId, ids = [], kept = [] } = {}) => {
      forgetSummaryBodies([...ids, ...kept]);
      for (const id of ids) {
        justArrived.delete(id);
        decorateCache.delete(id);
      }
      if (learning.purgePrivate({ sourceIds: sourceId ? [sourceId] : [], itemIds: [...ids, ...kept] }) > 0) store.touch();
    },
    // Mail is checked continuously. A page that is open shows a new conversation at once, also when it is filed out of sight.
    [EVENTS.itemsAdded]: ({ ids = [] } = {}) => {
      const arrived = ids.filter((id) => table.places(id).length);
      if (!arrived.length) return;
      // Only fresh mail: what a first reading of an account brings in has not just arrived.
      for (const id of arrived) if (table.places(id).some(({ at }) => now() - at < ARRIVED_MS)) justArrived.set(id, now());
      store.events?.emit?.(EVENTS.mailArrived);
    },
    // Where a new conversation was filed is shown in Just in as soon as Intelligence placed it.
    [EVENTS.mailSorted]: ({ ids = [] } = {}) => {
      for (const [id, at] of justArrived) if (now() - at > ARRIVED_MS) justArrived.delete(id);
      if (ids.some((id) => justArrived.has(id))) store.events?.emit?.(EVENTS.mailArrived);
    },
    [EVENTS.historyCleared]: ({ ids = [] } = {}) => {
      forgetSummaryBodies(ids);
      if (learning.purgePrivate({ itemIds: ids }) > 0) store.touch();
    },
  };
  for (const [name, fn] of Object.entries(mailListeners)) store.events?.on?.(name, fn);
  store.events?.emit?.('people-request');

  const accounts = startAccounts(ctx, {
    ...TYPE,
    readForm: (body) => readMailForm(body, { canSignIn: ctx.signIns?.available().microsoft === true }),
    readSignedIn: (claim, body) => readSignedInMail(claim, body, ctx.signIns?.providers),
    recoveryIds: missingMailIds,
    async recoveryExclusions(signIn, selected) {
      const { folders } = await lookInMailbox(signIn);
      return folders.filter(({ id }) => !selected.includes(id)).map(({ id }) => id);
    },
    read: createReader(table, { days, fullInbox, isIdle: options.isIdle, onChange() { noteAnswers(); writing.notice(); store.touch(); }, alone }),
    async keep(account, memory) {
      const source = sourceOfAccount(account);
      if (table.followUps.resolve(source).changes) store.touch();
      if (memory?.selfAddress) selfAddresses.set(source, memory.selfAddress);
      const openNow = store.privacy.isSourceOpen(source);
      if (memory?.isConnect) {
        const optedIn = memory.sentHeaders === true;
        memory.isConnect = false;
        memory.sentHeaders = false;
        memory.scanIntakeSent = false;
        wasOpen.set(source, openNow);
        const at = now();
        const since = optedIn && openNow ? at - SENT_HISTORY_DAYS * DAY_MS : at;
        await learning.setLearnSince(source, since);
        if (optedIn && openNow && peopleProvider?.recordEvidence && peopleProvider.effectiveMode?.(at)?.mode === 'on') {
          try {
            const res = await alone(source, () => visit(source, (box) => scanSentHeaders({
              box,
              source,
              selfAddress: selfAddresses.get(source) || '',
              table,
              privacy: store.privacy,
              peopleApi: peopleProvider,
              now: at,
              days: SENT_HISTORY_DAYS,
            })));
            if (res.recorded > 0) {
              await peopleProvider.flush?.();
              store.touch();
            }
          } catch {
            // Optional Sent-headers scan must never prevent connecting the account.
          }
        }
        return;
      }
      if (learning.getLearnSince(source) === undefined) {
        await learning.setLearnSince(source, now());
      }
      wasOpen.set(source, openNow);
      ingestSentEvidence(source, selfAddresses.get(source) || '');
    },
    forget: async (account) => {
      const source = sourceOfAccount(account);
      selfAddresses.delete(source);
      wasOpen.delete(source);
      table.forgetSource(source);
      const senders = table.senders();
      await learning.dropLearnSince(source, (key) => senders.has(key)).catch(() => {});
      // The way back from an event to the mail that it came from.
      const links = [...store.choices.all('eventLink')].flatMap(([key, { items = [] }]) => {
        const left = items.filter((id) => store.hasStoredItem(id));
        return left.length === items.length ? [] : [['eventLink', key, left.length ? { items: left } : null]];
      });
      if (links.length) await store.choose(links);
      await Promise.resolve(pruneAttachments()).catch(() => {});
    },
    choosesParts: () => true,
  }, options);

  /** One visit to a mailbox. */
  async function visit(source, work, maxMs = ASK_MS) {
    const signal = AbortSignal.any([stopping.signal, AbortSignal.timeout(maxMs)]);
    const box = withoutFolders(await openMailbox(await accounts.signInOf(source), { ...options.imapOptions, signal }), accounts.leftOutOf(source));
    try {
      return await work(box);
    } finally {
      await box.close();
    }
  }
  /** For something that the person asked for and waits for. */
  const withBox = (source, work) => visit(source, work).catch((err) => {
    throw readable(err);
  });
  const stopping = new AbortController();
  const listed = () => ctx.accounts.list('mail').map((account) => ({ source: sourceOfAccount(account), label: account.label }));
  const reading = createReading({ table, store, now, fetchFn, days, fullInbox, withBox, alone, accounts: listed, selfAddressOf: (source) => selfAddresses.get(source) });

  /** An issue of a newsletter: sent to a list, and an answer to nothing. */
  function isIssue(id) {
    if (!table.places(id).length) return false;
    const { data } = reading.placeOf(id);
    return Boolean((data.unsubscribe || data.isList) && !data.inReplyTo && !data.refs?.length);
  }

  /** All of a mail for the page. Of one that an agent may see, the summary and Ask keep what they may read of it. */
  async function wholeMail(id) {
    const before = agentMail.look(id);
    const answer = await reading.rest(id);
    const latest = agentMail.look(id);
    if (before?.kept !== undefined && latest?.kept === before.kept) agentMail.keep(id, latest, answer.text);
    const item = latest?.kept !== undefined && ctx.doors.agents.getItem(id);
    if (item) {
      const about = { isIssue: isIssue(id) };
      const readable = (body) => sentText(stripQuotedAndSignatures(body, about), MAX_WHOLE_MAIL_CHARS);
      const text = readable(answer.text);
      if (text.length > readable(item.body).length) {
        summaryBodies.delete(id);
        if (summaryBodies.size >= 24) summaryBodies.delete(summaryBodies.keys().next().value);
        summaryBodies.set(id, { original: item.body, text });
        store.touch();
      }
    }
    return answer;
  }
  agentMail = createAgentMail({ doors: ctx.doors, privacy: store.privacy, table, reading, load: wholeMail, isIssue });

  function savedFolderMail() {
    return table.readLaterRefs().flatMap(({ id, source }) => {
      if (!table.lightById(id)?.some((row) => row.source === source)) return [];
      const row = reading.placeOf(id);
      if (row.source !== source || row.role === 'drafts') return [];
      const item = reading.asItem({ ...row, folder: row.shownIn });
      return [{ ...item, body: '', gist: '', saved: true, savedBucket: 'read-later' }];
    });
  }

  const finding = createFinding({ table, now, accounts: listed, asItem: reading.asItem, writtenItem: reading.writtenItem, isMarked: (row) => Boolean(reading.privateMark(row).private), withBox, alone });
  /** An answer from any mail program is something that the person did with that mail. What was answered before today's start is known. */
  let answered = null;
  function noteAnswers() {
    const activeMailIds = [];
    for (const entry of ctx.doors.person.listAll().values()) {
      if (entry.isHere && entry.kind === 'mail') activeMailIds.push(entry.id);
    }
    const ids = reading.answeredIds(activeMailIds);
    if (answered) for (const id of ids) if (!answered.has(id)) store.noteUse(id, 'answered');
    answered = new Set(ids);
  }
  noteAnswers();
  /** Per-item decorate memo so archiving one mail does not re-run regex classification on thousands of unchanged inbox mails. */
  const MAX_DECORATE_CACHE = 3000;
  const decorateCache = new Map();
  let decorateContextKey = '';

  const labelOf = (source) => listed().find((one) => one.source === source)?.label || 'Mail';
  const changes = createChanges({
    table, store, door: ctx.doors.person, now, labelOf, accounts: () => listed().map(({ source }) => source),
    withBox: (source, work) => alone(source, () => visit(source, work, SEND_MS)),
    refresh: (source) => accounts.keep(source, itemsOf(table, source, labelOf(source), now())),
    handlingGeneration() {
      if (isLearningOff() || isLearningPaused()) return null;
      return readAiSettings()?.visitGeneration ?? 0;
    },
    onAct(rows, kind) {
      if (isLearningOff() || isLearningPaused()) return;
      if (kind !== 'archive' && kind !== 'bin') return;
      for (const row of rows) {
        const data = table.read(row.n)?.data;
        if (!data) continue;
        learning.recordSenderHandling({
          id: row.id,
          sender: data.from?.address || data.author,
          sourceId: row.source,
          folder: row.folder,
          thread: row.thread,
          action: kind === 'bin' ? 'deleted' : 'archived',
          wasUnread: !row.isSeen && !row.isAnswered,
          at: now(),
        });
      }
    },
    onUndo(ids) { learning.forgetSenderHandling(ids); },
    ...options.changes,
  });

  const writing = createWriting({
    table, store, now, reading, withBox, visit, alone, accounts: listed, signInOf: accounts.signInOf, isOn: () => store.choices.isOn('mail'),
    isAccountAttention: (source) => accounts.list().find((one) => one.source === source)?.state === 'attention',
    attachments, attachFolders: () => preferences.get().attachFolders || [],
    onSent: (row) => {
      if (!peopleProvider?.recordEvidence || !row) return;
      const res = recordOutboxSend({
        row,
        table,
        source: row.source,
        selfAddress: selfAddresses.get(row.source) || row.data?.from || '',
        privacy: store.privacy,
        peopleApi: peopleProvider,
        now: now(),
      });
      if (res.recorded > 0) store.touch();
    },
    readFolder: (box, source, path) => syncMailbox({ box, table, source, now: now(), days: days(), fullInbox: fullInbox(), only: path }), ...options.writing,
  });

  const leaving = createUnsubscribe({ changes: table.changes, placeOf: reading.placeOf, isMarked: (place) => ['item', 'rule'].includes(reading.privateMark(place).private?.by), fetchFn, now, labelOf });

  const mark = createMarking({ store, placeOf: reading.placeOf, now, folderName: ({ source, shownIn }) => table.folders(source).find(({ path }) => path === shownIn)?.name || '' });

  const signatures = createSignatures({ table, book: ctx.accounts, signAs: () => preferences.get().signAs });

  const sorting = createSorting({
    table,
    signatures: signatures.texts,
    isIssue,
    store,
    door: ctx.doors.agents,
    now,
    askAi: ctx.askAi,
    usesClassifier: ctx.usesMailClassifier,
    getSorter: () => ctx.sorterFor?.('mail') || null,
    getSelectivity: () => ctx.selectivity?.('mail'),
    sortingLane: ctx.sortingLane || null,
    hasAi: ctx.hasAi,
    getAgentFirst: ctx.getAgentFirst,
    learning,
    isLearningOff,
    isLearningPaused,
    getPeople: () => peopleProvider,
    getGoals: ctx.getActiveGoals,
    sortGeneration: ctx.sortGeneration,
    ...options.sorting,
  });

  /**
   * The page lists mail and calendars together, and asks for both here. Calendars have their own routes, so this can go
   * once the page uses those. Without the calendar feature it is only mail.
   */
  const askCalendar = (method, name, { body, by }) => ctx.request(method, `/api/calendar/${name}`, body, by).catch((err) => {
    if (err.code === 'unavailable' && method === 'GET') return { accounts: [] };
    throw err;
  });
  async function overview({ by, door }) {
    const [mail, calendar] = await Promise.all([accounts.overview(door), askCalendar('GET', 'accounts', { by })]);
    const all = [...mail.accounts, ...calendar.accounts];
    return { ...mail, accounts: all, ...(door.name === 'person' && hasMissingAccounts() ? { missingAccounts: true } : {}) };
  }
  const isCalendar = (id) => id !== undefined && ctx.accounts.list('calendar').some((account) => account.id === id);

  async function connect(request) {
    const { body, door } = request;
    if (body?.restoreMail && body.type !== 'mail') throw new CounterphaseError('Choose Mail to restore a saved account.', 'invalid_request');
    if (!['mail', 'calendar'].includes(body?.type)) throw new CounterphaseError('Choose what to connect.', 'invalid_request');
    const done = body.type === 'calendar' ? await askCalendar('POST', 'accounts', request) : await accounts.connect(body, door);
    // An account that was connected already is named, so the page shows it instead of a new one.
    return done?.existing ? { existing: done.existing } : {};
  }
  /**
   * What there is in an account, before the person connects it or when they choose again: the names of its folders and calendars, and
   * no mail or event. Nothing is kept. One that refuses does not hide the other.
   */
  async function look({ body, by }) {
    const { id, mail, calendar } = body || {};
    if (isCalendar(id)) return { calendar: await askCalendar('POST', 'look', { body: { id }, by }) };
    if (id !== undefined) {
      const account = ctx.accounts.list('mail').find((one) => one.id === id);
      if (!account) throw new CounterphaseError('That account is not connected.', 'not_found');
      return { mail: { ...(await lookInMailbox(await accounts.signIn(id))), leftOut: account.leftOut || [] } };
    }
    if (!mail && !calendar) throw new CounterphaseError('Choose what to connect.', 'invalid_request');
    const orProblem = (work) => work.catch((err) => {
      if (err instanceof CounterphaseError) return { problem: err.message };
      throw err;
    });
    const [inMail, inCalendar] = await Promise.all([
      mail && orProblem((async () => lookInMailbox(readMailForm(mail, { canSignIn: ctx.signIns?.available().microsoft === true }).signIn))()), calendar && orProblem(askCalendar('POST', 'look', { body: calendar, by })),
    ]);
    return { ...(inMail ? { mail: inMail } : {}), ...(inCalendar ? { calendar: inCalendar } : {}) };
  }
  async function lookInMailbox(signIn) {
    const signal = AbortSignal.any([stopping.signal, AbortSignal.timeout(ASK_MS)]);
    try {
      const box = await openMailbox(signIn, { ...options.imapOptions, signal });
      try {
        const folders = await box.folders();
        return { folders: folders.filter(({ role }) => !role).map(({ path, name }) => ({ id: path, name })), keepsAll: folders.some((one) => /** @type {any} */ (one).isAll) };
      } finally {
        await box.close();
      }
    } catch (err) {
      if (err instanceof AccountError) throw new CounterphaseError(err.kind === 'stopped' ? 'The server took too long to answer.' : err.message, 'invalid_request');
      throw err;
    }
  }
  const leaveOut = (request) => (isCalendar(request.body?.id) ? askCalendar('POST', 'leave-out', request) : accounts.leaveOut(request.body, request.door));
  const remove = (request) => (isCalendar(request.body?.id) ? askCalendar('POST', 'remove', request) : accounts.remove(request.body, request.door));
  async function check(request) {
    const { body, by, door } = request;
    if (isCalendar(body?.id)) return askCalendar('POST', 'check', request);
    await accounts.check(body, door);
    if (body?.id === undefined && ctx.accounts.list('calendar').length) await askCalendar('POST', 'check', { body: {}, by });
  }

  /** @param {import('../../contract.mjs').Route['door']} door */
  const post = (name, work, door = 'caller') => ({
    method: /** @type {const} */ ('POST'), path: `/api/mail/${name}`, door,
    handle: async (request) => {
      const done = await work(request);
      return { body: { ...(await overview(request)), ...(done?.existing ? { existing: done.existing } : {}) } };
    },
  });
  async function prefer(patch) {
    const before = preferences.get();
    const settings = await preferences.set(patch);
    if (settings.days !== before.days || settings.fullInbox !== before.fullInbox) void accounts.refreshRange().catch(() => {});
    store.touch();
    return settings;
  }
  async function changeAttachFolders({ add, remove: dropFolder }) {
    const settings = add !== undefined ? await preferences.addAttachFolder(add)
      : dropFolder !== undefined ? await preferences.removeAttachFolder(dropFolder)
        : (() => { throw new CounterphaseError('Choose a folder to add or remove.', 'invalid_request'); })();
    store.touch();
    return { settings };
  }

  /**
   * What the person asked their agent to do, see modules/ask. Any other program is refused, and a mail that the agent may not
   * see is not there. Each of these can be undone.
   */
  const asked = {
    method: /** @type {const} */ ('POST'), path: '/api/mail/asked', door: /** @type {const} */ ('agents'),
    async handle({ body, by, door }) {
      if (by !== 'ask') throw new CounterphaseError('Only the person can do this, on the page.', 'not_allowed');
      const { ids, to, until } = body || {};
      if (!Array.isArray(ids) || !ids.length || !ids.every((id) => typeof id === 'string' && door.getItem(id)?.kind === 'mail')) throw new CounterphaseError('This mail is no longer here.', 'not_found');
      return { body: until === undefined ? await changes.act({ ids, to }, 'ask') : await changes.later({ ids, until }, 'ask') };
    },
  };

  /** Only the person changes their mail. */
  const ask = (name, work) => ({ method: /** @type {const} */ ('POST'), path: `/api/mail/${name}`, door: /** @type {const} */ ('person'), handle: async ({ body }) => ({ body: (await work(body || {})) || {} }) });
  return {
    routes: [
      ...followUpRoutes({ table, accounts: listed, now, onChange: () => store.touch() }),
      { method: 'GET', path: '/api/mail/accounts', door: 'caller', handle: async (request) => ({ body: await overview(request) }) },
      post('accounts', connect, 'person'),
      post('remove', remove, 'person'),
      post('leave-out', leaveOut, 'person'),
      { method: 'POST', path: '/api/mail/look', door: 'person', handle: async (request) => ({ body: await look(request) }) },
      post('check', check),
      // Mail is read every few minutes. While the person looks at Counterphase it is read more often, so that a sign-in code or a new
      // conversation is there within seconds: see Just in and Codes. The page says so while it is visible.
      { method: 'POST', path: '/api/mail/watching', door: 'person', async handle({ body }) {
        if (!store.choices.isOn('mail')) return { body: { ok: true, reading: 0 } };
        return { body: { ok: true, reading: accounts.freshen(body?.place === 'mail' ? WATCHED_MS : GLANCED_MS) } };
      } },
      { method: 'POST', path: '/api/mail/refresh', door: 'person', async handle({ body, door }) {
        if (!store.choices.isOn('mail')) return { body: { ok: false } };
        const { ids, folder } = body || {};
        if (folder && typeof folder.account === 'string' && typeof folder.path === 'string') {
          const ok = await reading.refreshFolder(folder.account, folder.path);
          return { body: { ok } };
        }
        if (!Array.isArray(ids) || !ids.length || !ids.every((id) => typeof id === 'string')) {
          throw new CounterphaseError('Choose a mail account to refresh.', 'invalid_request');
        }
        const ok = await accounts.checkForRefresh(ids, door);
        return { body: { ok } };
      } },
      { method: 'GET', path: '/api/mail/message', door: 'person', handle: async ({ query }) => ({ body: reading.open(query.get('id'), { withItem: query.get('item') === '1', source: query.get('source') || '' }) }) },
      {
        method: 'GET', path: '/api/mail/list', door: 'person',
        async handle({ query }) {
          const body = await reading.listBox(query);
          // Active parcels join the list rows for display only, after any model-bound mail work.
          const statuses = await ctx.moduleStatus(ctx.doors.person).catch(() => ({}));
          const byMail = statuses.tracking?.display?.byMail || {};
          body.items = attachActiveParcelFromMap({ mailItems: body.items, byMail });
          return { body };
        },
      },
      {
        method: 'GET',
        path: '/api/mail/search',
        door: 'person',
        handle: async ({ query }) => {
          const paging = query.has('cursor')
            ? query.get('cursor')
            : query.has('before')
              ? { at: Number(query.get('before')), ...(query.get('beforeId') ? { id: query.get('beforeId') } : {}) }
              : undefined;
          return { body: finding.find({ words: query.get('words'), accounts: query.getAll('account'), folder: query.get('folder') || '', box: query.get('box') || '' }, paging) };
        },
      },
      ask('search', finding.ask),
      { method: 'GET', path: '/api/mail/folders', door: 'person', handle: async () => ({ body: reading.folders() }) },
      { method: 'POST', path: '/api/mail/read-later', door: 'person', handle: async ({ body }) => {
        if (typeof body?.id !== 'string' || typeof body.saved !== 'boolean') throw new CounterphaseError('Invalid request.', 'invalid_request');
        const row = reading.placeOf(body.id);
        if (row.role === 'drafts') throw new CounterphaseError('Invalid request.', 'invalid_request');
        table.setReadLater(row.id, row.source, body.saved);
        store.touch();
        return { body: { ok: true } };
      } },
      { method: 'POST', path: '/api/mail/reply-preview', door: 'person',
        handle: async ({ body }) => ({ body: await sorting.replyPreview(body?.id, body?.instruction) }) },
      { method: 'POST', path: '/api/mail/reply-intents', door: 'person',
        handle: async ({ body, signal }) => ({ body: await sorting.replyIntents(body?.id, { slot: typeof body?.slot === 'string' ? body.slot : undefined, signal }) }) },
      { method: 'POST', path: '/api/mail/reply-draft', door: 'person',
        handle: async ({ body, signal }) => ({ body: await sorting.replyDraft({
          ...Object.fromEntries(['id', 'account', 'subject', 'instruction', 'style', 'draft', 'slot'].flatMap((key) => (typeof body?.[key] === 'string' ? [[key, body[key]]] : []))),
          earlier: body?.earlier,
        }, { signal }) }) },
      { method: 'POST', path: '/api/mail/rest', door: 'person', async handle({ body }) {
        return { body: await wholeMail(body?.id) };
      } },
      { method: 'POST', path: '/api/mail/asks', door: 'person', handle: async ({ body }) => {
        if (typeof body?.id !== 'string' || body.id.length > 500) throw new CounterphaseError('Invalid request.', 'invalid_request');
        return { body: { ok: true, ...sorting.wantAsks(body.id) } };
      } },
      {
        method: 'POST', path: '/api/mail/summary', door: 'person',
        async handle({ body }) {
          await sorting.summarise(body?.id);
          return { body: {} };
        },
      },
      asked,
      ask('act', async (body) => changes.act(body, 'person',
        body.selectedInbox === true ? await ctx.listView(ctx.doors.person) : undefined)),
      ask('recover', async (body) => {
        const staggerMs = Number.isFinite(body?.staggerMs) && body.staggerMs >= 0 && body.staggerMs <= 10_000 ? body.staggerMs : 1500;
        const scheduled = accounts.recover?.({ staggerMs }) || [];
        changes.recover();
        writing.recover();
        if (ctx.accounts.list('calendar').length) void askCalendar('POST', 'check', { body: {}, by: 'person' }).catch(() => {});
        return { scheduled };
      }),
      ...writing.routes,
      ask('undo', changes.undo),
      ask('later', async (body) => changes.later(body, 'person',
        body.selectedInbox === true ? await ctx.listView(ctx.doors.person) : undefined)),
      ask('noted', changes.noted),
      ask('unsubscribe', leaving.unsubscribe),
      ask('private', mark),
      { method: 'GET', path: '/api/mail/settings', door: 'person', handle: async () => ({ body: { settings: preferences.get() } }) },
      ask('settings', prefer),
      ask('signature', async (body) => {
        await signatures.set(body);
        store.touch();
      }),
      ask('attach-folders', changeAttachFolders),
      { method: 'GET', path: '/api/mail/changes', door: 'person', handle: async () => ({ body: changes.log() }) },
      { method: 'POST', path: '/api/mail/file', door: 'person', handle: async ({ body }) => ({ body: await reading.file(body || {}) }) },
      { method: 'POST', path: '/api/mail/pictures', door: 'person', handle: async ({ body }) => ({ body: await reading.pictures(body || {}) }) },
    ],
    decorate(items, door) {
      const includeReading = !door || door.name === 'person';
      const sortOf = sorting.describer({ includeReading });
      const answering = reading.answering();
      const forPerson = door?.name === 'person';
      const atBucket = Math.floor(now() / 60_000);
      const sourcesOpenKey = listed().map(({ source }) => `${source}:${store.privacy.isSourceOpen(source) ? 1 : 0}`).join(',');
      const ctxKey = `${includeReading ? 1 : 0}|${forPerson ? 1 : 0}|${table.madeVersion()}|${sorting.decorateVersion()}|${table.repliedHere().size}|${forPerson ? table.correspondents().size : 0}|${isLearningOff() ? 1 : 0}|${isLearningPaused() ? 1 : 0}|${atBucket}|${[...table.sortedSources()].sort().join(',')}|${sourcesOpenKey}|${store.privacy.ids().size}`;
      if (ctxKey !== decorateContextKey) {
        decorateCache.clear();
        decorateContextKey = ctxKey;
      }
      return items.map((item) => {
        if (item.kind !== 'mail') return item;
        const row = table.lightById(item.id)?.[0];
        const conv = row ? table.conversationOf(row) : null;
        const later = changes.untilOf(item.id);
        const until = later && item.status === 'later' ? later.until : 0;
        const hasDraft = answering.has(item.id);
        const arrivedAt = forPerson ? (justArrived.get(item.id) || 0) : 0;
        const isStoryCopy = Boolean(item.read && ctx.doors.person.storyMembers(item.id).length > 1);
        const cached = decorateCache.get(item.id);
        if (
          cached
          && cached.row === row
          && cached.conv === conv
          && cached.status === item.status
          && cached.read === item.read
          && cached.pinned === Boolean(item.pinned)
          && cached.saved === Boolean(item.saved)
          && cached.lowered === Boolean(item.lowered)
          && cached.sectionChoice === (item.sectionChoice || '')
          && cached.privateBy === (item.private?.by || '')
          && cached.title === item.title
          && cached.gist === item.gist
          && cached.body === item.body
          && cached.publishedAt === item.publishedAt
          && cached.until === until
          && cached.hasDraft === hasDraft
          && cached.arrivedAt === arrivedAt
          && cached.isStoryCopy === isStoryCopy
        ) {
          return { ...item, read: cached.outRead, avatarTone: cached.avatarTone, mail: cached.mail };
        }
        let described = reading.describeItem(item, sortOf, later, hasDraft);
        // A sign-in code is found here, without a model, and only the person's own page is told it. Also of private mail
        // and of an account without an agent: it stays on this computer.
        const isInbox = forPerson && described.mail?.box === 'inbox';
        const code = isInbox ? codeOf(item) : null;
        if (code) described = { ...described, mail: { ...described.mail, signInCode: code } };
        const instant = isInbox ? instantFacts(item, () => (row ? table.read(row.n).data : {})) : {};
        if (isInbox) described = { ...described, mail: { ...described.mail, ...instant } };
        // For Group by in the list, from rules alone and only on the person's own page.
        if (forPerson && described.mail?.box === 'inbox') described = { ...described, mail: { ...described.mail, ...typeFacts(item, { isSignIn: Boolean(codeIn(item) || instant.signInLink), conversation: conv || [], correspondents: table.correspondents() }) } };
        // When it reached this inbox, which a sender's clock does not say. Just in starts from there.
        if (arrivedAt) described = { ...described, mail: { ...described.mail, arrivedAt } };
        const out = isStoryCopy ? { ...described, read: true } : described;
        if (decorateCache.size >= MAX_DECORATE_CACHE) decorateCache.delete(decorateCache.keys().next().value);
        decorateCache.set(item.id, {
          row, conv, status: item.status, read: item.read,
          pinned: Boolean(item.pinned), saved: Boolean(item.saved), lowered: Boolean(item.lowered), sectionChoice: item.sectionChoice || '',
          privateBy: item.private?.by || '',
          title: item.title, gist: item.gist, body: item.body, publishedAt: item.publishedAt,
          until, hasDraft, arrivedAt, isStoryCopy,
          outRead: out.read, avatarTone: out.avatarTone, mail: out.mail,
        });
        return out;
      });
    },
    needs: ({ items, door }) => [...writing.needs(door), ...mailNeeds(items, preferences.get(), (source) => table.folders(source).some(({ role }) => role === 'bin'))],
    /** For the AI feature's status and the first Brief. Counts only, never content. */
    mailSortingJob: () => sorting.job(),
    mailFirstPass: () => sorting.firstPass(),
    mailLearningCount: () => learning.usefulCount(),
    mailSummaryRank: sorting.summaryRank,
    /** For Ask, inside this server. No route leads here. */
    agentMail: { item: agentMail.item, refusal: agentMail.refusal, pictures: agentMail.pictures, text: agentMail.text },
    mailSummaryBody({ id, body }) {
      const loaded = summaryBodies.get(id);
      return loaded?.original === body ? loaded?.text : undefined;
    },
    mailIsIssue: isIssue,
    /** Before a longer summary or a detailed note: all of a mail that is only here in part, from the mailbox. */
    async loadMailText(id) {
      const found = agentMail.look(id);
      if (!found || found.refused || !found.isPart || signInMail({ subject: found.title, text: found.kept })) return;
      const item = ctx.doors.agents.getItem(id);
      if (!item || summaryBodies.get(id)?.original === item.body) return;
      // Without the mailbox, what is here has to do.
      await wholeMail(id).catch(() => {});
    },
    mailIntelligenceCoverage: () => sorting.intelligenceCoverage(ctx.hasItemSummary),
    attachToDraft: (params) => writing.attachToDraft({ ...params, door: params?.door || ctx.doors.agents }),
    sources: accounts.sources,
    findable: finding.findable,
    /** The person also sees which accounts there are, because each is a list of its own. */
    status: (door) => {
      const status = accounts.status(door);
      if (door.name !== 'person') return status;
      const readLater = savedFolderMail();
      return {
        ...status,
        ...(readLater.length ? { readLater } : {}),
        list: accounts.list().map((account) => ({ ...account, ...signatures.shown(account.source) })),
        contentRevision: table.contentVersion(),
        ...(hasMissingAccounts() ? { missingAccounts: true } : {}),
        sorting: sorting.status(),
        changes: changes.status(),
        writing: writing.status(),
        settings: preferences.get(),
      };
    },
    async stop() {
      stopping.abort();
      for (const [name, fn] of Object.entries(mailListeners)) store.events?.off?.(name, fn);
      await Promise.all([accounts.stop(), sorting.stop(), changes.stop(), writing.stop(), learning.flush()]);
      try { table.flushMade?.(); } catch (err) { console.warn(`Counterphase mail_made flush on stop failed: ${err?.code || err?.message || err}`); }
    },
  };
}
