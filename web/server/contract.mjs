/**
 * Shared contract for server features. Change it only through the integrator.
 *
 * A feature is a module in `server/modules/<id>/index.mjs`. It gets everything it needs from the
 * context below and never imports another feature. The live server checks access before any route runs.
 */

/** Same order everywhere: web, phone, MCP. */
export const ITEM_KINDS = Object.freeze(['mail', 'reading', 'podcast', 'video', 'social', 'event', 'note']);

/**
 * The exact fields an item may carry across the agents' door (MCP, Ask, agent snapshot).
 * Any new person-only field added to items or decorators stays out by default unless explicitly listed here.
 */
export const AGENT_ITEM_FIELDS = Object.freeze([
  'id',
  'kind',
  'module',
  'sourceLabel',
  'isRss',
  'author',
  'title',
  'gist',
  'body',
  'timestampLabel',
  'priority',
  'chips',
  'sourceUrl',
  'account',
  'media',
  'durationSec',
  'extra',
  'publishedAt',
  'status',
  'saved',
  'pinned',
  'briefDay',
  'read',
  'userNote',
  'noteUpdatedAt',
  'writtenAt',
  'sortOrder',
  'positionSec',
  'positionAt',
  'readMinutes',
  'readPlace',
  'readPlaceAt',
  'keyPoints',
  'storyEvidence',
  'storyEvents',
  'summaryBy',
  'subjects',
  'why',
  'lowered',
  'hiddenBy',
  'alsoIn',
  'groupLead',
  'mail',
]);

/** The exact fields `item.mail` may carry across the agents' door. Personal scoring fields stay out. */
export const AGENT_MAIL_FIELDS = Object.freeze([
  'account',
  'box',
  'folder',
  'conversation',
  'count',
  'hasFiles',
  'isAnswered',
  'hasDraft',
  'until',
  'lane',
  'group',
  'category',
  'worthReading',
  'line',
  'ask',
  'due',
  'replies',
  'summary',
  'sort',
]);

/** The exact fields a "Needs you" line may carry across the agents' door. */
export const AGENT_NEED_FIELDS = Object.freeze(['id', 'kind', 'title', 'detail', 'item', 'open', 'dueAt', 'until', 'actions']);

function pickFields(source, fields) {
  const out = {};
  for (const field of fields) {
    if (Object.hasOwn(source, field) && source[field] !== undefined) out[field] = source[field];
  }
  return out;
}

/**
 * Projects one item to the explicit allow-list for the agents' door.
 * Local goals, learnt habits, people reasons, local labels and any future person-only fields are never copied.
 * @param {any} item
 */
export function agentItem(item) {
  if (!item || typeof item !== 'object') return item;
  const out = {};
  for (const field of AGENT_ITEM_FIELDS) {
    if (!Object.hasOwn(item, field) || item[field] === undefined) continue;
    if (field === 'why') {
      if (typeof item.why === 'string' && item.why && !item.whyGoal && !item.whyLearnt && !item.whyPersonId) out.why = item.why;
      continue;
    }
    if (field === 'mail') {
      if (item.mail && typeof item.mail === 'object' && !Array.isArray(item.mail)) out.mail = pickFields(item.mail, AGENT_MAIL_FIELDS);
      continue;
    }
    if (field === 'hiddenBy') {
      if (item.hiddenBy && typeof item.hiddenBy === 'object' && !Array.isArray(item.hiddenBy)) out.hiddenBy = pickFields(item.hiddenBy, ['id', 'label']);
      continue;
    }
    if (field === 'readPlace') {
      if (item.readPlace && typeof item.readPlace === 'object' && !Array.isArray(item.readPlace)) out.readPlace = pickFields(item.readPlace, ['block', 'progress']);
      continue;
    }
    if (field === 'chips') {
      if (Array.isArray(item.chips)) out.chips = item.chips.filter((one) => one && typeof one === 'object').map((one) => pickFields(one, ['label', 'tone']));
      continue;
    }
    if (field === 'alsoIn') {
      if (Array.isArray(item.alsoIn)) out.alsoIn = item.alsoIn.filter((one) => one && typeof one === 'object').map((one) => pickFields(one, ['id', 'source', 'title', 'url']));
      continue;
    }
    out[field] = item[field];
  }
  return out;
}

/**
 * Projects one "Needs you" line to the explicit allow-list for non-person doors.
 * @param {any} line
 */
export function agentNeedLine(line) {
  if (!line || typeof line !== 'object') return line;
  const out = pickFields(line, AGENT_NEED_FIELDS);
  if (Array.isArray(out.actions)) {
    out.actions = out.actions.filter((one) => one && typeof one === 'object').map((one) => pickFields(one, ['label', 'icon', 'path', 'body']));
  }
  return out;
}

/**
 * The parts that a person switches on or off, in the order of the menu until they choose another. Off means: no place in
 * the page, the Brief, search, the tools of agents or the phone, no fetching and no AI. Its data stays.
 * Every item has one of these as `module`. See item-modules.mjs.
 *
 * `isReady: false` only keeps the place and the name. There is nothing behind it yet, so it cannot be switched on.
 * `canHaveTab` says that it can have its own tab. Without one, such modules share one Feed.
 */
export const MODULES = Object.freeze({
  feeds: { about: 'Articles from websites' },
  youtube: { about: 'Channels and playlists of YouTube', canHaveTab: true },
  social: { about: 'Posts of public accounts', canHaveTab: true },
  podcasts: { about: 'Episodes', canHaveTab: true },
  mail: { about: 'Mail accounts' },
  calendar: { about: 'Events, from calendars, files and mail' },
  reminders: { about: "Counterphase's own reminders: title, note, time, done" },
  notes: { about: 'Notes of the person, and those that an agent wrote for them' },
  progress: { about: 'What agents are working on, live', defaultOff: true },
});

/**
 * What a feature says to `store`, so that it is kept for as long as the person expects (modules/keep):
 *
 * - `setBasis('highlight', id, [itemId])` when something is highlighted. The text of that item then stays. An empty list ends it.
 * - `noteUse(id, 'played', { positionSec })` and `noteUse(id, 'answered')`, for what the person did themselves.
 * - `recordChange({ kind, by, label, title, before, after, undo: { path, body } })` for every change that the person can undo
 *   and that is not an item, note or choice. `before` and `after` have the same keys, such as `rule:<id>`. `by` can be `rule`,
 *   with `because` in words. The label is short and in the past: “Removed the source”.
 */

/**
 * What a person or their agent can do to an item. Values are the change sent to the store.
 * Every action here is reversible. Nothing in this list may ever send, publish or delete.
 */
export const ACTIONS = Object.freeze({
  done: { status: 'done' },
  later: { status: 'later' },
  restore: { status: 'active' },
  save: { saved: true },
  unsave: { saved: false },
  pin: { pinned: true },
  unpin: { pinned: false },
  addToBrief: { briefDay: 'today' },
  removeFromBrief: { briefDay: '' },
  markRead: { read: true },
  markUnread: { read: false },
});

/**
 * Who makes a change. The server judges this from the way the change came in, never from what is said in it.
 *
 * `person`: on the page. `ask`: Ask inside Counterphase, at the request of the person. Both show at once on the open page.
 * `agent`: every other program. Its changes are for the next page. Only what the person does themselves teaches anything.
 * @typedef {'person' | 'ask' | 'agent'} Origin
 */

/** Events on `ctx.store.events`. Listeners must not throw and must not block. */
export const EVENTS = Object.freeze({
  /** { ids: string[] } New items. Not sent for updates. */
  itemsAdded: 'items-added',
  /** No detail. New conversations reached a mail inbox, so that an open page shows them within seconds. */
  mailArrived: 'mail-arrived',
  /** { ids: string[] } Intelligence placed these conversations. */
  mailSorted: 'mail-sorted',
  /** { id: string } Whole article text was stored for a non-private item and is available to the reader. */
  articleStored: 'article-stored',
  /** { changes: { id: string, status?, saved?, pinned?, briefDay?, read?, savedBucket?, userNote? }[], by: 'person' | 'ask' | 'agent',
   *   before: Record<string, { status: string, pinned: boolean, briefDay?: string }>, isUndo?: boolean } */
  stateChanged: 'state-changed',
  /** { sourceId: string, ids: string[], kept: string[], basedOn: { type: string, id: string }[] } The person removed a source. Forget
   *  what was learnt and made from it, also from the items that are `kept`. `basedOn` is what was made from them, such as notes. */
  sourceRemoved: 'source-removed',
  /** { id: string, title: string, topic?: string, by?: Origin } A source, by its address or source id, is about to be removed. */
  sourceLeaving: 'source-leaving',
  /** {} The person changed what is on, what their agent may read, or what is private. */
  choicesChanged: 'choices-changed',
  /** { ids: string[], basedOn: { type: string, id: string }[] } Agents could read these until now. Delete at once what was made and
   *  learnt from them, and everything in `basedOn` that an AI made. Notes and events there have become private themselves. */
  madePrivate: 'made-private',
  /** { ids: string[] } The person cleared the history. These items are gone, so what is left about them goes too. */
  historyCleared: 'history-cleared',
  /** { interests: string[], less: string[], by?: Origin } Topics to show more and less of. Sent at the start, then without `by`,
   *  and with every change. */
  topicsChanged: 'topics-changed',
  /** { ruleOf: (item: any) => null | { effect: 'more' | 'less' | 'never', madeAt: number, since: number } } What the rules of the person
   *  say about an item as clients see it. Sent at the start and after every change, also when an AI has judged an item. */
  rulesChanged: 'rules-changed',
  /** { was: string, now: string } A source is now called by its site's own name, not by the title of its feed. */
  sourceNamed: 'source-named',
});

/**
 * @typedef {Object} SourceEntry            One item from a source other than a plain feed
 * @property {string} externalId            Stable within the source
 * @property {'mail' | 'reading' | 'podcast' | 'video' | 'social' | 'event'} kind
 * @property {string} sourceLabel
 * @property {string} title
 * @property {string} [author]
 * @property {string} [excerpt]             Plain text
 * @property {string} [body]                Plain text, never HTML
 * @property {string} [url]                 http or https
 * @property {number} publishedAt           Milliseconds
 * @property {ItemMedia} [media]
 * @property {string} [picture]             http or https. Only the server ever asks for it
 * @property {Record<string, string | number | boolean>} [extra]   Shown to clients. No addresses or secrets
 * @property {string} [sender]              Of a mail: the address alone, in lower case
 * @property {string} [folder]              Of a mail
 * @property {{ links: string[], seen?: boolean, replyTo?: string[] }} [storyMail]   Local matching evidence for a newsletter
 * @property {string[]} [thread]            Of a mail: keys that it shares with the rest of its conversation, its own first
 * @property {string[]} [basedOn]           Ids of the items that it was made from, such as the mail that brought an event
 *
 * @typedef {{ url: string, mimeType: string, durationSec?: number, bytes?: number, watchUrl?: string,
 *   chapters?: { startSec: number, title: string }[], chaptersUrl?: string, transcript?: { url: string, type: string, revision: string } }} ItemMedia   `url` is https for audio and video
 *
 * @typedef {Object} ModuleContext
 * @property {() => { key: string, label: string, ids: string[] }[]} [trendingTopics]   Of the trending feature, only for the written Brief
 * @property {() => boolean} [localEdition]
 * @property {(id: string, revision: string) => boolean} [hasPreparedTranscript]
 * @property {(id: string, revision: string) => string | undefined} [preparedTranscriptText] Only for a model on this computer
 * @property {(id: string) => { overview: string, text?: string, points?: string[] } | undefined} [spokenSummaryOf] For `brief`: a summary written from a transcript
 * @property {() => boolean} [canWriteEdition]
 * @property {() => boolean} [editionPaused]
 * @property {() => boolean} [editionToolPaused]
 * @property {() => any} [editionCache]
 * @property {() => AbortSignal} [briefSignal] Aborted while the Brief is switched off
 * @property {(enabled: boolean) => void} [setBriefEnabled] Only the layout owner publishes this setting
 * @property {(place: 'feed' | 'mail') => string | undefined} [selectivity]   How much that place shows: `calm`, `balanced` or `more`, the
 *   person's choice in the layout. Sorting raises fewer or more items with it, see modules/ai/selectivity.mjs
 * @property {() => string[]} [favourites]   Starred favourite source and author names. Never sent to an AI, only whether an item has one
 * @property {string} dataDir
 * @property {ReturnType<typeof import('./door.mjs').withoutItems>} store   Writing, sources and events. Items come only through a door
 * @property {import('./door.mjs').Doors} doors   The ways to items. Everything for an AI or an agent, and all learning, uses `doors.agents`
 * @property {{ item: (id: string) => any, refusal: (id: string) => string, pictures: (id: string) => { part: string, words: string, isMail: true }[], text: (id: string) => Promise<{ text: string, note?: string }> }} [agentMail]   Only for Ask and its search: one mail as an agent may read it, also archived
 * @property {(id: string) => string | undefined} [transcriptOf]   Only for Ask, and for a longer summary or note by the person's chosen model: the transcript of a public episode or video that is here already. Never fetches
 * @property {(id: string) => { has: boolean, canFetchCaptions: boolean, madeAt?: number } | undefined} [transcriptStanding]   Only for Ask: whether there is a transcript, and whether a video's captions could be asked for
 * @property {(id: string) => boolean} [canTranscribeItem]   Only for Ask: whether an episode could be transcribed on this computer
 * @property {(id: string) => { timeSec: number, text: string }[] | undefined} [transcriptCuesOf] The same with its times, for `ai`
 * @property {() => ReturnType<ReturnType<typeof import('./modules/ai/ask-models.mjs').createAskModels>>} [askModels]   Only for Ask: the models that a conversation can be switched to
 * @property {(id: string) => string | undefined} [articleTextOf] Cached article text for an item the agents' door can see. Never fetches.
 * @property {(id: string, url: string, cues: { timeSec: number, endSec: number, text: string }[]) => Promise<boolean>} [keepMadeTranscript]   Only for
 *   `speech`: keeps a transcript that it made of the sound at `url`. False when the episode may no longer have it
 * @property {(door: import('./door.mjs').Door, options?: { also?: Set<string> }) => Promise<any[]>} listView    Items as the browser shows them: same order, summaries
 *   and `why`. Waits until every feature has started, so never await it inside `start`
 * @property {() => Promise<import('./config.mjs').ServerConfig>} readConfig   Setup answers, read fresh
 * @property {() => Promise<import('./config.mjs').FeedConfig[]>} getFeeds   Only of modules that are on
 * @property {() => Promise<string[]>} [getFollowed]   Every feed and account the person follows, by address or source id, also
 *   of modules that are off. What is kept about those stays. Never await it inside `start`
 * @property {typeof import('./safe-fetch.mjs').safeFetch} fetchFn             The only way to fetch public content
 * @property {{ read: () => Promise<any>, write: (value: unknown) => Promise<void> }} settings   This module's own file
 * @property {(method: 'GET' | 'POST', path: string, body?: unknown, by?: Origin) => Promise<any>} request   Another feature's route,
 *   without the network. Pass on who asked. Without `by` it has the rights of an agent. Throws what the route throws, or `unavailable` when that feature is not running
 * @property {NonNullable<RunningModule['askAs']>} askAi   One question to the person's AI, as one of the JOBS in modules/ai/jobs.mjs. `ids` are
 *   of every item in it. Throws an AiError when the AI is off, away or at its limit, and `message` then says so to the person
 * @property {Awaited<ReturnType<typeof import('./account-book.mjs').openAccountBook>>} accounts   Mail accounts and calendars
 * @property {ReturnType<typeof import('./sign-in/keeper.mjs').createSignInKeeper>} [signIns]   Signing in with Google or Microsoft, shared by mail and calendar
 * @property {ReturnType<typeof import('./modules/mail/table.mjs').openMailTable>} [mailbox]   Only for `mail`, and only for the person's door
 * @property {() => Promise<import('./contract.mjs').Cache[]>} [listCaches]   Of every feature. Never await it inside `start`
 * @property {Awaited<ReturnType<typeof import('./modules/keep/backups.mjs').openBackups>>} [backups]
 * @property {(what: import('./run-server.mjs').Replacement) => Promise<void>} [replaceData]   Closes everything, changes the files and
 *   opens it again. Only after the answer was sent, see `after` of a route
 * @property {Awaited<ReturnType<typeof import('./agents/register.mjs').openAgentRegister>>} [agents]   Who they are, for the person
 * @property {() => import('./run-server.mjs').Outcome | null} [lastReplacement]   How that went, for the page
 * @property {() => number} now
 * @property {(message: string) => void} onWarning     Never include content, addresses or secrets
 * @property {(about: { zone?: string }) => { id: string, findable: Findable }[]} [listFindable]   Only for `search`. What the other features let the person find
 * @property {(door: import('./door.mjs').Door) => Promise<NeedLine[]>} [listNeeds]   The lines of "Needs you" that this door may know
 * @property {(door: import('./door.mjs').Door) => Promise<Record<string, any>>} [moduleStatus]   Status summary of every running feature for this door
 * @property {() => number} [awakeSince]       When the server started, or the computer woke up
 * @property {() => Promise<import('./source-checks.mjs').SourceCheck[]>} [checkSources]   When every source was last checked,
 *   feeds and accounts alike, of modules that are on. Waits until every feature has started, so never await it inside `start`
 *
 * @typedef {Object} Route
 * @property {'GET' | 'POST'} method
 * @property {string} path                  Starts with `/api/<module id>/`
 * @property {'person' | 'caller' | 'agents' | 'none'} door   Which way to items it uses. See ROUTE_DOORS in door.mjs. Without one the
 *   feature does not start
 * @property {boolean} [onlyPage]           Never for another feature, whoever it says asked: not through `request`. For what can't be undone
 * @property {boolean} [asksPerson]         It puts something in front of the person that they did not ask for, such as a suggestion or another look. An
 *   agent that the person muted cannot use it
 * @property {boolean} [beforeApproval]     An agent that the person did not approve yet can use it too. Only for the first setup, which
 *   comes before the approval. `agent` is null then, and the answer may say nothing about what the person has
 * @property {(request: { body: any, query: URLSearchParams, by: Origin, signal?: AbortSignal, agent?: import('./agents/current.mjs').CallingAgent | null, door?: import('./door.mjs').Door }) => Promise<{ status?: number, body: unknown, after?: () => void }>} handle
 *   `by` is judged by the server from the connection, and so is `agent`: the one that the person approved, and null for an agent without a
 *   name, for Ask and for the person. Its name is for the person to read. Tell agents apart by `id`. Read items only through `door`. `after` runs when the answer has been sent
 *
 * @typedef {Object} RunningModule
 * @property {(items: any[]) => Map<string, { same: string[], different: string[] }>} [storyEvents]   Recent worker judgments scoped to the supplied Stories items.
 * @property {Route[]} [routes]
 * @property {(feeds: import('./config.mjs').FeedConfig[]) => import('./config.mjs').FeedConfig[]} [feeds]   Fast and synchronous.
 *   Adds to or removes from the feeds chosen in setup. They are then fetched, listed and shown like the others
 * @property {() => import('./source-checks.mjs').CheckedSource[]} [sources]   What this feature checks itself, apart from feeds. It
 *   records each check with `store.recordCheck`
 * @property {(items: any[]) => any[]} [decorate]      Fast and synchronous. May reorder items, set `gist`, `why`,
 *   `priority`, `keyPoints`, `chips`, `summaryBy` (who wrote an AI `gist`) and `lowered` (the person asked for less of this)
 *   and `pagePlace` (its place on the front page, from 0, while it is unread), and must keep every item. Items that report
 *   the same event have one lead: it gets `alsoIn: { id, source, title, url? }[]` (at most 8 others), and every other one
 *   gets `groupLead`, the id of the lead, and takes no place on the front page. `hiddenBy: { id, label }` is the rule of the
 *   person that moves an item out of view: it stays in search and in the list "Hidden by rules". `pageKeeps` says that an item of the open
 *   page stays where it is, and `pageView` the status and pin that the page still shows after a change by an agent. Call `store.touch()` when its result changes
 * @property {(door: import('./door.mjs').Door, how: { isLook: boolean }) => Record<string, unknown>} [status]  Small public summary shown in the snapshot. `isLook` is false when no page asks
 *   under `modules.<id>`, with only what this door may know
 * @property {() => Cache[]} [caches]   What can be made again, so that the person can clear it. Never what they made themselves
 * @property {(about: { door: import('./door.mjs').Door, items: any[], checks: import('./source-checks.mjs').SourceCheck[], at: number }) => NeedLine[]} [needs]
 *   What asks something of the person now, for "Needs you" in the Brief. Fast and synchronous. See needs.mjs for the order
 * @property {() => { key: string, label: string, ids: string[] }[]} [trendingTopics]   Of the trending feature, only for the written Brief
 * @property {() => boolean} [localEdition]
 * @property {(id: string, revision: string) => boolean} [hasPreparedTranscript]
 * @property {(id: string, revision: string) => string | undefined} [preparedTranscriptText] Only for a model on this computer
 * @property {() => boolean} [canWriteEdition]
 * @property {() => boolean} [editionPaused]
 * @property {() => boolean} [editionToolPaused]
 * @property {{read: () => any, write: (value: any) => void}} [editionCache]
 * @property {(job: string, request: import('./modules/ai/jobs.mjs').Request | ((ai: { staysLocal: boolean }) => import('./modules/ai/jobs.mjs').Request), options?: { isAsked?: boolean, choice?: object }) => Promise<{ text: string, by: string, model?: string }>} [askAs]
 *   Only of the AI feature. What `ctx.askAi` calls. `request` can be a function of the AI that gets it. `isAsked`: the person waits for it. `by` is the AI that answered
 * @property {(about: { zone?: string }) => Findable} [findable]   What Find looks in apart from items and notes. Only for the person: nothing of it
 *   ever reaches an agent or an AI. Fast and synchronous. `zone` is where the person is
 * @property {{ path: string, land: (query: URLSearchParams) => void | Promise<string> }} [landing]   Where another site sends the browser back to. Anyone can open it,
 *   so `land` only acts on a random number that it gave out itself. It answers nothing, and the page opens as usual. A promise gives the words for
 *   that tab instead, which has no access: for a sign-in that the page started in another tab
 * @property {(place: 'feed' | 'mail') => string} [selectivity]   Only of the layout feature. What `ctx.selectivity` calls
 * @property {() => string[]} [favourites]   Only of the sources feature. What `ctx.favourites` calls
 * @property {(item: any) => string | undefined} [articleTextOf] The reading feature's cached article text.
 * @property {(id: string, url: string, cues: { timeSec: number, endSec: number, text: string }[]) => Promise<boolean>} [keepMadeTranscript]   Only of the sources feature
 * @property {() => Promise<void>} [stop]
 *
 * @typedef {{ key: string, list: () => FindableEntry[], isPrivate?: (id: string) => boolean } | { index: import('../src/shared/find/engine.js').Index, isName: (word: string) => boolean, isPrivate: (id: string) => boolean, warm: () => void, read: (id: string) => FindableEntry | null }} Findable
 *   Either everything, again as soon as `key` is another one, or an index of the feature itself. `isPrivate` is needed when
 *   an entry can come from an account or an item that no AI may read: Find never starts an AI for a question that it answers
 * @typedef {Object} FindableEntry   One thing that can be found. `note` and `text` are only looked in
 * @property {string} id
 * @property {string} kind                  One of ITEM_KINDS, `reminder` or `highlight`
 * @property {string} title
 * @property {number} at                    Of a series the time that is nearest to now
 * @property {string} [author]
 * @property {string} [source]
 * @property {string} [note]
 * @property {string} [text]
 * @property {string} [event]               How the calendar knows it
 * @property {{ at: number, event: string }[]} [times]   Every time of a series
 * @property {string} [item]                The item that it was made from
 * @property {string} [conversation]        Only the best of a conversation is shown
 * @property {string} [account]
 * @property {string} [place]
 *
 * @typedef {{ id: string, name: string, note?: string, size: () => number | Promise<number>, clear: () => Promise<void> }} Cache
 *   `name` is for the person, such as “Pictures”, and `note` says what making it again takes. The size is in bytes
 * One line of "Needs you". A feature answers all of its lines every time, from what it has at hand, and calls `store.touch()` when
 * they change. The Brief puts them in order: reminders that are due, then reminders, mail, events and sources, each by `dueAt`
 * and otherwise as given. So a mail feature needs no more than, for example:
 *   needs: ({ door }) => asked.filter(({ id }) => door.getItem(id)).map(({ id, from, subject, ask }) => ({
 *     id: `mail:${id}`, kind: 'mail', item: id, title: subject, detail: `${from}. ${ask}`,
 *     actions: [{ label: 'Done', icon: 'check', path: '/api/mail/asked', body: { id, done: true } }] }))
 * A line with an `item` is left out for a door that may not see the item, and reaches the AI job `brief` only through the
 * agents' door. A rule or "less" of the person takes its line away at once, unless it is a reminder. Text from a mail is only ever shown as text. A line without `item` or `open` is not a button.
 * @typedef {Object} NeedLine
 * @property {string} id                    Stays the same while it is about the same thing
 * @property {'question' | 'alert' | 'reminder' | 'mail' | 'event' | 'source'} kind
 * @property {string} title
 * @property {string} [detail]              One short line, such as "Ada Lovelace. Answer by noon"
 * @property {string} [item]                The item that a click opens
 * @property {'mail' | 'sources'} [open]    Without an item: the part of Settings that a click opens
 * @property {number} [dueAt]               Of a reminder. One that is due goes before everything else
 * @property {number} [until]               After this the line goes away by itself
 * @property {{ label: string, icon?: string, path: string, body: unknown }[]} [actions]   At most two. Each is a POST of the feature's own
 *
 * @typedef {{ id: string, start: (ctx: ModuleContext) => Promise<RunningModule> }} ServerModule
 */
