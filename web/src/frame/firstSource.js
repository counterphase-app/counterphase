import { escapeHtml } from '../shared/html.js';
import { iconSvg } from '../shared/icons.js';
import { NEW_ACCOUNT_LINE } from '../shared/accountQuestion.js';
import { FEED_PARTS, MODULE_OF_SECTION } from './placeList.js';

const SOURCES = { act: 'open-sources', button: 'Add a source' };
/** What a place says while nothing is connected to it. */
const WORDS = {
  mail: { title: 'Connect your mail', text: NEW_ACCOUNT_LINE, act: 'connect-mail', button: 'Connect your mail' },
  event: { title: 'Connect your calendar', text: 'See your own events here, next to your reminders.', act: 'connect-calendar', button: 'Connect a calendar' },
  feed: { title: 'Add a source to your Feed', text: 'Follow a site, channel, podcast or social account to see new items here.', ...SOURCES },
  reading: { title: 'Follow a website', text: 'Add a site or a blog, and its new articles come here.', ...SOURCES },
  video: { title: 'Follow a YouTube channel', text: 'Add a channel, and its new videos come here.', ...SOURCES },
  podcast: { title: 'Follow a podcast', text: 'Add a show, and its new episodes come here.', ...SOURCES },
  social: { title: 'Follow someone', text: 'Add an account on Mastodon or Bluesky, and its new posts come here.', ...SOURCES },
};

const hasXSource = (state, section) => section === 'social' && Boolean(state.server?.x?.enabled);
const isEmpty = (state, section) => !hasXSource(state, section) && !state.chosen.sources[MODULE_OF_SECTION[section]] && !state.items.some(({ kind }) => kind === section);

/** The place is on, and nothing is connected to it yet. Only the server knows that. */
export function needsFirstSource(state, section = state.section) {
  if (!state.isServerMode || !state.ready || !state.chosen?.sources || !WORDS[section]) return false;
  if (section === 'mail' && (state.server.snapshotProblem || !Array.isArray(state.server.mail?.list) ||
      state.server.mail.missingAccounts || state.server.mail.list.length)) return false;
  return section === 'feed' ? FEED_PARTS.every((part) => isEmpty(state, part.section)) : isEmpty(state, section);
}

export function renderFirstSource({ section }) {
  const { title, text, act, button } = WORDS[section];
  return `
    <div class="empty-state">
      <div class="empty-ic">${iconSvg(section, 22)}</div>
      <h2>${title}</h2>
      <p>${text}</p>
      <div class="empty-actions"><button type="button" class="primary-pill" id="first-source" data-action="${act}">${button}</button></div>
    </div>`;
}

/** The name of the place alone, because there is nothing yet to choose or to search. */
export const renderBareHead = ({ place }) => `<header class="list-head tone-${place.tone}"><div class="list-title"><h1>${escapeHtml(place.label)}</h1></div></header>`;

/** The calendar works without one, with reminders, so there it is only a line. */
export function renderFirstCalendar(state) {
  const { text, act, button } = WORDS.event;
  const anyTaskApp = Boolean(state?.taskApps?.todoist?.connected || (state?.taskApps?.appleReminders?.available && state?.taskApps?.appleReminders?.connected));
  const offerTasks = Boolean(state?.isServerMode && !anyTaskApp);
  return `<p>${iconSvg('calendar', 15)}<span>${text}</span><button type="button" class="btn" id="first-source" data-action="${act}">${button}</button>${offerTasks ? ' <button type="button" class="btn" data-action="open-task-apps-settings">Connect Todoist</button>' : ''}</p>`;
}
