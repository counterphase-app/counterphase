/** The Brief and the side panel: what they show apart from the items themselves. */
import { feedTopIds } from '../../../src/places/brief/picks.js';
import { createEditions, feedPlacesOf } from './editions.mjs';
import { growBonsai } from './bonsai.mjs';
import { buildTicketWalletBriefItems } from './glance.mjs';
import { FIRST_BRIEF_GREETING, greetingText, isFirstBriefShown, keepGreeting, nextGreeting, showGreeting } from './greeting.mjs';
import { createMissed } from './missed.mjs';
import { findNeeds } from './needs.mjs';
import { openSaved } from './saved.mjs';
import { createWeather } from './weather.mjs';
import { qrCode } from '../../phone/qr-code.mjs';
import { APPLE_PASS_CONTENT_TYPE, confirmPassDownload, createTicketWalletRefs, readPkpassBarcode } from './tickets-wallet.mjs';
import { buildPassCards } from './pass-cards.mjs';
import { attachCatchUpGroup } from './catch-up.mjs';
import { listCatchUpNominations } from '../catch-up/nominations.mjs';

/** @param {{ glanceGapMs?: number, missed?: { agentFirst?: any, timeoutMs?: number } }} [options]  For tests @returns {import('../../contract.mjs').ServerModule} */
export function createBriefModule({ glanceGapMs, missed } = {}) {
  return { id: 'brief', start: (ctx) => startBrief(ctx, { glanceGapMs, missedOptions: missed }) };
}
export default createBriefModule();

/**
 * One bounded QR matrix for a sender barcode, QR format only, with the sender's exact bytes. The
 * matrix is rows of '0'/'1' (dark is '1') without the quiet zone, at most 177 modules on a side.
 * Returns null whenever the code cannot scan: another barcode format, an unsupported or
 * unrepresentable encoding, or a payload too large for a QR code.
 *
 * @param {{ format: string, message: string, encoding: string | null } | null} barcode
 * @returns {string[] | null}
 */
export function qrMatrixForBarcode(barcode) {
  if (!barcode || barcode.format !== 'QRCode') return null;
  const message = barcode.message;
  if (typeof message !== 'string' || !message || !message.isWellFormed()) return null;
  const encoding = String(barcode.encoding ?? '').trim().toLowerCase().replace(/[-_\s]/g, '');
  let bytes;
  if (encoding === '' || encoding === 'iso88591' || encoding === 'latin1') {
    // Latin-1 is Apple's default and holds only bytes 0-255; anything wider would silently change the
    // sender's bytes, so reject it instead.
    if ([...message].some((char) => char.codePointAt(0) > 0xff)) return null;
    bytes = Buffer.from(message, 'latin1');
  } else if (encoding === 'utf8') {
    bytes = Buffer.from(message, 'utf8');
  } else {
    return null;
  }
  if (!bytes.length || bytes.length > 858) return null;
  try {
    const rows = qrCode(bytes).map((row) => row.map(Number).join(''));
    // The encoder caps at version 20 (97 modules); refuse anything larger as a last resort.
    if (!rows.length || rows.length > 97 || rows.some((row) => row.length !== rows.length)) return null;
    return rows;
  } catch {
    return null;
  }
}

/**
 * The already-computed catch-up nominations, as the Brief's "Worth catching up"
 * group, or null when there is nothing to show. Only for the person's door, and
 * only a projection: it never ranks, scores, calls a model, or drops or creates
 * a group on the client.
 *
 * @param {import('../../contract.mjs').ModuleContext} ctx
 * @param {import('../../door.mjs').Door} door
 */
function catchUpGroupFor(ctx, door) {
  if (door?.name !== 'person') return null;
  try {
    const nominations = listCatchUpNominations(ctx);
    const brief = attachCatchUpGroup({ groups: [] }, {
      nominations,
      // The ordinary Brief groups are assembled by the page, so there are no
      // non-catch-up groups here to deduplicate against yet. Catch-up state has
      // no separate dismissed or handled sets either; both stay empty until a
      // later run owns them.
      briefItems: [],
      dismissedItemIds: new Set(),
      handledItemIds: new Set(),
    });
    return brief.groups.find((group) => group?.id === 'catch-up') || null;
  } catch {
    return null;
  }
}

async function startBrief(ctx, { glanceGapMs, missedOptions }) {
  const { store, now } = ctx;
  const { saved, save, choose, choices, countEditionFeedback } = await openSaved(ctx);
  const enabled = () => !ctx.briefSignal?.().aborted;
  const editions = createEditions(ctx, saved, save);

  const weather = createWeather(ctx, { place: () => saved.place, onChange: () => store.touch() });
  const bonsai = growBonsai(ctx, { saved, save });
  const missed = createMissed(ctx, { saved, save, ...(missedOptions || {}) });
  const ticketWallet = createTicketWallet(ctx);

  /**
   * For a connected agent: the edition as it stands, and the top of the Feed as the agents' view has it. Writes and asks
   * nothing. A paragraph about favourites is held back, because no other tool tells an agent what the person starred, and
   * so is one that cites something private. `withheld` says only that this happened to a paragraph about favourites.
   */
  async function forAgent() {
    if (!enabled()) return { state: 'off', paragraphs: [], worthOpening: [] };
    const door = ctx.doors.agents;
    const { state, slot, at, writer, stale, paragraphs, nextAt } = editions.read();
    const open = paragraphs.filter(({ ids }) => ids.length && ids.every((id) => door.getItem(id) || (!ctx.doors.person.getItem(id) && !store.privacy.isAnyPrivate([id]))));
    const isAboutFavourites = ({ section, text }) => section === 'favourites' || /favou?rite|\bstar(?:red|s)?\b/i.test(text);
    const shown = open.filter((one) => !isAboutFavourites(one));
    const view = await ctx.listView(door);
    const places = feedPlacesOf(view);
    return {
      state, slot, at, writer, stale, nextAt,
      paragraphs: shown.map(({ section, text, ids }) => ({ section, text, ids: ids.filter((id) => door.getItem(id)) })),
      ...(shown.length < open.length ? { withheld: true } : {}),
      worthOpening: feedTopIds(view.map((item) => ({ ...item, feedPlace: places.get(item.id) })), now()),
    };
  }

  /** All of this is for the person alone: their name, their place, their choices. */
  const post = (name, work) => ({
    method: /** @type {const} */ ('POST'), path: `/api/brief/${name}`, door: /** @type {const} */ ('person'),
    async handle({ body }) {
      const answer = await work(body);
      store.touch();
      return { body: { ok: true, ...answer } };
    },
  });

  return {
    /** For the AI feature: background labelling waits while an edition is written or the first is still to come. */
    briefBusy: () => enabled() && editions.busy(),
    /** For the AI feature: "Sort now" lifts a usage pause until the first Brief edition exists. */
    briefNeedsFirstEdition: () => enabled() && editions.needsFirstEdition(),
    needs: (input) => enabled() ? findNeeds(input) : [],
    decorate: (items) => enabled() ? missed.observeItems(items) : items,
    routes: [
      { method: 'GET', path: '/api/brief/now', door: 'agents', handle: async () => ({ body: await forAgent() }) },
      { method: 'GET', path: '/api/brief/choices', door: 'person', handle: async () => ({ body: { ok: true, choices: choices() } }) },
      post('choices', async (body) => {
        if (body?.tree) bonsai.plant();
        await choose(body);
        if (body.place && enabled()) await weather.soon();
      }),
      post('greeting', async (body) => {
        const at = now();
        showGreeting(saved, body?.first ? FIRST_BRIEF_GREETING : nextGreeting(at, saved), at);
        await save();
      }),
      post('edition/retry', async () => {
        if (!enabled()) return;
        const ai = await ctx.request('POST', '/api/ai/retry', { scope: 'brief' }, 'person');
        editions.retry();
        return ai?.message || ai?.lifted ? { ...(ai.lifted ? { lifted: ai.lifted } : {}), ...(ai.message ? { message: ai.message } : {}) } : {};
      }),
      // The page asks only when the person came back to the Brief and it no longer agrees with Waiting for you.
      post('edition/fresh', async () => (enabled() ? editions.fresh() : { started: false, why: 'off' })),
      // Refresh in the Brief: the person's own press, on the page. Not for agents, a phone or another feature.
      { ...post('edition/refresh', async () => (enabled() ? editions.refresh() : { started: false, why: 'off' })), onlyPage: true },
      // Longer, the first time for an edition: its fuller text. As person-only as Refresh.
      { ...post('edition/longer', async (body) => (enabled() ? editions.longer(Number(body?.edition)) : { started: false, why: 'off' })), onlyPage: true },
      // What the person thought of a paragraph: a count on this computer. Nothing reads it to write, and nothing is sent.
      { ...post('edition/feedback', countEditionFeedback), onlyPage: true },
      post('water', () => bonsai.water()),
      post('places', async (body) => ({ places: await weather.findPlaces(body?.name) })),
      post('location', async (body) => {
        const place = await weather.placeAt(body?.latitude, body?.longitude);
        await choose({ place });
        if (enabled()) await weather.soon();
        return { place };
      }),
      post('missed/dismiss', (body) => missed.dismiss(body)),
      post('missed/undo', (body) => missed.undo(body)),
      {
        method: 'GET', path: '/api/brief/ticket-wallet/pkpass', door: 'person',
        handle: async ({ query, by }) => {
          const sourceMailId = query.get('sourceMailId');
          const attachmentId = query.get('attachmentId');
          const ref = ticketWallet.lookup(sourceMailId).pass(sourceMailId, attachmentId);
          if (!ref) return { status: 404, body: { ok: false } };
          try {
            // The raw, sender-supplied bytes are read from the mailbox now, through the mail module's
            // own `reading.readFile`. Nothing is fetched in the background and nothing is kept here.
            const file = await ctx.request('POST', '/api/mail/file', { id: ref.mailId, n: ref.n, toSave: true }, by);
            // The Brief may have moved on while the mailbox answered: re-check the exact reference,
            // then confirm the returned filename and that the bytes are a bounded, parseable pass.
            const current = ticketWallet.lookup(sourceMailId).pass(sourceMailId, attachmentId);
            if (!current || current.mailId !== ref.mailId || current.accountId !== ref.accountId || current.n !== ref.n || current.filename !== ref.filename) {
              return { status: 404, body: { ok: false } };
            }
            const name = confirmPassDownload(current.filename, file.name, file.data);
            if (!name) return { status: 404, body: { ok: false } };
            return { body: { ok: true, contentType: APPLE_PASS_CONTENT_TYPE, data: file.data, name } };
          } catch {
            return { status: 404, body: { ok: false } };
          }
        },
      },
      {
        method: 'GET', path: '/api/brief/ticket-wallet/qr', door: 'person',
        handle: async ({ query, by }) => {
          const raw = query.get('ticketIndex');
          const ticketIndex = /^\d+$/.test(String(raw ?? '')) ? Number(raw) : NaN;
          if (!Number.isInteger(ticketIndex) || ticketIndex < 0) return { status: 400, body: { ok: false, barcode: null, matrix: null } };
          const sourceMailId = query.get('sourceMailId');
          const ref = ticketWallet.lookup(sourceMailId).passForTicket(sourceMailId, ticketIndex);
          if (!ref) return { body: { ok: true, barcode: null, matrix: null } };
          try {
            const file = await ctx.request('POST', '/api/mail/file', { id: ref.mailId, n: ref.n, toSave: true }, by);
            const current = ticketWallet.lookup(sourceMailId).passForTicket(sourceMailId, ticketIndex);
            if (!current || current.mailId !== ref.mailId || current.accountId !== ref.accountId || current.n !== ref.n || current.filename !== ref.filename) {
              return { body: { ok: true, barcode: null, matrix: null } };
            }
            if (confirmPassDownload(current.filename, file.name, file.data) === null) {
              return { body: { ok: true, barcode: null, matrix: null } };
            }
            const barcode = readPkpassBarcode(Buffer.from(file.data, 'base64'));
            return { body: { ok: true, barcode, matrix: qrMatrixForBarcode(barcode) } };
          } catch {
            return { body: { ok: true, barcode: null, matrix: null } };
          }
        },
      },
    ],
    status(door, { isLook = true, items } = {}) {
      if (door.name !== 'person') return {};
      if (!enabled()) return { choices: choices() };
      const at = now();
      if (keepGreeting(saved, at)) void save();
      editions.wake();
      const edition = editions.read();
      weather.wake();
      missed.wake(at);
      // Only a page in front asks by itself, so this is a visit. A phone that fetches what is new is not.
      if (isLook) bonsai.visit();
      ticketWallet.wake(items);
      const tickets = ticketWallet.read(at);
      const catchUp = catchUpGroupFor(ctx, door);
      return {
        greeting: greetingText(saved, at),
        isFirstBrief: isFirstBriefShown(saved, at),
        edition,
        glance: (edition.paragraphs || []).map(({ text, ids }) => ({ text, items: ids })),
        missed: missed.listFor(door, at),
        dismissedMailIds: missed.dismissedMailIds(at),
        weather: weather.read(at),
        bonsai: saved.bonsai,
        choices: choices(),
        ...(tickets ? { ticketWallet: tickets } : {}),
        ...(catchUp ? { catchUp } : {}),
      };
    },
    async stop() {
      await Promise.all([missed.stop(), editions.stop(), weather.stop()]);
      await save();
    },
  };
}

/**
 * Same-day ticket-wallet data for the Brief, built from the items that the running server already
 * has — mail items carry the sender's subject and text, calendar events carry their time and place.
 * Nothing is fetched in the background: a `.pkpass` is only named here, and its bytes are read from the
 * mailbox on demand by the two person-only routes. Only the person's door is read, so private mail stays
 * out of any agent path, and the scannable barcode never appears in status.
 */
function createTicketWallet(ctx) {
  const { listView, doors, store, now } = ctx;
  /** Only item summaries and mail ids are kept; the sender's mail bodies are never cached. */
  /** @type {{ key: string, date: string, items: any[], accountById: Map<string, string> }} */
  let cached = { key: '', date: '', items: [], accountById: new Map() };
  let running = null;
  let cachedSignal;

  /** @param {any[]} [listed]   the list that the server has just made for the person, so that it is not made twice */
  async function refresh(listed) {
    const signal = ctx.briefSignal?.();
    const at = now();
    const date = new Date(at).toLocaleDateString('en-CA');
    const key = `${store.getRevision()}\u0000${date}`;
    if (!listed && key === cached.key && !cachedSignal?.aborted) return;
    // The answer that the page waits for goes first.
    if (listed) await new Promise((resolve) => { setImmediate(resolve); });
    const all = listed || await listView(doors.person);
    // Mail bodies are used only to find each day's tickets, and are dropped again here.
    const mailMessages = [];
    for (const item of all) {
      if (signal?.aborted) return;
      if (!item || item.kind !== 'mail') continue;
      // Only a mail whose own files name a `.pkpass` is asked for its file list, and only for the name,
      // index and previously synced event fields — the bytes stay in the mailbox and are read on demand by the person-only routes.
      const attachments = [];
      if (/\.pkpass(?:$|[\s(])/i.test(String(item.extra?.attachments || ''))) {
        try {
          const detail = await ctx.request('GET', `/api/mail/message?id=${encodeURIComponent(item.id)}`, undefined, 'person');
          for (const file of Array.isArray(detail?.files) ? detail.files : []) {
            if (file && typeof file.name === 'string' && /\.pkpass$/i.test(file.name) && Number.isInteger(file.n)) {
              attachments.push({ attachmentId: String(file.n), filename: file.name, contentType: APPLE_PASS_CONTENT_TYPE, event: file.event });
            }
          }
        } catch {
          // The mail may be gone, or the mail part of Counterphase is not running.
        }
      }
      mailMessages.push({
        id: item.id,
        accountId: typeof item.account === 'string' ? item.account : '',
        subject: typeof item.title === 'string' ? item.title : '',
        text: typeof item.body === 'string' ? item.body : (typeof item.excerpt === 'string' ? item.excerpt : ''),
        html: '',
        attachments,
        flags: { private: Boolean(item.private), noAI: Boolean(item.noAI) },
      });
    }
    if (signal?.aborted) return;
    const calendarEvents = all
      .filter((item) => item && item.kind === 'event')
      .map((item) => ({
        id: item.id,
        title: item.title || '',
        startsAt: item.extra?.startsAt,
        location: item.extra?.place || '',
      }));
    const brief = buildTicketWalletBriefItems({ date, mailMessages, calendarEvents, forAgent: false });
    const items = buildPassCards({ date, mailMessages, calendarEvents, items: brief?.items ?? [] });
    // Keep only each mail's id and account for the routes — never its body or text.
    const accountById = new Map(mailMessages.map((message) => [message.id, message.accountId]));
    const before = JSON.stringify(cached.items);
    const after = JSON.stringify(items);
    cached = { key, date, items, accountById };
    cachedSignal = signal;
    if (before !== after) store.touch();
  }

  return {
    wake(listed) {
      running ||= refresh(listed).catch(() => {}).finally(() => {
        running = null;
      });
    },
    /** Structured data for the page, or null when there is no same-day ticket (empty sections stay hidden). */
    read(at) {
      const date = new Date(at).toLocaleDateString('en-CA');
      if (cachedSignal?.aborted || cached.date !== date || !cached.items.length) return null;
      return { date: cached.date, items: cached.items };
    },
    /** Ownership-verified references behind the two local routes, from the current visible items only. */
    lookup(sourceMailId) {
      const account = cached.accountById.get(sourceMailId);
      const current = !cachedSignal?.aborted && account && cached.date === new Date(now()).toLocaleDateString('en-CA')
        ? doors.person.getItem(sourceMailId) : null;
      return createTicketWalletRefs(current?.kind === 'mail' && current.sourceId === account ? cached.items : [], cached.accountById);
    },
  };
}
