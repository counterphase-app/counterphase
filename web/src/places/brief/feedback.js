/**
 * More and less, everywhere on the one-page Brief: a quiet pair of thumbs on each row, card, topic and paragraph. It adds
 * no learning of its own. An item's thumbs are the Feed's "More like this" and "Less like this" (shared/moreLess), a
 * topic's are the same choice about the subject its items share, and a paragraph's go to the items it cites. Only "Too
 * long", "Wrong" and "Useful" are about the writing: a count for each, kept by the Brief on this computer.
 */
import { titleWithoutAddress } from '../../shared/importance.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { openMenu } from '../../shared/menu.js';
import { findReasons } from '../../shared/moreLess/reasons.js';
import { canFeel } from '../../shared/moreLess/state.js';
import { shortcutLabelOf } from '../../shared/shortcuts.js';
import { isFeedItem } from '../feed/edition.js';

const WISHES = /** @type {const} */ (['more', 'less']);
const thumb = ({ action, id, icon, label, about, isOn, key = '', more = '' }) => `<button type="button" class="bb bf" data-action="${action}" data-id="${escapeHtml(id)}" aria-pressed="${Boolean(isOn)}" aria-label="${escapeHtml(about ? `${label}: ${about}` : label)}" title="${escapeHtml(key ? `${label} (${key})` : label)}"${more}>${iconSvg(icon, 16)}</button>`;
const pair = (buttons, look = '') => `<span class="bfb${look ? ` ${look}` : ''}" role="group" aria-label="More or less like this">${buttons.join('')}</span>`;

/** The Feed's two thumbs for an item. The person's own notes and events have none, as in the Feed. */
export function renderThumbs(state, item, name, look = '') {
  if (state.isReadOnly || item.hiddenBy || !canFeel(item)) return '';
  return pair(WISHES.map((wish) => thumb({
    action: `brief-${wish}`, id: item.id, icon: wish, label: `${wish === 'more' ? 'More' : 'Less'} like this`, about: name,
    isOn: state.felt?.[item.id] === wish, key: shortcutLabelOf(state.shortcuts, wish),
  })), look);
}

/** From the AI's own label for an item to a name found in its title. Never a source: that would say more than was asked. */
const SUBJECT_REASONS = ['subject', 'labelTopic', 'topic'];

/**
 * What a trending topic is about, in the words the taste of the person is kept in: the subject most of its items share,
 * with one of those items to say it on. A topic's own name is the AI's headline, which no rule would ever match.
 * @returns {{ id: string, reason: string } | null}
 */
export function subjectOfTopic(state, topic) {
  const items = topic.ids.map((id) => state.items.find((item) => item.id === id)).filter((item) => item && canFeel(item));
  for (const reason of SUBJECT_REASONS) {
    const named = new Map();
    for (const item of items) {
      const label = findReasons(item, 'more').find(({ id }) => id === reason)?.label;
      if (label) named.set(label.toLowerCase(), [...(named.get(label.toLowerCase()) || []), item.id]);
    }
    const [most] = [...named.values()].sort((a, b) => b.length - a.length);
    if (most) return { id: most[0], reason };
  }
  return null;
}

export function renderTopicThumbs(state, topic) {
  const subject = state.isReadOnly ? null : subjectOfTopic(state, topic);
  if (!subject) return '';
  return pair(WISHES.map((wish) => thumb({
    action: `brief-topic-${wish}`, id: topic.key, icon: wish, label: `${wish === 'more' ? 'More' : 'Less'} about this subject`, about: topic.label,
    isOn: state.felt?.[subject.id] === wish,
  })));
}

const shortName = (item) => {
  const name = (isFeedItem(item) ? titleWithoutAddress(item) : item.title) || '';
  return name.length > 44 ? `${name.slice(0, 43).trimEnd()}…` : name;
};

/**
 * "Useful" and "Not useful" for a paragraph. At rest the lead is one paragraph made of several stories, so each story has
 * its own "Less about": one press must not lower everything the Brief led with.
 * @param {any} state @param {string} part   The edition and the paragraph  @param {{ ids: string[] }[]} rows
 */
export function renderEditionThumbs(state, part, rows, sources, look = '') {
  if (state.isReadOnly || !state.isServerMode) return '';
  const cites = rows.map(({ ids }) => ids.filter((id) => canFeel(sources.get(id)))).filter(({ length }) => length)
    .map((ids) => ({ name: shortName(sources.get(ids[0])), ids }));
  const noted = state.briefEditionNoted?.[part];
  const isLess = cites.some(({ ids }) => ids.every((id) => state.felt?.[id] === 'less'));
  return pair([
    thumb({ action: 'brief-edition-useful', id: part, icon: 'more', label: 'Useful', isOn: noted === 'useful' }),
    thumb({ action: 'brief-edition-not-useful', id: part, icon: 'less', label: 'Not useful', isOn: isLess || ['tooLong', 'wrong'].includes(noted), more: ` aria-haspopup="menu" data-cites="${escapeHtml(JSON.stringify(cites))}"` }),
  ], look).replace('aria-label="More or less like this"', 'aria-label="Was this useful?"');
}

const feel = (wish) => ({ store, id, event }) => {
  event?.stopPropagation?.();
  return store.feelOnBrief([{ id }], wish);
};
const feelTopic = (wish) => ({ store, id, event }) => {
  event?.stopPropagation?.();
  const state = store.getState();
  const topic = state.feed?.trending?.find(({ key }) => key === id);
  const subject = topic && subjectOfTopic(state, topic);
  return subject ? store.feelOnBrief([subject], wish, `Noted: ${wish} about this subject`) : undefined;
};

export const feedbackActions = {
  'brief-more': feel('more'),
  'brief-less': feel('less'),
  'brief-topic-more': feelTopic('more'),
  'brief-topic-less': feelTopic('less'),
  'brief-edition-useful': ({ store, id }) => store.noteEdition(id, 'useful'),
  'brief-edition-not-useful'({ store, id, el }) {
    const cites = JSON.parse(el.dataset.cites || '[]');
    openMenu(el, [
      ...cites.map(({ name, ids }) => ({
        label: cites.length > 1 ? `Less about “${name}”` : 'Less about this', icon: 'less',
        act: () => void store.feelOnBrief(ids.map((one) => ({ id: one })), 'less', 'Noted: less about this'),
      })),
      { label: 'Too long', icon: 'text', act: () => void store.noteEdition(id, 'tooLong') },
      { label: 'Wrong', icon: 'need', act: () => void store.noteEdition(id, 'wrong') },
    ], 'Not useful');
  },
};
