/**
 * Sources, modules to switch on or off, a pause of learning or another setting, that the person's agent suggested.
 * Grouped as one quiet section on the Brief with normal card styling. Nothing happens before the person says yes.
 */
import { MODULE_NAMES } from '../../shared/kinds.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';

export const pauseTime = (until) => new Date(until).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

const inWords = (names) => new Intl.ListFormat('en-GB').format(names);

/** "switch off YouTube and Social" */
export function moduleChange(modules) {
  const named = (isOn) => Object.keys(modules).filter((id) => modules[id] === isOn && MODULE_NAMES[id]).map((id) => MODULE_NAMES[id]);
  const [on, off] = [named(true), named(false)];
  return inWords([on.length && `switch on ${inWords(on)}`, off.length && `switch off ${inWords(off)}`].filter(Boolean));
}

/** Each browser keeps its own of these. */
const IN_BROWSER = ['notifications', 'aiHelpsFind', 'dictation', 'dictationTidy'];

/** Brief shows two rows first, then "N more" in the same style as other Brief lists. */
export const SUGGESTIONS_CAP = 2;

/**
 * Lock-line label for changes that lower privacy ("Less private") or safety ("Less safe").
 * Returns '' when the change does not lower privacy or safety.
 */
export function privacyOrSafetyLabel(setting, value) {
  if (!setting) return '';
  if (setting === 'mailPictures' && value === 'load') return 'Less private';
  if (setting === 'dictation' && value === true) return 'Less private';
  if ((setting === 'mainAi' || setting === 'backupAi') && Boolean(value)) return 'Less private';
  if (setting === 'weatherPlace' && Boolean(value)) return 'Less private';
  if (setting === 'aiHelpsFind' && value === true) return 'Less private';
  if (setting === 'backups' && value === false) return 'Less safe';
  if (setting === 'updateCheck' && value === false) return 'Less safe';
  if (setting === 'archiveButton' && value === 'bin') return 'Less safe';
  if (setting === 'asksBeforeArchiving' && value === false) return 'Less safe';
  if (setting === 'keepItems') return 'Less safe';
  return '';
}

/** Whether accepting this suggestion lowers privacy or safety and therefore requires a lock-icon line. */
export const isPrivacyOrSafetyChange = (setting, value) => Boolean(privacyOrSafetyLabel(setting, value));

/** Current browser value when the server does not know it, so every card shows before and after. */
function browserValueNow(setting, state) {
  if (!state) return '';
  if (setting === 'aiHelpsFind') return state.find?.startsItself ? 'On' : 'Off';
  if (setting === 'notifications') return state.notices === 'on' ? 'On' : 'Off';
  if (setting === 'dictation') return state.dictation?.isOn ? 'On' : 'Off';
  if (setting === 'dictationTidy') return state.dictation?.tidy === false ? 'Exactly as I said it' : 'Tidy up what I say';
  return '';
}

/** What the agent asks, by whom, and the button that does it. */
function describe({ id, address, pauseUntil, modules, setting, title, note, value, from, to, sourceAddress, agent }, busyId, pause, state) {
  const who = escapeHtml(agent || 'Your agent');
  if (setting === 'removeSource') {
    return {
      button: 'Stop following',
      html: `<div class="suggestion-body" id="suggestion-${id}">
              <p class="suggestion-head"><strong>${who} suggested to stop following ${escapeHtml(from)}.</strong></p>
              <p class="suggestion-note">You can add it again at any time.</p>
              ${sourceAddress ? `<p class="suggestion-address mono">${escapeHtml(sourceAddress)}</p>` : ''}
            </div>`,
    };
  }
  if (setting) {
    const isHere = IN_BROWSER.includes(setting);
    const current = from || (isHere ? browserValueNow(setting, state) : '');
    const lockTag = privacyOrSafetyLabel(setting, value);
    const srText = current ? `Change ${title} from ${current} to ${to}` : `Change ${title} to ${to}`;
    const noteHtml = lockTag
      ? `<p class="suggestion-lock">${iconSvg('lock', 13)}<span><b class="suggestion-lock-tag">${escapeHtml(lockTag)}</b>${note ? ` · ${escapeHtml(note)}` : ''}</span></p>`
      : note
        ? `<p class="suggestion-note">${escapeHtml(note)}</p>`
        : '';
    return {
      button: 'Change it',
      html: `<div class="suggestion-body" id="suggestion-${id}">
              <p class="suggestion-head"><strong>${escapeHtml(title)}</strong> <span class="suggestion-by">${who}${isHere ? ' · in this browser' : ''}</span></p>
              <p class="suggestion-change"><span class="sr-only">${escapeHtml(srText)}</span>${current ? `<span class="suggestion-from" aria-hidden="true">${escapeHtml(current)}</span> <span class="suggestion-arrow" aria-hidden="true">→</span> ` : ''}<span class="suggestion-val" aria-hidden="true">${escapeHtml(to)}</span></p>
              ${noteHtml}
            </div>`,
    };
  }
  if (modules) {
    return {
      button: 'Do this',
      html: `<div class="suggestion-body" id="suggestion-${id}">
              <p class="suggestion-head"><strong>${who} suggested to ${escapeHtml(moduleChange(modules))}.</strong></p>
              <p class="suggestion-note">You can change this in Settings at any time.</p>
            </div>`,
    };
  }
  if (pauseUntil) {
    return {
      button: 'Pause learning',
      html: `<div class="suggestion-body" id="suggestion-${id}">
              <p class="suggestion-head"><strong>${who} suggested to pause learning until ${escapeHtml(pauseTime(pauseUntil))}.</strong></p>
              <p class="suggestion-note">Until then Counterphase learns nothing from what you do. Topics you ask for keep working.${pause ? ` <b>Learning is paused already${pause.until ? `, until ${escapeHtml(pauseTime(pause.until))}` : ', until you turn it on'}.</b>` : ''}</p>
            </div>`,
    };
  }
  return {
    button: busyId === id ? 'Checking…' : 'Add',
    html: `<div class="suggestion-body" id="suggestion-${id}">
            <p class="suggestion-head"><strong>${who} suggested this source.</strong></p>
            <p class="suggestion-note">Nothing was contacted yet. Check the whole address before you add it.</p>
            <p class="suggestion-address mono">${escapeHtml(address)}</p>
          </div>`,
  };
}

/** @param {{ suggestions?: { id: number, address?: string, pauseUntil?: number, modules?: Record<string, boolean>,
 *   setting?: string, title?: string, note?: string, value?: any, from?: string, to?: string, sourceAddress?: string, agent?: string }[] } | null | undefined} layout
 * @param {{ until: number | null } | null} [pause]   Of learning, as it is now */
export function renderSuggestions(layout, busyId, pause = null, state = null) {
  const all = layout?.suggestions || [];
  if (!all.length) return '';
  const isWhole = Boolean(state?.view?.whole?.includes('brief:suggestions'));
  const shown = isWhole ? all : all.slice(0, SUGGESTIONS_CAP);
  const more = all.length - shown.length;
  return `
    <section class="suggestions" aria-labelledby="suggestions-title">
      <header class="suggestions-head">
        <h2 id="suggestions-title">Suggested changes <span class="suggestions-sep" aria-hidden="true">·</span> <span class="suggestions-count">${all.length}</span></h2>
      </header>
      <div class="suggestions-list">
        ${shown
          .map((suggestion) => ({ id: suggestion.id, ...describe(suggestion, busyId, pause, state) }))
          .map(({ id, html, button }) => `
            <div class="suggestion">
              ${html}
              <div class="suggestion-actions">
                <button type="button" class="btn suggestion-btn" data-action="dismiss-suggestion" data-id="${id}" aria-describedby="suggestion-${id}" ${busyId ? 'disabled' : ''}>Not now</button>
                <button type="button" class="btn suggestion-btn" data-action="add-suggestion" data-id="${id}" aria-describedby="suggestion-${id}" ${busyId ? 'disabled' : ''}>${button}</button>
              </div>
            </div>`)
          .join('')}
      </div>
      ${more > 0 ? `<button type="button" class="more" data-action="show-whole" data-id="brief:suggestions">${more} more</button>` : ''}
    </section>`;
}
