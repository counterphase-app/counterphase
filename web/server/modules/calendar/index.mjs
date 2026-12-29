/**
 * Calendars: by their address, from a file, and on a calendar server, which is the only kind that can be changed here.
 * Other parts bring events too, as items of kind `event` with `basedOn` for what they were made from, such as a file or
 * an invitation in a mail.
 */
import { sourceOfAccount } from '../../account-book.mjs';
import { AccountError } from '../../account-error.mjs';
import { startAccounts } from '../../accounts.mjs';
import { createCredentialStore } from '../../credentials.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { itemIdOf } from '../../item-id.mjs';
import { listCalendars, readAccount, readCalendarForm, readSignedInCalendar, toEntries } from './account.mjs';
import { openCalendarBook } from './book.mjs';
import { forgetChanges, openChanges } from './changes.mjs';
import { openDav } from './dav-request.mjs';
import { openEvents } from './events.mjs';
import { createReader } from './understand.mjs';
import { changeSettings, readSettings } from './settings.mjs';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** An event that starts this soon is what matters now. */
const SOON_MS = 2 * 60 * MINUTE_MS;

/**
 * @param {{ credentials?: ReturnType<typeof createCredentialStore>, tickMs?: number, transport?: any }} [options]  For tests
 * @returns {import('../../contract.mjs').ServerModule}
 */
export function createCalendarModule({ credentials, tickMs = 15_000, transport } = {}) {
  return {
    id: 'calendar',
    async start(ctx) {
      const storeCredentials = credentials || createCredentialStore({ dataDir: ctx.dataDir });
      const { store, now } = ctx;
      const book = openCalendarBook({ store, now });
      let settings = readSettings(await ctx.settings.read());
      /** Grows with every change, so that the page knows when to ask again. */
      let version = now();
      const changed = () => {
        version += 1;
        store.touch();
      };

      const isShown = ({ id }) => !settings.hidden.includes(id);
      const entriesOf = (calendars, objects) => toEntries(calendars.filter(isShown), (id, range) => book.events(id, { ...range, objects }), { now: now() });
      const type = {
        name: /** @type {const} */ ('calendar'), title: 'Calendar', everyMs: 30 * MINUTE_MS, readForm: readCalendarForm,
        readSignedIn: (claim) => readSignedInCalendar(claim, ctx.signIns?.providers),
        async read(options) {
          await readAccount({ ...options, book, transport });
          const { entries, unread } = entriesOf(options.memory.found.calendars, options.memory.found.objects);
          options.memory.unread = unread;
          return entries;
        },
        keep(account, memory) {
          book.keep(account.id, memory.found);
          delete memory.found;
          changed();
        },
        choosesParts: ({ id }) => book.calendars(id).some(({ kind }) => kind === 'dav'),
        async forget(account) {
          // Before the calendars go, because the links and the hidden ones are named after them.
          const gone = book.calendars(account.id).map(({ id }) => id);
          const links = [...store.choices.all('eventLink').keys()].filter((key) => gone.includes(key.split(' ')[0]));
          if (links.length) await store.choose(links.map((key) => ['eventLink', key, null]));
          if (settings.hidden.some((id) => gone.includes(id))) {
            settings = { ...settings, hidden: settings.hidden.filter((id) => !gone.includes(id)) };
            await ctx.settings.write(settings);
          }
          book.forget(account.id);
          forgetChanges(store, account.id);
          changed();
        },
      };
      const accounts = startAccounts(ctx, type, { credentials: storeCredentials, tickMs });
      const isConnected = (id) => ctx.accounts.list('calendar').some((account) => account.id === id);

      /** The calendars on a server, by name, before one is connected or when the person chooses again. Nothing is kept. */
      async function look(body) {
        const account = body?.id === undefined ? null : ctx.accounts.list('calendar').find(({ id }) => id === body.id);
        if (account === undefined) throw new CounterphaseError('That account is not connected.', 'not_found');
        const signIn = account ? await accounts.signIn(account.id) : readCalendarForm(body || {}).signIn;
        // A single calendar has no parts. It is read when it is connected.
        if (signIn.kind !== 'dav') return { calendars: [] };
        try {
          return { calendars: await listCalendars(signIn, { transport, signal: AbortSignal.timeout(MINUTE_MS) }), ...(account ? { leftOut: account.leftOut || [] } : {}) };
        } catch (err) {
          if (err instanceof AccountError) throw new CounterphaseError(err.kind === 'stopped' ? 'The server took too long to answer.' : err.message, 'invalid_request');
          throw err;
        }
      }

      /** After a change here, without asking the server. */
      async function refresh(account) {
        if (!isConnected(account)) return;
        await store.upsertItems(sourceOfAccount({ id: account, type: 'calendar' }), entriesOf(book.calendars(account)).entries, { complete: true });
        changed();
      }
      const changes = openChanges({
        store, book, now, tickMs, onChange: refresh,
        open: async (account) => openDav(await accounts.signIn(account), { transport, signal: AbortSignal.timeout(2 * MINUTE_MS) }),
      });
      const links = {
        /** The mail an event was added from. Only items that are still there. */
        get: (key) => (store.choices.get('eventLink', key)?.items || []).filter((id) => ctx.doors.person.getItem(id)),
        set: (key, items) => store.choices.change([['eventLink', key, { items }]]),
        isItem: (id) => Boolean(ctx.doors.person.getItem(id)),
      };
      const events = openEvents({ book, changes, now, isConnected, links, settings: () => settings, isOn: () => store.choices.isOn('calendar') });

      /** Also an event that was marked and is no longer among the items, because it is over. One of a series is enough. */
      function isPrivateEvent(id) {
        const origin = events.originOf(id);
        if (!origin) return true;
        const source = sourceOfAccount({ id: origin.account, type: 'calendar' });
        if (!ctx.doors.agents.seesSource(source)) return true;
        return origin.items.map((one) => itemIdOf(source, one)).some((item) => store.privacy.isPrivate(item) || Boolean(store.choices.get('mark', item)));
      }

      const understand = createReader({ askAi: ctx.askAi, now, homeOfNew: events.homeOfNew, isOpen: (account) => ctx.doors.agents.seesSource(sourceOfAccount({ id: account, type: 'calendar' })) });

      async function choose(body) {
        const next = changeSettings(settings, body, book.calendars());
        await ctx.settings.write(next);
        const hidden = new Set([...settings.hidden, ...next.hidden].filter((id) => settings.hidden.includes(id) !== next.hidden.includes(id)));
        settings = next;
        for (const account of new Set([...hidden].map((id) => id.split('/')[0]))) await refresh(account);
        changed();
        return { settings, calendars: events.calendars() };
      }

      const post = (name, work, door = /** @type {const} */ ('caller')) => ({ method: /** @type {const} */ ('POST'), path: `/api/calendar/${name}`, door, handle: async (request) => ({ body: await work(request.body, request.door) }) });
      return {
        routes: [
          { method: 'GET', path: '/api/calendar/accounts', door: 'caller', handle: async ({ door }) => ({ body: await accounts.overview(door) }) },
          post('accounts', accounts.connect, 'person'),
          post('remove', accounts.remove, 'person'),
          post('look', look, 'person'),
          post('leave-out', accounts.leaveOut, 'person'),
          post('check', accounts.check),
          post('range', events.range, 'person'),
          { method: 'GET', path: '/api/calendar/settings', door: 'person', handle: async () => ({ body: { settings } }) },
          post('settings', choose, 'person'),
          post('change', events.change, 'person'),
          post('understand', understand, 'person'),
          post('undo', async (body) => changes.undo(String(body?.id)), 'person'),
          post('dismiss', async (body) => {
            const change = book.change(String(body?.id));
            if (change?.failed) book.dropChange(change.id);
            changed();
            return {};
          }, 'person'),
        ],
        sources: accounts.sources,
        findable: ({ zone }) => ({ key: `${version} ${Math.floor(now() / DAY_MS)} ${zone}`, list: () => events.listFindable(zone), isPrivate: isPrivateEvent }),
        decorate: (items) => sortEvents(items, now()),
        status: (door) => ({ ...accounts.status(door), ...(door.name === 'person' ? { list: accounts.list(), version, settings, calendars: events.calendars() } : {}) }),
        /** A change that the calendar server refused stays here until the person has seen it. */
        needs: ({ door }) => (door.name !== 'person' ? [] : book.changes().filter(({ failed }) => failed).map(({ id, title, failed }) => ({
          id: `change:${id}`, kind: /** @type {const} */ ('event'), title, detail: failed, actions: [{ label: 'OK', icon: 'check', path: '/api/calendar/dismiss', body: { id } }],
        }))),
        async stop() {
          await changes.stop();
          await accounts.stop();
        },
      };
    },
  };
}
export default createCalendarModule();

/** The store sorts by time, which would put the furthest event first. */
function sortEvents(items, at) {
  const isOver = ({ extra }) => extra.endsAt < at;
  const events = items
    .filter((item) => item.kind === 'event' && Number.isFinite(item.extra?.startsAt))
    .sort((a, b) => Number(isOver(a)) - Number(isOver(b)) || a.extra.startsAt - b.extra.startsAt);
  if (!events.length) return items;
  const moved = new Set(events);
  return [
    ...items.filter((item) => !moved.has(item)),
    ...events.map((item) => {
      const isSoon = !item.extra.allDay && item.status === 'active' && !isOver(item) && item.extra.startsAt - at < SOON_MS;
      return isSoon ? { ...item, priority: 'lifted' } : item;
    }),
  ];
}
