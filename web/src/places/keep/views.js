import { PHONE_APP_AVAILABLE } from '../../shared/release.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { countOf, KEPT, sizeOf, SPACE_NAMES, whenOf } from './words.js';

const WHO = { person: 'You', ask: 'You, through Ask', agent: 'An agent without a name', rule: 'A rule' };
const FIRST_CHANGES = 12;
const note = (text) => `<p class="setting-note">${escapeHtml(text)}</p>`;
const tile = (icon, tone) => `<span class="tile tone-${tone}">${iconSvg(icon, 15)}</span>`;
/** What the server has not said yet, or could not say. */
const waiting = ({ problem }) => (problem ? `<p class="setting-note is-problem" role="alert">${escapeHtml(problem)}</p><button type="button" class="btn" data-action="load-kept">Try again</button>` : note('Loading…'));

export const renderKept = ({ keep, settings = {} }) => `
  <ul class="kept-list">${KEPT.map(({ id, title, icon, tone, stays, then, setting }) => `
    <li data-key="kept-${id}" id="setting-data.kept-${id}" tabindex="-1" class="${settings.target === `data.kept-${id}` ? 'is-target' : ''}">${tile(icon, tone)}
      <div><b>${escapeHtml(title)}</b><span class="setting-note">${escapeHtml(then)}</span></div>
      ${setting ? `<button type="button" class="kept-time" data-action="open-setting" data-id="${setting}" aria-label="${escapeHtml(`${title}: ${stays(keep.limits)}. Change`)}">${escapeHtml(stays(keep.limits))}</button>` : `<span class="kept-time">${escapeHtml(stays(keep.limits))}</span>`}
    </li>`).join('')}</ul>`;

/** “Took out of Saved: 12 items”, or with the title when it was one. */
const subject = ({ title, count }) => (count > 1 ? countOf(count, 'item') : title || '');

function renderChange({ n, at, by, agent, label, title, count, because, undone, isBlocked, canForget }) {
  const what = subject({ title, count });
  const name = escapeHtml(`${label} ${what}`.trim());
  return `
    <li data-key="change-${n}" class="${undone ? 'is-undone' : ''}">
      <div><span>${escapeHtml(label)}</span> ${what ? `<b>${escapeHtml(what)}</b>` : ''}
        <em>${escapeHtml(agent || WHO[by] || 'Counterphase')} · ${escapeHtml(whenOf(at))}${because ? ` · ${escapeHtml(because)}` : ''}</em></div>
      <span class="choice-tools">${
        undone
          ? '<em>Undone</em>'
          : isBlocked
            ? '<em>Undo the later change first</em>'
            : `${canForget ? `<button type="button" class="btn is-quiet" data-action="forget-change" data-n="${n}" aria-label="Delete permanently: ${name}">Delete permanently</button>` : ''}
               <button type="button" class="btn" data-action="undo-change" data-n="${n}" aria-label="Undo: ${name}">Undo</button>`
      }</span>
    </li>`;
}

export function renderRecentChanges({ keep }) {
  const { changes, showsAllChanges } = keep;
  if (!changes) return waiting(keep);
  if (!changes.length) return note('No recent changes. Changes to items and settings appear here.');
  const shown = showsAllChanges ? changes : changes.slice(0, FIRST_CHANGES);
  return `<ol class="recent-list">${shown.map(renderChange).join('')}</ol>
    ${shown.length < changes.length ? `<button type="button" class="btn" data-action="show-all-changes">Show all ${changes.length}</button>` : ''}`;
}

/** Drawn, because the page allows no styles inside its HTML. */
const share = (bytes, most) => `<svg class="space-bar" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true"><rect class="is-rest" width="100" height="6" /><rect width="${Math.max(1, Math.round((bytes / most) * 100))}" height="6" /></svg>`;

/** Under the transcripts and their size: the shows whose new episodes are transcribed without being asked. */
function renderAutoShows(auto) {
  if (!auto?.shows.length) return '';
  return `<span class="setting-note">New episodes of these shows are transcribed.${auto.note ? ` ${escapeHtml(auto.note)}` : ''}</span>
    <ul class="choice-list">${auto.shows.map(({ id, title }) => `<li data-key="auto-${escapeHtml(id)}"><span>${escapeHtml(title)}</span>
      <button type="button" class="btn" data-action="pod-auto-off" data-feed="${escapeHtml(id)}" aria-label="Stop transcribing new episodes of ${escapeHtml(title)}">Remove</button></li>`).join('')}</ul>`;
}

export function renderSpace({ keep, server }) {
  const { space } = keep;
  if (!space) return waiting(keep);
  const most = Math.max(1, ...space.kinds.map(({ bytes }) => bytes));
  const total = [...space.kinds, ...space.caches].reduce((sum, { bytes }) => sum + bytes, 0);
  const kinds = space.kinds.filter(({ id, bytes }) => SPACE_NAMES[id] && bytes);
  const saved = space.kinds.find(({ id }) => id === 'saved');
  const readingCaches = space.caches.filter(({ id }) => id === 'reading.articles' || id === 'reading.pictures');
  const readingCacheBytes = readingCaches.reduce((sum, { bytes }) => sum + bytes, 0);
  return `
    <p class="space-total"><b>${sizeOf(total)}</b> on this computer</p>
    <ul class="space-list">${kinds.map(({ id, bytes, count }) => `
      <li data-key="space-${id}"><span>${SPACE_NAMES[id]}${count ? `<em>${count}</em>` : ''}</span>${share(bytes, most)}<span class="space-size">${sizeOf(bytes)}</span></li>`).join('')}</ul>
    ${space.caches.length ? `
      <h3>Can be made again</h3>
      <ul class="choice-list">${space.caches.map(({ id, name, note: about, bytes }) => `
        <li data-key="cache-${escapeHtml(id)}"><div class="space-cache"><b>${escapeHtml(name)}</b>${about ? `<span class="setting-note">${escapeHtml(about)}</span>` : ''}${id === 'sources.transcripts' ? renderAutoShows(server?.speech?.auto) : ''}</div>
          <span class="choice-tools"><span class="space-size">${sizeOf(bytes)}</span><button type="button" class="btn" data-action="clear-cache" data-id="${escapeHtml(id)}" ${bytes > 2 ? '' : 'disabled'} aria-label="Clear ${escapeHtml(name)}">Clear</button></span></li>`).join('')}</ul>
      ${readingCaches.length ? `<div class="choice-tools"><button type="button" class="btn" data-action="clear-reading-caches" ${readingCacheBytes > 2 ? '' : 'disabled'}>Clear caches</button></div>` : ''}` : ''}
    <h3>Cannot be made again</h3>
    <ul class="choice-list"><li><div class="space-cache"><b>Everything in Saved</b><span class="setting-note">${saved?.count ? `${countOf(saved.count, 'item')}. You can undo it for 30 days.` : 'Nothing is in Saved.'}</span></div>
      <span class="choice-tools"><button type="button" class="btn" data-action="clear-saved" ${saved?.count ? '' : 'disabled'}>Clear Saved</button></span></li></ul>`;
}

const KINDS = {
  daily: () => 'Daily backup',
  restore: () => 'Before you went back to another backup',
  update: ({ version }) => `Before the update to ${version}`,
};

export function renderBackups({ keep }) {
  const { backups } = keep;
  if (!backups) return waiting(keep);
  const { problem, lowDisk, backups: list } = backups;
  const warning = problem
    ? `${problem.isFull ? 'The last backup did not fit on this disk. Free some space; Counterphase tries again every hour.' : 'The last backup could not be made. Counterphase tries again every hour.'} Your earlier backups are still here.`
    : lowDisk
      ? 'Backups are paused because disk space is low. Free some space on this computer; Counterphase tries again every hour. Your earlier backups are still here.'
      : '';
  return `
    ${warning ? `<p class="setting-note is-problem" role="alert">${warning}</p>` : ''}
    ${list.length ? `<ul class="choice-list">${list.map((backup) => `
      <li data-key="backup-${escapeHtml(backup.id)}"><div class="space-cache"><b>${escapeHtml(whenOf(backup.at))}</b><span class="setting-note">${escapeHtml(KINDS[backup.kind](backup))}</span></div>
        <span class="choice-tools"><span class="space-size">${sizeOf(backup.bytes)}</span><button type="button" class="btn" data-action="look-at-backup" data-id="${escapeHtml(backup.id)}" aria-label="Look inside the backup of ${escapeHtml(whenOf(backup.at))}">Look inside</button></span></li>`).join('')}</ul>` : note('None yet. The first one is made within an hour.')}`;
}

const titles = ({ count, titles: some }, one, many) => `${countOf(count, one, many)}: ${some.map((title) => `“${title}”`).join(', ')}${count > some.length ? ` and ${count - some.length} more` : ''}`;

/** What a restore does, in the dialog. @param {any} look   The answer of the server */
export function renderLook({ backup, holds, goes, staysDeleted }) {
  const inside = [[holds.saved, 'saved item'], [holds.notes, 'note'], [holds.highlights, 'highlight'], [holds.rules, 'rule'], [holds.reminders, 'reminder'], [holds.work, 'task or project', 'tasks and projects'], [holds.messages, 'agent message'], [holds.sources, 'source'], [holds.opened, 'opened item']].filter(([count]) => count).map(([count, one, many]) => countOf(Number(count), String(one), many && String(many)));
  const leaves = [
    goes.notes.count && titles(goes.notes, 'newer note'), goes.saved.count && titles(goes.saved, 'newer saved item'), goes.highlights?.count && titles(goes.highlights, 'newer highlight'), goes.rules.count && titles(goes.rules, 'newer rule'), goes.reminders.count && titles(goes.reminders, 'newer reminder'), goes.work?.count && titles(goes.work, 'newer task or project', 'newer tasks and projects'), goes.messages?.count && titles(goes.messages, 'newer agent message'), goes.sources.count && titles(goes.sources, 'newer source'),
  ].filter(Boolean);
  const older = [goes.changedNotes.count && titles(goes.changedNotes, 'note'), goes.changedHighlights?.count && titles(goes.changedHighlights, 'note on a highlight')].filter(Boolean);
  const list = (lines) => `<ul class="look-list">${lines.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>`;
  const out = [staysDeleted.notes && countOf(staysDeleted.notes, 'note'), staysDeleted.highlights && countOf(staysDeleted.highlights, 'highlight'), staysDeleted.rules && countOf(staysDeleted.rules, 'rule'), staysDeleted.reminders && countOf(staysDeleted.reminders, 'reminder'), staysDeleted.work && countOf(staysDeleted.work, 'task or project', 'tasks and projects'), staysDeleted.messages && countOf(staysDeleted.messages, 'agent message'), staysDeleted.sources && countOf(staysDeleted.sources, 'source')].filter(Boolean);
  return `
    <p class="ai-dim">${escapeHtml(whenOf(backup.at))} · ${escapeHtml(KINDS[backup.kind](backup))}</p>
    <section><h3>Inside</h3><p>${inside.length ? escapeHtml(inside.join(', ')) : 'Nothing that you made.'}</p></section>
    ${leaves.length ? `<section><h3>Not in it, so these go</h3>${list(leaves)}</section>` : ''}
    ${older.length ? `<section><h3>Goes back to the older text</h3>${list(older)}</section>` : ''}
    <section><h3>Stays as it is now</h3>${list([
      ...(out.length ? [`What you deleted since: ${out.join(' and ')}`] : []),
      'Everything that you made private', `Your accounts, your calendars, your AI${PHONE_APP_AVAILABLE ? ', your iPhone' : ''} and your agents`,
    ])}</section>
    <p class="ai-dim">Counterphase first makes a backup of what you have now, so you can come back.</p>`;
}
