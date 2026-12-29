/**
 * What the phone reads and writes (a `PhoneRecordStore`), and how its choices are carried out.
 *
 * Every choice ends in one write that holds the outcome, the answer and the removal of the choice. Before a choice
 * changes anything, the plan is on disk, so a restart finishes it and never does it twice.
 */
import { EventEmitter } from 'node:events';

import { ACTIONS } from '../../contract.mjs';
import { isObject } from '../../phone/encoding.mjs';
import { PhoneLinkError } from '../../phone/errors.mjs';
import { openRecord, sealRecord } from '../../phone/sealing.mjs';

const DAY_MS = 86_400_000;
/** The phone's own limit for choices that can be undone (Swift `reversibleLifetime`). */
const CHOICE_LIFETIME_MS = 7 * DAY_MS;
const JOURNAL_MS = 30 * DAY_MS;
const MAX_JOURNAL = 5000;
const MAX_ANSWERS = 500;
const MAX_WAITING = 500;
const MAX_DEVICES = 20;
const MAX_CHOICE_CHARS = 64_000;
const RETRY_MS = 2000;
/** As Swift writes it. One spelling, so one choice can never have two ids. */
const UUID = /^[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}$/;

const { done, later, save, pin, unpin, markRead } = ACTIONS;
/** The phone's verbs for a reading item. `read` is not in the app yet. */
const VERBS = Object.freeze({
  done: { change: done, message: 'Done' },
  archive: { change: done, message: 'Done' },
  later: { change: later, message: 'Kept for later' },
  save: { change: save, message: 'Saved' },
  pin: { change: pin, message: 'Pinned' },
  unpin: { change: unpin, message: 'Unpinned' },
  read: { change: markRead, message: 'Read' },
});
const UNSUPPORTED = { outcome: 'unsupported', message: 'Counterphase on your computer cannot do that yet' };

export const emptyPhoneState = () => ({
  /** Choices waiting, answers waiting, and what was decided, by the choice's id. */
  intents: {}, acks: {}, journal: {}, actJournal: {},
  devices: {},
  /** What the phone last did to an item, and how often the computer has taken that back. */
  marks: {}, generations: {},
  composed: 0,
});

export class PhoneRecords extends EventEmitter {
  #state;
  #save;
  #door;
  #hasItem;
  #ring;
  #macID;
  #now;
  /** @type {Map<string, Map<string, import('../../phone/sealing.mjs').Envelope>>} Made from the feed store, so only in memory. */
  #published = new Map();
  #own = null;
  #draining = null;
  #again = false;
  #retry;

  /**
   * @param {{ state: ReturnType<typeof emptyPhoneState>, save: () => Promise<void>, door: import('../../door.mjs').Door, hasItem: (id: string) => boolean,
   *   ring: () => import('../../phone/keyring.mjs').Keyring, macID: string, now: () => number }} options
   *   `save` writes all of `state`.
   */
  constructor({ state, save: write, door, hasItem, ring, macID, now }) {
    super();
    this.#state = state;
    this.#save = write;
    this.#door = door;
    this.#hasItem = hasItem;
    this.#ring = ring;
    this.#macID = macID;
    this.#now = now;
  }

  // ---- What the phone asks for ----

  async put(envelope, by) {
    if (envelope.kind === 'device') return this.#meet(envelope, by);
    if (envelope.kind !== 'intent' || !UUID.test(envelope.recordID)) {
      throw new PhoneLinkError('unsupported', 'This server does not take that');
    }
    const { intents } = this.#state;
    const id = envelope.recordID;
    if (!intents[id]) {
      // A phone that gets an error stops sending everything after it, so only a flood is refused.
      if (Object.keys(intents).length >= MAX_WAITING) throw new PhoneLinkError('busy', 'Too many choices are waiting');
      const tooLong = envelope.sealed.length > MAX_CHOICE_CHARS;
      intents[id] = { device: by, envelope: tooLong ? { ...envelope, sealed: '' } : envelope };
      try {
        await this.#save();
      } catch (err) {
        delete intents[id];
        throw err;
      }
    }
    void this.drain();
  }

  list(kind, by) {
    const { intents, acks } = this.#state;
    const mine = (records) => Object.values(records).filter(({ device }) => device === by).map(({ envelope }) => envelope);
    if (kind === 'intent') return mine(intents);
    if (kind === 'ack') return mine(acks);
    return [...(this.#published.get(kind)?.values() || [])];
  }

  get(kind, id, by) {
    const held = { intent: this.#state.intents, ack: this.#state.acks }[kind];
    if (!held) return this.#published.get(kind)?.get(id);
    return Object.hasOwn(held, id) && held[id].device === by ? held[id].envelope : undefined;
  }

  async delete(kind, id, by) {
    if (kind !== 'ack') throw new PhoneLinkError('unsupported', 'This server does not delete that');
    if (!this.get('ack', id, by)) return;
    delete this.#state.acks[id];
    await this.#save();
  }

  /** The phone takes back a choice that nobody has started. */
  async transition(id, to, by) {
    const held = this.get('intent', id, by);
    if (!held) throw new PhoneLinkError('missing', id);
    if (to !== 'withdrawn') throw new PhoneLinkError('unsupported', 'This server does not do that');
    if ((held.state ?? 'pending') === 'pending') {
      this.#state.intents[id].envelope = { ...held, state: to, stateBy: by };
      await this.#save();
      void this.drain();
    }
    const { state, stateBy = '' } = this.#state.intents[id]?.envelope ?? { state: 'claimed', stateBy: this.#macID };
    return { state, by: stateBy };
  }

  async #meet(envelope, by) {
    let device;
    try {
      device = openRecord(envelope, 'device', this.#ring());
    } catch {
      return;       // only a name to show
    }
    const short = (value) => (typeof value === 'string' ? value.trim().slice(0, 60) : '');
    const abilities = (Array.isArray(device.abilities) ? device.abilities : []).filter((one) => typeof one === 'string').slice(0, 20).map(short);
    this.seen(by, { name: short(device.name), platform: short(device.platform), appVersion: short(device.appVersion), abilities });
    await this.#save();
    this.emit('device');
  }

  // ---- What this server writes for the phone ----

  seen(device, details = {}) {
    const { devices } = this.#state;
    devices[device] = { ...devices[device], ...details, lastSeen: this.#now() };
    const oldest = Object.keys(devices).sort((a, b) => devices[b].lastSeen - devices[a].lastSeen).slice(MAX_DEVICES);
    for (const id of oldest) delete devices[id];
  }

  /**
   * Replace every record of one kind.
   * @param {string} kind @param {Map<string, object>} records by id
   */
  publish(kind, records) {
    this.#published.set(kind, new Map([...records].map(([id, record]) => [id, this.#seal(kind, id, record)])));
  }

  #seal(kind, recordID, record) {
    return sealRecord({ kind, recordID, record, ring: this.#ring(), now: this.#now() });
  }

  /** The newest list counts on the phone, and only one composed after an answer settles the choice. */
  nextComposed() {
    this.#state.composed = Math.max(this.#now(), this.#state.composed + 1);
    return this.#state.composed;
  }

  /**
   * The app keeps a card it has acted on hidden, or marked as saved, for as long as that id is listed. When the choice
   * is taken back on the computer, the item therefore gets a new id on the phone.
   */
  phoneID = (item) => {
    const generation = this.#state.generations[item];
    return generation ? `${item}.${generation}` : item;
  };

  /** Called for every change in the feed store. @returns {boolean} whether it came from the phone */
  noticeChanges(changes) {
    const { marks, generations } = this.#state;
    let fromPhone = false;
    for (const change of changes) {
      const own = this.#own;
      if (own && own.item === change.id && matches(change, own.change)) { fromPhone = true; continue; }
      const mark = marks[change.id];
      if (!mark) continue;
      for (const field of Object.keys(mark)) {
        if (change[field] === undefined || change[field] === mark[field]) continue;
        generations[change.id] = (generations[change.id] || 0) + 1;
        delete mark[field];
      }
      if (!Object.keys(mark).length) delete marks[change.id];
    }
    return fromPhone;
  }

  // ---- Choices ----

  /** Carries out everything that waits, one at a time. Safe to call at any moment. */
  drain() {
    this.#again = true;
    this.#draining ??= this.#run().finally(() => { this.#draining = null; });
    return this.#draining;
  }

  async #run() {
    clearTimeout(this.#retry);
    while (this.#again) {
      this.#again = false;
      try {
        for (const choice of this.#waiting()) await this.#carryOut(choice);
      } catch {
        // The disk refused. The choice is still there, so try again.
        this.#retry = setTimeout(() => void this.drain(), RETRY_MS);
        this.#retry.unref();
        return;
      }
    }
  }

  async stop() {
    this.#again = false;
    await this.#draining;
    clearTimeout(this.#retry);
  }

  /** In the order in which the person made them. */
  #waiting() {
    return Object.entries(this.#state.intents).map(([id, { device, envelope }]) => {
      try {
        const intent = openRecord(envelope, 'intent', this.#ring());
        if (!isObject(intent.target) || !isObject(intent.verb) || !Number.isFinite(intent.created)) throw new Error('unreadable');
        return { id, device, envelope, intent };
      } catch {
        return { id, device, envelope, intent: null };
      }
    }).sort((a, b) => (a.intent?.created ?? 0) - (b.intent?.created ?? 0) || (a.id < b.id ? -1 : 1));
  }

  async #carryOut({ id, device, envelope, intent }) {
    const { journal, intents, acks } = this.#state;
    const known = journal[id];
    if (known?.phase === 'done') {
      // Sent twice. Until the phone has read the first answer, it gets the same one again.
      const isRepeat = known.outcome === 'applied' && !acks[id];
      return this.#answer(id, device, isRepeat ? { outcome: 'duplicate', message: 'Already done' } : known, known);
    }
    if (known) return this.#finish(id, device, known);
    if (envelope.state === 'withdrawn') return this.#answer(id, device, { outcome: 'withdrawn', message: 'Cancelled. Nothing was done' });
    if (!intent) return this.#answer(id, device, { outcome: 'rejected', message: 'Your computer could not read that choice' });
    if (this.#now() > (Number.isFinite(intent.notAfter) ? intent.notAfter : intent.created + CHOICE_LIFETIME_MS)) {
      return this.#answer(id, device, { outcome: 'expired', message: 'Not done. Your computer was away for too long' });
    }
    intents[id].envelope = { ...envelope, state: 'claimed', stateBy: this.#macID };

    const verb = intent.verb.kind;
    if (intent.target.kind !== 'reading') return this.#answer(id, device, UNSUPPORTED);
    if (verb === 'undo') return this.#undo(id, device, intent);
    if (!Object.hasOwn(VERBS, verb)) return this.#answer(id, device, UNSUPPORTED);

    const { change, message } = VERBS[verb];
    const item = String(intent.target.id).replace(/\.\d+$/, '');
    const current = this.#door.getItem(item);
    if (!current) {
      return this.#answer(id, device, change === done
        ? { outcome: 'alreadyDone', message: 'It was already gone' }
        : { outcome: 'rejected', message: 'That item is no longer on your computer' });
    }
    if (matches(current.state, change)) {
      this.#mark(item, change);
      return this.#answer(id, device, { outcome: 'alreadyDone', message });
    }
    return this.#plan(id, device, { item, change, before: pick(current.state, change), message });
  }

  async #undo(id, device, { verb }) {
    const original = String(verb.of);
    if (!UUID.test(original)) return this.#answer(id, device, UNSUPPORTED);
    const entry = this.#state.journal[original];
    if (!entry) {
      // The choice itself can still arrive. It must then do nothing.
      this.#state.journal[original] = this.#decided({ outcome: 'withdrawn', message: 'Undone. Nothing was done' });
      return this.#answer(id, device, { outcome: 'applied', message: 'Undone' });
    }
    if (entry.outcome === 'withdrawn') return this.#answer(id, device, { outcome: 'applied', message: 'Undone' });
    if (entry.outcome !== 'applied' || !entry.item) return this.#answer(id, device, { outcome: 'alreadyDone', message: 'There was nothing to undo' });
    const current = this.#door.getItem(entry.item);
    if (!current) return this.#answer(id, device, { outcome: 'rejected', message: 'That item is no longer on your computer' });
    if (!matches(current.state, entry.change)) return this.#answer(id, device, { outcome: 'alreadyDone', message: 'It was changed on your computer since' });
    return this.#plan(id, device, { item: entry.item, change: entry.before, before: entry.change, message: 'Undone', isUndo: true });
  }

  async #plan(id, device, plan) {
    this.#state.journal[id] = { phase: 'applying', at: this.#now(), ...plan };
    try {
      await this.#save();
    } catch (err) {
      delete this.#state.journal[id];
      throw err;
    }
    return this.#finish(id, device, this.#state.journal[id]);
  }

  /** Also the way back in after a restart: what is already so is not done again. */
  async #finish(id, device, plan) {
    const { item, change, isUndo } = plan;
    const current = this.#door.getItem(item);
    if (current && !matches(current.state, change)) {
      this.#own = { item, change };
      try {
        await this.#door.applyChanges({ changes: [{ id: item, ...change }] }, { by: 'person' });
      } finally {
        this.#own = null;
      }
    }
    const { marks } = this.#state;
    if (!isUndo) this.#mark(item, change);
    else if (marks[item]) for (const field of Object.keys(change)) delete marks[item][field];
    return this.#answer(id, device, { outcome: 'applied', message: plan.message }, plan);
  }

  #mark(item, change) {
    this.#state.marks[item] = { ...this.#state.marks[item], ...change };
  }

  #decided(decision, plan = {}) {
    const { item, change, before } = plan;
    return { phase: 'done', at: this.#now(), ...(item ? { item, change, before } : {}), outcome: decision.outcome, message: decision.message };
  }

  async #answer(id, device, { outcome, message }, plan) {
    const { journal, acks, intents } = this.#state;
    const before = { entry: journal[id], intent: intents[id], ack: acks[id] };
    if (journal[id]?.phase !== 'done') journal[id] = this.#decided({ outcome, message }, plan);
    const at = Math.max(this.#now(), this.#state.composed);
    // The next list is composed after this answer.
    this.#state.composed = at;
    acks[id] = { device, at, envelope: this.#seal('ack', id, { intent: id, outcome, message, at }) };
    delete intents[id];
    this.#prune();
    try {
      await this.#save();
    } catch (err) {
      for (const [records, value] of [[journal, before.entry], [intents, before.intent], [acks, before.ack]]) {
        if (value) records[id] = value;
        else delete records[id];
      }
      throw err;
    }
    this.emit('changed', ['ack']);
    this.emit('answered', { outcome });
  }

  #prune() {
    const state = this.#state;
    const cut = this.#now() - JOURNAL_MS;
    const trim = (records, max) => {
      const ids = Object.keys(records).filter((id) => records[id].phase !== 'applying').sort((a, b) => records[b].at - records[a].at);
      for (const [index, id] of ids.entries()) if (index >= max || records[id].at < cut) delete records[id];
    };
    trim(state.journal, MAX_JOURNAL);
    trim(state.acks, MAX_ANSWERS);
    for (const records of [state.marks, state.generations]) {
      for (const item of Object.keys(records)) if (!this.#hasItem(item)) delete records[item];
    }
  }
}

const matches = (state, change) => Object.keys(change).every((field) => state[field] === change[field]);
const pick = (state, change) => Object.fromEntries(Object.keys(change).map((field) => [field, state[field]]));
