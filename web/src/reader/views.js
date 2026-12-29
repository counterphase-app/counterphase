import { renderTime } from '../shared/itemTime.js';
import { ageOf, renderAge } from '../shared/series.js';
import { renderSmartActions, renderTranslated } from '../places/mail/smartActions.js';
import { summaryButton } from './summaryControl.js';
import { aiMark } from '../shared/aiMark.js';
import { renderRouteMailReader } from '../design/mail.js';
import { mailKind, newsletterEdition } from '../places/mail/kinds.js';
import { renderMailCommands } from '../places/mail/commands.js';
import { renderEpisodeQueue } from '../player/tools.js';
import { renderAiSummary } from './aiSummary.js';
import { canShowSummary } from './openedSummary.js';
import { renderArticleReaderHeading, renderNewsletterReaderHeading, renderRouteFeedReader, renderVideoReaderHeading } from '../design/feed.js';
import { designSurface } from '../design/production.js';
import { feedPublisher, supportedFeedSummary } from '../places/feed/row-copy.js';
import { distinctAuthorOf, favouriteSet, favouriteTargetOf, foldName, matchingFavouriteOf } from '../places/feed/tiers.js';
import { creatorName } from '../shared/showName.js';
import { isSafeExternalHref } from '../shared/html.js';
import { renderAskDock, renderReaderAskDock } from '../places/ask/dock.js';
import { feedTitle } from '../shared/importance.js';
import { isFeedItem } from '../places/feed/edition.js';
import { isGrokX } from '../shared/xPost.js';
import { renderXPost } from './xPost.js';
import { renderMore } from './more.js';
import { isNetworkPost, renderPostCard } from './postCard.js';
import { renderMailDetail } from '../places/mail/demoViews.js';
import { renderAnswer, renderWriting } from '../places/mail/compose.js';
import { hidesOwnHeading, leadingLine, mailSubline, renderServerMail, sameWords, showsSenderHtml } from '../places/mail/message.js';
import { renderSenderMark } from '../places/mail/rows.js';
import { mailFeel, renderMailVoice } from '../places/mail/voice.js';
import { eventTime, renderEvent, senderName } from '../places/mail/views.js';
import { renderItemNotes } from '../places/saved/itemNotes.js';
import { renderAddedBy, renderNoteEditorDetail, renderReadOnlyNoteDetail } from '../places/saved/views.js';
import { renderPodcastDetail } from '../player/demoViews.js';
import { renderEpisodeDetail, renderEpisodePlayer, rowDetail, renderPostDetail, renderVideo, renderVideoDetail } from '../player/views.js';
import { escapeHtml } from '../shared/html.js';
import { brandMarkSvg, iconSvg } from '../shared/icons.js';
import { renderFeel } from '../shared/moreLess/views.js';
import { itemType, linkOnlyPost, videoService } from '../shared/itemType.js';
import { renderAvatar } from '../shared/parts.js';
import { renderAccountMark } from '../shared/identity.js';
import { articleOf, focusButton, isArticle, isWholeArticle, linkOf, renderArticle, renderArticleNews, renderArticleText, renderLinkedArticle } from './article.js';
import { renderCommands } from './commands.js';
import { renderReaderQuickActions } from '../places/feed/quickActions.js';
import { renderArticleHighlightDownload } from './highlights/views.js';
import { readingLength } from './length.js';
import { lookClasses } from './look.js';
import { renderReaderPicture, renderThumb } from './pictures.js';
import { renderCatchUpKept, renderCatchUpReading } from '../places/feed/catchUpView.js';


/** Opened from the Brief: a labelled way back to the same place in it (Test 7, B7). Esc and browser Back do the same. */
const backToBrief = (more = '') => `<button type="button" class="b back back-pill is-brief" ${more} data-action="back-to-brief" title="Back to Brief (Esc)">${iconSvg('back', 17)}<span>Back to Brief</span></button>`;

export function renderFeedPreview(state) {
  const item = state.selectedItem;
  if (state.section === 'feed' && isFeedItem(item || {}) && state.visibleItems.some(({ id }) => id === item.id)) {
    return renderReader(state, { editorial: true });
  }
  return renderCatchUpKept(state) || renderEmptyPane(state);
}

/** Where list and reader sit side by side, the reader pane is always drawn, also with nothing selected. */
function renderEmptyPane(state) {
  // Listen & watch, Read and Social are Feed's lists too: without the pane the right side would be blank.
  if (!state.isServerMode || state.focus?.isOpen || !['feed', 'reading', 'podcast', 'video', 'social', 'mail', 'saved'].includes(state.section)) return '';
  return designSurface(state, `<article class="rd" aria-label="Open item">
    <div class="reader-empty">${brandMarkSvg(28)}<p>Select an item to open it here.</p></div>
  </article>`, 'route-empty-reader detail-col is-empty');
}

export function renderReader(state, { editorial = false } = {}) {
  // Only one of them has the text and the video.
  if (state.focus?.isOpen) return '';
  if (state.section === 'settings' || state.section === 'progress' || state.section === 'agents' || state.section === 'what-it-does' || (state.isLiveMode && state.live?.status === 'disconnected')) return '';
  const selected = state.selectedItem;
  const feed = Boolean(selected && isFeedItem(selected));
  const type = feed ? (isNetworkPost(selected) ? 'post' : itemType(selected)) : null;
  const item = (type === 'video' || type === 'podcast') && selected.kind !== type
    ? { ...selected, kind: type } : selected;
  const inlineForward = item && state.mail.drafts[state.mail.writing]?.draft.forward?.origin === item.id;
  if (state.section === 'mail' && state.mail.writing && !inlineForward) return renderWriting(state, state.mail.writing);
  const expandedId = state.section === 'mail' && state.mail.expanded;
  const expanded = expandedId && state.mail.drafts[expandedId];
  if (expanded && (!item || expanded.draft.reply?.id === item.id)) {
    return renderWriting(state, expandedId, { expandedReply: true });
  }
  if (item?.mail?.writing) return renderWriting(state, item.id);
  if (!item) {
    if (state.isServerMode && state.section === 'saved') return renderEmptyPane(state);
    return `
      <section class="detail-col is-empty" aria-label="Open item">
        <div class="reader-empty">${brandMarkSvg(28)}<p>Select an item to open it here.</p></div>
      </section>
    `;
  }
  const isMail = item.kind === 'mail';
  const answer = isMailbox(state, item) ? renderAnswer(state, item)
    : feed && state.server?.ask && !item.private && !item.localLabel?.localOnly && !state.isReadOnly
      ? renderAskDock(state, item)
      : '';
  if (isMailbox(state, item) && ['mail', 'saved'].includes(state.section)) return renderDesignedMail(state, item, answer);
  const phoneDock = !answer && feed ? `<div class="reply-dock phone-reader-dock" aria-label="Item actions"><div class="reply-dock-field">
    <button type="button" class="btn" data-action="toggle-panel">${iconSvg('panel', 16)}<span>Panel</span></button>
  </div></div>` : '';
  const hasEpisodePlayer = feed && state.isServerMode && item.kind === 'podcast' && item.media?.url;
  if (state.isServerMode && feed && (['feed', 'saved'].includes(state.section) || type === 'post')) {
    return renderDesignedReader(state, item, type, hasEpisodePlayer, editorial);
  }
  const hasTitle = !hasEpisodePlayer && !isMail && item.kind !== 'note' && (item.kind !== 'social' || Boolean(linkOnlyPost(item)));
  return `
    <section class="detail-col ${editorial ? 'feed-preview' : ''} kind-${item.kind} ${feed ? `typed-reader type-${type}` : ''} ${answer ? 'has-reply-dock' : phoneDock ? 'has-phone-reader-dock' : ''} ${isWholeArticle(state, item) ? 'has-article' : ''}" aria-label="Open item">
      ${item.kind === 'video' ? '' : renderToolbar(state, item, feed)}
      <div tabindex="-1" class="reader-in ${state.readerScale === 'large' ? 'is-large' : ''} ${lookClasses(state)}${state.look.font ? " has-font-choice" : ""}">
        ${isMail ? renderMailHeading(state, item) : ''}
        ${renderVideo(state, item)}
        ${hasEpisodePlayer ? renderEpisodePlayer(state, item) : ''}
        ${feed && item.kind !== 'social' && !hasEpisodePlayer ? `<p class="reader-type">${item.kind === 'video' ? '<strong>Video</strong> · ' : ''}${escapeHtml([item.kind === 'reading' ? item.sourceLabel : item.kind === 'video' ? '' : 'Podcast', item.kind === 'video' ? videoService(item.sourceUrl) || item.sourceLabel : '', item.kind === 'video' ? rowDetail(item) : ''].filter(Boolean).join(' · '))} · ${itemTimeWords(item)}</p>` : ''}
        ${hasTitle ? `<h1 class="detail-title" dir="auto">${escapeHtml(linkOnlyPost(item) ? feedTitle({ ...item, title: linkOnlyPost(item) }) : feed ? feedTitle(item) : item.title)}</h1>` : ''}
        ${feed && item.kind !== 'video' && !hasEpisodePlayer && !isGrokX(item) ? `<div class="reader-from article-byline">
          ${item.kind === 'reading' ? '' : renderReaderMark(state, item)}
          <div><b class="detail-author" dir="auto">${escapeHtml(creatorName(item) || item.sourceLabel)}</b><span class="detail-sub" dir="auto">${item.kind === 'reading' ? '<strong class="reader-article-type">Article</strong>' : ''}${item.kind === 'social' ? subline(item) : item.kind === 'reading' && !isArticle(item) && rowDetail(item) ? escapeHtml(` · ${rowDetail(item)}`) : ''}</span></div>
        </div>` : ''}
        ${item.kind === 'video' ? renderToolbar(state, item, feed) : ''}
        ${renderAiSummary(state, item)}
        ${item.kind !== 'note' && !state.isReadOnly && state.items.some(({ id }) => id === item.id) ? renderItemNotes(item, state.shortcuts) : ''}
        ${feed && item.kind === 'reading' ? renderReaderPicture(item, articleOf(state, item)) : ''}
        ${renderAddedBy(item)}
        ${renderFeel(state, item, { ...(isMailbox(state, item) ? mailFeel(state, item) : isGrokX(item) ? { reason: '' } : {}), isOffered: Boolean(item.hiddenBy) })}
        ${item.kind === 'video' ? '' : renderVoice(state, item)}
        ${feed || item.kind === 'social' ? '' : renderReaderPicture(item, articleOf(state, item))}
        ${renderBody(state, item, hasEpisodePlayer)}
        ${item.kind === 'social' && !item.extra?.warning ? renderReaderPicture(item) : ''}
        ${renderArticleHighlightDownload(state, item)}
        ${renderMore(state, item)}
        ${state.isServerMode && state.section === 'feed' ? '' : renderNext(state, item)}
      </div>
      ${answer ? `<div class="reply-dock" aria-label="Reply and actions">${answer}</div>` : phoneDock}
    </section>
  `;
}

function renderDesignedMail(state, item, dock) {
  const id = escapeHtml(item.id);
  const button = (action, icon, label, key, { isOn } = {}) =>
    `<button type="button" class="b${isOn ? ' on' : ''}${action === 'later' ? ' desk' : ''}" data-action="${action}" data-id="${id}" data-toolbar-icon="${icon}" data-toolbar-key="${escapeHtml(key)}"${isOn !== undefined ? ` aria-pressed="${Boolean(isOn)}"` : ''} title="${label} (${escapeHtml(key)})">${iconSvg(icon, 17)}${label}</button>`;
  const toolbar = (state.fromBrief ? backToBrief('data-toolbar-keep') : `<button type="button" class="ib back back-pill" data-toolbar-keep aria-label="Back to Mail" data-action="close-detail">${iconSvg('back', 20)}</button>`)
    + (state.isReadOnly ? '' : renderMailCommands(state, item, button, true));
  const kind = mailKind(item);
  const composing = state.mail.details[item.id]?.answer || state.mail.opening === item.id;
  const ask = composing || dock ? '' : renderReaderAskDock(state, item);
  const reply = dock ? `<div class="reply-dock">${dock}</div>` : '';
  const news = kind === 'newsletter';
  const detail = state.mail.details[item.id];
  // A newsletter's masthead says the edition when it is known and the day it came; the addresses are in the menu.
  const edition = news ? newsletterEdition({ ...item, body: detail?.text || item.body }) : '';
  const byline = news
    ? `${edition ? `<span>${escapeHtml(edition)}</span>` : ''}<span>${renderTime(item.publishedAt, { form: 'full' })}</span>`
    : mailSubline(state, item);
  const message = detail?.isLoaded ? { ...detail, displayCategory: news ? 'newsletter' : detail.displayCategory } : { text: item.body, ...(news ? { displayCategory: 'newsletter' } : {}) };
  const senderHtml = news && showsSenderHtml(state, item.id, message);
  return designSurface(state, renderRouteMailReader({
    kind: kind === 'delivery' ? 'parcel' : news ? 'news' : 'person',
    toolbar, subject: item.title, mark: renderSenderMark(item, true), sender: senderName(item),
    byline, sheet: senderHtml ? 'is-sender-html' : news ? 'is-text' : '',
    // The title is said once. A heading in the sender's page that repeats it is hidden there (html-document.mjs). When
    // the page begins with the same words in plain text, this title gives way and stays for screen readers.
    hidesTitle: senderHtml && !hidesOwnHeading(state, item.id, message) && sameWords(leadingLine(message), item.title), aiSummary: renderAiSummary(state, item) + renderSmartActions(state, item), notes: state.isReadOnly ? '' : renderItemNotes(item, state.shortcuts), account: renderAccountMark(state, item), content: renderServerMail(state, item, true), more: renderMore(state, item), dock: reply + ask,
    readingClass: `${state.readerScale === 'large' ? 'is-large' : ''} ${lookClasses(state)}${state.look.font === 'sans' ? ' letters-sans' : ''}`,
  }), 'route-mail-reader detail-col kind-mail');
}

function renderFavouriteButton(state, { name, isFav, action, id }) {
  if (state.isReadOnly || !name) return '';
  const escaped = escapeHtml(name);
  const label = isFav ? `Remove ${name} from favourites` : `Add ${name} to favourites`;
  return `<button type="button" class="fvb${isFav ? ' on' : ''}" data-action="${action}" data-id="${id}" data-name="${escaped}" aria-pressed="${Boolean(isFav)}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">${iconSvg(isFav ? 'starFill' : 'star', 15)}${isFav ? '<span>Favourite</span>' : ''}</button>`;
}

function renderPostFavouriteButton(state, item, publisher = '') {
  const favs = favouriteSet(state.feed?.favourites);
  const target = favouriteTargetOf(item) || publisher;
  const matched = matchingFavouriteOf(item, state.feed?.favourites);
  const isFav = Boolean(matched || (target && favs.has(foldName(target))) || item.personFavourite);
  return renderFavouriteButton(state, { name: matched || target, isFav, action: 'star-source', id: escapeHtml(item.id) });
}

function renderDesignedReader(state, item, type, hasPlayer, editorial) {
  const id = escapeHtml(item.id);
  const age = ageOf(item, 'full');
  const publisher = feedPublisher(item, type);
  const mark = type === 'video' ? renderReaderMark(state, { ...item, kind: 'video' }) : renderAvatar(state, { ...item, kind: 'reading' }, type === 'newsletter' ? 'mlg' : 'medium');
  const more = !state.isReadOnly
    ? `<button type="button" class="ib" data-action="open-menu" data-menu="item" data-id="${id}"${state.felt?.[item.id] ? ' data-felt' : ''} aria-haspopup="menu" aria-label="More actions">${iconSvg('dots', 17)}</button>` : '';
  const back = state.fromBrief ? backToBrief() : `<button type="button" class="ib back back-pill" aria-label="Back to Feed" data-action="close-detail">${iconSvg('back', 18)}</button>`;
  // A Grok summary has its own link in the card, only to a real X post: never to an address that only looks like X.
  const hasOriginal = !isGrokX(item) && isSafeExternalHref(item.sourceUrl);
  const address = hasOriginal ? escapeHtml(item.sourceUrl) : '';
  const out = 'target="_blank" rel="noopener noreferrer"';
  // Every kind has its way to the browser in the top row. An article also has the site shown here, as "Website".
  const ways = !hasOriginal ? ''
    : videoService(item.sourceUrl) ? `<a class="ib push source-link-pill" data-open-browser href="${address}" ${out} aria-label="Open original" title="Open original">${iconSvg('external', 19)}</a>`
      : type === 'post' ? `<a class="b push source-link-pill" data-open-browser href="${address}" ${out} aria-label="Open in browser" title="Open in browser">${iconSvg('external', 17)}<span class="open-browser-words">Open in browser</span></a>`
        : `<a class="b push source-link-pill" data-link-original href="${address}" ${out} title="Show the website here">${iconSvg('external', 17)}Website</a><a class="ib open-browser-pill" data-open-browser href="${address}" ${out} aria-label="Open in browser" title="Open in browser">${iconSvg('popout', 19)}</a>`;
  const toolbar = `<div class="bar tbr" data-reader-toolbar role="group" aria-label="Item actions">
    ${back}
    ${summaryButton(state, item, { keep: type === 'article' || type === 'newsletter' ? 'wide' : false })}
    ${state.isReadOnly ? '' : `<button type="button" class="b${item.saved ? ' on' : ''}" data-action="save" data-id="${id}" aria-label="${item.saved ? 'Remove from Saved' : 'Save'}" aria-pressed="${Boolean(item.saved)}">${iconSvg(item.saved ? 'savedFill' : 'saved', 17)}${item.saved ? 'Saved' : 'Save'}</button>`}
    ${renderReaderQuickActions(state, item, 'b', { wishes: false })}
    ${focusButton(state, item, 'b')}
    ${more}
    ${ways}
    </div>`;
  const title = feedTitle(item);
  const heading = { title, live: true, mark };
  const favs = favouriteSet(state.feed?.favourites);
  const sourceFavButton = renderFavouriteButton(state, {
    name: publisher, isFav: Boolean(publisher && favs.has(foldName(publisher))), action: 'star-source', id,
  });
  const distinctAuthor = distinctAuthorOf(item);
  const authorFavButton = distinctAuthor ? renderFavouriteButton(state, {
    name: distinctAuthor, isFav: Boolean(favs.has(foldName(distinctAuthor)) || item.personFavourite), action: 'star-author', id,
  }) : '';
  // The AI summary block replaces the old "In short" for episodes and videos: one summary, at the top, marked.
  const summary = '';
  const body = type === 'video'
    ? renderVideoDetail(state, item, { summary, original: false, designed: true })
    : type === 'podcast' ? summary + renderEpisodeDetail(state, item, { hasPlayer: !hasPlayer, original: false, designed: true })
      : type === 'post' ? renderLinkedArticle(state, item, { hasCard: true })
        : renderReaderPicture(item, articleOf(state, item), { designed: true }) + renderArticleText(state, item, { designed: true }) + renderArticleNews(state, item);
  let intro;
  switch (type) {
    case 'video':
      // Its actions are in the toolbar at the top like every other reader (Marc, Test 7), not in the channel row.
      intro = renderVideoReaderHeading({ ...heading, channel: publisher, favButton: sourceFavButton,
        type: { kind: type, label: 'Video', icon: iconSvg('video', 16) },
        facts: [videoService(item.sourceUrl), rowDetail(item), age].filter(Boolean) });
      break;
    case 'newsletter':
      intro = renderNewsletterReaderHeading({ ...heading, publisher, favButton: sourceFavButton, details: [item.extra?.edition, age].filter(Boolean), author: distinctAuthor, authorFavButton });
      break;
    case 'podcast':
      intro = hasPlayer ? renderEpisodePlayer(state, item, { designed: true })
        : renderArticleReaderHeading({ ...heading, publisher, favButton: sourceFavButton, age, author: distinctAuthor, authorFavButton });
      break;
    case 'post':
      intro = renderPostCard(state, item, { avatar: renderReaderMark(state, item), favButton: renderPostFavouriteButton(state, item, publisher) });
      break;
    default:
      intro = renderArticleReaderHeading({ ...heading, publisher, favButton: sourceFavButton, age,
        type: { kind: type, label: 'Article', icon: iconSvg('reading', 16) },
        author: distinctAuthor, authorFavButton,
        facts: [readingLength(item)].filter(Boolean) });
  }
  const translated = renderTranslated(state, item);
  const shownBody = translated ? (['video', 'podcast', 'post'].includes(type) ? translated + body : translated) : body;
  const itemNotes = !state.isReadOnly && state.items.some((one) => one.id === item.id) ? renderItemNotes(item, state.shortcuts) : '';
  // A post is as short as its summary would be.
  const caught = renderCatchUpReading(state, item);
  const content = intro + (type === 'post' && !linkOnlyPost(item) ? '' : renderAiSummary(state, item)) + caught + renderSmartActions(state, item) + itemNotes + shownBody + renderAddedBy(item) + renderFeel(state, item, { isOffered: Boolean(item.hiddenBy) })
    + renderArticleHighlightDownload(state, item) + renderMore(state, item);
  return designSurface(state, renderRouteFeedReader({
    type, toolbar, content,
    beforeStage: '',
    stage: type === 'video' ? renderVideo(state, item, { designed: true }) : '',
    dock: (hasPlayer && !state.isReadOnly && state.podcast.currentId !== item.id ? `<div class="qrow w">${renderEpisodeQueue(state, item, true)}</div>` : '') + renderReaderAskDock(state, item),
    readingClass: `${state.readerScale === 'large' ? 'is-large' : ''} ${lookClasses(state)}${state.look.font ? ' has-font-choice' : ''}`,
  }), `route-feed-reader detail-col typed-reader type-${type} kind-${item.kind}${editorial ? ' feed-preview' : ''}${caught.includes('cu-chapters') ? ' has-catch-up-chapters' : ''}`);
}

function renderToolbar(state, item, feed) {
  return `
    <div class="reader-toolbar">
      <div class="reader-back"><button type="button" class="back-pill" aria-label="${state.fromBrief ? 'Back to Brief' : escapeHtml(`Back to ${state.place.label}`)}" data-action="${state.fromBrief ? 'back-to-brief' : 'close-detail'}">${iconSvg('back', 16)}<span>${state.fromBrief ? 'Brief' : escapeHtml(state.place.label)}</span></button></div>
      <header class="reader-head">
        ${item.kind === 'mail' || (feed && item.kind !== 'video') || isGrokX(item) ? '' : `<div class="reader-from">
          ${item.kind === 'video' ? renderReaderMark(state, item) : renderAvatar(state, item, 'medium')}
          <div><b class="detail-author">${escapeHtml(creatorName(item) || item.sourceLabel)}</b>${item.kind === 'video' ? '' : `<span class="detail-sub">${subline(item)}</span>`}</div>
        </div>`}
        ${renderCommands(state, item)}
    </header>
    </div>`;
}

function renderMailHeading(state, item) {
  return `
    <div class="mail-reading-head">
      <h1 class="detail-title mail-subject">${escapeHtml(item.title)}</h1>
      <div class="reader-from">
        ${renderSenderMark(item)}
        <div><b class="detail-author">${escapeHtml(senderName(item))}</b><span class="detail-sub">${isMailbox(state, item) ? mailSubline(state, item) : subline(item)}</span></div>
      </div>
    </div>`;
}

function renderReaderMark(state, item) {
  if (!item.private && item.extra?.avatar && ['video', 'social'].includes(item.kind)) {
    const id = escapeHtml(item.id);
    return `<span class="avatar reader-person-mark" data-picture="${id}" data-size="small" data-part="avatar" data-key="reader-avatar-${id}" data-kept aria-hidden="true">${escapeHtml(item.avatarInitials || '')}</span>`;
  }
  if (item.kind !== 'video') return renderAvatar(state, item, item.kind === 'social' ? 'large' : 'medium');
  // A platform favicon does not identify the channel.
  return renderAvatar(state, { ...item, kind: 'social' }, 'medium');
}

const isMailbox = (state, item) => state.isServerMode && item.kind === 'mail';

/** Its own time in full, or the words it came with when it has none (an appointment, the demo). HTML. */
const itemTimeWords = (item) => (eventTime(item) ? escapeHtml(eventTime(item)) : renderAge(item, 'full') || escapeHtml(item.timestampLabel || ''));

/** Who, where from and when. HTML. */
const subline = (item) => [...[item.authorHandle || item.extra?.handle, item.sourceLabel === creatorName(item) ? '' : item.sourceLabel].map((word) => escapeHtml(word || '')), itemTimeWords(item)].filter(Boolean).join(' · ');

/** What it says in short. An AI made this, so a private item has none. */
function renderVoice(state, item) {
  if (item.private || item.localLabel?.localOnly || isGrokX(item) || item.kind === 'social') return '';
  // With the server, the AI summary block at the top says it once.
  if (state.isServerMode && canShowSummary(item)) return '';
  if (isMailbox(state, item)) return renderMailVoice(state, item);
  const gist = state.isServerMode ? supportedFeedSummary(item) : item.gist;
  const hasSummary = Boolean(gist) && !['mail', 'note', 'event'].includes(item.kind);
  // Feed excerpts are the publisher's own words and already open the text below.
  if (!hasSummary || (state.isServerMode && item.kind === 'reading')) return '';
  return `
    <section class="voice-box" aria-label="Counterphase summary">
      <div class="voice-box-head"><div>${['podcast', 'video'].includes(item.kind) ? `<h2>${aiMark()}<span>In short</span></h2>` : ''}<p>${['podcast', 'video'].includes(item.kind) ? '' : aiMark()}${escapeHtml(gist)}</p></div></div>
    </section>`;
}

function renderBody(state, item, hasEpisodePlayer) {
  switch (item.kind) {
    case 'podcast': return state.isServerMode ? renderEpisodeDetail(state, item, { hasPlayer: !hasEpisodePlayer }) : renderPodcastDetail(state, item);
    case 'mail': return state.isServerMode ? renderServerMail(state, item) : renderMailDetail(state, item);
    case 'event': return renderEvent(item);
    case 'video': return renderVideoDetail(state, item, { summary: renderVoice(state, item) });
    case 'social': return isGrokX(item) ? renderXPost(state, item, { surface: 'reader', favButton: renderPostFavouriteButton(state, item) }) : linkOnlyPost(item) ? '' : renderPostDetail(item);
    case 'note': return state.isReadOnly ? renderReadOnlyNoteDetail(state, item) : renderNoteEditorDetail(state, item);
    default: return renderArticle(state, item);
  }
}

/** The end of one item leads to the next of the same list. */
function renderNext(state, item) {
  const list = state.visibleItems;
  const next = list[list.findIndex(({ id }) => id === item.id) + 1];
  if (!next || next.id === item.id || item.kind === 'note' || !list.some(({ id }) => id === item.id)) return '';
  return `
    <button type="button" class="next-card" data-action="select-item" data-id="${escapeHtml(next.id)}">
      ${renderThumb(next) || renderAvatar(state, next, 'medium')}<span><em>Next</em><b>${escapeHtml(next.title)}</b></span>${iconSvg('forward', 17)}
    </button>`;
}
