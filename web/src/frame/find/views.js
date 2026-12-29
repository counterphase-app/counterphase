import { renderTime } from '../../shared/itemTime.js';
import { askBefore, askFor } from '../../places/ask/find.js';
import { dateOf, describeUse } from '../../places/keep/older.js';
import { eventTime, senderName } from '../../places/mail/views.js';
import { findSettings } from '../../places/settings/search.js';
import { compare, wordsIn } from '../../shared/find/words.js';
import { renderMic } from '../../shared/dictation/mic.js';
import { keyCap } from '../../shared/shortcuts.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg, voiceWaveSvg } from '../../shared/icons.js';
import { COMMANDS, findCommands } from './commands.js';
import { canHelp, keyOf } from './state.js';
import { xAnnounce, xGroups } from './x.js';
import { socialOriginMark } from '../../shared/origin.js';

const MAX_SHOWN = 12;
/** Then the AI helps, and what it finds has to be in view. */
const MAX_VAGUE = 5;
const NOTHING_MORE = { better: 'Your AI found nothing that fits better.', either: 'Your AI found nothing either.' };
const KINDS = {
  mail: { name: 'Mail', icon: 'mail', tone: 'mail' }, reading: { name: 'Article', icon: 'reading', tone: 'world' }, video: { name: 'Video', icon: 'video', tone: 'world' },
  podcast: { name: 'Podcast', icon: 'podcast', tone: 'world' }, social: { name: 'Post', icon: 'social', tone: 'world' }, event: { name: 'Event', icon: 'event', tone: 'today' },
  reminder: { name: 'Reminder', icon: 'check', tone: 'today' }, note: { name: 'Note', icon: 'note', tone: 'saved' }, highlight: { name: 'Highlight', icon: 'marker', tone: 'saved' },
};

/** Appointments and reminders say when they are. Everything else says when it came, in an element of its own (toRow). */
function timeOf({ kind, at, isAllDay, when }) {
  if (kind === 'event') return eventTime({ kind, extra: { startsAt: at, endsAt: at, allDay: isAllDay } }) || when || '';
  return kind === 'reminder' && at ? dateOf(at) : '';
}

/** One line under the title: who or where from, what it is, and what is special about opening it. */
export function describe(one) {
  const { kind, author = '', source, place, isHere = true, isSourceGone, did = {}, url } = one;
  // A podcast goes by its show, as in the Feed and the Brief, not by the company that makes it (Marc, 21 December).
  const who = (kind === 'podcast' && source) || senderName({ kind, author }) || source;
  const left = isSourceGone ? 'Source removed' : isHere ? '' : url ? 'Opens the website' : 'Only the title is left';
  const use = ['mail', 'event'].includes(kind) ? '' : describeUse(did);
  return [who, KINDS[kind]?.name, kind === 'mail' && place, use || timeOf(one), left].filter(Boolean).join(' · ');
}

const toRow = (one) => ({
  act: 'open-found', id: keyOf(one), title: one.title || 'No title', sub: describe(one), isPrivate: one.isPrivate, at: ['event', 'reminder'].includes(one.kind) ? 0 : one.at,
  ...(one.noteMatch ? { why: `Note: ${one.noteMatch}` } : {}),
  icon: KINDS[one.kind]?.icon || 'reading', tone: KINDS[one.kind]?.tone || 'world',
});

/** Why the AI chose it, or the words of the AI that are in it. */
const reasonOf = ({ why, words = [] }) => why || (words.length ? `Has ${words.map((word) => `“${word}”`).join(' and ')}` : '');

/** What else a place is called. */
const ALSO = { Agenda: 'Agenda calendar reminders', Library: 'Library saved bookmarks read later notes highlights in progress history' };

const goTo = (state, query) => [...state.places.map((place) => ({ ...place, section: place.sections[0] })), { id: 'settings', label: 'Settings', icon: 'gear', tone: 'ink', section: 'settings', key: '⌘,' }]
  .filter(({ label }) => wordsIn(query).every((word) => wordsIn(ALSO[label] || label).some((one) => one.startsWith(word))))
  .map(({ label, icon, tone, section, key }) => ({ act: 'nav', section, title: label, icon, tone, key }));

/** What the AI adds, always last. Its row stands there from the beginning, so that nothing has to make room for it. */
function helpOf(state) {
  const { help, answer } = state.find;
  if (!canHelp(state) || !answer?.words.length) return [];
  const name = 'From your AI';
  if (help.state === 'thinking') return [{ title: name, results: [{ act: 'stop-help', title: 'Your AI is looking', sub: 'Press to stop', isVoice: true, isBusy: true }] }];
  if (help.state === 'done' && help.results.length) return [{ title: name, results: help.results.map((one) => ({ ...toRow(one), why: reasonOf(one) })) }];
  const again = { act: 'ask-help', title: 'Look further with your AI', sub: 'Describe it in your own words', isVoice: true, key: '⌘↵' };
  if (help.state === 'done') return [{ title: name, results: [], note: NOTHING_MORE[answer.results.length ? 'better' : 'either'] }];
  if (help.state === 'away') return [{ title: name, results: [{ ...again, title: 'Try your AI again', sub: '' }], note: help.message }];
  return [{ title: name, results: [again] }];
}

/** What is on the screen, in the order of the arrow keys. All of it belongs to the question that was answered last. */
export function findEverything(state) {
  const { answer } = state.find;
  const query = answer?.query || '';
  if (!query) {
    if (!state.isServerMode) return [...askBefore(state), { title: 'Go to', results: goTo(state, '') }];
    const destinations = ['pinned', 'archive'].map((id) => {
      const command = COMMANDS.find((entry) => entry.id === id);
      return { act: 'command', id, title: command.title, icon: command.icon, tone: 'ink' };
    });
    const [ask, ...recent] = askBefore(state);
    return [...(ask ? [ask] : []), { title: 'Go to', results: [...destinations, ...goTo(state, '')] }, ...recent];
  }
  const found = answer.results.slice(0, answer.isVague && canHelp(state) ? MAX_VAGUE : MAX_SHOWN).map(toRow);
  const settings = findSettings(state, query).slice(0, 4).map(({ id, title, section, value }) => ({ act: 'open-setting', id, title, icon: 'gear', tone: 'ink', sub: [section, value].filter(Boolean).join(' · ') }));
  const commands = findCommands(state, query).map(({ id, title, icon }) => ({ act: 'command', id, title, icon, tone: 'ink' }));
  const matches = { title: 'In Counterphase', results: found };
  const others = [{ title: 'Do', results: commands }, { title: 'Settings', results: settings }];
  // What is named with these words says more than an item that has them somewhere, or only some of them.
  const isNamed = [...settings, ...commands].some(({ title }) => wordsIn(query).every((word) => wordsIn(title).some((one) => one.startsWith(word))));
  const isOtherFirst = isNamed ? !answer.results.some(({ isStrong }) => isStrong) : !answer.results.some(({ isWhole }) => isWhole);
  const ask = askFor(state, query, answer.results);
  const onX = xGroups(state, query);
  return [
    ...(ask?.isFirst ? [ask.group, ...onX] : []),
    { title: 'Go to', results: goTo(state, query) }, ...(isOtherFirst ? [...others, matches] : [matches, ...others]), ...helpOf(state),
    ...(ask && !ask.isFirst ? [ask.group] : []),
    ...(ask?.isFirst ? [] : onX),
  ].filter(({ results, note }) => results.length || note);
}

/** The words that were found, in the colour of the answer. */
function markWords(title, words) {
  const typed = words.filter((word) => word.length > 1);
  return title.split(/([\p{L}\p{N}\p{M}]+)/u).map((part, index) => {
    const [word] = index % 2 ? wordsIn(part) : [];
    const isFound = word && typed.some((one) => compare(one, word, { isLast: true }));
    return isFound ? `<mark>${escapeHtml(part)}</mark>` : escapeHtml(part);
  }).join('');
}

function renderRow(result, index, state) {
  const isCurrent = index === state.find.index;
  const { act, id = '', section = '', title, sub, at, why, icon, tone, key, isPrivate, isVoice, isBusy, mark, isOff, isSmall } = result;
  return `<button type="button" id="find-${index}" class="find-row ${isCurrent ? 'is-current' : ''} ${isBusy ? 'is-busy' : ''} ${isOff ? 'is-off' : ''} ${isSmall ? 'is-small' : ''}" role="option" aria-selected="${isCurrent}" tabindex="-1" data-action="take-result" data-act="${act}" data-id="${escapeHtml(id)}" data-section="${section}">
    <span class="tile tone-${isVoice ? 'voice' : tone}">${isVoice ? voiceWaveSvg(15) : mark ? socialOriginMark(mark) : iconSvg(icon, 15)}</span>
    <span><b>${act === 'open-found' ? markWords(title, state.find.answer.words) : escapeHtml(title)}</b>${sub || at ? `<em>${[escapeHtml(sub || ''), at ? renderTime(at, { form: 'wide' }) : ''].filter(Boolean).join(' · ')}</em>` : ''}${why ? `<em class="find-why">${escapeHtml(why)}</em>` : ''}</span>
    ${isPrivate ? `<span class="find-lock" title="Private">${iconSvg('lock', 14)}<span class="sr-only">Private</span></span>` : ''}${key ? `<kbd>${keyCap(key)}</kbd>` : ''}</button>`;
}

const renderFilters = (filters) => (filters.length
  ? `<div class="find-filters">${filters.map(({ id, label }) => `<button type="button" data-action="drop-filter" data-id="${id}" aria-label="Remove the filter “${escapeHtml(label)}”">${escapeHtml(label)}${iconSvg('close', 12)}</button>`).join('')}</div>`
  : '');

/** For a screen reader: what came, without reading all of it. */
function statusOf({ answer, help }) {
  if (help.state === 'thinking') return 'Your AI is looking';
  if (help.state === 'done') return help.results.length ? `Your AI found ${help.results.length}` : NOTHING_MORE[answer?.results.length ? 'better' : 'either'].slice(0, -1);
  if (!answer?.query) return '';
  return answer.results.length ? `${answer.results.length} found` : 'Nothing found';
}

export function renderFind(state) {
  const { query, index: chosen, answer } = state.find;
  const groups = findEverything(state);
  let index = -1;
  const hasMatches = groups.some(({ title }) => !['From your AI', 'Ask', 'Or ask', 'On X'].includes(title));
  const name = canHelp(state) && state.server.ask ? 'Find or ask' : 'Find';
  return `
    <div class="find" data-action="close-find">
      <div class="find-card" role="dialog" aria-modal="true" aria-label="${name}">
        <div class="find-head">
          ${iconSvg('search', 19)}
          <input id="find-input" type="text" maxlength="300" value="${escapeHtml(query)}" placeholder="${name}" aria-label="${name}" role="combobox" aria-expanded="true" aria-controls="find-results" aria-activedescendant="find-${chosen}" autocomplete="off" autocapitalize="off" spellcheck="false" />
          ${renderMic()}
          <button type="button" class="text-btn" data-action="close-find" aria-label="Close"><kbd>Esc</kbd><span>Close</span></button>
        </div>
        ${renderFilters(answer?.filters || [])}
        <p class="sr-only" role="status">${escapeHtml(xAnnounce(state)) || statusOf(state.find)}</p>
        <div class="find-results" id="find-results" role="listbox" aria-label="Results">
          ${hasMatches ? '' : `<p class="find-none">${canHelp(state) ? 'Nothing has these words.' : 'Nothing found. Try another word.'}</p>`}
          ${groups.map(({ title, results, note }) => `
            <div role="group" aria-label="${title}"><h3>${title}</h3>${note ? `<p class="find-note">${escapeHtml(note)}</p>` : ''}
              ${results.map((result) => renderRow(result, (index += 1), state)).join('')}
            </div>`).join('')}
        </div>
      </div>
    </div>`;
}

export const countResults = (state) => findEverything(state).reduce((total, { results }) => total + results.length, 0);
