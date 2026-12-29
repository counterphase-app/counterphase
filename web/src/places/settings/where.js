/** Where data goes from here, for “Where your data goes”. Only what is in use, so the list is as long as it is true. */
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { isLabOn } from '../../shared/labs.js';
import { choicesOf } from '../brief/settings.js';

const named = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);
const AI_READS = 'Models can use public content, your rules and topics, and content from accounts you share. Counterphase includes notes when you ask about them and keeps private items out of model requests. Journal sharing has its own setting.';

/** @returns {{ id: string, icon: string, tone: string, title: string, text: string }[]} */
export function goesTo(state) {
  const { server, chosen } = state;
  const sources = chosen?.sources || {};
  const ais = server.ai?.usage?.ais || [];
  const away = ais.filter(({ kind }) => kind !== 'local');
  const accounts = (server.mail?.list || []).map(({ label }) => label);
  const asksCaptions = isLabOn(state, 'youtubeCaptions');
  return [
    ...(away.length ? [{ id: 'ai', icon: 'brief', tone: 'voice', title: named(away.map(({ label }) => label)), text: AI_READS }] : []),
    ...(ais.length > away.length ? [{ id: 'local', icon: 'brief', tone: 'voice', title: named(ais.filter(({ kind }) => kind === 'local').map(({ label }) => label)), text: 'Runs on this computer or at a private-network address you chose.' }] : []),
    ...(server.ai ? [{ id: 'agent', icon: 'link', tone: 'voice', title: 'Agents that you connect to Counterphase', text: 'When you ask, Counterphase can share items and notes with your connected agent. Your agent may have its own access to items you mark as private here.' }] : []),
    ...(sources.mail ? [{ id: 'mail', icon: 'mail', tone: 'mail', title: accounts.length ? `Your mail provider (${named(accounts)})` : 'Your mail provider', text: 'What you archive, move, delete or mark as read, and what you search for there.' }] : []),
    ...(sources.mail ? [{ id: 'senders', icon: 'eye', tone: 'mail', title: 'Senders of mail', text: 'Nothing, unless you load the pictures in a mail. Then they can see that it was opened, and the internet address of your server.' }] : []),
    ...(sources.calendar ? [{ id: 'calendar', icon: 'calendar', tone: 'today', title: 'Your calendar provider', text: 'The events that you add, change or delete here.' }] : []),
    ...(sources.feeds || sources.social ? [{ id: 'sites', icon: 'reading', tone: 'world', title: 'The sites and people you follow', text: 'Your server asks them for new items, articles and pictures. They see its internet address, as every website does.' }] : []),
    ...(sources.youtube || asksCaptions ? [{ id: 'youtube', icon: 'video', tone: 'world', title: 'YouTube', text: `Your server asks for new videos. A video plays in YouTube’s own player, so YouTube sees your browser when you play one.${asksCaptions ? ' When you ask for a video’s transcript, your server asks YouTube for its captions.' : ''}` }] : []),
    ...(sources.podcasts ? [{ id: 'podcasts', icon: 'podcast', tone: 'world', title: 'The makers of your podcasts', text: 'The sound comes straight from them, so they see your browser when you play an episode.' }] : []),
    ...(server.x?.enabled ? [{ id: 'x', icon: 'social', tone: 'world', title: 'xAI (Grok)', text: 'The people and topics that you follow on X, twice a day, with your own key.' }] : []),
    ...(server.x?.enabled && server.x.exactPosts ? [{ id: 'x-posts', icon: 'social', tone: 'world', title: 'X', text: 'The link of each post it shows you, for the exact words. X sees the internet address of your server, not your account.' }] : []),
    ...(server.x?.ownView ? [{ id: 'x-view', icon: 'social', tone: 'world', title: 'X’s own view', text: 'Each post from X that you open loads X’s own page, so X sees your browser and which post it is.' }] : []),
    ...(state.taskApps?.todoist?.connected ? [{ id: 'todoist', icon: 'check', tone: 'today', title: 'Todoist', text: 'Your tasks due soon, completions and tasks you add. Uses your own token on api.todoist.com.' }] : []),
    ...(choicesOf(state)?.place ? [{ id: 'weather', icon: 'cloud', tone: 'saved', title: 'Open-Meteo', text: 'Where your place is, to about 10 kilometres, for the weather.' }] : []),
    ...(server.phone && server.phone.state !== 'off' ? [{ id: 'phone', icon: 'phone', tone: 'saved', title: 'Your iPhone', text: 'Your items, sealed and straight from this computer.' }] : []),
  ];
}

export const renderWhere = (state) => `
  <ul class="kept-list is-plain">${goesTo(state).map(({ id, icon, tone, title, text }) => `
    <li data-key="where-${id}"><span class="tile tone-${tone}">${iconSvg(icon, 15)}</span>
      <div><b>${escapeHtml(title)}</b><span class="setting-note">${escapeHtml(text)}</span></div></li>`).join('')}</ul>
  <p class="setting-note">Counterphase has no service of its own in between. Its makers get nothing from you: no account, no statistics.</p>`;
