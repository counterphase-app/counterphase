import { pictureSentence } from '../../shared/pictureReasons.js';
import { renderTime } from '../../shared/itemTime.js';
import { latestMark } from '../../shared/series.js';
import { renderTranslated } from './smartActions.js';
import { deliverySteps } from './deliverySteps.js';
import { bookingFacts, parcelFacts } from './designFacts.js';
import { renderMailFactCard } from '../../design/mail.js';
import { isMailFurniture, mailFact, mailKind, newsletterEdition, receiptAmount } from './kinds.js';
import { alertRunOf } from './inboxReview.js';
import { renderSenderMark } from './rows.js';
import { senderName } from './views.js';
/** The open mail. Its text is data from the server, never HTML, and the page draws every part itself. */
import { sameImageUrl } from '../../shared/imageIdentity.js';
import { meaningfulAlt } from '../../shared/pictureAlt.js';
import { repeatsTitle } from '../../shared/sameTitle.js';
import { escapeHtml, isSafeExternalHref } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { isOfflineState } from '../../state/connectivity.js';
import { renderForwardProblem } from './compose.js';
import { earlierMessageText, hasForwardedHeader, isReplyAttribution, plainQuoteStart, repeatsEarlier } from './quotes.js';
import { isActionRow } from './actionRows.js';

const LOOKS_LIKE_ADDRESS = /^(?:https?:\/\/)?((?:[\p{L}\p{N}-]+\.)+\p{L}{2,})(?:[/:?#]\S*)?$/iu;
const bare = (host) => host.toLowerCase().replace(/^www\./, '');

const plainText = (inline) => inline.map((one) => (typeof one === 'string' ? one : one.t === 'img' ? one.alt || '' : plainText(one.c || []))).join('');

/**
 * A link reads as its words, as in the sender's layout. Where it goes is in its title, and opening it shows the site it
 * leads to (reader/linkReader.js), after any tracker. Only when its words name another site than the real one does a
 * warning stand next to it.
 */
function renderLink({ href, isButton, c }, context) {
  const inner = c.map((one) => renderInline(one, context)).join('');
  const words = plainText(c).trim();
  if (href.startsWith('mailto:')) {
    const address = href.slice(7);
    return `<span class="mail-address">${inner}</span>${words.includes(address) ? '' : ` <span class="link-host">${escapeHtml(address)}</span>`}`;
  }
  if (!isSafeExternalHref(href)) return inner;
  const host = new URL(href).host;
  const claimed = LOOKS_LIKE_ADDRESS.exec(words)?.[1];
  const link = `<a${isButton ? ' class="mail-button"' : ''} href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(href)}">${inner}</a>`;
  return claimed && bare(claimed) !== bare(host) ? `${link} <span class="link-host is-other">goes to ${escapeHtml(host)}</span>` : link;
}

const MARKS = { b: 'strong', i: 'em', s: 's', code: 'code' };

function renderInline(one, context) {
  if (typeof one === 'string') return escapeHtml(one).replaceAll('\n', '<br>');
  if (one.t === 'a') return renderLink(one, context);
  if (one.t === 'img') {
    const srcKey = one.src || `cid:${one.cid}`;
    const found = context.pictures[srcKey];
    if (typeof found === 'string' && /^data:image\/(?:png|jpeg|gif|webp|avif);base64,/i.test(found)) {
      if (one.src && context.seenImages?.some((prev) => sameImageUrl(prev, one.src))) return '';
      if (one.src && context.seenImages && (!one.width || one.width > 64)) context.seenImages.push(one.src);
      return `<img class="mail-picture${one.width <= 64 ? ' is-sign' : ''}" src="${escapeHtml(found)}"${Number.isInteger(one.width) ? ` width="${one.width}"` : ''} alt="${escapeHtml(one.alt || '')}">`;
    }
    const words = context.hasAsked ? meaningfulAlt(one.alt) : one.alt;
    return words ? `<span class="mail-alt">${escapeHtml(words)}</span>` : '';
  }
  const mark = MARKS[one.t];
  const inner = (one.c || []).map((part) => renderInline(part, context)).join('');
  return mark ? `<${mark}>${inner}</${mark}>` : inner;
}

const inlineOf = (list, context) => list.map((one) => renderInline(one, context)).join('');

function renderTable(rows, context) {
  const body = rows.map((cells) => `<tr>${cells.map((cell) => `<td>${inlineOf(cell, context)}</td>`).join('')}</tr>`).join('');
  return `<div class="mail-table" role="region" aria-label="Message table" tabindex="0"><table><tbody>${body}</tbody></table></div>`;
}

function renderBlock(block, context) {
  switch (block.t) {
    case 'h': return `<h2 dir="auto">${inlineOf(block.c, context)}</h2>`;
    case 'pre': return `<pre tabindex="0">${inlineOf(block.c, context)}</pre>`;
    case 'plain': return renderPlain(block.c);
    case 'hr': return '<hr>';
    case 'ul': case 'ol': return `<${block.t}>${block.c.map((entry) => `<li>${renderBlocks(entry, context)}</li>`).join('')}</${block.t}>`;
    case 'table': return renderTable(block.c, context);
    case 'quote': return `<blockquote>${renderBlocks(block.c, context)}</blockquote>`;
    default: return `<p>${inlineOf(block.c, context)}</p>`;
  }
}

export const renderBlocks = (blocks, context) => blocks.map((block) => renderBlock(block, context)).join('');

const URL_RE = /https?:\/\/[^\s<>"'()]+/gi;
const quoteDisclosure = (html) => `<details class="mail-quote"><summary>Quoted history</summary>${html}</details>`;

function linkify(line) {
  let offset = 0;
  let html = '';
  for (const match of line.matchAll(URL_RE)) {
    const href = match[0].replace(/[.,;:!?]+$/, '');
    const label = escapeHtml(href);
    html += escapeHtml(line.slice(offset, match.index));
    html += isSafeExternalHref(href)
      ? `<a href="${label}" target="_blank" rel="noopener noreferrer">${label}</a>`
      : label;
    offset = match.index + href.length;
  }
  return html + escapeHtml(line.slice(offset));
}

function renderPlain(text, earlier) {
  const lines = text.split(/\r?\n/);
  const draw = (some) => {
    const body = some.join('\n').trim();
    return body ? body.split(/\n[ \t]*\n(?:[ \t]*\n)*/).map((paragraph) =>
      `<p dir="auto">${paragraph.split('\n').map(linkify).join('<br>')}</p>`).join('') : '';
  };
  const start = plainQuoteStart(lines, earlier);
  return start < 0 ? draw(lines) : draw(lines.slice(0, start)) + quoteDisclosure(`<blockquote>${draw(lines.slice(start))}</blockquote>`);
}

function renderRich(blocks, context, earlier) {
  const quote = blocks.at(-1);
  if (blocks.length < 2 || !earlier.size || quote.t !== 'quote' || !quote.c.every(({ t }) => t === 'p')) return renderBlocks(blocks, context);
  if (hasForwardedHeader(plainText(blocks))) return renderBlocks(blocks, context);
  const lines = quote.c.map(({ c }) => plainText(c)).join('\n');
  if (!repeatsEarlier(lines, earlier)) return renderBlocks(blocks, context);
  const previous = blocks.at(-2);
  const start = previous.t === 'p' && isReplyAttribution(plainText(previous.c)) ? -2 : -1;
  if (!blocks.slice(0, start).length) return renderBlocks(blocks, context);
  return renderBlocks(blocks.slice(0, start), context) + quoteDisclosure(renderBlocks(blocks.slice(start), context));
}

/** Text compared without case, accents in other forms, punctuation, symbols or extra spaces. */
export const sameWords = (a, b) => {
  const normal = (text) => String(text || '').normalize('NFKC').toLocaleLowerCase().replace(/[\p{P}\p{S}\s]+/gu, ' ').trim();
  return Boolean(normal(a)) && normal(a) === normal(b);
};

const blockText = (block) => (block.t === 'plain' ? String(block.c || '').split(/\r?\n/).find((line) => line.trim() && !isMailFurniture(line)) || ''
  : ['h', 'p'].includes(block.t) ? plainText(block.c || []) : '');

/** "Issue 214", "Numéro 48": a line the masthead says already. */
const isEditionLine = (text) => /^(?:(?:issue|edition|number|numéro|édition)\s+|n°\s*)#?\d+\W*$/iu.test(text.trim());
const isLeading = (text) => Boolean(text.trim()) && !isMailFurniture(text) && !isEditionLine(text);

/** The first words of a mail as its sender wrote them, after "View in your browser", the edition and the like. */
export function leadingLine({ rich, text } = {}) {
  const first = rich?.find((block) => isLeading(blockText(block)));
  if (first) return blockText(first);
  return String(text || '').split(/\r?\n/).find(isLeading) || '';
}

/** True when the sender's own HTML is shown, as it is everywhere but in Focus. */
export function showsSenderHtml(state, id, { html } = {}) {
  return Boolean(state.mail.pictures[id]?.html || html);
}

/** The server hid the first heading of the sender's own HTML, because the reader's title says the same. */
export const hidesOwnHeading = (state, id, { html } = {}) => /<h[1-6][^>]* class="cp-same-title[ "]/.test(state.mail.pictures[id]?.html || html || '');

/** @param {{ html?: string, rich?: any[], text?: string, displayCategory?: string, title?: string, asText?: boolean }} message   `title` is left out when the mail begins with it; `asText` draws the text in Counterphase's type */
export function renderMessageText(state, id, { html, rich, text, displayCategory, title, asText = false }) {
  const pictures = state.mail.pictures[id]?.found || {};
  const doc = state.mail.pictures[id]?.html || html;
  if (!asText && showsSenderHtml(state, id, { html, displayCategory })) {
    const picFlag = state.mail.pictures[id]?.html ? 'p' : 'n';
    const frameKey = `${id}-${picFlag}-${doc.length}`;
    return `<div class="mail-frame-wrap"><iframe class="mail-frame" sandbox="allow-same-origin" referrerpolicy="no-referrer" scrolling="no" title="Message body" data-mail-frame="${escapeHtml(id)}" data-fallback="${escapeHtml(text || '')}" data-key="mail-frame-${escapeHtml(frameKey)}" data-kept srcdoc="${escapeHtml(doc)}"></iframe></div>`;
  }
  const earlier = earlierMessageText(state, id);
  const newsletter = displayCategory === 'newsletter';
  let blocks = newsletter ? rich?.filter((block) => block.t !== 'p' || !(isMailFurniture(plainText(block.c)) || isActionRow(plainText(block.c)))) : rich;
  let words = newsletter ? (text || '').split(/\r?\n/).filter((line) => !isMailFurniture(line)).join('\n') : text;
  // The page already says the headline above the text, and the masthead the edition.
  if (title && blocks?.length) {
    const lead = blocks.findIndex((block) => isLeading(blockText(block)));
    blocks = blocks.filter((block, index) => !(index < lead && ['h', 'p'].includes(block.t) && isEditionLine(blockText(block))));
    const first = blocks.findIndex((block) => isLeading(blockText(block)));
    if (first >= 0 && ['h', 'p'].includes(blocks[first].t) && repeatsTitle(blockText(blocks[first]), title)) blocks = blocks.filter((_, index) => index !== first);
    else {
      // "Forwarded this email? Subscribe here" can stand above the headline.
      const heading = blocks.findIndex((block) => block.t === 'h' && blockText(block).trim());
      if (heading >= 0 && repeatsTitle(blockText(blocks[heading]), title)) blocks = blocks.filter((_, index) => index !== heading);
    }
  } else if (title && words) {
    const lead = words.split(/\r?\n/).findIndex(isLeading);
    const lines = words.split(/\r?\n/).filter((line, index) => !(index < lead && isEditionLine(line)));
    const first = lines.findIndex(isLeading);
    if (first >= 0 && sameWords(lines[first], title)) words = lines.filter((_, index) => index !== first).join('\n');
  }
  const body = rich?.length ? renderRich(blocks, { pictures, hasAsked: Boolean(state.mail.pictures[id]?.found), hosts: new Set(), seenImages: [] }, earlier) : renderPlain(words || '', earlier);
  return `<div class="prose mail-text">${body || '<p class="mail-body-empty">No message text.</p>'}</div>`;
}

/** Only the text of the open mail, for Focus: no facts, files or senders' layout, and its pictures once they may load. */
export function renderMailForFocus(state, item) {
  const detail = state.mail.details[item.id];
  const isHere = Boolean(detail?.isLoaded);
  const id = escapeHtml(item.id);
  const now = state.mail.pictures[item.id];
  const pictures = !isHere || !detail.pictures || hasAllPictures(now) ? ''
    : now?.isLoading ? `<p class="focus-pictures" role="status">${iconSvg('photo', 15)}<span>Loading pictures…</span></p>`
    : now && !canRetryPictures(now) ? `<p class="focus-pictures" role="status">${iconSvg('photo', 15)}<span>${escapeHtml(picturesNotice(now))}</span></p>`
    : `<button type="button" class="focus-pictures" data-action="mail-pictures" data-id="${id}" title="Loading pictures can tell the sender that you read this">${iconSvg('photo', 15)}<span>${now ? escapeHtml(picturesNotice(now).replace(/\.$/, '')) : 'Pictures off'} · <b>${now ? 'Try again' : 'Show'}</b></span></button>`;
  const message = isHere ? detail : { text: item.body };
  return `${pictures}
    ${isHere || item.body?.trim() ? renderMessageText(state, item.id, { ...message, displayCategory: mailKind(item) === 'newsletter' ? 'newsletter' : detail?.displayCategory, title: item.title, asText: true }) : ''}
    ${isHere ? renderRest(detail, item.id) : detail?.message ? note('Could not load the full message.', retryDetail(item.id)) : ''}`;
}

/** @param {any} detail   What the server knows of the mail, or nothing while it is on its way */
export function renderServerMail(state, item, designed = false) {
  const detail = state.mail.details[item.id];
  const isHere = Boolean(detail?.isLoaded);
  const newsletter = mailKind(item) === 'newsletter';
  const account = state.server?.mail?.list?.find(({ source }) => source === item.mail?.account)?.label;
  const relay = relayAddresses(detail, item);
  const original = (hasCard = false) => `
    ${!designed && (account || relay.length) ? `<div class="mail-delivery-meta">${escapeHtml(account || '')}
      ${relay.length ? `<details><summary>To you, through Hide My Email</summary><span>${escapeHtml(relay.join(', '))}</span></details>` : ''}
    </div>` : ''}
    ${designed ? renderAlertTimes(state, item) : renderKindFacts(state, item, detail)}

    ${renderForwardProblem(state, item)}
    ${isHere ? (hasCard ? '' : renderFiles(state, item.id, detail)) + renderPictures(state, item.id, detail, newsletter) : hasCard ? '' : renderNames(item)}
    ${isHere || item.body?.trim() ? renderTranslated(state, item) || renderMessageText(state, item.id, { ...(isHere ? detail : { text: item.body }), displayCategory: newsletter ? 'newsletter' : detail?.displayCategory, ...(designed && newsletter ? { title: item.title } : {}) }) : ''}
    ${isHere ? renderRest(detail, item.id) : detail?.message ? note('Could not load the full message.', retryDetail(item.id)) : ''}`;
  const text = detail?.text || item.body || '';
  const parcel = designed ? parcelFacts(item, text) || parcelFacts(item) : null;
  const collection = parcel?.status === 'Ready to collect';
  const pickup = collection ? parcel : null;
  const booking = designed ? bookingFacts(item, text) : null;
  const qr = pickup && senderPickupCode(state, detail, item.id);
  const qrFile = collection && detail?.files?.find(file => file.look === 'picture' && !file.isAway && /(?:^|[^a-z])qr(?:[_. -]?code)?(?=[^a-z]|$)/i.test(file.name));
  const qrLook = qrFile && state.mail.look?.id === item.id && state.mail.look.n === qrFile.n;
  const qrPreview = qrLook && (state.mail.look.isLoading || state.mail.look.picture);
  const pickupControls = qr ? `<details class="pickup-qr"><summary class="b">Show pickup code</summary>${qr}</details>`
    : qrFile && !qrLook ? `<button type="button" class="b" data-action="mail-look" data-id="${escapeHtml(item.id)}" data-n="${qrFile.n}">Show pickup code</button>`
      : qrPreview ? renderLook(state, item.id) : pickup?.code ? `<p data-secret>${escapeHtml(pickup.code)}</p>` : '';
  const card = !designed ? '' : parcel?.status ? renderMailFactCard({
    title: parcel.status,
    timing: collection && parcel.deadline ? `Until ${parcel.deadline}` : parcel.deadline,
    address: parcel.address,
    controls: pickupControls,
  }) : booking ? renderMailFactCard({
    title: booking.service || item.title,
    timing: booking.timing,
    address: [booking.amount, booking.place].filter(Boolean).join(' · '),
  }) : '';
  const attachmentControls = designed && card
    ? (isHere ? renderFiles(state, item.id, detail, !qrLook) : renderNames(item)) : '';
  const selectedBody = card + attachmentControls
    + (card && !detail?.message ? `<details data-key="original-${escapeHtml(item.id)}"${collection && (isHere || item.body?.trim()) && !qr && (!qrFile || (qrLook && !qrPreview)) ? ' open' : ''}><summary>Show original message</summary><div class="tx">${original(Boolean(card))}</div></details>`
      : designed ? `<div class="tx">${original(Boolean(card))}</div>` : original());
  if (newsletter && !designed) {
    return `<section class="detail-body mail-letter-wrap"><article class="mail-letter">
      <header class="mail-letter-head"><span>${escapeHtml(newsletterEdition({ ...item, body: detail?.text || item.body }))}</span>
      <strong>${renderSenderMark(item)}${escapeHtml(senderName(item))}</strong>${renderTime(item.publishedAt, { form: 'full' })}</header>
      <h1 class="mail-letter-title" dir="auto">${escapeHtml(item.title)}</h1>
      ${selectedBody}</article></section>`;
  }
  return `<section class="detail-body">${renderConversation(state, item, detail?.conversation || [], selectedBody, designed)}</section>`;
}

/** Loaded inline images use the same privacy and validation rules as the message body. */
function senderPickupCode(state, detail, id) {
  const pictures = state.mail.pictures[id]?.found || {};
  function find(value) {
    if (!value || typeof value !== 'object') return '';
    if (Array.isArray(value)) return value.map(find).find(Boolean) || '';
    if (value.t === 'img' && /\bqr(?: code)?\b/i.test(value.alt || '')) {
      const picture = renderInline(value, { pictures });
      return picture.startsWith('<img') ? picture : '';
    }
    return find(value.c);
  }
  return find(detail?.rich);
}

function renderKindFacts(state, item, detail) {
  const text = detail?.text || item.body || item.gist;
  const rawFact = mailFact(item, text);
  const fact = rawFact ? rawFact[0].toUpperCase() + rawFact.slice(1) : '';
  const amount = mailKind(item) === 'receipt' ? receiptAmount(text) : '';

  const sources = item.activeParcel?.id ? (state.items || []).filter((one) => one.activeParcel?.id === item.activeParcel.id && one.mail?.account === item.mail?.account
    && Boolean(one.private) === Boolean(item.private) && Boolean(one.localLabel?.localOnly) === Boolean(item.localLabel?.localOnly)) : [item];
  const evidence = sources.map((one) => [one.title, one.body].filter(Boolean).join('\n')).join('\n');
  const stages = deliverySteps(evidence);
  const delivery = mailKind(item) === 'delivery';
  const knownStages = delivery && stages.slice(0, 3).every(({ complete }) => complete)
    && (stages[3].complete || Boolean(item.mail?.deliveryDay || item.activeParcel?.expectedDay));
  return `${fact ? `<div class="mail-fact-panel">
    ${delivery ? `<span>${iconSvg('parcel', 13)} Delivery</span>` : ''}
    <p class="mail-open-fact">${escapeHtml(amount || fact)}</p>
    ${amount && amount !== fact ? `<p>${escapeHtml(fact)}</p>` : ''}
    ${knownStages ? `<ol class="mail-delivery-steps">${stages.map(({ label, complete }) => `<li data-complete="${complete}">${label}</li>`).join('')}</ol>` : ''}
    </div>` : ''}${renderAlertTimes(state, item)}`;
}

function renderAlertTimes(state, item) {
  const run = mailKind(item) === 'alert' ? alertRunOf(state, item.id) : [];
  const id = escapeHtml(item.id);
  return run.length > 1 ? `<section class="mail-alert-times" aria-label="Alert times">
      <ul>${run.map((message) => `<li><button type="button" class="text-btn" data-action="select-item" data-id="${escapeHtml(message.id)}">${renderTime(message.publishedAt, { form: 'long' })}</button></li>`).join('')}</ul>
      ${state.isReadOnly ? '' : `<button type="button" class="text-btn" data-action="mail-archive-alerts" data-id="${id}">Archive ${run.length === 2 ? 'both' : `all ${run.length}`}</button>`}
    </section>` : '';
}

const note = (text, button = '') => `<p class="mail-note" role="status"><span>${escapeHtml(text)}</span>${button}</p>`;

const retryDetail = (id) => `<button type="button" class="text-btn" data-action="mail-detail-retry" data-id="${escapeHtml(id)}">Try again</button>`;

function renderRest(detail, id) {
  if (detail.isLoading) return note('Getting the rest from your mailbox…');
  if (detail.restMessage) return note(`This is only the beginning. ${detail.restMessage}`, `<button type="button" class="text-btn" data-action="mail-rest" data-id="${escapeHtml(id)}">Try again</button>`);
  return detail.isCut ? note('This mail is very long. The end is only in your mail program.') : '';
}

/** What the person is told about pictures that did not come. @param {{ missing?: number, failures?: Record<string, number>, message?: string }} now */
export function picturesNotice({ missing = 0, failures = {}, message = '' }) {
  if (message) return message;
  const reasons = Object.keys(failures);
  return pictureSentence(reasons.length === 1 ? reasons[0] : undefined, missing);
}

const hasAllPictures = (now) => Boolean(now?.found && !now.missing && !now.message);
/** A request that failed as a whole can always be made again. */
const canRetryPictures = (now) => Boolean(now.canRetry || now.message);

function renderPictures(state, id, detail, newsletter = false) {
  const now = state.mail.pictures[id];
  if (!detail.pictures || hasAllPictures(now)) return '';
  if (now?.isLoading) return note('Getting the pictures…');
  // Offline, that is the reason, whatever is known about each picture. They can be asked for again.
  if (isOfflineState(state) || /connection|reach|offline|network/i.test(now?.message || '')) {
    return note('Pictures need an internet connection.', `<button type="button" class="text-btn" data-action="mail-pictures" data-id="${escapeHtml(id)}">Try again</button>`);
  }
  if (now) {
    return note(picturesNotice(now), canRetryPictures(now) ? `<button type="button" class="text-btn" data-action="mail-pictures" data-id="${escapeHtml(id)}">Try again</button>` : '');
  }
  if (newsletter) return note('Pictures are off.', `<span class="mail-note-actions"><button type="button" class="text-btn" data-action="mail-pictures" data-id="${escapeHtml(id)}" title="Loading pictures can tell the sender that you read this">Show them</button><button type="button" class="text-btn" data-action="mail-pictures-always" data-id="${escapeHtml(id)}" title="Show pictures in every message from now on. You can change this in Settings, Mail & Agenda.">Always show</button></span>`);
  return note('Pictures are not loaded. Loading them can tell the sender that you read this.', `<button type="button" class="text-btn" data-action="mail-pictures" data-id="${escapeHtml(id)}">Show pictures</button><button type="button" class="text-btn" data-action="mail-pictures-always" data-id="${escapeHtml(id)}">Always show</button>`);
}

function renderFiles(state, id, { files = [] }, showLook = true) {
  if (!files.length) return '';
  const key = escapeHtml(id);
  const act = (file, action, label, icon) => `<button type="button" class="icon-btn" data-action="${action}" data-id="${key}" data-n="${file.n}" title="${label}" aria-label="${label}: ${escapeHtml(file.name)}">${iconSvg(icon, 16)}</button>`;
  return `
    <ul class="mail-files" aria-label="Files">
      ${files.map((file) => `
        <li class="mail-file">
          ${iconSvg('paperclip', 15)}<span class="file-name">${escapeHtml(file.name)}</span><span class="file-size">${escapeHtml(file.isAway ? `${file.size}, open in your mail program` : file.size)}</span>
          ${file.isAway ? '' : `${file.look ? act(file, 'mail-look', 'Look', 'eye') : ''}${act(file, 'mail-save', 'Save', 'download')}`}
        </li>`).join('')}
    </ul>
    ${showLook ? renderLook(state, id) : ''}`;
}

/** The names are known before the rest, so that the text below does not move. */
function renderNames({ extra }) {
  const names = String(extra?.attachments || '').split('\n').filter(Boolean);
  return names.length ? `<ul class="mail-files" aria-label="Files">${names.map((name) => `<li class="mail-file is-waiting">${iconSvg('paperclip', 15)}<span class="file-name">${escapeHtml(name)}</span></li>`).join('')}</ul>` : '';
}

function renderLook(state, id) {
  const { look } = state.mail;
  if (look?.id !== id) return '';
  const inner = look.isLoading ? '<p>Getting the file…</p>'
    : look.message ? `<p role="status">${escapeHtml(look.message)}</p>`
      : look.picture ? `<img src="${escapeHtml(look.picture)}" alt="${escapeHtml(look.name)}">`
        : `<pre tabindex="0">${escapeHtml(look.text || '')}</pre>`;
  return `
    <figure class="mail-look">
      <figcaption><span>${escapeHtml(look.name || '')}</span><button type="button" class="icon-btn" data-action="mail-look-close" aria-label="Close the file">${iconSvg('close', 15)}</button></figcaption>
      ${inner}
    </figure>`;
}

/** The selected message keeps its reply controls when it appears among the other messages. */
function renderConversation(state, item, conversation, selectedBody, designed) {
  const others = new Map(conversation.filter(({ id }) => id !== item.id).map((message) => [message.id, message]));
  if (!others.size) return selectedBody;
  const selected = conversation.find(({ id }) => id === item.id) || {
    id: item.id, at: item.publishedAt, author: item.author, isMine: item.mail?.box === 'sent',
  };
  const messages = [...others.values(), selected].sort((a, b) => b.at - a.at);
  const latest = messages[0];
  const isNewest = ({ id }) => messages.length > 1 && id === latest.id;
  return `<section class="conversation" aria-label="Conversation">
    ${messages.map((message) => {
      if (message.id !== item.id) return renderMessage(state, message, isNewest(message));
      const hasHeader = !designed || latest.id !== item.id;
      return `<article class="${designed ? 'mail-current-message' : 'past-mail is-selected'}${hasHeader ? '' : ' mail-thread-current'}" data-key="${escapeHtml(item.id)}" aria-current="true"${hasHeader ? '' : ' tabindex="-1"'}>
        ${hasHeader ? `<header class="mail-thread-current" tabindex="-1">
          <div class="mail-thread-tools">
            ${designed ? '' : '<span>Selected message</span>'}
            ${latest.id !== item.id ? `<button type="button" class="text-btn" data-action="mail-thread-latest" data-id="${escapeHtml(latest.id)}">Go to newest message</button>` : ''}
          </div>
          ${designed ? '' : messageByline(message, isNewest(message))}
        </header>` : ''}
        ${selectedBody}
      </article>`;
    }).join('')}
  </section>`;
}

function messageByline({ at, author, isMine }, isLatest = false) {
  const sender = isMine ? 'You' : (author || '').replace(/ <[^<>]*>$/, '') || 'Unknown sender';
  return `<span class="past-top"><strong>${escapeHtml(sender)}</strong>${isLatest ? latestMark() : ''}${renderTime(at, { form: 'long' })}</span>`;
}

function renderMessage(state, message, isLatest = false) {
  const { id, excerpt, isMine } = message;
  const isOpen = state.mail.unfolded.includes(id);
  const detail = state.mail.details[id];
  const body = !isOpen ? '' : detail?.isLoaded
    ? renderFiles(state, id, detail) + renderPictures(state, id, detail) + renderMessageText(state, id, detail) + renderRest(detail, id)
    : note(detail?.message ? 'Could not load the full message.' : 'Loading the full message…', detail?.message ? retryDetail(id) : '')
      + (excerpt ? `<div class="mail-thread-preview"><strong>Preview</strong>${renderMessageText(state, id, { text: excerpt })}</div>` : '');
  return `
    <article class="past-mail ${isMine ? 'is-mine' : ''}" data-key="${escapeHtml(id)}">
      <button type="button" data-action="mail-unfold" data-id="${escapeHtml(id)}" aria-expanded="${isOpen}">
        <span class="mail-thread-toggle">${messageByline(message, isLatest)}${iconSvg('down', 14)}</span>
        ${isOpen ? '' : `<span class="past-line">${escapeHtml(excerpt)}</span>`}
      </button>
      ${body}
    </article>`;
}

/** Whether the open message is the newest of a conversation of several. */
const isNewestHere = (detail, item) => {
  const others = (detail?.conversation || []).filter(({ id }) => id !== item.id);
  return others.length > 0 && others.every(({ at }) => !(at > item.publishedAt));
};

/** `Monday 14 December, 08:12, ines@marsh.example to home@marlow.example`. A name cannot hide the address. HTML. */
export function mailSubline(state, item) {
  const detail = state.mail.details[item.id];
  const from = detail?.from?.address || /<([^<>]+)>$/.exec(item.author)?.[1] || '';
  const to = (detail?.to || []).map(({ name, address }) => address || name).filter(Boolean);
  const when = `${isNewestHere(detail, item) ? `${latestMark()} ` : ''}${renderTime(item.publishedAt, { form: 'full' })}`;
  if (relayAddresses(detail, item).length) return [when, relayAddresses(detail, item).includes(from) ? '' : escapeHtml(from)].filter(Boolean).join(', ');
  const who = to.length ? `to ${to[0]}${to.length + (detail.cc?.length || 0) > 1 ? ` and ${to.length + (detail.cc?.length || 0) - 1} more` : ''}` : '';
  return [when, escapeHtml([from, who].filter(Boolean).join(' '))].filter(Boolean).join(', ');
}

const isRelay = (address) => /@privaterelay\.appleid\.com$/i.test(address || '');
function relayAddresses(detail, item) {
  const from = detail?.from?.address || /<([^<>]+)>$/.exec(item.author)?.[1] || item.author;
  return [...new Set([...(detail?.relayAddresses || []), ...[from, ...(detail?.to || []).map(({ address }) => address)].filter(isRelay)])];
}
