import { when } from '../shared/itemTime.js';
import { markedOverview } from '../shared/aiMark.js';
import { renderDesignList } from './layout.js';
import { renderList } from './rows.js';
import { escapeHtml } from '../shared/html.js';
import { iconSvg } from '../shared/icons.js';

export function renderNewsletterLeadCard({
  selected,
  openLabel,
  cover,
  sourceLogo,
  title,
  kind,
  source,
  age,
  summary,
  action,
  deadline,
  bookmarked,
  saveLabel,
}) {
  return `<li class="${selected ? "pc k-newsletter hero on" : "pc k-newsletter hero "}">
<button class="pim" aria-label="${escapeHtml(openLabel)}"><img class="pi" src="${escapeHtml(cover)}" alt=""></button>
<div class="pcb">
<div class="pch"><img class="lgo" src="${escapeHtml(sourceLogo)}" alt="">
<div style="min-width: 0px; flex: 1 1 0%;">
<button class="open">
<h3>${escapeHtml(title)}</h3></button><span class="meta"><span class="c-newsletter"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"><path d="M4 10.5V20h16v-9.500M4 10.500l8 5 8-5M7 12V4h10v8M10 7.500h4"></path></svg></span><b>${escapeHtml(kind)}</b><span class="who">${escapeHtml(source)}</span><span>${when(age)}</span></span></div></div><p class="pwy">${escapeHtml(summary)}</p>
<div class="pca">
<button class="b p">${escapeHtml(action)}</button><span class="due">${escapeHtml(deadline)}</span><span class="push"></span>
<button class="${bookmarked ? "ib on" : "ib "}" aria-label="${escapeHtml(saveLabel)}"><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" style="fill: none;"><path d="M7 4h10v16l-5-4-5 4z"></path></svg></button></div></div></li>`;
}

export function renderPostLeadCard({ selected, openLabel, cover, sourceLogo, title, kind, source, age, summary, action, bookmarked, saveLabel }) {
  return `<li class="${selected ? "pc k-post half on" : "pc k-post half "}">
<button class="pim" aria-label="${escapeHtml(openLabel)}"><img class="pi" src="${escapeHtml(cover)}" alt=""></button>
<div class="pcb">
<div class="pch"><img class="lgo" src="${escapeHtml(sourceLogo)}" alt="">
<div style="min-width: 0px; flex: 1 1 0%;">
<button class="open">
<h3>${escapeHtml(title)}</h3></button><span class="meta"><span class="c-post"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"><path d="M4 5.500h16v10.500H12l-4.500 4v-4H4zM8 9.500h8M8 12.500h5"></path></svg></span><b>${escapeHtml(kind)}</b><span class="who">${escapeHtml(source)}</span><span>${when(age)}</span></span></div></div><p class="pwy">${escapeHtml(summary)}</p>
<div class="pca">
<button class="b p">${escapeHtml(action)}</button><span class="push"></span>
<button class="${bookmarked ? "ib on" : "ib "}" aria-label="${escapeHtml(saveLabel)}"><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" style="fill: currentcolor;"><path d="M7 4h10v16l-5-4-5 4z"></path></svg></button></div></div></li>`;
}

export function renderPodcastLeadCard({ selected, openLabel, cover, sourceLogo, title, kind, source, age, summary, action, bookmarked, saveLabel }) {
  return `<li class="${selected ? "pc k-podcast half on" : "pc k-podcast half "}">
<div class="pim pdm" style="background: rgb(44, 30, 87);">
<button class="cvr" aria-label="${escapeHtml(openLabel)}"><img class="pi" src="${escapeHtml(cover)}" alt=""></button><span class="wvb" aria-hidden="true"></span></div>
<div class="pcb">
<div class="pch"><img class="lgo" src="${escapeHtml(sourceLogo)}" alt="">
<div style="min-width: 0px; flex: 1 1 0%;">
<button class="open">
<h3>${escapeHtml(title)}</h3></button><span class="meta"><span class="c-podcast"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"><path d="M12 7a2.500 2.500 0 0 1 2.500 2.500v4a2.500 2.500 0 0 1-5 0v-4A2.500 2.500 0 0 1 12 7zM5.800 15.500a7.500 7.500 0 1 1 12.400 0M12 16v4.500"></path></svg></span><b>${escapeHtml(kind)}</b><span class="who">${escapeHtml(source)}</span><span>${when(age)}</span></span></div></div><p class="pwy">${escapeHtml(summary)}</p>
<div class="pca">
<button class="b p">${escapeHtml(action)}</button><span class="push"></span>
<button class="${bookmarked ? "ib on" : "ib "}" aria-label="${escapeHtml(saveLabel)}"><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" style="fill: none;"><path d="M7 4h10v16l-5-4-5 4z"></path></svg></button></div></div></li>`;
}

export function renderIllustratedArticleRow({
  selected,
  publisherLogo,
  publisher,
  age,
  title,
  summary,
  kind,
  readingTime,
  actionLabel,
  thumbnail,
  actionLabel2,
}) {
  return `<li class="${selected ? "it k-article on tyr" : "it k-article  tyr"}">
<div class="rr a">
<div class="rx">
<button class="open"><span class="src1"><img class="fav" src="${escapeHtml(publisherLogo)}" alt=""><b>${escapeHtml(publisher)}</b><span>${when(age)}</span></span>
<h3>${escapeHtml(title)}</h3><p>${escapeHtml(summary)}</p><span class="src1 b2"><span class="ty1 c-article"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"><path d="M6 3.500h9l3.500 3.500v13.500H6zM9 10h6.500M9 13.500h6.500M9 17h4"></path></svg><b>${escapeHtml(kind)}</b></span><span>${escapeHtml(readingTime)}</span></span></button></div>
<button class="tha" aria-label="${escapeHtml(actionLabel)}"><img class="pi" src="${escapeHtml(thumbnail)}" alt=""></button>
<button class="ib sv2" aria-label="${escapeHtml(actionLabel2)}"><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" style="fill: none;"><path d="M7 4h10v16l-5-4-5 4z"></path></svg></button></div></li>`;
}

export function renderTalkRow({
  selected,
  openLabel,
  thumbnail,
  duration,
  kind,
  text2,
  title,
  channelLogo,
  channel,
  detail,
  buttonLabel,
  buttonLabel2,
  saveLabel,
}) {
  return `<li class="${selected ? "it k-video on tyr" : "it k-video  tyr"}">
<div class="rr v">
<button class="thv" aria-label="${escapeHtml(openLabel)}"><img class="pi" src="${escapeHtml(thumbnail)}" alt=""><span class="tri" aria-hidden="true"><svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5l11 7-11 7z"></path></svg></span><span class="du">${escapeHtml(duration)}</span></button>
<div class="rx">
<button class="open"><span class="src1"><span class="ty1 c-video"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"><path d="M6 5.500h12a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-7a3 3 0 0 1 3-3zM10.200 9.300l4.800 2.700-4.800 2.700z"></path></svg><b>${escapeHtml(kind)}</b></span><span></span><span>${escapeHtml(text2)}</span></span>
<h3>${escapeHtml(title)}</h3><span class="src1 ch1"><img class="fav rd1" src="${escapeHtml(channelLogo)}" alt=""><b>${escapeHtml(channel)}</b></span></button>
<div class="row alt1"><span class="sm mute">${escapeHtml(detail)}</span>
<button class="lnk">${escapeHtml(buttonLabel)}</button>
<button class="lnk">${escapeHtml(buttonLabel2)}</button></div></div>
<button class="ib sv2" aria-label="${escapeHtml(saveLabel)}"><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" style="fill: currentcolor;"><path d="M7 4h10v16l-5-4-5 4z"></path></svg></button></div></li>`;
}

export function renderRelatedArticleRow({ selected, publisherLogo, publisher, age, title, summary, kind, readingTime, relationship, actionLabel }) {
  return `<li class="${selected ? "it k-article on tyr" : "it k-article  tyr"}">
<div class="rr a">
<div class="rx">
<button class="open"><span class="src1"><img class="fav" src="${escapeHtml(publisherLogo)}" alt=""><b>${escapeHtml(publisher)}</b><span>${when(age)}</span></span>
<h3>${escapeHtml(title)}</h3><p>${escapeHtml(summary)}</p><span class="src1 b2"><span class="ty1 c-article"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"><path d="M6 3.500h9l3.500 3.500v13.500H6zM9 10h6.500M9 13.500h6.500M9 17h4"></path></svg><b>${escapeHtml(kind)}</b></span><span>${escapeHtml(readingTime)}</span></span></button><p style="font-weight: 500;">${escapeHtml(relationship)}</p></div>
<button class="ib sv2" aria-label="${escapeHtml(actionLabel)}"><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" style="fill: none;"><path d="M7 4h10v16l-5-4-5 4z"></path></svg></button></div></li>`;
}

export function renderArticleContent({ mark, publisher, age, title, summary, type, readingTime, reason = '' }) {
  return `<span class="src1">${mark}${publisher ? `<b>${escapeHtml(publisher)}</b>` : ''}${age ? `<span>${when(age)}</span>` : ''}</span>
<h3>${escapeHtml(title)}</h3>${markedOverview(summary, 'p')}<span class="src1 b2">${type}${readingTime ? `<span>${escapeHtml(readingTime)}</span>` : ''}</span>${reason}`;
}

export function renderArticleRow({ selected, publisherLogo, publisher, age, title, summary, kind, readingTime, actionLabel }) {
  return `<li class="${selected ? "it k-article on tyr" : "it k-article  tyr"}">
<div class="rr a">
<div class="rx">
<button class="open">${renderArticleContent({
  mark: `<img class="fav" src="${escapeHtml(publisherLogo)}" alt="">`,
  publisher, age, title, summary, readingTime,
  type: `<span class="ty1 c-article"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"><path d="M6 3.500h9l3.500 3.500v13.500H6zM9 10h6.500M9 13.500h6.500M9 17h4"></path></svg><b>${escapeHtml(kind)}</b></span>`,
})}</button></div>
<button class="ib sv2" aria-label="${escapeHtml(actionLabel)}"><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" style="fill: none;"><path d="M7 4h10v16l-5-4-5 4z"></path></svg></button></div></li>`;
}

export function renderVideoRow({ selected, openLabel, thumbnail, duration, kind, text2, text3, title, channelLogo, channel, saveLabel }) {
  return `<li class="${selected ? "it k-video on tyr" : "it k-video  tyr"}">
<div class="rr v">
<button class="thv" aria-label="${escapeHtml(openLabel)}"><img class="pi" src="${escapeHtml(thumbnail)}" alt=""><span class="tri" aria-hidden="true"><svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5l11 7-11 7z"></path></svg></span><span class="du">${escapeHtml(duration)}</span></button>
<div class="rx">
<button class="open"><span class="src1"><span class="ty1 c-video"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"><path d="M6 5.500h12a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-7a3 3 0 0 1 3-3zM10.200 9.300l4.800 2.700-4.800 2.700z"></path></svg><b>${escapeHtml(kind)}</b></span><span>${escapeHtml(text2)}</span><span>${escapeHtml(text3)}</span></span>
<h3>${escapeHtml(title)}</h3><span class="src1 ch1"><img class="fav rd1" src="${escapeHtml(channelLogo)}" alt=""><b>${escapeHtml(channel)}</b></span></button></div>
<button class="ib sv2" aria-label="${escapeHtml(saveLabel)}"><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" style="fill: none;"><path d="M7 4h10v16l-5-4-5 4z"></path></svg></button></div></li>`;
}

export function renderPodcastRow({ selected, openLabel, cover, kind, show, age, title, summary, playLabel, remaining, saveLabel }) {
  return `<li class="${selected ? "it k-podcast on tyr" : "it k-podcast  tyr"}">
<div class="rr p">
<button class="cvr" aria-label="${escapeHtml(openLabel)}"><img class="pi" src="${escapeHtml(cover)}" alt=""></button>
<div class="rx">
<button class="open"><span class="src1"><span class="ty1 c-podcast"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"><path d="M12 7a2.500 2.500 0 0 1 2.500 2.500v4a2.500 2.500 0 0 1-5 0v-4A2.500 2.500 0 0 1 12 7zM5.800 15.500a7.500 7.500 0 1 1 12.400 0M12 16v4.500"></path></svg><b>${escapeHtml(kind)}</b></span><span class="who">${escapeHtml(show)}</span><span>${when(age)}</span></span>
<h3>${escapeHtml(title)}</h3><p>${escapeHtml(summary)}</p></button>
<div class="lsn">
<button class="plb" aria-label="${escapeHtml(playLabel)}"><svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5l11 7-11 7z"></path></svg>${escapeHtml(remaining)}</button><span class="prg"><i style="width: 65%;"></i></span></div></div>
<button class="ib sv2" aria-label="${escapeHtml(saveLabel)}"><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" style="fill: none;"><path d="M7 4h10v16l-5-4-5 4z"></path></svg></button></div></li>`;
}

export function renderPostRow({ selected, artwork, label, text, text2, text3, artwork2, label2, detail, label3, text4, actionLabel }) {
  return `<li class="${selected ? "it k-post on tyr" : "it k-post  tyr"}">
<div class="rr o"><img class="ava" src="${escapeHtml(artwork)}" alt="">
<div class="rx">
<button class="open"><span class="src1"><b class="nm">${escapeHtml(label)}</b><span class="who">${escapeHtml(text)}</span><span>${escapeHtml(text2)}</span></span><span class="say">${escapeHtml(text3)}</span></button>
<button class="lkc"><img class="pi" src="${escapeHtml(artwork2)}" alt=""><span><b>${escapeHtml(label2)}</b><span class="sm mute">${escapeHtml(detail)}</span></span></button><span class="src1 b2"><span class="ty1 c-post"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"><path d="M4 5.500h16v10.500H12l-4.500 4v-4H4zM8 9.500h8M8 12.500h5"></path></svg><b>${escapeHtml(label3)}</b></span><span>${escapeHtml(text4)}</span></span></div>
<button class="ib sv2" aria-label="${escapeHtml(actionLabel)}"><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" style="fill: none;"><path d="M7 4h10v16l-5-4-5 4z"></path></svg></button></div></li>`;
}

export function renderFeedList({ selected, selected2, selected3, placeholder, leadCards, worthKnowing, artwork, artwork2, detail, detail2 }) {
  return renderDesignList({ label: 'Feed', feed: true, controls: `
<div class="row">
<h1 class="lh">Feed</h1><span style="flex: 1 1 0%;"></span>
<div class="seg" role="group" aria-label="View">
<button class="${selected ? "on" : ""}">Priority</button>
<button class="${selected2 ? "on" : ""}">Newest</button>
<button class="${selected3 ? "on" : ""}">Saved</button></div></div>

<div class="row"><input type="search" aria-label="Filter Feed" placeholder="${escapeHtml(placeholder)}" style="border-radius: 99px; flex: 1 1 0%; min-width: 0px;"><select class="ty" aria-label="Type"><option value="all" selected="">All types</option><option value="article">Articles</option><option value="newsletter">Newsletters</option><option value="podcast">Podcasts</option><option value="video">Videos</option><option value="post">Posts</option></select></div>
`, rows: `
<h2 class="g1">Don’t miss</h2>
<ul class="pcs">
${renderList(leadCards, {
  newsletterLeadCard: renderNewsletterLeadCard,
  postLeadCard: renderPostLeadCard,
  podcastLeadCard: renderPodcastLeadCard,
})}</ul>
<h2 class="g2">Worth knowing</h2>
<ul>
${renderList(worthKnowing, {
  illustratedArticleRow: renderIllustratedArticleRow,
  talkRow: renderTalkRow,
  relatedArticleRow: renderRelatedArticleRow,
  articleRow: renderArticleRow,
  videoRow: renderVideoRow,
  podcastRow: renderPodcastRow,
  postRow: renderPostRow,
})}</ul>
<button class="fold"><span class="lgs"><img class="lgo s" src="${escapeHtml(artwork)}" alt=""><img class="lgo s" src="${escapeHtml(artwork2)}" alt=""></span>Lower priority<span class="mute" style="font-weight: 400;">${escapeHtml(detail)}</span><span class="push mute" style="font-weight: 500;">${escapeHtml(detail2)}</span></button>
<ul></ul>` });
}

/**
 * The one row (List view) and the one card (Cards view) of the design direction of 21 December 2026, section (b).
 * Mail's rows carry the same u1 to u4 classes (design/mail.js), so both places are drawn by design/rows.css.
 *   line 1 (.u1)  source in ink, the kind's mark, the age at the right
 *   line 2 (.u2)  the title
 *   line 3 (.u3)  what Counterphase wrote, with its mark; else the publisher's own first line in quotes; never both
 *   line 4 (.u4)  one of: a play pill with progress, a deadline, an attachment
 */
function sharedLines({ type, title, tag, source, favMark = '', noteMark = '', age, detail, summary, quote, why, handle, network, repostedBy = '', after = '' }) {
  const post = type === 'post';
  const line1 = `<span class="src1 u1">${source ? `<b class="nm">${escapeHtml(source)}</b>` : ''}${favMark}${post && handle ? `<span class="who">${escapeHtml(handle)}</span>` : ''}${tag}${post && network ? `<span class="net">${escapeHtml(network)}</span>` : ''}${post && repostedBy ? `<span class="repost-by">Reposted by ${escapeHtml(repostedBy)}</span>` : ''}${type === 'video' && detail ? `<span>${escapeHtml(detail)}</span>` : ''}${noteMark}${age ? `<span class="push age">${when(age)}</span>` : ''}</span>`;
  const line3 = why || (summary ? markedOverview(summary, 'p', 'u3') : quote ? `<p class="u3 item-quote" dir="auto">${escapeHtml(quote)}</p>` : '');
  return { line1, heading: `<h3 class="u2" dir="auto">${escapeHtml(title)}${after}</h3>`, line3 };
}

function renderSharedFeedRow(props) {
  const { attrs, type, selected, open, mark, play, save, more, postLink, listItem, copies = '', kinds = '' } = props;
  const rowTag = listItem ? 'li' : 'article';
  const { line1, heading, line3 } = sharedLines(props);
  return `<${rowTag} class="it k-${type} tyr urow${kinds}${selected ? ' on' : ''}" ${attrs}>
<div class="rr u"><div class="rx"><button class="open" ${open}>${mark}<span class="ub">${line1}${heading}${line3}</span></button>
${postLink || copies || play ? `<div class="u4">${postLink || ''}${copies}${play ? `<div class="lsn">${play}</div>` : ''}</div>` : ''}</div>
${save}${more}</div></${rowTag}>`;
}

function renderSharedFeedCard(props) {
  const { attrs, type, selected, open, title, mark, art, detail, play, queue = '', save, more, postLink, listItem, copies = '', kinds = '', acts = '' } = props;
  const rowTag = listItem ? 'li' : 'article';
  const { line1, heading, line3 } = sharedLines(props);
  const length = art && detail && (type === 'video' || (type === 'podcast' && !play)) ? `<span class="du">${escapeHtml(detail)}</span>` : '';
  return `<${rowTag} class="pc k-${type} ucard${kinds}${selected ? ' on' : ''}" ${attrs}>
<div class="uch">${mark}${line1}</div>
<div class="ucb"><button class="open" ${open}>${heading}</button>${line3}</div>
${art ? `<div class="ucp${type === 'podcast' ? ' sq' : ''}" aria-hidden="true">${art}${type === 'video' ? `<span class="uplay">${iconSvg('play', 20)}</span>` : ''}${length}</div>` : ''}
${postLink || copies || play ? `<div class="u4">${postLink || ''}${copies}${play ? `<div class="lsn">${play}</div>` : ''}${queue}</div>` : ''}${acts}
${save}${more}</${rowTag}>`;
}

export function renderRouteFeedRow({ attrs, type, selected, open, title, tag, mark, favMark = '', noteMark = '', source, channel, age, detail, summary, art, play, save, more, lead, low, handle, network, repostedBy = '', postLink, listItem, copies = '', newer = '', why = '', view = '', quote = '', kinds = '', queue = '', acts = '', after = '' }) {
  // "2 newer" stands below the item in every shape: line 1 gives way to the hover actions, and a link never does.
  copies += newer;
  if (view === 'card' && !lead) return renderSharedFeedCard({ attrs, type, selected, open, title, tag, mark, favMark, noteMark, source, age, detail, summary, quote, why, art, play, queue, save, more, handle, network, repostedBy, postLink, listItem, copies, kinds, acts, after });
  if (view === 'list' && !lead) return renderSharedFeedRow({ attrs, type, selected, open, title, tag, mark, favMark, noteMark, source, age, detail, summary, quote, why, play, save, more, handle, network, repostedBy, postLink, listItem, copies, kinds, after });
  const rowTag = listItem ? 'li' : 'article';
  const meta = `${tag}${source ? `<span class="who">${escapeHtml(source)}</span>` : ''}${favMark}${type === 'post' && repostedBy ? `<span class="repost-by">Reposted by ${escapeHtml(repostedBy)}</span>` : ''}${noteMark}${age ? `<span>${when(age)}</span>` : ''}`;
  const heading = `<h3 dir="auto">${escapeHtml(title)}</h3>`;
  const copy = markedOverview(summary, 'p');
  if (lead) {
    const picture = art ? `<div class="${type === 'podcast' ? 'cvr' : 'pim'}" aria-hidden="true">${art}</div>` : '';
    return `<article class="pc k-${type} ${lead}${kinds}${selected ? ' on' : ''}" ${attrs}>
${type === 'podcast' && picture ? `<div class="pim pdm" style="background: var(--podcast)">${picture}<span class="wvb" aria-hidden="true"></span></div>` : picture}
<div class="pcb"><div class="pch">${mark}<div>
<button class="open" ${open}>${heading}</button><span class="meta">${meta}</span></div></div>
${markedOverview(summary, 'p', 'pwy')}${why}
${copies}${acts}<div class="pca">${play}<span class="push"></span>${save}${more}</div></div></article>`;
  }
  // Lower priority, opened: the design's one-line row (.it.lo) with the source mark, the title and its age.
  if (low) return `<${rowTag} class="it lo k-${type}${selected ? ' on' : ''}" ${attrs}>
<button class="open row" ${open}>${mark}<span class="low-copy"><span class="tt1" dir="auto">${escapeHtml(title)}</span>${type === 'post' && repostedBy ? `<span class="sm mute repost-by">Reposted by ${escapeHtml(repostedBy)}</span>` : ''}${markedOverview(summary)}</span>${noteMark}${age ? `<span class="sm mute">${when(age)}</span>` : ''}</button>${save}${more}${copies}</${rowTag}>`;
  if (type === 'post') return `<${rowTag} class="it k-post tyr${kinds}${selected ? ' on' : ''}" ${attrs}>
<div class="rr o">${mark}<div class="rx">
<button class="open" ${open}><span class="src1">${source ? `<b class="nm">${escapeHtml(source)}</b>` : ''}
${handle ? `<span class="who">${escapeHtml(handle)}</span>` : ''}${noteMark}${age ? `<span>${when(age)}</span>` : ''}</span>
<span class="say" dir="auto">${escapeHtml(title)}${after}</span>${art}${copy}${why}</button>
${postLink}${copies}<span class="src1 b2">${tag}${network ? `<span>${escapeHtml(network)}</span>` : ''}${repostedBy ? `<span class="repost-by">Reposted by ${escapeHtml(repostedBy)}</span>` : ''}</span>${acts}</div>
${save}${more}</div></${rowTag}>`;
  const thumb = art ? `<div class="${{ article: 'tha', video: 'thv', podcast: 'cvr', newsletter: 'shb' }[type]}" aria-hidden="true">${art}${type === 'video' && detail ? `<span class="du">${escapeHtml(detail)}</span>` : ''}</div>` : '';
  return `<${rowTag} class="it k-${type} tyr${selected ? ' on' : ''}" ${attrs}>
<div class="rr ${{ article: 'a', video: 'v', podcast: 'p', newsletter: 'n' }[type]}">${type === 'article' ? '' : thumb}
<div class="rx"><button class="open" ${open}>
${type === 'article' ? renderArticleContent({ mark, publisher: source, age, title, summary, type: tag, readingTime: detail, reason: why }) + (noteMark ? `<span class="src1 b2">${noteMark}</span>` : '')
    : `<span class="src1">${meta}</span>${heading}${copy}${why}
${type === 'video' && channel ? `<span class="src1 ch1">${mark}<b>${escapeHtml(channel)}</b></span>` : ''}`}
</button>${copies}${play ? `<div class="lsn">${play}</div>` : ''}</div>
${type === 'article' ? thumb : ''}${save}${more}</div></${rowTag}>`;
}

export function renderNewsletterMasthead({ mark, publisher, favButton = '', details }) {
  return `<header class="mst">${mark}<b>${escapeHtml(publisher)}</b>${favButton}${details.length
    ? `<span class="mln">${readerFacts(details)}</span>` : ''}</header>`;
}

/**
 * Text props are escaped here. Mark, icon and action slots contain rendered markup.
 * @typedef {{ kind: 'article' | 'video', label: string, icon: string }} ReaderType
 */
export function renderFeedReaderTitle(title, live = false) {
  return `<h2${live ? ' class="detail-title" dir="auto"' : ''}>${escapeHtml(title)}</h2>`;
}

const readerFacts = (facts) => facts.map(fact => `<span>${when(fact)}</span>`).join('');
const readerType = ({ kind, label, icon }) => `<span class="ty1 c-${kind}">${icon}<b>${escapeHtml(label)}</b></span>`;

/** @param {{ title: string, live?: boolean, mark: string, publisher: string, favButton?: string, age?: string, type?: ReaderType, author?: string, authorFavButton?: string, facts?: string[], actions?: string }} props */
export function renderArticleReaderHeading({ title, live, mark, publisher, favButton = '', age, type, author = '', authorFavButton = '', facts = [], actions = '' }) {
  return `<header class="ahd">${publisher ? `<span class="src1 w">${mark}<b>${escapeHtml(publisher)}</b>${favButton}${readerFacts(age ? [age] : [])}</span>` : ''}
${renderFeedReaderTitle(title, live)}
${type ? `<div class="amt"><span class="src1 w">${readerType(type)}${author ? `<span>${escapeHtml(author)}</span>${authorFavButton}` : ''}${readerFacts(facts)}</span>${actions}</div>` : ''}</header>`;
}

/** @param {{ title: string, live?: boolean, mark: string, channel: string, favButton?: string, type: ReaderType, facts: string[], toolbar: string }} props */
export function renderVideoReaderHeading({ title, live, mark, channel, favButton = '', type, facts, toolbar = '' }) {
  return `<span class="src1 w">${readerType(type)}${readerFacts(facts)}</span>
${renderFeedReaderTitle(title, live)}
<div class="vch">${mark}<b dir="auto">${escapeHtml(channel)}</b>${favButton}${toolbar}</div>`;
}

/** @param {{ title: string, live?: boolean, mark: string, publisher: string, favButton?: string, details: string[], author?: string, authorFavButton?: string }} props */
export function renderNewsletterReaderHeading({ title, live, mark, publisher, favButton = '', details, author = '', authorFavButton = '' }) {
  return renderNewsletterMasthead({ mark, publisher, favButton, details })
    + renderFeedReaderTitle(title, live)
    + (author ? `<div class="amt"><span class="src1 w"><span>${escapeHtml(author)}</span>${authorFavButton}</span></div>` : '');
}

export function renderMediaReaderSummary({ heading, text }) {
  return text ? `<section class="shr"><h3>${escapeHtml(heading)}</h3><p>${escapeHtml(text)}</p></section>` : '';
}

export function renderReaderFigure({ picture, caption }) {
  return `<figure class="afg">${picture}${caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ''}</figure>`;
}

export function renderReaderProse({ content, className = '', attributes = '' }) {
  return `<div class="tx srf${className ? ` ${className}` : ''}"${attributes}>${content}</div>`;
}

export function renderFeedVideoBack(back) {
  return `<div class="mob vtop">${back}</div>`;
}

/** The live player supplies its existing poster and controls as markup slots. */
export function renderFeedVideoStage({ poster, play, duration = '', className = '', attributes = '' }) {
  return `<div class="stg${className ? ` ${className}` : ''}"${attributes}>${poster}${play}${duration
    ? `<span class="video-length">${escapeHtml(duration)}</span>` : ''}</div>`;
}

export function renderReaderChapter({ time, title, current, live = false, attributes = '' }) {
  const classes = live ? `chp1 cue-row${current ? ' is-current' : ''}` : `chp1${current ? ' on' : ''}`;
  const buttonAttributes = live ? `type="button" class="${classes}"${current ? ' aria-current="true"' : ''}` : `class="${classes}"`;
  const words = escapeHtml(title);
  return `<button ${buttonAttributes}${attributes}>
<span${live ? ' class="cue-time"' : ''}>${escapeHtml(time)}</span>${live ? `<span class="cue-text">${words}</span>` : words}</button>`;
}

export function renderRouteFeedReader({ type, toolbar, stage = '', beforeStage = '', content, dock, readingClass }) {
  const video = type === 'video';
  const paper = type === 'newsletter';
  const body = paper ? `<div class="ppr">${content}</div>` : content;
  const reading = readingClass === undefined ? '' : ` reader-in ${readingClass}`;
  const focusable = reading ? ' tabindex="-1"' : '';
  return `<article class="rd k-${type}" aria-label="Open item">
${video ? `<div class="vbx vtbr">${toolbar}</div>${beforeStage}${stage}` : ''}
<div class="${video ? 'vbx' : 'bx'}${reading}"${focusable}>
${video ? '' : toolbar}
${body}</div>${dock ? `<div class="qr" role="group" aria-label="Reply or act">${dock}</div>` : ''}</article>`;
}

export function renderRouteEpisode({ attrs, artwork, heading, facts, source, timeline, controls, message, statusHtml = '' }) {
  const live = attrs !== undefined;
  return `<section class="deck${live ? ' episode-panel' : ''}" ${live ? `aria-label="Podcast player" ${attrs}` : 'aria-label="Player" style="--tint: #2C1E57;"'}>
<div class="dkt">${artwork}<div class="dkx"><span class="src1 w">${facts}</span>
<h2${live ? ' class="detail-title" dir="auto"' : ''}>${heading}</h2>${source ? `<span class="dkw">${source}</span>` : ''}</div></div>
${timeline}${controls}${live ? (statusHtml || `<p class="pod-message" role="status">${message}</p>`) : ''}</section>`;
}
