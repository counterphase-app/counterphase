/**
 * What an agent does with the settings: look, change and ask. The rules are in table.mjs.
 *
 * Everything in one call is checked before anything changes, so a wrong entry among good ones changes nothing. What changes at
 * once is one version of the layout, and what the Brief keeps goes along with it, so one Undo takes back both.
 */
import { SHORTCUT_COMMANDS, shortcutKeyOf } from '../../../../src/shared/shortcuts.js';
import { CounterphaseError } from '../../../errors.mjs';
import { cleanLine } from '../../../text.mjs';
import { check } from '../requests.mjs';
import { readAddress } from '../suggestions.mjs';
import { invalid, townOf } from './values.mjs';
import { alsoShow, settingOf, SETTINGS, WITHOUT_NAME } from './table.mjs';
import { directionTo } from '../../../../src/places/settings/table.js';

export const MAX_AT_ONCE = 10;
const MAX_VALUE = 300;
/** The same as in modules/ai. */
export const MAX_PAUSE_MS = 366 * 24 * 3_600_000;
const HIDDEN = 'not shown to agents';
const APPROVE = `The person has to approve you first, in Counterphase: ${directionTo('privacy.connected')}.`;
const NOTHING = 'Nothing was changed.';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const messageOf = (err) => {
  if (err instanceof CounterphaseError) return err.message;
  throw err;
};

function changedShortcutKeys(before, after) {
  const prev = before || {};
  const next = after || {};
  const keys = [];
  for (const { id } of SHORTCUT_COMMANDS) {
    const from = shortcutKeyOf(prev, id);
    const to = shortcutKeyOf(next, id);
    if (from !== to) keys.push({ command: id, from, to });
  }
  return keys;
}

/**
 * @typedef {{ by: 'agent' | 'ask', agent?: import('../../../agents/current.mjs').CallingAgent | null }} Caller
 * @param {{
 *   ctx: import('../../../contract.mjs').ModuleContext, layout: () => any, countChange: () => void,
 *   change: (by: 'agent' | 'ask', draft: { change: (layout: any) => any, brief?: any, label?: string }) => Promise<void>,
 *   suggest: (entries: any[]) => Promise<void>, trySuggest: (entries: any[]) => void, refresh: (id: number, from: string) => Promise<void>,
 * }} parts
 */
export function createSettings({ ctx, layout, change, countChange, suggest, trySuggest, refresh }) {
  const { request, store } = ctx;
  let queue = Promise.resolve();

  /** Another part of Counterphase, or undefined when it is off. */
  const ask = (path, pick) => request('GET', path, undefined, 'person').then(pick, (err) => {
    if (err?.code === 'unavailable') return undefined;
    throw err;
  });

  const readBrief = () => ask('/api/brief/choices', ({ choices }) => choices);
  const readAi = () => ask('/api/ai/labels', ({ status }) => status).then((status) => status ?? ask('/api/ai/status', ({ status: fallback }) => fallback));

  /** Only what is kept. Never what a page gets, because that says that the person looks. @returns {Promise<import('./table.mjs').Now>} */
  async function readNow() {
    const [brief, mail, calendar, ai, modules, backups, updates, journal, config] = await Promise.all([
      readBrief(), ask('/api/mail/settings', ({ settings }) => settings), ask('/api/calendar/settings', ({ settings }) => settings),
      readAi(), ask('/api/choices/modules', (answer) => answer.modules),
      ask('/api/keep/backups', (answer) => ({ on: answer.on })),
      ask('/api/updates/status', (answer) => (answer?.applicable ? answer : undefined)),
      // The journal is private: nothing about it is told to an agent or a model unless the person lets the agent read it.
      ask('/api/journal/list', (answer) => (answer.shareWithAgent ? { enabled: answer.enabled, window: answer.window, showPrompt: answer.showPrompt } : undefined)),
      ctx.readConfig(),
    ]);
    return { layout: layout(), limits: store.getLimits?.(), brief, mail, calendar, ai, modules, backups, updates, journal, config };
  }

  const isThere = ({ needs }, now) => !needs || now[needs] !== undefined;
  const wordOf = (setting, value) => (setting.word || setting.say)(value);

  // ---- Look ---------------------------------------------------------------------------------------

  function valueFor(setting, now, agent) {
    if (setting.isInBrowser) return 'kept by each browser';
    if (!setting.get) return undefined;
    if (setting.isPersonal || (!agent && (setting.isForApproved || setting.needs !== 'layout'))) return HIDDEN;
    return wordOf(setting, setting.get(now));
  }

  /** @param {Caller} caller */
  async function list({ agent }) {
    const now = await readNow();
    return {
      isApproved: Boolean(agent), isMuted: Boolean(agent?.isMuted),
      settings: SETTINGS.filter((setting) => isThere(setting, now)).map((setting) => ({
        id: setting.id, title: setting.title, group: setting.group, about: setting.about, values: setting.values, where: setting.where, value: valueFor(setting, now, agent),
        ...(agent || setting.group === 'never' || WITHOUT_NAME.includes(setting.id) ? {} : { needsApproval: true }),
      })),
    };
  }

  // ---- Change -------------------------------------------------------------------------------------

  /** @returns {{ setting: any, text: string }[]} */
  function readEntries({ changes, ...rest }) {
    const isEntry = (entry) => isRecord(entry) && typeof entry.setting === 'string' && ['string', 'number', 'boolean'].includes(typeof entry.value) && Object.keys(entry).length === 2;
    if (Object.keys(rest).length || !Array.isArray(changes) || !changes.length || changes.length > MAX_AT_ONCE || !changes.every(isEntry)) {
      throw invalid(`Give 1 to ${MAX_AT_ONCE} changes, each with a “setting” and a “value”.`);
    }
    return changes.map((entry) => ({ setting: settingOf(entry.setting), name: cleanLine(entry.setting, 40), text: typeof entry.value === 'string' && entry.value.length > MAX_VALUE ? null : cleanLine(String(entry.value), MAX_VALUE) }));
  }

  /** Why this one cannot be, or nothing. @param {any} entry @param {import('./table.mjs').Now} now @param {Caller} caller */
  function refuse({ setting, name, text }, now, { agent, by }) {
    if (!setting) return `There is no setting “${name}”. There are: ${SETTINGS.filter(({ group }) => group !== 'never').map(({ id }) => id).join(', ')}.`;
    if (setting.where) return `${setting.title}: ${setting.where}`;
    // Ask is the person's own agent on the page, so it needs no approval like a connected one. What only the person may
    // change stays refused above, what is only suggested still waits for their yes, and the rest can be undone.
    if (!agent && by !== 'ask' && !WITHOUT_NAME.includes(setting.id)) return `${setting.id}: ${APPROVE}`;
    if (!isThere(setting, now)) return `${setting.id}: That part of Counterphase is switched off.`;
    return text ? '' : `${setting.id}: Give a value of at most ${MAX_VALUE} characters.`;
  }

  /** What would be suggested. @returns {Promise<any>}   Null when it is like that already */
  async function readSuggestion({ setting, value }, now, { by, agent }) {
    const made = agent ? { agent: { id: agent.id, name: agent.name } } : {};
    if (setting.special === 'rule') return { rule: value };
    if (setting.special === 'goal') return { goal: value };
    if (setting.special === 'pause') {
      if (value <= ctx.now() || value > ctx.now() + MAX_PAUSE_MS) throw invalid('Give a day in the coming year.');
      await checkPause(value);
      return { pauseUntil: value, ...made };
    }
    if (setting.special === 'modules') {
      const isOn = new Set(setting.get(now));
      const modules = Object.fromEntries([...value.add.map((id) => [id, true]), ...value.remove.map((id) => [id, false])].filter(([id, on]) => isOn.has(id) !== on));
      return Object.keys(modules).length ? { modules, ...made } : null;
    }
    if (setting.special === 'address' || setting.special === 'source') {
      const { sources } = await request('GET', '/api/sources/list', undefined, by);
      if (setting.special === 'address') {
        const address = readAddress(value);
        return sources.some((one) => one.address === address) ? null : { address, ...made };
      }
      const source = sources.find(({ id }) => id === value);
      if (!source) throw invalid('Use an id from “following” in list_sources.');
      return { setting: setting.id, value, from: cleanLine(source.title, 100), sourceAddress: cleanLine(source.address, 2000), to: 'Not followed any more', ...made };
    }
    if (setting.isInBrowser) return { setting: setting.id, value, from: '', to: setting.say(value), ...made };
    setting.allow?.(now, value);
    const before = setting.get(now);
    const next = setting.settle ? setting.settle(now, value) : value;
    // What is known about the person is not told by “already like that” either.
    if (same(before, next) && !setting.isPersonal) return null;
    return { setting: setting.id, value: next, from: setting.say(before), to: setting.say(next), ...made };
  }

  /** Only after a yes of the person. @param {string} text */
  async function findPlace(text) {
    const { name, region } = townOf(text);
    const { places } = await request('POST', '/api/brief/places', { name }, 'person');
    const found = places.find((place) => region.every((part) => place.region.toLowerCase().includes(part)));
    if (!found) throw new CounterphaseError('Open-Meteo knows no town with that name. Choose a place yourself under Weather.', 'conflict');
    return found;
  }

  /** Otherwise the person first sees what it is now. */
  async function checkFrom(id, current, from) {
    if (current === from) return;
    await refresh(id, current);
    throw new CounterphaseError('This setting changed in the meantime. Look at the suggestion again.', 'conflict');
  }

  /** The lookup takes a while, so what is there is read after it. */
  async function choosePlace(id, text, from) {
    const place = text ? await findPlace(text) : null;
    const choices = await readBrief();
    await checkFrom(id, settingOf('weatherPlace').say(choices.place), from);
    const draft = { brief: structuredClone(choices) };
    if (place) alsoShow(draft, 'weather');
    await request('POST', '/api/brief/choices', { place, ...(same(draft.brief.panel, choices.panel) ? {} : { panel: draft.brief.panel }) }, 'person');
  }

  /** A pause that the person has longer already must not get shorter. @param {number} until */
  async function checkPause(until) {
    const pause = await ask('/api/ai/status', ({ status }) => status.learningPause);
    if (pause && (pause.until === null || pause.until >= until)) throw new CounterphaseError('Learning is paused for longer already. Only the person can make that shorter.', 'conflict');
  }

  const draftOf = (now) => structuredClone({ layout: now.layout, brief: now.brief ?? {}, modules: now.modules ?? [] });

  /**
   * Checking took a while, and the person can have added something since. So what is there is read again, and nothing is waited
   * for between that and the writing.
   * @param {{ setting: any, value: any }[]} entries @param {import('./table.mjs').Now} known
   */
  async function changeNow(entries, known, by) {
    const beforeLayout = structuredClone(layout());
    const now = { ...known, layout: beforeLayout, ...(known.brief ? { brief: await readBrief() } : {}) };
    const draft = draftOf(now);
    for (const entry of entries) entry.setting.change(draft, entry.value);
    const names = Object.keys(draft.brief).filter((name) => !same(draft.brief[name], now.brief[name]));
    const pick = (choices) => Object.fromEntries(names.map((name) => [name, choices[name]]));
    const [before, after] = [pick(now.brief ?? {}), pick(draft.brief)];
    const changeLayout = (value) => {
      const next = { ...draft, layout: structuredClone(value), brief: structuredClone(now.brief ?? {}) };
      for (const { setting, value: wanted } of entries) setting.change(next, wanted);
      return next.layout;
    };
    if (!names.length) {
      await change(by, { change: changeLayout });
    } else {
      const label = entries.filter(({ setting }) => setting.needs === 'brief').map(({ setting }) => (setting.isPersonal || setting.isForApproved ? `Changed ${setting.title}` : `${setting.title}: ${setting.say(setting.get(draft))}`)).join('. ');
      await request('POST', '/api/brief/choices', after, 'person');
      try {
        await change(by, { change: changeLayout, brief: { before, after }, label });
      } catch (err) {
        await request('POST', '/api/brief/choices', before, 'person').catch(() => {});
        throw err;
      }
      // Read again: the Brief can have written it in its own way.
      record(by, label, before, after);
    }
    const afterLayout = layout();
    const layoutFields = Object.keys(beforeLayout).filter((field) => !same(beforeLayout[field], afterLayout[field]));
    const layoutUndo = layoutFields.length ? { path: '/api/layout/change', body: Object.fromEntries(layoutFields.map((field) => [field, beforeLayout[field]])) } : null;
    const briefUndo = names.length ? { path: '/api/layout/settings/undo', body: { before, after } } : null;
    const undoPart = layoutUndo && briefUndo ? { undos: [layoutUndo, briefUndo] } : layoutUndo ? { undo: layoutUndo } : briefUndo ? { undo: briefUndo } : {};
    return { before: now, ...undoPart };
  }

  const record = (by, label, before, after) => {
    const keys = (choices) => Object.fromEntries(Object.entries(choices).map(([name, value]) => [`brief:${name}`, value]));
    store.recordChange({ kind: 'layout', by, label, before: keys(before), after: keys(after), merges: true, undo: { path: '/api/layout/settings/undo', body: { before, after } } });
  };

  /** @param {any} body @param {Caller} caller */
  async function changeAll(body, caller) {
    const entries = readEntries(body);
    const now = await readNow();
    const problems = [];
    const ready = [];
    for (const entry of entries) {
      const refusal = refuse(entry, now, caller);
      if (refusal) problems.push(refusal);
      else if (ready.some(({ setting }) => setting === entry.setting)) problems.push(`${entry.setting.id}: Name each setting once.`);
      else if (entry.setting.special === 'rule' && entries.length > 1) problems.push('rule: Send a rule on its own.');
      else if (entry.setting.special === 'goal' && entries.length > 1) problems.push('goal: Send a goal on its own.');
      else {
        try {
          ready.push({ setting: entry.setting, value: entry.setting.read(entry.text) });
        } catch (err) {
          problems.push(`${entry.setting.id}: ${messageOf(err)}`);
        }
      }
    }

    // Tried on a copy, one after another, as it will be.
    const draft = draftOf(now);
    const atOnce = [];
    const asked = [];
    const already = [];
    for (const entry of ready) {
      const { setting, value } = entry;
      try {
        if (setting.group === 'now') {
          const before = structuredClone(draft);
          setting.change(draft, value);
          check(draft.layout);
          if (same(before, draft) && !setting.isPersonal) already.push(setting.id);
          else atOnce.push(entry);
        } else {
          const suggestion = await readSuggestion(entry, now, caller);
          if (suggestion) asked.push({ setting, suggestion });
          else already.push(setting.id);
        }
      } catch (err) {
        problems.push(`${setting.id}: ${messageOf(err)}`);
      }
    }
    const suggestions = asked.map(({ suggestion }) => suggestion).filter(({ rule, goal }) => !rule && !goal);
    if (!problems.length) {
      try {
        trySuggest(suggestions);
      } catch (err) {
        problems.push(messageOf(err));
      }
    }
    if (problems.length) throw invalid([...new Set(problems), NOTHING].join(' '));

    if (atOnce.length || asked.length) countChange();
    const applied = atOnce.length ? await changeNow(atOnce, now, caller.by) : { before: now };
    if (suggestions.length) await suggest(suggestions);
    for (const { suggestion } of asked) if (suggestion.rule) await request('POST', '/api/rules/propose', { text: suggestion.rule }, caller.by);
    for (const { suggestion } of asked) if (suggestion.goal) await request('POST', '/api/ai/goals/propose', { text: suggestion.goal }, caller.by);

    const then = atOnce.length ? await readNow() : now;
    const before = applied.before;
    return {
      changed: atOnce.map(({ setting }) => ({
        setting: setting.id,
        value: setting.isPersonal ? 'chosen' : wordOf(setting, setting.get(then)),
        from: setting.isPersonal ? 'chosen' : wordOf(setting, setting.get(before)),
        ...(setting.id === 'shortcuts' ? { keys: changedShortcutKeys(setting.get(before), setting.get(then)) } : {}),
      })),
      suggested: asked.map(({ setting }) => setting.id),
      already,
      ...(applied.undo ? { undo: applied.undo } : {}),
      ...(applied.undos ? { undos: applied.undos } : {}),
    };
  }

  function inTurn(work) {
    const run = queue.then(work);
    queue = run.catch(() => {});
    return run;
  }

  // ---- For the person -------------------------------------------------------------------------------

  /** What they chose since stays. @returns {Promise<boolean>} Whether anything went back */
  async function revert({ before, after }, by) {
    const now = await readBrief();
    const names = Object.keys(before).filter((name) => now && same(now[name], after[name]));
    if (!names.length) return false;
    const pick = (choices) => Object.fromEntries(names.map((name) => [name, choices[name]]));
    await request('POST', '/api/brief/choices', pick(before), 'person');
    record(by, 'Put back what was chosen for the Brief and the side panel', pick(after), pick(before));
    return true;
  }

  return {
    list,
    checkPause,
    /** @param {any} body @param {Caller} caller */
    change: (body, caller) => inTurn(() => changeAll(body, caller)),
    revert: (step, by) => inTurn(() => revert(step, by)),
    /** A row of “Recently changed”. */
    async undo({ before, after }) {
      if (!isRecord(before) || !isRecord(after)) throw invalid('That cannot be undone.');
      if (!(await inTurn(() => revert({ before, after }, 'person')))) throw new CounterphaseError('You changed this again since then.', 'conflict');
    },
    /** The person said yes. When it is different by now, they first see that. */
    async accept({ id, setting: name, value, from }) {
      const setting = settingOf(name);
      if (!setting || setting.where || setting.group === 'never') {
        throw new CounterphaseError(setting?.where || 'Only the person can change this in Settings.', 'conflict');
      }
      if (setting.isInBrowser) return;
      const now = await readNow();
      if (!isThere(setting, now)) throw new CounterphaseError('That part of Counterphase is switched off.', 'conflict');
      const current = setting.get ? setting.say(setting.get(now)) : from;
      await checkFrom(id, current, from);
      setting.allow?.(now, value);
      if (setting.special === 'town') return inTurn(() => choosePlace(id, value, from));
      const [method, path, body] = setting.send(value, now);
      // The person says yes to “Stop following”, and not to losing its items for good: that has its own question on the page.
      await request(method, path, body, setting.special === 'source' ? 'ask' : 'person');
    },
  };
}
