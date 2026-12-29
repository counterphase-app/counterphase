/**
 * Connected accounts of one type: the form, regular checks, and everything the person can do with them. Mail and calendar
 * both work this way, and neither needs the other.
 *
 * Sign-in details live only in the system credential store. Nothing here can change anything on a server.
 *
 * An account joined by signing in with Google or Microsoft keeps in its entry only which sign-in it uses (`grant`, no secret).
 * The refresh token is with the sign-in keeper, and every use of the account gets a fresh access token from it.
 */
import crypto from 'node:crypto';

import { isAccountAnswer } from '../src/shared/accountQuestion.js';
import { AccountError } from './account-error.mjs';
import { sourceOfAccount } from './account-book.mjs';
import { CounterphaseError } from './errors.mjs';
import { readRemoval } from './privacy.mjs';
import { afterFailure } from './source-checks.mjs';
import { cleanLine } from './text.mjs';

const MINUTE_MS = 60_000;
const MAX_ACCOUNTS = 10;
const MAX_LABEL = 40;
const MAX_SYNC_MS = 5 * MINUTE_MS;
const MAX_PAUSE_MS = 6 * 60 * MINUTE_MS;
/** A server that does not answer is tried again after these waits, three tries in all, before anything is said. */
const QUIET_RETRY_MS = [5_000, 20_000];
/** After that it is tried often at first, then less often, so that what is said goes by itself once the server answers. */
const SOON_TRIES = 15;
const unreachableDelay = (failures) => (failures <= SOON_TRIES ? 2 : 10) * MINUTE_MS;

/** @param {unknown} value   Paths of folders, or ids of calendars @returns {string[]} */
export function readLeftOut(value) {
  const isValid = Array.isArray(value) && value.length <= 500 && value.every((one) => typeof one === 'string' && one && one.length <= 500);
  if (!isValid) throw new CounterphaseError('Choose what to bring in.', 'invalid_request');
  return [...new Set(value)];
}

const secretName = (id) => `account-${id}`;

/**
 * @typedef {{ name: 'mail' | 'calendar', title: string, everyMs: number, readForm: (body: any) => { signIn: object, label: string, memory?: object },
 *   readSignedIn?: (claim: import('./sign-in/keeper.mjs').Claim, body: any) => { signIn: object, label: string, memory?: object },
 *   recoveryIds?: () => string[], recoveryExclusions?: (signIn: any, selected: string[]) => Promise<string[]>,
 *   read: (options: any) => Promise<import('./contract.mjs').SourceEntry[]>,
 *   keep?: (account: import('./account-book.mjs').Account, memory: Record<string, any>) => void, forget?: (account: import('./account-book.mjs').Account) => void, choosesParts?: (account: import('./account-book.mjs').Account) => boolean }} AccountType
 *   `choosesParts` says whether the person can leave out a part of this account, a folder or a calendar. `read` gets those as `leftOut`
 *   `keep` gets what `read` left in `memory`, once the account and its items are safe. `forget` is for an account that goes, or that could not be connected
 *   `read` sets `memory.hasMore` when another check at once has something to do
 *   `readSignedIn` makes the sign-in details from a finished sign-in with Google or Microsoft, for a type that takes one
 */

/**
 * @param {import('./contract.mjs').ModuleContext} ctx
 * @param {AccountType} type
 * @param {{ credentials: ReturnType<typeof import('./credentials.mjs').createCredentialStore>, tickMs: number, imapOptions?: object }} options
 */
export function startAccounts(ctx, type, { credentials, tickMs, imapOptions }) {
  const quietRetryMs = imapOptions?.quietRetryMs ?? QUIET_RETRY_MS;
  const { store, now, fetchFn, doors, awakeSince = () => 0, signIns } = ctx;
  /** Nothing is fetched for a part of Counterphase that is off. */
  const isOn = () => store.choices.isOn(type.name);
  const book = ctx.accounts;
  const accounts = () => book.list(type.name);
  /** How each account is doing. The store keeps the result of the last check. A restart looks again at once. */
  const progress = new Map(accounts().map((account) => [account.id, { ...newProgress(), ...lastResult(account) }]));
  const stopping = new AbortController();
  let stopped = false;
  /** Staggered recovery and quiet retry timers, cleared on stop. @type {Set<NodeJS.Timeout>} */
  const recoveryTimers = new Set();
  /** Changes to the list of accounts run one after the other. */
  let changes = Promise.resolve();
  // After a new sign-in, an account of the same sign-in that waited for it is checked again at once.
  signIns?.onRenewed((key) => {
    for (const account of accounts()) {
      const status = progress.get(account.id);
      if (account.grant?.key === key && status && status.state === 'attention') status.nextAt = now();
    }
  });

  function newProgress() {
    return { state: 'new', message: '', checkedAt: null, failures: 0, quietTries: 0, nextAt: 0, running: null, abort: null, stored: '', memory: {} };
  }
  function lastResult(account) {
    const status = store.getFeedStatus(sourceOfAccount(account));
    if (!status) return {};
    return {
      state: !status.error ? 'ok' : status.needsAttention ? 'attention' : 'waiting',
      message: status.error || '', checkedAt: status.lastSuccessAt ?? null, failures: status.failures || 0,
    };
  }
  /** @param {import('./door.mjs').Door} [door]   An account that may not be named here is not there */
  const find = (id, door = doors.person) => {
    const account = accounts().find((entry) => entry.id === id && door.knowsSource(sourceOfAccount(entry)));
    if (!account) throw new CounterphaseError('That account is not connected.', 'not_found');
    return account;
  };

  // ---- Reading ----------------------------------------------------------------------------------

  function check(account) {
    const status = progress.get(account.id);
    if (status.running) return status.running;
    const before = status.state;
    status.running = run(account, status).finally(() => {
      // Changed or asked for while it ran: once more. Not when the account was halted meanwhile.
      if ((status.rangeChanged || status.askedAgain) && status.state === 'ok' && !status.quietTries && status.nextAt < Infinity) status.nextAt = now();
      status.rangeChanged = false;
      status.askedAgain = false;
      status.running = null;
      status.abort = null;
      // More to read, such as the Sent folder after a first look at the inbox: at once, not at the next tick.
      if (status.state === 'ok' && status.nextAt <= now() && !stopped) setTimeout(() => {
        if (!stopped && isOn() && progress.get(account.id) === status && !status.running && status.nextAt <= now()) void check(account);
      }, 50).unref();
      // Clients only see whether an account needs attention. The messages announce themselves.
      if (status.state !== before) store.touch();
    });
    return status.running;
  }

  async function run(account, status) {
    status.abort = new AbortController();
    const startedAt = now();
    let isTooSlow = false;
    const timer = setTimeout(() => {
      isTooSlow = true;
      status.abort?.abort();
    }, MAX_SYNC_MS);
    const { signal } = status.abort;
    try {
      const known = store.listSource(sourceOfAccount(account));
      const readWith = async (signIn) => type.read({ signIn, id: account.id, source: sourceOfAccount(account), label: account.label, leftOut: account.leftOut || [], known, now: now(), signal, fetchFn, memory: status.memory, imapOptions });
      let entries;
      try {
        entries = await readWith(await readSecret(account));
      } catch (err) {
        // A server may refuse an access token before its time is up. One new token is tried, never more.
        if (!account.grant || !(err instanceof AccountError) || err.kind !== 'signin' || err.isFromKeeper) throw err;
        signIns.forgetAccess(account.grant.key);
        entries = await readWith(await readSecret(account));
      }
      if (signal.aborted || !isOn()) throw new AccountError('stopped', 'Stopped.');
      // Without a change the file is not written again.
      const stored = JSON.stringify(entries.map(summary).sort());
      if (stored !== status.stored) await store.upsertItems(sourceOfAccount(account), entries, { complete: true });
      status.stored = stored;
      await type.keep?.(account, status.memory);
      Object.assign(status, { state: 'ok', message: '', checkedAt: now(), failures: 0, quietTries: 0, nextAt: status.memory.hasMore ? startedAt : startedAt + type.everyMs });
      recordSuccess(account);
    } catch (err) {
      if (err instanceof AccountError && err.kind === 'stopped' && !isTooSlow) return;
      const kind = err instanceof AccountError ? err.kind : 'temporary';
      const isUnreachable = kind === 'temporary' && err?.isUnreachable === true;
      // Nothing is recorded or shown yet. What was said before, if anything, is already on the screen.
      if (isUnreachable && !isTooSlow && status.state !== 'waiting' && status.quietTries < quietRetryMs.length) {
        const wait = quietRetryMs[status.quietTries];
        status.quietTries += 1;
        status.nextAt = now() + wait;
        later(wait, () => {
          if (progress.get(account.id) === status && !status.running && status.nextAt <= now()) void check(account);
        });
        return;
      }
      status.quietTries = 0;
      const needsAttention = kind === 'signin' || kind === 'attention';
      const credentialStoreUnavailable = err?.code === 'key_read_failed';
      const failureKind = credentialStoreUnavailable ? 'other' : needsAttention ? 'auth' : 'network';
      const message = isTooSlow ? 'The server took too long to answer.' : account.grant && kind === 'signin' && !err.isFromKeeper ? signedInRefused(account.grant)
        : err instanceof AccountError || err instanceof CounterphaseError ? err.message : 'Something unexpected went wrong.';
      const result = afterFailure(store.getFeedStatus(sourceOfAccount(account)), {
        at: now(),
        awakeSince: awakeSince(),
        isNetwork: failureKind === 'network',
        failureKind,
        error: message,
        delayOf: isUnreachable ? unreachableDelay : (failures) => Math.min(MAX_PAUSE_MS, type.everyMs * 2 ** Math.min(failures, 10)),
      });
      Object.assign(status, {
        state: needsAttention ? 'attention' : 'waiting',
        message,
        failures: result.failures,
        // A refused sign-in is not repeated. It can lock the account.
        nextAt: kind === 'signin' ? Infinity : result.nextAttemptAt,
      });
      store.recordCheck(sourceOfAccount(account), { ...result, needsAttention, failureKind });
    } finally {
      clearTimeout(timer);
    }
  }

  /** Runs `work` once after `delay`, unless Counterphase stops or this part is off by then. */
  function later(delay, work) {
    const timer = setTimeout(() => {
      recoveryTimers.delete(timer);
      if (!stopped && isOn()) work();
    }, delay);
    timer.unref();
    recoveryTimers.add(timer);
  }

  function recordSuccess(account) {
    const at = now();
    store.recordCheck(sourceOfAccount(account), { lastAttemptAt: at, lastSuccessAt: at, nextAttemptAt: at + type.everyMs, failures: 0, error: null, needsAttention: false, failureKind: null });
  }

  // Everything that can change in a stored item.
  const summary = (entry) => `${entry.externalId} ${entry.sourceLabel} ${entry.publishedAt} ${entry.title} ${entry.excerpt} ${entry.body.length}`;

  async function readSecret(account) {
    const text = await credentials.get(secretName(account.id));
    let value = null;
    try {
      value = JSON.parse(text);
    } catch {
      // Reported below, without the value.
    }
    if (!value || typeof value !== 'object') throw new AccountError('attention', 'The sign-in details are no longer in the credential store. Enter them again.');
    if (!value.oauth) return value;
    if (!signIns) throw new AccountError('attention', 'This account needs signing in, which is not available here.');
    try {
      return { ...value, accessToken: await signIns.accessFor(value.oauth) };
    } catch (err) {
      // Its own words say what to do. They are not those of a mail server that refused.
      throw Object.assign(err, { isFromKeeper: true });
    }
  }

  /** @param {import('./sign-in/keeper.mjs').Grant} grant */
  const signedInRefused = (grant) => `${signIns?.nameOf(grant.provider) || 'The provider'} did not accept the sign-in. Sign in again.`;
  /** Whether an account other than this one still uses a sign-in. Mail and calendar are in the same book. */
  const isGrantUsed = (key, except) => book.all().some((one) => one.grant?.key === key && one.id !== except);

  const timer = setInterval(() => {
    if (isOn()) for (const account of accounts()) if (progress.get(account.id).nextAt <= now()) void check(account);
  }, tickMs);
  timer.unref();

  // ---- Changes by the person --------------------------------------------------------------------

  function change(work) {
    const result = changes.then(() => {
      if (stopped) throw new CounterphaseError('Counterphase is stopping.', 'unavailable');
      return work();
    });
    changes = result.catch(() => {});
    return result;
  }

  async function halt(id) {
    const status = progress.get(id);
    status.nextAt = Infinity;
    status.abort?.abort();
    await status.running;
  }

  async function recoverIdentity(signIn) {
    const matches = [];
    for (const id of type.recoveryIds()) {
      const saved = await credentials.get(secretName(id));
      let old;
      try { old = JSON.parse(saved); } catch { continue; }
      if (old && ['address', 'host', 'port', 'user'].every((field) => old[field] === signIn[field])) matches.push(id);
    }
    if (matches.length !== 1) throw new CounterphaseError(
      'Counterphase could not match these details to one saved account. Check the address and server details.',
      'invalid_request',
    );
    return matches[0];
  }

  /**
   * The account that signs in to the same mailbox: the same address on the same server, or the same Google or Microsoft
   * sign-in. Saved details that cannot be read are not a match.
   * @param {any} signIn @param {{ key: string } | null} claim
   */
  async function sameAccount(signIn, claim) {
    const lower = (value) => String(value ?? '').toLowerCase();
    // Only a mailbox has an address and a server to compare; a calendar by its web address is left as it was.
    if (!claim && !(signIn?.address && signIn.host)) return null;
    for (const account of accounts()) {
      if (claim) {
        if (account.grant?.key === claim.key) return account;
        continue;
      }
      let saved = null;
      try { saved = JSON.parse(await credentials.get(secretName(account.id))); } catch { continue; }
      if (saved && !saved.oauth && lower(saved.address) === lower(signIn.address) && lower(saved.host) === lower(signIn.host)
        && Number(saved.port) === Number(signIn.port)) return account;
    }
    return null;
  }

  /**
   * A finished sign-in with Google or Microsoft, for this type. To reconnect an account it has to be the same account.
   * @param {any} body @param {import('./account-book.mjs').Account | null} previous
   */
  function takeSignIn(body, previous) {
    if (!signIns || !type.readSignedIn) throw new CounterphaseError('This kind of account cannot be connected by signing in.', 'invalid_request');
    if (body.restoreMail === true) throw new CounterphaseError('Open Mail accounts to restore a saved account.', 'invalid_request');
    const claim = signIns.claim(body.signIn, type.name);
    if (previous?.grant && previous.grant.key !== claim.key) {
      throw new CounterphaseError(`You signed in as ${claim.address}. To reconnect this account, sign in as ${previous.grant.address}.`, 'invalid_request');
    }
    return claim;
  }

  /**
   * Add an account, or with `id` replace the sign-in details of one. Nothing is kept unless the sign-in works, and nothing
   * is contacted before the person said whether their agent may read it.
   */
  async function connect(body, door) {
    if (!body || typeof body !== 'object') throw new CounterphaseError('Choose what to connect.', 'invalid_request');
    if (!isOn()) throw new CounterphaseError(`${type.title} is switched off. Switch it on first.`, 'conflict');
    const previous = body.id === undefined ? null : find(body.id, door);
    if (!previous && book.all().length >= MAX_ACCOUNTS) throw new CounterphaseError(`Up to ${MAX_ACCOUNTS} accounts are supported.`, 'invalid_request');
    const needsAnswer = !previous || !store.choices.get('account', sourceOfAccount(previous));
    if (needsAnswer && !isAccountAnswer(body.ai)) throw new CounterphaseError('Choose first: share with AI, or keep private. Nothing was connected.', 'invalid_request');
    const restoring = body.restoreMail === true;
    if (restoring && (previous || !type.recoveryIds || !type.recoveryExclusions || door.name !== 'person')) {
      throw new CounterphaseError('Open Mail accounts to restore a saved account.', 'invalid_request');
    }
    let leftOut = body.leftOut === undefined ? previous?.leftOut || [] : readLeftOut(body.leftOut);
    const { available, reason } = await credentials.availability();
    if (!available) {
      throw new CounterphaseError(`${reason} So the account was not added.`, 'unavailable');
    }
    const claim = typeof body.signIn === 'string' ? takeSignIn(body, previous) : null;
    const form = claim ? type.readSignedIn(claim, body) : type.readForm(body);
    const putShareChoice = (id) => store.choose([['account', sourceOfAccount({ id, type: type.name }), { ai: body.ai }]]);
    // A mailbox already here is shown, not added again: a second press or a second tab must not double every mail.
    const existing = previous || restoring ? null : await sameAccount(form.signIn, claim);
    if (existing) return { ...(await overview(door)), existing: existing.id };
    const restoreId = restoring ? await recoverIdentity(form.signIn) : null;
    if (restoring) leftOut = await type.recoveryExclusions(form.signIn, readLeftOut(body.restoreFolders));
    const account = {
      id: previous?.id || restoreId || crypto.randomBytes(6).toString('hex'),
      type: type.name,
      label: cleanLine(body.label, MAX_LABEL) || previous?.label || cleanLine(form.label, MAX_LABEL),
      ...(leftOut.length ? { leftOut } : {}),
      ...(previous?.signature ? { signature: previous.signature } : {}),
      ...(claim ? { grant: { provider: claim.provider, key: claim.key, address: claim.address } } : {}),
    };
    if (previous) await halt(previous.id);
    const memory = { ...form.memory };
    let entries;
    try {
      if (!restoring) entries = await type.read({
        signIn: form.signIn, id: account.id, source: sourceOfAccount(account), isFirst: !previous, label: account.label, leftOut, known: previous ? store.listSource(sourceOfAccount(account)) : [],
        now: now(), signal: AbortSignal.any([stopping.signal, AbortSignal.timeout(MAX_SYNC_MS)]), fetchFn, memory, imapOptions,
      });
      if (claim) await signIns.keep(claim);
      const { accessToken: _inMemory, ...kept } = /** @type {any} */ (form.signIn);
      await credentials.set(secretName(account.id), asSecret(kept));
      // Publish the new share choice before making an old account active again.
      if (restoring) await putShareChoice(account.id);
      if (!previous) progress.set(account.id, { ...newProgress(), nextAt: Infinity });
      try {
        await book.update((all) => (previous ? all.map((entry) => (entry.id === account.id ? account : entry)) : [...all, account]));
      } catch (err) {
        if (!previous) progress.delete(account.id);
        if (!previous && !restoring) await credentials.remove(secretName(account.id)).catch(() => {});
        throw err;
      }
      // Not a change to take back by itself: it belongs to the connection.
      if (needsAnswer && !restoring) await putShareChoice(account.id);
    } catch (err) {
      if (previous) progress.get(previous.id).nextAt = now() + type.everyMs;
      else if (!restoring) type.forget?.(account);
      // A sign-in that no account took is not kept.
      if (claim && !isGrantUsed(claim.key, previous ? '' : account.id)) await signIns.release(claim).catch(() => {});
      if (err.kind === 'stopped') throw new CounterphaseError('The server took too long to answer.', 'unavailable');
      if (err instanceof AccountError) throw new CounterphaseError(err.message, err.kind === 'temporary' ? 'unavailable' : 'invalid_request');
      if (err.code === 'invalid_key') throw new CounterphaseError(err.message, 'invalid_request');
      throw err;
    }
    if (restoring) {
      progress.set(account.id, { ...newProgress(), ...lastResult(account), memory });
      store.touch();
      void check(account);
      return overview(door);
    }
    await store.upsertItems(sourceOfAccount(account), entries, { complete: true });
    await type.keep?.(account, memory);
    progress.set(account.id, { ...newProgress(), memory, state: 'ok', checkedAt: now(), nextAt: memory.hasMore ? now() : now() + type.everyMs });
    recordSuccess(account);
    return overview(door);
  }

  /** What was left out goes from here with the next check, which starts at once. What is wanted again comes back with it. */
  async function leaveOut(body, door) {
    const account = find(body?.id, door);
    const leftOut = readLeftOut(body.leftOut);
    const { nextAt } = progress.get(account.id);
    await halt(account.id);
    const { leftOut: _before, ...rest } = account;
    try {
      await book.update((all) => all.map((entry) => (entry.id === account.id ? { ...rest, ...(leftOut.length ? { leftOut } : {}) } : entry)));
    } finally {
      progress.get(account.id).nextAt = nextAt;
    }
    if (isOn()) void check(find(account.id, door));
    return overview(door);
  }

  /**
   * The stored sign-in details go first. If that fails, the account stays and says so. What the person saved or wrote stays
   * in the Library, unless `withOwn`. The backups keep it all until they are replaced, unless `fromBackups`.
   */
  async function remove(body, door) {
    const account = find(body?.id, door);
    await halt(account.id);
    try {
      await credentials.remove(secretName(account.id));
    } catch (err) {
      progress.get(account.id).nextAt = now();
      throw err;
    }
    await store.removeSource(sourceOfAccount(account), { keepSaved: false, ...readRemoval(body) });
    await type.forget?.(account);
    await book.update((all) => all.filter(({ id }) => id !== account.id));
    progress.delete(account.id);
    // Signing out: the last account of a sign-in takes it along, at the provider too where it can.
    if (account.grant && signIns && !isGrantUsed(account.grant.key, account.id)) await signIns.release(account.grant).catch(() => {});
    return overview(door);
  }

  async function checkNow(body, door) {
    // "Check everything" leaves out a refused sign-in, which the person has to look at first.
    const chosen = body?.id === undefined ? accounts().filter(({ id }) => progress.get(id).nextAt < Infinity) : [find(body.id, door)];
    if (isOn()) for (const account of chosen) {
      // The check that is running may have listed the Inbox already, so new mail would wait for the next one.
      const status = progress.get(account.id);
      if (status.running) status.askedAgain = true;
      void check(account);
    }
    return overview(door);
  }

  /** @param {import('./door.mjs').Door} [door] */
  async function overview(door = doors.person) {
    const { available, where, reason } = await credentials.availability();
    return {
      canAdd: available,
      ...(available ? { storedIn: where } : { cannotAdd: reason }),
      accounts: accounts().filter((account) => door.knowsSource(sourceOfAccount(account))).map((account) => {
        const { id, label } = account;
        const { state, message, checkedAt, running, memory } = progress.get(id);
        const source = sourceOfAccount(account);
        return { id, type: type.name, label, ai: store.privacy.aiOf(source), aiAnswered: Boolean(store.choices.get('account', source)), state: running ? 'checking' : state, message, checkedAt, items: store.listSource(source).length, ...(type.choosesParts?.(account) ? { choosesParts: true } : {}), ...(memory.unread ? { unread: memory.unread } : {}), ...(account.grant ? { signsInWith: account.grant.provider, address: account.grant.address } : {}) };
      }),
    };
  }

  /** Stagger account checks on connectivity recovery so multiple servers are not hammered at once (lesson from Mac MailScheduler). */
  function recover({ staggerMs = 1500 } = {}) {
    if (stopped || !isOn()) return [];
    const eligible = accounts().filter(({ id }) => {
      const st = progress.get(id);
      return st && st.nextAt < Infinity && !st.running && (st.state === 'waiting' || st.state === 'new' || st.quietTries || st.nextAt <= now());
    });
    const scheduled = [];
    eligible.forEach((account, index) => {
      const delay = index * staggerMs;
      scheduled.push({ id: account.id, delay });
      if (delay <= 0) {
        void check(account);
      } else {
        later(delay, () => { if (progress.has(account.id)) void check(account); });
      }
    });
    return scheduled;
  }

  return {
    overview,
    /** How to sign in, for a change that the person makes. @param {string} id @param {import('./door.mjs').Door} [door] */
    signIn: async (id, door) => readSecret(find(id, door)),
    /** What each account is called, what may be done with it, and how it does. */
    list: () => accounts().map((account) => {
      const source = sourceOfAccount(account);
      const st = progress.get(account.id);
      return {
        id: account.id,
        type: type.name,
        source,
        label: account.label,
        ai: store.privacy.aiOf(source),
        aiAnswered: Boolean(store.choices.get('account', source)),
        state: st.running ? 'checking' : st.state,
        ...(st.message ? { message: st.message } : {}),
        ...(st.message && store.getFeedStatus(source)?.failureKind === 'other' ? { credentialStoreUnavailable: true } : {}),
        ...(account.grant ? { signsInWith: account.grant.provider, ...(account.grant.address ? { address: account.grant.address } : {}) } : {}),
        checkedAt: st.checkedAt ?? null,
      };
    }),
    recover,
    /** @param {string} source */
    leftOutOf: (source) => accounts().find((one) => sourceOfAccount(one) === source)?.leftOut || [],
    /** How to sign in to one account, by its source. @param {string} source */
    async signInOf(source) {
      const account = accounts().find((one) => sourceOfAccount(one) === source);
      if (!account) throw new CounterphaseError('That account is not connected.', 'not_found');
      return readSecret(account);
    },
    /** What is in an account now, between two checks. @param {string} source @param {import('./contract.mjs').SourceEntry[]} entries */
    async keep(source, entries) {
      const account = accounts().find((one) => sourceOfAccount(one) === source);
      if (!account || !isOn()) return;
      await store.upsertItems(source, entries, { complete: true });
      progress.get(account.id).stored = JSON.stringify(entries.map(summary).sort());
    },
    /** Changes by the person. Each answers with the overview. */
    connect: (body, door) => change(() => connect(body, door)),
    remove: (body, door) => change(() => remove(body, door)),
    leaveOut: (body, door) => change(() => leaveOut(body, door)),
    refreshRange: () => change(async () => {
      if (stopped || !isOn()) return;
      for (const account of accounts()) {
        const status = progress.get(account.id);
        if (status.running) status.rangeChanged = true;
        else if (status.nextAt < Infinity) void check(account);
      }
    }),
    check: (body, door) => change(() => checkNow(body, door)),
    /** The person is looking at an open page. Accounts that are fine and were last read more than `maxAgeMs` ago are read again now.
     *  Several pages, or one that asks often, cause no more reading than that. @returns {number} how many are read now */
    freshen(maxAgeMs) {
      if (!isOn() || stopped) return 0;
      const due = accounts().filter(({ id }) => {
        const status = progress.get(id);
        return status && !status.running && status.state === 'ok' && !status.quietTries && status.nextAt < Infinity && now() - (status.checkedAt || 0) >= maxAgeMs;
      });
      for (const account of due) void check(account);
      return due.length;
    },
    async checkForRefresh(ids, door) {
      const chosen = [...new Set(ids)].map((id) => find(id, door));
      if (!isOn() || stopped) return false;
      // A server that refused the sign-in should be reconnected before we try it again.
      await Promise.all(chosen.filter(({ id }) => progress.get(id).nextAt < Infinity).map(check));
      return chosen.every(({ id }) => progress.get(id)?.state === 'ok' && !progress.get(id).quietTries);
    },
    sources: () => accounts().map((account) => ({ id: sourceOfAccount(account), title: account.label, type: type.name, everyMs: type.everyMs })),
    /** @param {import('./door.mjs').Door} door */
    status(door) {
      const seen = accounts().filter((account) => door.seesSource(sourceOfAccount(account)));
      return { accounts: seen.length, needAttention: seen.filter(({ id }) => progress.get(id).state === 'attention').length };
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      for (const t of recoveryTimers) clearTimeout(t);
      recoveryTimers.clear();
      stopping.abort();
      for (const { abort } of progress.values()) abort?.abort();
      await Promise.allSettled([changes, ...[...progress.values()].map(({ running }) => running)]);
    },
  };
}

/** The credential store takes plain ASCII. */
function asSecret(value) {
  return JSON.stringify(value).replace(/[^\x20-\x7e]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
