/** Says what changed, in the words the person sees. Written here, so an agent cannot choose them. */
import { formatShortcutKey, SHORTCUT_BY_ID } from '../../../src/shared/shortcuts.js';
import { kindOfTheme, SAME_AS_DEVICE } from '../../../src/shared/themes.js';
import { SECTION_LABELS, THEME_LABELS } from '../../../src/state/customization.js';
import { VIEW_FIELDS, VIEW_SETTINGS } from '../../../src/state/viewSettings.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const without = (list, other) => list.filter((entry) => !other.includes(entry));
const names = (list) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list.join(''));
const sections = (ids) => names(ids.map((id) => SECTION_LABELS[id]));
const topics = (list) => names(list.map((topic) => `“${topic}”`));

/**
 * @param {import('../../../src/state/customization.js').ServerLayout} before
 * @param {import('../../../src/state/customization.js').ServerLayout} after
 */
export function describeLayout(before, after) {
  const parts = [];
  const add = (words, list, text = topics) => list.length && parts.push(`${words} ${text(list)}`);

  add('hid', without(before.sections, after.sections), sections);
  add('showed', without(after.sections, before.sections), sections);
  const kept = after.sections.filter((id) => before.sections.includes(id));
  if (!same(kept, before.sections.filter((id) => after.sections.includes(id)))) {
    parts.push(after.sections[0] === before.sections[0] ? 'changed the order of the sections' : `put ${SECTION_LABELS[after.sections[0]]} first`);
  }
  if (before.theme !== after.theme) parts.push(after.theme === SAME_AS_DEVICE ? 'set light or dark to follow the device' : `switched to the ${THEME_LABELS[after.theme]} theme`);
  else if (!same(before.looks, after.looks)) {
    const look = Object.values(after.looks).find((id) => !Object.values(before.looks).includes(id));
    parts.push(`chose ${THEME_LABELS[look]} for when it is ${kindOfTheme(look)}`);
  }
  if (before.textSize !== after.textSize) parts.push(after.textSize === 'large' ? 'made article text larger' : 'set article text to normal size');
  for (const field of VIEW_FIELDS) {
    const { title, options } = VIEW_SETTINGS[field];
    if (before[field] !== after[field]) parts.push(`set ${title[0].toLowerCase()}${title.slice(1)} to ${options.find(([value]) => value === after[field])[1]}`);
  }

  add('more about', without(after.interests, before.interests));
  add('removed the topic', without(before.interests, after.interests));
  add('less about', without(after.less, before.less));
  add('no longer less about', without(before.less, after.less));
  if (!same(before.shortcuts || {}, after.shortcuts || {})) {
    const prev = before.shortcuts || {};
    const next = after.shortcuts || {};
    const changed = [...new Set([...Object.keys(prev), ...Object.keys(next)])].filter((id) => prev[id] !== next[id] && Object.hasOwn(SHORTCUT_BY_ID, id));
    if (Object.keys(next).length === 0 && changed.length > 1) {
      parts.push('reset all shortcuts');
    } else {
      for (const id of changed) {
        const cmd = SHORTCUT_BY_ID[id];
        if (next[id]) parts.push(`set ${cmd.label} to ${formatShortcutKey(next[id])}`);
        else parts.push(`reset ${cmd.label} to ${formatShortcutKey(cmd.defaultKey)}`);
      }
    }
  }
  return sentence(parts.length ? parts : ['changed the order of your topics']);
}

/** @param {{ action: 'add' | 'remove', title: string }[]} steps */
export function describeSources(steps) {
  const of = (action) => steps.filter((step) => step.action === action).map(({ title }) => title);
  return sentence([['added', of('add')], ['removed', of('remove')]].filter(([, list]) => list.length).map(([word, list]) => `${word} ${names(list)}`));
}

function sentence(parts) {
  const text = parts.join(', ');
  return text[0].toUpperCase() + text.slice(1);
}
