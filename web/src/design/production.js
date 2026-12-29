import { readerItem } from '../places/ask/screen.js';
import { renderDesignHeader } from './header.js';
import { renderFirstBriefBar, renderTopBarUpdateNotice } from '../frame/banners.js';
import { renderMobileNavigation, renderPanelRail, renderSidebar } from './frame.js';
import { renderRailPlayer, renderTopBarPlayer } from '../player/views.js';
import { countOf, renderMenu, renderTabs } from '../frame/menu.js';
import { writerPause } from '../shared/modelActivity.js';
import { intelligenceRow, labelsRow, sortingJobsOf, sortingRow, usagePauseDetail } from '../shared/sortingStatus.js';
import { renderHeaderPill } from './sortingViews.js';
import { pillNow } from '../frame/sortingWatch.js';
import { profileName, profileRecovery } from '../frame/profile.js';
import { escapeHtml } from '../shared/html.js';
import { shownTheme } from '../shared/themes.js';
import { justInCount } from '../places/mail/justIn.js';
import { trackingTodayCount } from '../places/mail/trackingRoute.js';
import { initialsOf } from '../shared/initials.js';

// Read, Listen & watch and Social are lists inside Feed, and Library (`saved`) wears the design too.
const places = { today: 'Brief', feed: 'Feed', reading: 'Feed', podcast: 'Feed', video: 'Feed', social: 'Feed', mail: 'Mail', event: 'Agenda', saved: 'Library' };

export const usesDesign = (state) => state.isServerMode && Object.hasOwn(places, state.section);

export function designSurface(state, content, className, mainLabel, attributes = '') {
  const theme = shownTheme(state);
  const palette = { black: ' dark', paper: ' mist', graphite: ' harbour' }[theme] || '';
  const tag = mainLabel ? 'main' : 'div';
  const label = mainLabel ? ` aria-label="${escapeHtml(mainLabel)}"` : '';
  return `<${tag} class="app route-design ${className}${palette}"${label}${attributes}>${content}</${tag}>`;
}

export const profileInitials = state => initialsOf(profileName(state));

const availableSections = state => state.places.map(place => place.sections[0]);

const clock = (at) => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const roleName = (role) => role?.label || role?.model || '';

/** Sources, words of C5, from the source checks the snapshot already gives. */
function sourcesRow(state) {
  const { server } = state;
  const recovery = profileRecovery(state);
  const checks = server.checks || [];
  const failed = checks.filter(check => check.state === 'failed');
  const checked = checks.filter(check => check.state === 'ok').length;
  const accountRecovery = recovery?.section === 'mail' ? recovery : null;
  const refresh = state.sectionRefresh?.mail;
  const sourcesState = failed.length || accountRecovery || refresh?.failed ? 'failed'
    : checks.some(check => check.state === 'checking') ? 'working'
    : checks.some(check => check.state === 'outdated') ? 'delayed'
    : checks.some(check => check.state === 'waiting') ? 'queued'
    : !checks.length ? 'off' : 'done';
  const detail = accountRecovery?.title
    || (failed.length ? `${failed.length} ${failed.length === 1 ? 'source' : 'sources'} could not be read. The others are up to date.`
      : refresh?.failed ? 'Mail refresh failed.'
      : sourcesState === 'working' ? `Checking · ${checked} of ${checks.length}`
      : sourcesState === 'queued' ? 'Waiting to check'
      : checks.length ? `${checked} of ${checks.length} checked` : 'No sources connected.');
  return {
    title: 'Sources', state: sourcesState,
    stateText: { failed: 'Stopped', working: 'Working', delayed: 'Delayed', queued: 'Waiting', off: 'Off', done: 'Done' }[sourcesState],
    detail,
    failures: failed.map(check => `${check.title || 'Source'}: ${check.problem ||
      (check.failureKind === 'auth' ? 'Sign-in required.' : 'Couldn’t refresh.')}`),
    ...(accountRecovery ? { action: 'Fix', target: accountRecovery.section }
      : failed.length ? { action: 'Show sources', target: 'feed' }
        : refresh?.failed ? { action: 'Retry', target: 'mail-refresh' } : {}),
  };
}

/** The Brief, words of C5. While the first Brief waits, from `brief.edition.firstRun`. */
export function briefActivityRow(state, now) {
  const { server } = state;
  const edition = server.brief?.edition;
  const firstRun = edition?.firstRun;
  const writer = roleName(server.ai?.roles?.writer);
  const notes = writer ? [`Writer: ${writer}`] : [];
  const row = (briefState, stateText, detail, extra = {}) => ({ title: 'Brief', state: briefState, stateText, detail, notes, ...extra });
  if (firstRun?.state === 'writing') return row('working', 'Working', 'Writing');
  if (firstRun) {
    notes.push('Writing starts when the newest items are sorted.');
    return row('queued', 'Waiting', 'Waiting for sorting');
  }
  const pause = writerPause(server.ai?.roles);
  const verification = {
    format: 'The writer returned an unreadable response.',
    sections: 'The response was missing the expected sections.',
    section: 'The response contained an invalid section.',
    source: 'The response cited a source outside the allowed set.',
    claim: 'A name, number or link could not be verified against the sources.',
  }[edition?.verification];
  const briefFailure = {
    verification: ['The latest edition failed verification.', verification].filter(Boolean).join(' '),
    allowance: 'No automatic requests were available for this edition.',
    paused: pause || 'The Brief writer was paused.',
    timeout: 'The Brief writer timed out.',
    writer: 'The Brief writer request failed.',
    changed: 'Some of its sources changed while it was being written.',
  }[edition?.failure];
  const slot = edition?.slot || edition?.attemptedAt;
  const next = (edition?.slots || []).find(at => at > now);
  const limited = (edition?.state === 'unavailable' && ['allowance', 'paused'].includes(edition.failure)) || edition?.state === 'paused';
  if (edition?.state === 'writing') return row('working', 'Working', 'Writing');
  if (edition?.state === 'off') return row('off', 'Off', 'Off · A written Brief needs a model for Intelligence.', { action: 'Choose a model', target: 'ai' });
  if (edition?.state === 'actionRequired') return row('failed', 'Stopped', edition.problem, { action: 'Try again', target: 'sort-retry' });
  if (limited) {
    if (edition.writingPaused?.usagePause) {
      const exhausted = Boolean(edition.writingPaused.usagePause.exhausted);
      return row('paused', 'Paused', usagePauseDetail(edition.writingPaused, now),
        exhausted ? { action: 'Open AI settings', target: 'ai.use' } : { action: 'Change the limit', target: 'ai.pause' });
    }
    const at = edition.resumesAt ?? server.ai?.roles?.writer?.resumesAt;
    if (edition.problem) return row('queued', 'Waiting', [edition.problem, Number.isFinite(at) ? `Brief writing continues at ${clock(at)}.` : ''].filter(Boolean).join(' '),
      { action: 'Try again', target: 'sort-retry' });
    return row('paused', 'Paused', `${Number.isFinite(at) ? `Next edition waits until ${clock(at)}` : 'Next edition waits'} · Today’s limit is used.`,
      { action: 'See usage', target: 'usage' });
  }
  if (edition?.state === 'toolPaused') return row('paused', 'Paused', pause || 'Brief writing is paused.', { action: 'Open Intelligence settings', target: 'ai' });
  if (edition?.state === 'deferred') {
    const when = Number.isFinite(next) ? `Next edition at ${clock(next)}.` : 'The next edition is tomorrow.';
    return row('queued', 'Waiting', [briefFailure, when].filter(Boolean).join(' '));
  }
  if (edition?.state === 'unavailable') {
    const what = Number.isFinite(slot) ? `The ${clock(slot)} edition was not written.` : 'The latest edition was not written.';
    return row('failed', 'Stopped', [what, briefFailure, edition.paragraphs?.length ? 'Your last Brief is still here.' : ''].filter(Boolean).join(' '),
      { action: 'Open Intelligence settings', target: 'ai' });
  }
  if (edition?.state === 'ready' || edition?.paragraphs?.length) {
    return row('done', 'Done', [Number.isFinite(edition.at) ? `Written ${clock(edition.at)}` : 'Written', Number.isFinite(next) ? `Next edition ${clock(next)}` : ''].filter(Boolean).join(' · '));
  }
  if (['waiting', 'recovered', 'empty'].includes(edition?.state)) return row('queued', 'Waiting', edition.state === 'empty' ? 'Waiting for sources with enough detail to write about.' : 'Waiting to write your Brief.');
  return row('off', 'Off', pause || 'Brief writing is paused.');
}

/**
 * The jobs of Activity: Sources, Feed sorting, Mail sorting, Intelligence, What items are about (when the server has
 * them) and Brief.
 * `finished`: when this page saw Feed or Mail sorting finish, `{ feed?: number, mail?: number }`.
 */
export function activityJobs(state, { now = Date.now(), finished = {} } = {}) {
  const { server } = state;
  const jobs = sortingJobsOf(server);
  const recovery = profileRecovery(state);
  const rankingRecovery = recovery?.section === 'ai' ? recovery : null;
  const feed = sortingRow(jobs.feed, 'feed', { now, finishedAt: finished.feed });
  // A model that needs the person, reported before the sorting job knew it.
  if (rankingRecovery && !jobs.feed) Object.assign(feed, { state: 'failed', stateText: 'Stopped', detail: rankingRecovery.title, failures: [rankingRecovery.detail], action: 'Fix', target: rankingRecovery.section });
  return [
    sourcesRow(state),
    feed,
    sortingRow(jobs.mail, 'mail', { now, finishedAt: finished.mail }),
    intelligenceRow(jobs.intelligence, { now, privateAccounts: jobs.mail?.privateAccounts || 0 }),
    labelsRow(jobs.labels, { now }),
    briefActivityRow(state, now),
  ].filter(Boolean);
}

export function renderRouteHeader(state) {
  if (!usesDesign(state)) return renderMenu(state);
  const initials = profileInitials(state);
  const mailCount = countOf({ id: 'mail' }, state);
  const mailNew = justInCount(state);
  const activityLabel = 'Activity';
  const pill = pillNow(state);
  const header = renderDesignHeader({
    pill: renderHeaderPill(pill),
    attention: pill?.tone === 'fail',
    activityLabel,
    activityOpen: false,
    activePlace: places[state.section],
    initials,
    mailCount,
    mailNew,
    available: availableSections(state).map(section => places[section]),
    panelOpen: Boolean(state.panel?.isOpen),
    panelDot: !state.panel?.isOpen && trackingTodayCount(state) > 0,
    // Compact audio player stays in the top bar whether the side panel is open or closed (no layout shift on tab switch).
    // Video keeps its own mini player; the sidebar layout hides this header and keeps its bar.
    play: state.navigationLayout === 'sidebar' ? '' : renderTopBarPlayer(state),
    updateNotice: state.navigationLayout === 'sidebar' ? '' : renderTopBarUpdateNotice(state),
  });
  // The Brief shows its own status/pause inline and budgets height without the first-Brief bar.
  const firstBriefBar = state.section === 'today' ? '' : renderFirstBriefBar(state);
  if (state.navigationLayout !== 'sidebar') return designSurface(state, header + firstBriefBar, 'route-design-header');
  const sidebar = renderSidebar({
    selected2: state.section === 'today',
    selected3: places[state.section] === 'Feed',
    selected4: state.section === 'mail',
    selected5: state.section === 'event',
    library: state.section === 'saved',
    available: availableSections(state),
    collapsed: state.sidebarCollapsed,
    activityLabel,
    detail: [mailCount, mailNew ? `${mailNew} new` : ''].filter(Boolean).join(' · '),
    initials,
    label: profileName(state),
    panelOpen: Boolean(state.panel?.isOpen),
  });
  return designSurface(state, sidebar + header,
    `route-design-header sn${state.sidebarCollapsed ? ' sc0' : ''}`);
}

export function renderRouteTabs(state) {
  if (!usesDesign(state)) return renderTabs(state);
  return designSurface(state, renderMobileNavigation({
    selected: state.section === 'today',
    selected2: state.section === 'feed',
    selected3: state.section === 'mail',
    selected4: state.section === 'event',
    library: state.section === 'saved',
    available: availableSections(state),
    panelOpen: state.panel.isOpen,
    mailNew: justInCount(state),
  }), 'route-design-tabs');
}

export function renderRouteRail(state) {
  return designSurface(state, renderRailPlayer(state) + renderPanelRail({
    production: true,
    context: Boolean(readerItem(state)),
    ask: Boolean(state.server.ask || state.ask?.context),
  }), 'route-design-rail');
}
