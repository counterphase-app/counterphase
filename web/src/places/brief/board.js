/**
 * The Brief as one screen (design decisions of 21 December 2026, Test 8, decisions 1 to 5): a header band with the date,
 * the time and the weather; under it three columns at a content width of 1240 or more (Today · the lead, Waiting for
 * you and Worth opening · Listen & watch and Tracking) and two below (the centre · Today, Listen & watch, Tracking).
 *
 * Speed: nothing here measures the page. Rows and headings have fixed heights; the rows' box takes the height the lead
 * leaves in the window, and container queries on that box decide how many rows fit. Every row that could be shown (at most nine) is drawn once with the
 * smallest budget at which it shows, and a small style sheet of height queries hides the rest. Resizing the window
 * runs no script. Columns follow a container query on the page. Hover and focus trays are CSS. The only timer is the
 * clock in the header, which changes its own text once a minute (see clock.js).
 */
import { isDueNow } from '../reminders/record.js';
import { canAskAbout, canLonger, isLongerOpen, lengthLabel, renderLonger, renderLongerBlock } from './longer.js';
import { renderSmartActions, renderTranslated } from '../mail/smartActions.js';
import { withoutSignature } from '../mail/signature.js';
import { aiMark } from '../../shared/aiMark.js';
import { deadlineWords } from '../../shared/deadlineWords.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { renderAccountMark } from '../../shared/identity.js';
import { accountColour, identityOf } from '../../shared/identity.js';
import { mailRequestDeadline, sourceQuestion, titleWithoutAddress } from '../../shared/importance.js';
import { renderAvatar } from '../../shared/parts.js';
import { clock } from '../../shared/text.js';
import { weatherBand } from '../../panel/dayWidgets.js';
import { seasonLine } from '../../shared/season.js';
import { temperatureStyle, weatherIcon } from '../../panel/weatherColour.js';
import { playableOf } from '../../player/playable.js';
import { renderThumb, hasPicture } from '../../reader/pictures.js';
import { hasPlayable, itemType } from '../../shared/itemType.js';
import { continueItem, inProgressItems, progressLabel } from '../saved/inProgress.js';
import { isFeedItem } from '../feed/edition.js';
import { feedRowContent } from '../feed/design-row.js';
import { socialNetworkLabel, socialNetworkOf } from '../feed/socialNetworks.js';
import { isFavouriteItem } from '../feed/tiers.js';
import { endOfLine, renderAge, renderNewer } from '../../shared/series.js';
import { byBriefRank } from './picks.js';
import { senderName } from '../mail/views.js';
import { renderSenderMark } from '../mail/rows.js';
import { renderCompactTaskRow, todayAndOverdueTasks } from '../taskApps/views.js';
import { replySubject } from '../mail/kinds.js';
import { quickReplies } from '../mail/replyBar.js';
import { renderReplyBox } from '../mail/replyBox.js';
import { isForAgent } from '../mail/voice.js';
import { buildTrackingModel } from '../mail/trackingRoute.js';
import { renderSideParts } from './sideParts.js';
import { renderBriefJournal } from '../journal/views.js';
import { choicesOf } from './parts.js';
import { renderThumbs } from './feedback.js';
import { renderTrendingPart } from './trendingPart.js';
import { addDays, civil, named } from '../calendar/days.js';
import { calendarCoversDay, describeNow, entriesOf, knowsFree, onDay } from '../calendar/entries.js';

// ---- The row budget (decision 1) -----------------------------------------------------------------------------------

/** Fixed heights, in pixels, that the style sheet (brief.css, "Brief board") keeps. */
export const BOARD = Object.freeze({
  /** Above the centre column's first line: the top bar, the header band and its hairline, and the gap under it. */
  top: 174,
  /** Under the centre column: the page's own padding. */
  bottom: 28,
  /** The lead on the violet wash, three lines at rest, with the gap under it. */
  lead: 148,
  /** The line that says an edition could not be written, when there is one. */
  status: 42,
  /** What a row opened in place adds to its 80 (mail with its reply, feed with its buttons), as in the mock-up. */
  openMail: 270,
  openFeed: 150,
  /** Getting started (and a suggestion) under the columns, for the first days: one strip with its gap. */
  setup: 60,
  /** A notice above the columns (no AI chosen, Mail to sign in again): one line in its box, with its gap. */
  notice: 52,
  /** A section heading (15/600, 34 high) with the gap above the second one. */
  heading: 34,
  /** One Brief row. */
  row: 80,
  /** A card the Brief raised itself under Waiting for you (a clash, a security notice): one line each, with its button. */
  other: 96,
  /** Below this the page scrolls rather than hiding the last rows (a 13-inch laptop with the Dock shown is about 700). */
  minHeight: 680,
  /** The most rows ever shown: four waiting, five worth opening. */
  maxRows: 9,
  maxWaiting: 4,
  maxWorth: 5,
});

/**
 * The Brief on Minimal (brief.density `calm`): fewer rows in each part, each part still with its link to all of it.
 * Balanced and Show more are the limits above: the window's height has the last word, so Show more adds no row.
 */
export const MINIMAL = Object.freeze({ waiting: 2, worth: 2, fromMail: 1, trending: 1, media: 2, social: 2, reminders: 3 });
export const isMinimal = (state) => state.view?.density?.brief === 'calm';

/** Of the lists of rows, what Minimal keeps. Never cut: a pin, mail that is due today or overdue, and the row that is open. */
export function minimalRows(state, { waiting = [], worth = [], fromMail = [] }, now = Date.now()) {
  const today = civil(now).day;
  const due = (item) => { const at = item.kind === 'mail' ? mailRequestDeadline(item)?.at : undefined; return Number.isFinite(at) && civil(at).day <= today; };
  const stays = (item) => item.pinned || item.id === state.briefOpenId || due(item);
  // Their order does not change: the others fill only what is left of the part's few rows.
  const keep = (items, most) => { let room = most - items.filter(stays).length; return items.filter((item) => stays(item) || room-- > 0); };
  return { waiting: keep(waiting, MINIMAL.waiting), worth: keep(worth, MINIMAL.worth), fromMail: keep(fromMail, MINIMAL.fromMail) };
}

/** What the centre column holds besides rows, in pixels: the lead, the status line and the strip under it, each when shown. */
export const chromeOf = ({ lead = true, status = false, headings = 0, setup = false, open = '', others = 0, notices = 0 } = {}) =>
  (lead ? BOARD.lead : 0) + (status ? BOARD.status : 0) + headings * BOARD.heading + (setup ? BOARD.setup : 0) + others * BOARD.other
  + notices * BOARD.notice + openExtra(open);

/** What an open row adds: as measured once drawn (a number), or the mock-up's estimate for its kind until then. */
const openExtra = (open) => (typeof open === 'number' ? Math.max(0, open) : open === 'mail' ? BOARD.openMail : open === 'feed' ? BOARD.openFeed : 0);

/** How many rows the centre column holds in a window this tall: one subtraction and one division. */
export function rowBudget(height, above = {}) {
  const tall = Math.max(BOARD.minHeight, Number(height) || BOARD.minHeight);
  const room = tall - BOARD.top - BOARD.bottom - chromeOf(above) - 2 * BOARD.heading;
  return Math.max(0, Math.min(BOARD.maxRows, Math.floor(room / BOARD.row)));
}

/** The height the rows' box needs for `rows` rows: the two headings, what stands between the rows, and the rows. */
export const rowsHeight = (rows, { headings = 0, open = '', others = 0 } = {}) =>
  (2 + headings) * BOARD.heading + others * BOARD.other + openExtra(open) + rows * BOARD.row;

/** The lowest window height at which the centre column holds `rows` rows. */
export function heightFor(rows, above = {}) {
  return BOARD.top + BOARD.bottom + chromeOf(above) + 2 * BOARD.heading + rows * BOARD.row;
}

/**
 * Of `rows`, how many go to Waiting for you and how many to Worth opening. Waiting takes up to four and about half,
 * Worth opening the rest, up to five; each keeps at least two when it has them.
 */
export function splitBudget(rows, waiting, worth, named = 0) {
  // Two each when there is room for four; in a short window the rows are shared, never more than the budget. The mails
  // the lead names stand first in Waiting for you, and it has rows for them; whenever the Feed's top has items and
  // there is room for two rows, Worth opening keeps one, and two from five rows up (Test 8.1: a full Waiting for you
  // left the Feed one row at 1440x900).
  const forWorth = rows >= 5 ? Math.min(worth, 2) : rows >= 2 && worth ? 1 : 0;
  const leastWaiting = Math.min(waiting, rows - forWorth, Math.max(Math.min(2, Math.ceil(rows / 2)), named));
  // Spare whole rows go first to Worth opening until it has three, then to Waiting for you (up to four), then to Worth
  // opening again (up to five).
  const first = Math.min(worth, 3, rows - leastWaiting);
  const w = Math.min(waiting, Math.max(BOARD.maxWaiting, leastWaiting), rows - first);
  const o = Math.min(worth, BOARD.maxWorth, rows - w);
  return { waiting: w, worth: o };
}

/** The budgets a window can have, smallest first: from the shortest window (BOARD.minHeight) up to nine rows. */
export const budgetRange = (above = {}) => {
  const first = rowBudget(BOARD.minHeight, above);
  return Array.from({ length: BOARD.maxRows - first + 1 }, (_, index) => first + index);
};

/**
 * For each row of a section, the smallest budget at which it shows; a row that never shows is left out. The split
 * only grows with the budget, so a row once shown stays shown in a taller window.
 */
export function rowSteps({ lead, status, headings, setup, open, others = 0, waiting, worth, named = 0 }) {
  const range = budgetRange({ lead, status, headings, setup, open, others });
  const first = (count, part) => Array.from({ length: count }, (_, index) => range.find((n) => splitBudget(n, waiting, worth, named)[part] > index))
    .filter((n) => n !== undefined);
  return { range, waiting: first(waiting, 'waiting'), worth: first(worth, 'worth') };
}

/** The height queries that show rows and counts for the window's budget. Drawn once with the page; nothing runs on resize. */
export function budgetStyle(above) {
  const range = budgetRange(above);
  const scope = `.bd[data-above="${chromeOf(above)}"]`;
  // The rows' box takes the height the lead (as drawn: one, two or three lines, or more with Longer) leaves in the
  // window, and these queries ask that box, so the budget is the height really there. Nothing runs on resize. One pixel
  // of give, so a box a fraction of a pixel short of a row's height still shows it.
  return `${scope} .bd-c[data-at="${range[0]}"]{display:inline}${range.slice(1).map((n) => `@container rows (min-height: ${rowsHeight(n, above) - 1}px){${scope} .br[data-n="${n}"]{display:grid}${scope} .bd-sec[data-n="${n}"]{display:block}${scope} .bd-c[data-at]{display:none}${scope} .bd-c[data-at="${n}"]{display:inline}}`).join('')}`;
}

// ---- Small parts ---------------------------------------------------------------------------------------------------

const dateWords = (at) => new Date(at).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });

const DROP = '<svg viewBox="0 0 6 8"><path d="M3 0C4.2 1.9 6 3.5 6 5.1A3 2.9 0 0 1 0 5.1C0 3.5 1.8 1.9 3 0z"/></svg>';

/** “…” of the whole Brief, now with how much it shows. */
export const briefMenuButton = (cls = 'icon-btn') => `<button type="button" class="${cls}" data-action="open-menu" data-menu="briefOptions" aria-haspopup="menu" aria-label="Brief options" title="Brief options">${iconSvg('dots', 17)}</button>`;

/** Decision 5: date and time left; weather now, the next hours and tomorrow right. No place: date and time only. */
export function renderBoardHeader(state, now = Date.now()) {
  const weather = weatherBand(state);
  const widgetOn = Boolean(state.panel?.order?.includes?.('weather'));
  const band = weather ? `<button type="button" class="bw" data-action="brief-weather"${widgetOn ? '' : ' data-off'} title="${escapeHtml(weather.place)}" aria-label="Weather in ${escapeHtml(weather.place)}: ${weather.now.degrees}, ${escapeHtml(weather.now.name)}">
<span class="bw-now">${weatherIcon(weather.now, 30)}<b class="bw-deg"${temperatureStyle(weather.now.celsius)}>${weather.now.degrees}</b><span class="bw-sky"><b>${escapeHtml(weather.now.name)}</b><small>${escapeHtml(weather.place)}</small></span></span>
${weather.hours.length ? `<span class="bw-hours" aria-hidden="true">${weather.hours.map((hour) => `<span class="bw-h"><small>${hour.hour}</small>${weatherIcon(hour, 18)}<b>${hour.degrees}</b><span class="bw-bar"${temperatureStyle(hour.celsius)}></span>${hour.rainChance ? `<span class="bw-rain">${DROP}${hour.rainChance}%</span>` : ''}</span>`).join('')}</span>` : ''}
${weather.tomorrow ? `<span class="bw-tom" aria-hidden="true"><small>Tomorrow</small>${weatherIcon({ sky: weather.tomorrow.sky }, 18)}<span><b>${weather.tomorrow.high}</b> <i>${weather.tomorrow.low}</i></span></span>` : ''}</button>` : '';
  return `<header class="bh"><div class="bh-day"><h1 class="bh-date" tabindex="-1">${escapeHtml(dateWords(now))}</h1><span class="bh-time" data-brief-clock>${escapeHtml(clock(now))}</span>${seasonLine(state, now)}</div>${band}${state.isReadOnly ? '' : briefMenuButton('icon-btn bh-more')}</header>`;
}

/** Newer picks wait for a click, so that nothing the person looks at moves (the Feed's "N new · Show"). */
const showNew = (count, part, title) => `<button type="button" class="nw-newer bd-new" data-action="brief-show-new" data-show="${part}" aria-label="${escapeHtml(`${count} new in ${title}. Show`)}" title="Show">${count} new</button>`;

/** A section heading: the name, "3 of 4" for the window's budget, and a link at the right. */
function heading({ id, title, counts, total, link, linkAction, linkData = '', extraLink = '', note = '', fresh = 0, part = '' }) {
  const count = total === 0 ? '' : counts
    ? counts.map(({ n, shown }) => `<span class="bd-c" data-at="${n}">${shown < total ? `${shown} of ${total}` : total}</span>`).join('')
    : `<span>${escapeHtml(String(total))}</span>`;
  return `<div class="bd-h"><h2 id="${id}">${escapeHtml(title)}</h2><span class="bd-count">${count}</span>${fresh ? showNew(fresh, part, title) : ''}${note ? `<span class="bd-note">${escapeHtml(note)}</span>` : ''}${extraLink}${link ? `<button type="button" class="bd-all" data-action="${linkAction}"${linkData}>${typeof link === 'function' && counts ? counts.map(({ n, shown }) => `<span class="bd-c" data-at="${n}">${escapeHtml(link(total - shown))}</span>`).join('') : escapeHtml(typeof link === 'function' ? link(0) : link)}${iconSvg('forward', 13)}</button>` : ''}</div>`;
}

const KIND = { article: ['reading', 'Article', 'article'], newsletter: ['newsletter', 'Newsletter', 'newsletter'], podcast: ['podcast', 'Podcast', 'podcast'], video: ['video', 'Video', 'video'], post: ['social', 'Post', 'post'] };
const LOGO = '<i class="bk-logo" aria-hidden="true"></i>';
/** The kind in words, with its sign: a post says which network it is from. */
const kindMark = (type, network = null) => {
  const [icon, label, tone] = KIND[type] || KIND.article;
  return `<span class="bk c-${tone}${network ? ` n-${network}` : ''}">${network ? LOGO : iconSvg(icon, 14)}${network ? socialNetworkLabel(network) : label}</span>`;
};
/** The same sign as a small disc on the corner of the avatar. The word beside the name says it too, so it is not read out. */
function kindBadge(state, item, type, network = null) {
  const [icon, , tone] = type === 'mail' ? ['mail', '', `mail ${accountColour(state, item)}`] : KIND[type] || KIND.article;
  return `<span class="bkb c-${tone.trim()}${network ? ` n-${network}` : ''}" aria-hidden="true">${network ? LOGO : iconSvg(icon, 11)}</span>`;
}
const star = (item) => (isFavouriteItem(item) ? `<span class="bstar" role="img" aria-label="Favourite">${iconSvg('starFill', 12)}</span>` : '');

/** What a row says about an item, the same for mail and feed (decision 2). */
export function rowFacts(state, item, { waiting = false } = {}) {
  if (item.kind === 'mail') {
    const deadline = mailRequestDeadline(item);
    const ask = item.mail?.sourceQuestion?.trim();
    const summary = isForAgent(state, item) ? (item.overview || item.mail?.summary?.text || '') : '';
    const asked = waiting ? (ask || sourceQuestion(item.body) || '') : '';
    const line = asked || summary;
    const first = String(item.mail?.preview || item.excerpt || item.body || '').split('\n').map((one) => one.trim()).find(Boolean) || '';
    const isNewsletter = itemType(item) === 'newsletter';
    return {
      kind: 'mail',
      face: renderSenderMark(item, true) + kindBadge(state, item, isNewsletter ? 'newsletter' : 'mail'),
      name: senderName(item),
      mark: `${isNewsletter ? kindMark('newsletter') : '<span class="bk-mail">Mail</span>'}${renderAccountMark(state, item)}`,
      deadline: Number.isFinite(deadline?.at) && deadline.at > Date.now() ? deadlineWords(deadline.at) : '',
      time: renderAge(item),
      title: replySubject(item) || item.title || '',
      repeats: item.mail?.repeatCount > 1 ? item.mail.repeatCount : 0,
      line,
      /** The question is the mail's own words. Only a summary was written by the AI. */
      isAi: Boolean(line) && !asked,
      /** Where the line is the sender's question, the summary stands under it, not in its place. */
      isAsked: Boolean(asked),
      under: asked ? summary : '',
      quote: line ? '' : first,
      picture: '',
    };
  }
  const content = feedRowContent(item);
  const network = content.type === 'post' ? socialNetworkOf(item) : null;
  return {
    kind: 'feed',
    type: content.type,
    face: renderAvatar(state, item, 'bt') + kindBadge(state, item, content.type, network),
    name: content.source || item.sourceLabel || '',
    mark: kindMark(content.type, network),
    deadline: '',
    time: renderAge(item),
    newer: renderNewer(state, item),
    title: content.title || titleWithoutAddress(item),
    line: content.summary || '',
    isAi: Boolean(content.summary),
    quote: content.summary ? '' : String(item.excerpt || '').slice(0, 160),
    picture: hasPicture(item) ? renderThumb(item, item.kind === 'video' ? ' bp is-video' : ' bp') : '',
  };
}

const button = (action, id, icon, label, name, more = '') => `<button type="button" class="bb" data-action="${action}" data-id="${id}" aria-label="${escapeHtml(label)}: ${escapeHtml(name)}" data-tip="${escapeHtml(label)}"${more}>${iconSvg(icon, 17)}</button>`;

/** Summarise, Longer or Shorter, and Ask, in the tray of a row. */
function cardActions(state, item, id, name) {
  const longer = !canLonger(state, item) ? ''
    : isLongerOpen(state, item.id) ? button('brief-item-shorter', id, 'up', 'Shorter', name, ' data-card aria-expanded="true"')
      : button('brief-item-longer', id, 'summary', lengthLabel(state, item), name, ' data-card aria-expanded="false"');
  return longer + (canAskAbout(state, item) ? button('summary-ask', id, 'ask', 'Ask', name, ' data-card') : '');
}

/** The tray that takes the time's place in line 1 on hover or focus (decision 3). Never laid over the text. */
function tray(state, item, facts, missedId = '') {
  if (state.isReadOnly) return '';
  const id = escapeHtml(item.id);
  const name = facts.title || facts.name;
  if (facts.kind === 'mail') {
    if (item.mail?.box && item.mail.box !== 'inbox') return '';
    const more = missedId ? button('brief-row-more', id, 'dots', 'More', name, ` data-missed-id="${escapeHtml(missedId)}" aria-haspopup="menu"`) : button('open-menu', id, 'dots', 'More', name, ' data-menu="item" aria-haspopup="menu"');
    return `<span class="btr" role="group" aria-label="Actions">${button('brief-row-reply', id, 'reply', 'Reply', name)}${button('open-menu', id, 'later', 'Later', name, ' data-menu="mailLater" aria-haspopup="menu"')}${button('brief-row-done', id, 'archive', 'Archive', name)}${cardActions(state, item, id, name)}${more}</span>`;
  }
  return `<span class="btr" role="group" aria-label="Actions">${button('brief-row-save', id, 'saved', item.status === 'saved' || item.saved ? 'Saved' : 'Save', name)}${button('brief-row-done', id, 'check', 'Done', name)}${cardActions(state, item, id, name)}${button('open-menu', id, 'dots', 'More', name, ' data-menu="item" aria-haspopup="menu"')}</span>`;
}

/**
 * A reply to this mail that was not sent (refused) or perhaps not (unsure), with the reason in plain words. The draft is kept,
 * so the row says so and offers Send again, instead of quietly standing in "Waiting for you" again (tester run 7).
 */
export function unsentReply(state, item) {
  if (item?.kind !== 'mail') return null;
  const drafts = state.mail?.drafts || {};
  const answer = state.mail?.details?.[item.id]?.answer;
  const id = [answer, ...Object.keys(drafts)].find((key) => key && drafts[key]?.draft?.reply?.id === item.id && ['refused', 'unsure'].includes(drafts[key].draft.state));
  if (!id) return null;
  const { draft } = drafts[id];
  const reason = String(draft.problem?.text || '').trim() || (draft.state === 'unsure' ? 'the connection dropped while sending, so it may not have arrived.' : 'your mail server did not accept it.');
  return { id, state: draft.state, words: `Not sent: ${reason}` };
}

const sendAgain = (item, unsent) => `<button type="button" class="b bun-again" data-action="brief-row-again" data-id="${escapeHtml(item.id)}" data-draft="${escapeHtml(unsent.id)}">${iconSvg('reply', 14)} Send again</button>`;

/** One 80-high row: tile, three lines, an item's own small picture for feed. `n` is the smallest budget that shows it. */
export function renderBriefRow(state, item, { n = 0, waiting = false, missedId = '', isNew = false } = {}) {
  const facts = rowFacts(state, item, { waiting });
  const id = escapeHtml(item.id);
  const label = `${isNew ? 'New, ' : ''}${facts.name}: ${facts.title}`;
  const unsent = state.isReadOnly ? null : unsentReply(state, item);
  const line3 = unsent ? `<span class="bun" role="status">${iconSvg('need', 14)}<span>${escapeHtml(unsent.words)}</span></span>${sendAgain(item, unsent)}`
    : facts.line ? `${facts.isAi ? aiMark() : ''}<span>${escapeHtml(facts.line)}</span>` : facts.quote ? `<span>“${escapeHtml(facts.quote)}”</span>` : '';
  // A summary normally takes the card's own line. Where that line holds something else, it is shown under it: with a
  // question, for as long as the longer one is not open in its place; with an unsent reply, when it is asked for.
  const under = unsent ? '' : facts.under;
  const one = state.briefSummaries?.[item.id];
  const isReplaced = Boolean(one?.isOpen && !one.isShort && item.contextSummary?.text);
  const kept = under && !isReplaced ? `<div class="bd-long" data-key="bds-${id}"><p class="bd-long-text" dir="auto">${aiMark()} ${escapeHtml(under)}</p></div>` : '';
  const block = kept && one?.isShort ? '' : renderLongerBlock(state, item, { showsShort: Boolean(unsent) });
  const longer = `${kept}${block}`;
  const hasWords = Boolean(block && !facts.isAsked && item.contextSummary?.text);
  return `<li class="br${facts.picture ? ' has-pic' : ''}${unsent ? ' is-unsent' : ''}${isNew ? ' is-new' : ''}${block ? ' is-long' : kept ? ' is-said' : ''}${hasWords && !unsent ? ' has-words' : ''}" data-key="br-${id}" data-id="${id}" data-kind="${facts.kind}"${missedId ? ` data-missed-id="${escapeHtml(missedId)}"` : ''}${facts.type ? ` data-feed-type="${facts.type}"` : ''}${n ? ` data-n="${n}"` : ''}>
<span class="bt-face">${facts.face}</span>
<button type="button" class="bo-open" data-action="brief-row-open" data-id="${id}" aria-expanded="false" aria-label="${escapeHtml(label)}"></button>
<span class="bl1"><b>${escapeHtml(facts.name)}</b>${facts.kind === 'feed' ? star(item) : ''}${facts.mark}${facts.repeats ? `<span class="brep">${facts.repeats} similar</span>` : ''}${facts.deadline ? `<span class="bdl">${escapeHtml(facts.deadline)}</span>` : ''}${endOfLine(facts.newer, facts.time, tray(state, item, facts, missedId))}</span>
<span class="bl2">${escapeHtml(facts.title)}</span>
<span class="bl3">${line3}</span>
${longer}
${facts.picture ? `<span class="bpic">${facts.picture}</span>` : ''}
${renderThumbs(state, item, facts.title || facts.name)}
</li>`;
}

/** The row opened where it stands (decision 3): the summary in full, the sender's words and named buttons. */
export function renderOpenedRow(state, item, { waiting = false } = {}) {
  const facts = rowFacts(state, item, { waiting });
  const id = escapeHtml(item.id);
  const head = `<span class="bl1"><b>${escapeHtml(facts.name)}</b>${facts.kind === 'feed' ? star(item) : ''}${facts.mark}${facts.repeats ? `<span class="brep">${facts.repeats} similar</span>` : ''}${facts.deadline ? `<span class="bdl">${escapeHtml(facts.deadline)}</span>` : ''}${facts.newer || ''}${facts.time}${renderThumbs(state, item, facts.title || facts.name, 'is-inline')}${facts.kind === 'mail' && !state.isReadOnly ? button('open-menu', id, 'dots', 'More', facts.title || facts.name, ' data-menu="item" aria-haspopup="menu"') : ''}<button type="button" class="bb bd-x" data-action="brief-row-close" data-id="${id}" aria-label="Close" aria-keyshortcuts="Escape">${iconSvg('close', 16)}</button></span>`;
  const summary = facts.kind === 'mail'
    ? (isForAgent(state, item) ? (item.overview || item.mail?.summary?.text || '') : '')
    : facts.line;
  const words = facts.kind === 'mail' ? (item.mail?.evidence || String(item.body || '').replace(/\s+/g, ' ').trim().slice(0, 260)) : '';
  const name = escapeHtml(facts.title || facts.name);
  const longer = renderLonger(state, item);
  const said = longer ? `<div class="bd-long">${longer}</div>` : '';
  const lengthButton = !canLonger(state, item) ? ''
    : isLongerOpen(state, item.id) ? `<button type="button" class="b" data-action="brief-item-shorter" data-id="${id}" aria-expanded="true">${iconSvg('up', 16)} Shorter</button>`
      : `<button type="button" class="b" data-action="brief-item-longer" data-id="${id}" aria-expanded="false">${iconSvg('summary', 16)} ${lengthLabel(state, item)}</button>`;
  const askButton = canAskAbout(state, item) ? `<button type="button" class="b" data-action="summary-ask" data-id="${id}">${iconSvg('ask', 16)} Ask</button>` : '';
  if (facts.kind === 'mail') {
    const draftId = state.mail?.details?.[item.id]?.answer;
    const draft = draftId && state.mail.drafts?.[draftId];
    const unsent = unsentReply(state, item);
    const replies = quickReplies(state, item);
    const text = draft ? withoutSignature(state, draft) : '';
    const untouched = Boolean(draft) && !draft.isEdited && Boolean(text) && (item.mail.replies || []).some((reply) => reply?.text === text);
    const field = state.isReadOnly || item.mail?.box !== 'inbox' ? '' : draft
      ? `<div class="bo-reply">${renderReplyBox(state, draftId, { label: `Reply to ${facts.name}` })}${untouched ? '<small class="bo-draft">Draft by AI until you edit it</small>' : ''}${draft.problem ? `<p class="bo-problem" role="alert">${escapeHtml(draft.problem)}</p>` : unsent ? `<p class="bo-problem" role="alert">${escapeHtml(unsent.words)}</p>` : ''}</div>`
      : '<div class="bo-reply" role="status"><p class="bo-wait">Opening your reply…</p></div>';
    const chips = replies.length && !state.isReadOnly ? `<div class="bo-chips">${aiMark({ label: 'Suggested replies' })}${replies.map(({ label, index }) => `<button type="button" class="bchip${draft && item.mail.replies?.[index]?.text === text ? ' on' : ''}" data-action="brief-row-suggest" data-id="${id}" data-reply="${index}">${escapeHtml(label)}</button>`).join('')}</div>` : '';
    const sending = draft?.isAsked;
    const sendLabel = sending ? 'Sending…' : unsent ? 'Send again' : 'Send';
    return `<li class="bo" data-key="br-${id}" data-id="${id}" data-kind="mail" data-open>
<span class="bt-face">${facts.face}</span>
<div class="bo-body">${head}<h3 class="bo-title">${escapeHtml(facts.title)}</h3>
${said && item.contextSummary?.text ? said : `${summary ? `<p class="bo-sum">${aiMark()}<span>${escapeHtml(summary)}</span></p>` : ''}${said}`}
${renderSmartActions(state, item)}
${renderTranslated(state, item) ? `<div class="bo-translated">${renderTranslated(state, item)}</div>` : words ? `<q class="bo-words">${escapeHtml(words)}</q>` : ''}
${chips}${field}
<div class="bo-acts">${state.isReadOnly || item.mail?.box !== 'inbox' ? '' : `<button type="button" class="b p" data-action="brief-row-send" data-id="${id}"${!draft || sending ? ' disabled' : ''}>${iconSvg('reply', 16)} ${sendLabel}</button>
<button type="button" class="b" data-action="open-menu" data-menu="mailLater" data-id="${id}" aria-haspopup="menu">${iconSvg('later', 16)} Later</button>
<button type="button" class="b" data-action="brief-row-done" data-id="${id}">${iconSvg('archive', 16)} Archive</button>`}
${lengthButton}${askButton}<button type="button" class="bo-go" data-action="brief-row-go" data-id="${id}" aria-label="Open in Mail: ${name}">Open in Mail ${iconSvg('forward', 13)}</button></div></div></li>`;
  }
  const picture = hasPicture(item) ? `<span class="bo-pic">${renderThumb(item, item.kind === 'video' ? ' bp is-video' : ' bp')}</span>` : '';
  return `<li class="bo" data-key="br-${id}" data-id="${id}" data-kind="feed" data-open>
<span class="bt-face">${facts.face}</span>
<div class="bo-body">${head}<h3 class="bo-title">${escapeHtml(facts.title)}</h3>
${said && item.contextSummary?.text ? said : `${summary ? `<p class="bo-sum">${aiMark()}<span>${escapeHtml(summary)}</span></p>` : facts.quote ? `<q class="bo-words">${escapeHtml(facts.quote)}</q>` : ''}${said}`}
${renderSmartActions(state, item)}${renderTranslated(state, item) ? `<div class="bo-translated">${renderTranslated(state, item)}</div>` : ''}
<div class="bo-acts"><button type="button" class="b p" data-action="brief-row-go" data-id="${id}">${iconSvg('reading', 16)} Read</button>
${state.isReadOnly ? '' : `<button type="button" class="b" data-action="brief-row-save" data-id="${id}" aria-pressed="${Boolean(item.status === 'saved' || item.saved)}">${iconSvg('saved', 16)} ${item.status === 'saved' || item.saved ? 'Saved' : 'Save'}</button>
<button type="button" class="b" data-action="brief-row-done" data-id="${id}">${iconSvg('check', 16)} Done</button>`}
${lengthButton}${askButton}
${state.isReadOnly ? '' : `<button type="button" class="bb" data-action="open-menu" data-menu="item" data-id="${id}" aria-haspopup="menu" aria-label="More: ${name}" data-tip="More">${iconSvg('dots', 17)}</button>`}</div></div>${picture}</li>`;
}

/** A section of rows with its heading and the budget's counts. */
function renderRowSection(state, { id, title, items, steps, range, link, linkAction, linkData, waiting = false, after = '', extraLink = '', missed = new Map(), fresh = 0, arrived = new Set(), total = items.length }) {
  // A heading never stands over no rows ("From Mail 0 of 2"): without room for a row in any window there is no section,
  // and a section whose first row needs a taller window shows with that row.
  if ((!items.length || !steps.length) && !after) return '';
  // An open row takes the section's first place in the budget; the rows above it give way in turn, so nothing scrolls.
  const open = items.slice(0, steps.length).findIndex((item) => item.id === state.briefOpenId);
  if (open > 0) steps = [...steps.slice(1, open + 1), steps[0], ...steps.slice(open + 1)];
  const from = !after && open < 0 && steps[0] > range[0] ? ` data-n="${steps[0]}"` : '';
  // The open row shows at every budget, also where no other row fits, so it always counts ("1 of 9", never "0 of 9").
  const counts = range.map((n) => ({ n, shown: steps.filter((step, index) => index === open || step <= n).length }));
  const rows = steps.map((n, index) => {
    const item = items[index];
    // The open row always shows; the rows under it make room for it (decision 3), and the counts say so.
    return index === open ? renderOpenedRow(state, item, { waiting }) : renderBriefRow(state, item, { n: n > range[0] ? n : 0, waiting, missedId: missed.get(item.id) || '', isNew: arrived.has(item.id) });
  }).join('');
  return `<section class="bd-sec" aria-labelledby="${id}"${from}>${heading({ id, title, counts, total, link, linkAction, linkData, extraLink, fresh, part: 'rows' })}${rows ? `<ul class="bd-rows">${rows}</ul>` : ''}${after}</section>`;
}

// ---- Today (left at 1240 or wider, top right below) ------------------------------------------------------------------

function eventTiming(item, today, now) {
  const { startsAt, endsAt, place } = item.extra || {};
  const detail = [!item.private && place?.split(',')[0], Number.isFinite(endsAt) && civil(endsAt).day === today && `until ${clock(endsAt)}`].filter(Boolean).join(', ');
  return { time: startsAt <= now ? 'Now' : clock(startsAt), detail, isNow: startsAt <= now && (endsAt ?? startsAt) > now };
}

const toneOf = (state, item) => {
  const event = item.extra?.event || '';
  return (state.calendar?.calendars || []).find(({ id }) => event.startsWith(`${id} `))?.tone || '';
};

/** The day strip, 07 to 22, with a mark for now. */
function dayStrip(state, day, minute) {
  const first = 7 * 60;
  const last = 22 * 60;
  const at = (value) => Math.min(100, Math.max(0, ((value - first) / (last - first)) * 100));
  const events = onDay(entriesOf(state), day).filter((entry) => entry.kind === 'event' && entry.from !== null)
    .map((entry) => ({ ...entry, from: entry.day < day ? 0 : entry.from, to: entry.lastDay > day ? 1440 : entry.to }))
    .filter((entry) => entry.to > first && entry.from < last);
  const hhmm = (value) => `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
  return `<div class="bd-strip" role="img" aria-label="${escapeHtml(`Today: ${events.map((entry) => `${entry.title} ${hhmm(entry.from)} to ${hhmm(Math.min(entry.to, 1439))}`).join(', ') || 'nothing in the calendar'}`)}">
<div class="bd-strip-track">${events.map((entry) => `<i class="tone-${escapeHtml(entry.tone)}" style="left:${at(entry.from).toFixed(1)}%;width:${Math.max(1.5, at(entry.to) - at(entry.from)).toFixed(1)}%"></i>`).join('')}${minute >= first && minute <= last ? `<em style="left:${at(minute).toFixed(1)}%"></em>` : ''}</div>
<div class="bd-strip-hours" aria-hidden="true">${[7, 10, 13, 16, 19, 22].map((hour) => `<span style="left:${at(hour * 60).toFixed(1)}%">${String(hour).padStart(2, '0')}</span>`).join('')}</div></div>`;
}

const REMINDER_ROWS = 5;
/** The person's own reminders and those of outside apps as one list: overdue, today, upcoming, no date; earliest first. */
function remindersInOrder(reminders, tasks, today) {
  // One whose time came today stands above everything else.
  const placed = ({ isOverdue, day, time, isNow }) => [isNow ? -1 : isOverdue ? 0 : !day ? 3 : day <= today ? 1 : 2, day || '', time];
  return [
    ...reminders.map((own) => ({ own, at: placed({ isOverdue: own.isOverdue, isNow: isDueNow(own), day: own.day, time: own.hasTime ? clock(own.dueAt) : '99:99' }) })),
    ...tasks.map((task) => ({ task, at: placed({ isOverdue: task.isOverdue, day: task.dueDay, time: task.dueTime || '99:99' }) })),
  ].sort((a, b) => a.at[0] - b.at[0] || a.at[1].localeCompare(b.at[1]) || a.at[2].localeCompare(b.at[2]));
}
const renderOwnReminder = ({ id, title, due, list, isOverdue }, readOnly) => `<button class="ck idr-${identityOf(list || 'Reminders')}" type="button" role="checkbox" aria-checked="false"${readOnly ? ' disabled' : ''} data-key="rem-${escapeHtml(id)}" data-action="brief-done-reminder" data-id="${escapeHtml(id)}"><span class="bx1"></span><span class="rem-text"><span class="rem-title" title="${escapeHtml(title)}">${escapeHtml(title)}</span>${due ? `<small class="${isOverdue ? 'late' : ''}">${escapeHtml(due)}</small>` : ''}</span></button>`;

function renderToday(state, events, now) {
  const { day, minute } = civil(now);
  // The day strip and "free" only with a calendar to read them from; without one, empty means hidden (decisions, 68).
  const covered = Boolean(state.calendar?.calendars && knowsFree(state) && calendarCoversDay(state.calendar, day));
  const allDay = events.filter((item) => item.extra?.allDay);
  const timed = events.filter((item) => !item.extra?.allDay).slice(0, 5);
  const tomorrow = covered && calendarCoversDay(state.calendar, addDays(day, 1))
    ? onDay(entriesOf(state), addDays(day, 1)).find((entry) => entry.kind === 'event' && entry.from !== null && entry.day === addDays(day, 1)) : null;
  const open = state.reminders?.open || [];
  const hiddenLists = new Set(state.reminders?.lists?.filter((list) => list.isShown === false).map((list) => list.name));
  const reminders = open.filter((one) => !hiddenLists.has(one.list));
  const externalTasks = todayAndOverdueTasks(state);
  if (!covered && !timed.length && !allDay.length && !reminders.length && !externalTasks.length) return '';
  // Busy or free now, as Agenda says it, only once today's calendar has arrived.
  const free = covered && knowsFree(state) ? describeNow(onDay(entriesOf(state), day).filter((entry) => entry.kind === 'event'), day, minute).split(' · ')[0] : '';
  // One current event is marked (the mock-up's rule): of those under way, the one that began last. The others that are
  // still running show when they began. Two columns show the current one and the next two (decision 1).
  const timing = timed.map((item) => eventTiming(item, day, now));
  const running = timing.map((one, index) => (one.isNow ? index : -1)).filter((index) => index >= 0);
  const current = running.sort((a, b) => (timed[b].extra?.startsAt || 0) - (timed[a].extra?.startsAt || 0))[0] ?? -1;
  const ahead = timing.map((one, index) => (!one.isNow && (timed[index].extra?.startsAt || 0) > now ? index : -1)).filter((index) => index >= 0).slice(0, 2);
  const narrow = new Set([current, ...ahead]);
  const lines = timed.map((item, index) => {
    const { detail, isNow } = timing[index];
    const startsAt = item.extra?.startsAt;
    const isPast = !isNow && Number.isFinite(startsAt) && startsAt <= now;
    const time = index === current ? 'Now' : Number.isFinite(startsAt) ? clock(startsAt) : '';
    const tone = toneOf(state, item);
    return `<li class="be${index === current ? ' now' : ''}${isPast ? ' past' : ''}${narrow.has(index) ? '' : ' wide-only'}"><span class="be-t">${escapeHtml(time)}</span><button type="button" class="be-open" data-action="select-item" data-id="${escapeHtml(item.id)}"><i class="calbar${tone ? ` tone-${escapeHtml(tone)}` : ''}" aria-hidden="true"></i><b>${escapeHtml(isFeedItem(item) ? titleWithoutAddress(item) : item.title)}</b>${detail ? `<small>${escapeHtml(detail)}</small>` : ''}</button></li>`;
  }).join('');
  const totalTasks = reminders.length + externalTasks.length;
  // The server says which are late (reminders/due.mjs): a whole-day one only from the next day. "Due on Friday" is not.
  const overdue = reminders.filter((one) => one.isOverdue).length
    + externalTasks.filter((one) => one.isOverdue).length;
  const most = isMinimal(state) ? MINIMAL.reminders : REMINDER_ROWS;
  const rows = remindersInOrder(reminders, externalTasks, day).slice(0, most).map(({ own, task }) => (own
    ? renderOwnReminder(own, state.isReadOnly) : renderCompactTaskRow(task, { readOnly: state.isReadOnly, compact: true }))).join('\n');
  const all = totalTasks > most ? { link: `All ${totalTasks}`, linkAction: 'nav', linkData: ' data-section="event"' } : {};
  const remindersList = totalTasks ? `<section class="bd-rem wide-only" aria-labelledby="part-reminders">${heading({ id: 'part-reminders', title: 'Reminders', total: totalTasks, ...all })}
${rows}</section>
<button type="button" class="bd-remline narrow-only" data-action="nav" data-section="event">${iconSvg('check', 15)} ${totalTasks} open ${totalTasks === 1 ? 'reminder' : 'reminders'}${overdue ? `, ${overdue} overdue` : ''} ${iconSvg('forward', 13)}</button>` : '';
  const hasDay = covered || timed.length || allDay.length || tomorrow;
  return `${!hasDay ? '' : `<section class="bd-today" aria-labelledby="part-today">${heading({ id: 'part-today', title: 'Today', total: 0, note: free, link: 'Agenda', linkAction: 'nav', linkData: ' data-section="event"' })}
${covered ? dayStrip(state, day, minute) : ''}
${allDay.length ? `<div class="be-all wide-only"><span>All day</span>${allDay.map((item) => `<button type="button" data-action="select-item" data-id="${escapeHtml(item.id)}"><i class="calbar${toneOf(state, item) ? ` tone-${escapeHtml(toneOf(state, item))}` : ''}" aria-hidden="true"></i>${escapeHtml(item.title)}</button>`).join('')}</div>` : ''}
${lines || tomorrow ? `<ul class="be-list">${lines}${tomorrow ? `<li class="be tmr"><span class="be-t">Tomorrow</span><span class="be-open"><i class="calbar tone-${escapeHtml(tomorrow.tone || '')}" aria-hidden="true"></i><b>${escapeHtml(tomorrow.title)}</b><small>${escapeHtml([clock(new Date(`${addDays(day, 1)}T00:00`).getTime() + tomorrow.from * 60_000), tomorrow.place?.split(',')[0]].filter(Boolean).join(', '))}</small></span></li>` : ''}</ul>` : ''}
</section>`}${remindersList}`;
}

// ---- Listen & watch (decision 4) ------------------------------------------------------------------------------------

/** Up to three, at most two of one kind, what was started first. */
const PLACE_ORDER = { lead: 0, pick: 0, more: 1, waiting: 2 };
/** Only what can be played. The demo has no real sound. */
const isMedia = (state, item) => ['podcast', 'video'].includes(item.kind) && (!state.isServerMode || hasPlayable(item));
/** The Feed's episodes and videos in the Feed's own order: its top, then More, then what is not sorted yet. */
function feedPlayable(state) {
  // The moment the picks were ordered, so that a passing day alone never moves a tile.
  const now = state.briefPicks?.at ?? Date.now();
  return state.items.filter((item) => isMedia(state, item) && isFeedItem(item) && !item.hiddenBy && !item.lowered
    && (item.pageView?.status ?? item.status) === 'active' && (!item.feedPlace || item.feedPlace.place in PLACE_ORDER))
    .sort((a, b) => (PLACE_ORDER[a.feedPlace?.place] ?? 2) - (PLACE_ORDER[b.feedPlace?.place] ?? 2)
      || byBriefRank(now)(a, b))
    .slice(0, 3);
}

/** @param {string[]} [seen]   Tiles the person has on the screen: they stay while they can still be played */
export function mediaOf(state, candidates, seen = []) {
  const ongoing = inProgressItems(state.items.filter((item) => isMedia(state, item) && !item.hiddenBy && !item.lowered && item.status !== 'done'));
  const first = continueItem({ ...state, items: ongoing });
  // What plays now keeps its tile, so it can say Pause and where it plays (decision 4).
  const playingId = state.podcast?.currentId || state.podcast?.playingId;
  const playing = playingId ? state.items.find((item) => item.id === playingId && isMedia(state, item)) : null;
  // The Feed's top comes first; when it has fewer than three episodes or videos, the best-placed ones further down the
  // Feed fill the tiles, so Listen & watch is there whenever the Feed has something to play (Test 8, run 3). Never what
  // the person lowered.
  const playable = candidates.filter((item) => isMedia(state, item)).length >= 3 ? [] : feedPlayable(state);
  const kept = seen.map((id) => state.items.find((item) => item.id === id)).filter((item) => item && isMedia(state, item) && !item.hiddenBy && !item.lowered
    && (item.pageView?.status ?? item.status) === 'active');
  const pool = [...new Map([...(playing ? [playing] : []), ...(first ? [first] : []), ...kept, ...candidates.filter((item) => isMedia(state, item)), ...playable].map((item) => [item.id, item])).values()];
  const kinds = { podcast: 0, video: 0 };
  return pool.filter((item) => (kinds[item.kind] += 1) <= 2).slice(0, 3);
}

/** Up next: three lines and a plus, as the player's queue. */
const QUEUE_ICON = '<svg class="ic" width="15" height="15" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h11M4 11h11M4 16h7M17 14v6M14 17h6"/></svg>';
const minutesLeft = (item) => (Number.isFinite(item.durationSec) && item.durationSec > 0 ? Math.max(1, Math.round((item.durationSec - (item.positionSec || 0)) / 60)) : 0);

export function renderMediaTile(state, item, index) {
  const id = escapeHtml(item.id);
  const video = item.kind === 'video';
  const title = isFeedItem(item) ? titleWithoutAddress(item) : item.title;
  const playing = state.podcast?.playingId === item.id;
  const queued = (state.podcast?.queue || []).includes(item.id);
  const started = (item.positionSec || 0) > 0 && progressLabel(item);
  const minutes = minutesLeft(item);
  const pill = playing ? `${iconSvg('pause', 14)}Pause`
    : `${iconSvg('play', 13)}${started && minutes ? `Resume · ${minutes} min left` : `${video ? 'Watch' : 'Listen'}${minutes ? ` · ${minutes} min` : ''}`}`;
  const length = video && Number.isFinite(item.durationSec) ? `<span class="mt-len">${Math.floor(item.durationSec / 60)}:${String(Math.floor(item.durationSec % 60)).padStart(2, '0')}</span>` : '';
  const cover = hasPicture(item) ? renderThumb(item, video ? ' mt-still' : ' mt-cover') : renderAvatar(state, item, video ? 'mt-still' : 'mt-cover');
  const canPlay = Boolean(playableOf(item, state));
  // A tile has no summary line of its own, so a short summary asked for here is shown in the block.
  const longer = renderLongerBlock(state, item, { showsShort: true });
  return `<li class="mt2${index >= 2 ? ' wide-only' : ''}${longer ? ' is-long' : ''}" data-key="mt-${id}" data-id="${id}">
<button type="button" class="mt-open" data-action="select-item" data-id="${id}" aria-label="${escapeHtml(title)}"><span class="mt-art${video ? ' v' : ''}">${cover}${length}</span>
<span class="mtc"><span class="mt-l1"><b>${escapeHtml(item.sourceLabel || item.author || '')}</b>${kindMark(video ? 'video' : 'podcast')}${renderAge(item, 'short')}</span><span class="mt-t">${escapeHtml(title)}</span></span></button>
<span class="mt-acts">${canPlay ? `<button type="button" class="mt-pill p-${video ? 'video' : 'podcast'}" data-action="brief-media-play" data-id="${id}" aria-label="${escapeHtml(`${playing ? 'Pause' : video ? 'Watch' : 'Listen to'} ${title}`)}">${pill}</button>` : ''}
${playing ? '<span class="mt-where">In the mini player</span>' : state.isReadOnly ? '' : `<button type="button" class="mt-next" data-action="brief-media-queue" data-id="${id}" aria-pressed="${queued}">${queued ? iconSvg('check', 15) : QUEUE_ICON}${queued ? 'In Up next' : 'Up next'}</button>`}
${state.isReadOnly ? '' : `<button type="button" class="bb mt-more" data-action="open-menu" data-menu="item" data-id="${id}" aria-haspopup="menu" aria-label="More: ${escapeHtml(title)}" data-tip="More">${iconSvg('dots', 17)}</button>`}${renderNewer(state, item)}</span>${longer}${renderThumbs(state, item, title)}</li>`;
}

function renderMedia(state, media, fresh = 0) {
  if (!media.length) return '';
  const seconds = media.reduce((sum, item) => sum + Math.max(0, (item.durationSec || 0) - (item.positionSec || 0)), 0);
  const total = seconds >= 60 ? (seconds >= 3600 ? `${Math.floor(seconds / 3600)} h ${Math.round((seconds % 3600) / 60)} min` : `${Math.round(seconds / 60)} min`) : '';
  return `<section class="bd-media" aria-labelledby="part-media"><div class="bd-h"><h2 id="part-media">Listen &amp; watch</h2><span class="bd-count">${total}</span>${fresh ? showNew(fresh, 'tiles', 'Listen & watch') : ''}<button type="button" class="bd-all" data-action="nav" data-section="podcast" data-media-kind="all">All ${iconSvg('forward', 13)}</button></div>
<ul class="mt-list">${media.map((item, index) => renderMediaTile(state, item, index)).join('')}</ul></section>`;
}

// ---- Tracking ------------------------------------------------------------------------------------------------------

/** The first two lines of the Tracking panel’s Today group. */
function renderTracking(state, now) {
  const due = buildTrackingModel(state, now).today;
  if (!due.length) return '';
  return `<section class="bd-track" aria-labelledby="part-tracking"><div class="bd-h"><h2 id="part-tracking">Tracking</h2><span class="bd-count">${due.length} today</span><button type="button" class="bd-all" data-action="tracking-open-panel">All ${iconSvg('forward', 13)}</button></div>
${due.slice(0, 2).map((entry, index) => `<button type="button" class="tk" data-action="tracking-open-panel" data-id="${escapeHtml(entry.id)}"><span class="tk-ic" aria-hidden="true">${iconSvg(entry.icon, 17)}</span><span class="tk-copy"><b>${escapeHtml(entry.title)}</b><small>${escapeHtml(entry.subtitle)}</small></span></button>`).join('')}</section>`;
}

// ---- The page ------------------------------------------------------------------------------------------------------

/**
 * @param {any} state
 * @param {{ lead: string, status?: string, waiting: any[], worth: any[], events: any[], media: any[], other?: string, top?: string, extras?: string, now?: number }} parts
 */
export function renderBoard(state, { pins = 0, missed = new Map(), lead = '', status = '', waiting = [], named = 0, worth = [], fromMail = [], arrived = new Set(), events = [], media = [], fresh = { rows: 0, tiles: 0 }, other = '', others = 0, top = '', extras = '', tickets = '', now = Date.now() }) {
  const hasLead = Boolean(lead);
  // The headings count all of them, whatever the amount.
  const totals = { waiting: waiting.length, worth: worth.length, fromMail: fromMail.length };
  const few = isMinimal(state);
  if (few) {
    ({ waiting, worth, fromMail } = minimalRows(state, { waiting, worth, fromMail }, now));
    media = media.slice(0, MINIMAL.media);
    // Each row that is left has its place before the Feed's picks, as the mails the lead names have.
    named = waiting.length;
  }
  // Worth opening and From Mail share one budget, the feed's picks first.
  const reading = [...worth, ...fromMail];
  const opened = state.briefOpenId ? [...waiting, ...worth, ...fromMail].find((item) => item.id === state.briefOpenId) : null;
  const openKind = opened ? (opened.kind === 'mail' && !fromMail.includes(opened) ? 'mail' : 'feed') : '';
  // Once drawn, the open row's real height counts, so the rows under it keep the room it does not use.
  const openSize = opened && state.briefOpenSize?.id === opened.id ? state.briefOpenSize.px : openKind;
  // The From Mail heading is reserved only when From Mail can have a row: after the Feed's picks, up to five.
  const above = { lead: hasLead, status: Boolean(status), headings: worth.length && fromMail.length && worth.length < BOARD.maxWorth ? 1 : 0, setup: Boolean(extras.trim()), open: openSize, others: other ? others : 0, notices: top.split('class="notice-line').length - 1 };
  const steps = rowSteps({ ...above, waiting: Math.min(waiting.length, Math.max(BOARD.maxWaiting, named)), worth: Math.min(reading.length, BOARD.maxWorth), named });
  const mailSteps = steps.worth.slice(worth.length);
  if (!worth.length) steps.worth = [];
  const waitingSection = renderRowSection(state, { id: 'part-needs', title: 'Waiting for you', items: waiting, total: totals.waiting, steps: steps.waiting, range: steps.range, link: (more) => (more > 0 ? `${more} more in Mail` : 'All in Mail'), linkAction: 'nav', linkData: ' data-section="mail"', waiting: true, after: other, missed, arrived });
  const worthSection = renderRowSection(state, { id: 'part-picks', title: 'Worth opening', items: worth, total: totals.worth, steps: steps.worth.slice(0, worth.length), range: steps.range, fresh: fresh.rows, arrived, link: 'All in Feed', linkAction: 'nav', linkData: ' data-section="feed"', extraLink: pins ? `<button type="button" class="bd-all bd-pins" data-action="toggle-pins">${iconSvg('pin', 13)}Pinned · ${pins}</button>` : '' })
    + renderRowSection(state, { id: 'part-reading-mail', title: 'From Mail', items: fromMail, total: totals.fromMail, steps: mailSteps, range: steps.range, arrived, link: 'Open Worth reading in Mail', linkAction: 'open-mail-reading' });
  // Counted rows past the budget are drawn only at a taller window, and so are not in the page's count.
  const today = renderToday(state, events, now);
  // The private journal stands under the day, when the person has it on.
  const journal = choicesOf(state)?.parts?.hidden?.includes('journal') ? '' : renderBriefJournal(state, ({ link }) => `<div class="bd-h"><h2 id="part-journal">Journal</h2>${link ? `<button type="button" class="bd-all" data-action="open-journal">${escapeHtml(link)} ${iconSvg('forward', 13)}</button>` : ''}</div>`, new Date(now));
  // Today's tickets stand under the day, one press from the QR code and the pass.
  const left = today + tickets + journal;
  // Trending opens the column; Social comes last and takes only the height the parts above it leave.
  const side = renderTrendingPart(state, few ? MINIMAL.trending : undefined) + renderMedia(state, media, fresh.tiles) + renderTracking(state, now)
    + renderSideParts(state, { shown: [...waiting, ...reading.slice(0, BOARD.maxWorth), ...media], now, limit: few ? MINIMAL.social : undefined });
  const centre = `${status}${lead}<div class="bd-rowsbox">${waitingSection}${worthSection}</div>`;
  const classes = ['bd', hasLead && 'has-lead', !side && 'no-side', !left && 'no-today', state.feed?.tintsCards === false && 'is-untinted'].filter(Boolean).join(' ');
  return `<div class="${classes}" data-above="${chromeOf(above)}"${above.setup ? ' style="--bd-under:60px"' : ''}><style>${budgetStyle(above)}</style>${renderBoardHeader(state, now)}${top}
<div class="bd-cols">${left ? `<div class="bd-left">${left}</div>` : ''}<div class="bd-centre">${centre}</div>${side ? `<div class="bd-side">${side}</div>` : ''}</div>${extras}</div>`;
}
