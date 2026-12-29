/** Mail and events in `counterphase serve`: rows, the reading view and the way to the accounts. */
import { iconSvg } from '../../shared/icons.js';
import { escapeHtml, isSafeExternalHref, renderParagraphs } from '../../shared/html.js';
import { creatorName } from '../../shared/showName.js';
import { initialsOf } from '../../shared/initials.js';

/** Rows show the name. The reading view also shows the address, which a name cannot hide. */
export function senderName(item) {
  if (item.kind !== 'mail') return creatorName(item) || item.author;
  const name = item.author.replace(/ <[^<>]*>$/, '');
  return /@privaterelay\.appleid\.com$/i.test(name) ? 'Hide My Email' : name;
}

export function rowInitials(state, item) {
  if (!state.isServerMode || item.kind !== 'mail') return item.avatarInitials;
  return initialsOf(senderName(item)) || '?';
}

/** `Today 10:00`, `Tomorrow` or `Wed 16 Dec 10:00`. Empty for anything that is not an event. */
export function eventTime(item, now = new Date()) {
  const { startsAt, endsAt, allDay } = item.extra || {};
  if (item.kind !== 'event' || !Number.isFinite(startsAt)) return '';
  const start = new Date(startsAt);
  if (startsAt <= now && endsAt > now) return allDay ? 'Today' : 'Now';
  const days = Math.round((new Date(start).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000);
  const day = { 0: 'Today', 1: 'Tomorrow' }[days] || start.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '');
  return allDay ? day : `${day} ${start.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
}

export function renderEvent(item) {
  const { when = '', place = '' } = item.extra || {};
  // The text starts with the time and place, for clients that only show text.
  const lines = [when, place].filter(Boolean).join('\n');
  const description = item.body.startsWith(lines) ? item.body.slice(lines.length).trim() : item.body;
  const link = isSafeExternalHref(item.sourceUrl) ? item.sourceUrl : null;
  return `
    <section class="detail-body">
      <dl class="event-facts">
        <dt>When</dt><dd>${escapeHtml(when)}</dd>
        ${place ? `<dt>Where</dt><dd>${escapeHtml(place)}</dd>` : ''}
      </dl>
      ${link ? `<a class="source-link-pill" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">${iconSvg('external', 13)}<span>Open link (${escapeHtml(new URL(link).host)})</span></a>` : ''}
      ${description ? `<div class="prose">${renderParagraphs(description)}</div>` : ''}
      <div class="demo-notice">Done, Later and Save stay in Counterphase and change nothing in your calendar.</div>
    </section>
  `;
}
