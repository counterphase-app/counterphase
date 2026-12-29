import { renderDesignMemo } from './layout.js';
import { renderList } from './rows.js';
import { escapeHtml } from '../shared/html.js';
import { aiMark } from '../shared/aiMark.js';

export function renderBriefReminder({ title, due, id, readOnly, ring = 0 }) {
  const action = id ? ` type="button" role="checkbox" aria-checked="false"${readOnly ? ' disabled' : ''}
    data-key="rem-${escapeHtml(id)}" data-action="brief-done-reminder" data-id="${escapeHtml(id)}"` : '';
  return `<button class="ck${ring ? ` idr-${ring}` : ''}"${action}><span class="bx1"></span><span>${escapeHtml(title)}${due ? `<span class="sm mute" style="display: block;">${escapeHtml(due)}</span>` : ''}</span></button>`;
}

export function renderNowEntry({ time, title, detail }) {
  return `<li class="nw"><span>${escapeHtml(time)}</span>
<div><b>${escapeHtml(title)}</b><small>${escapeHtml(detail)}</small></div></li>`;
}

export function renderTodayEvent({ selected, time, title, detail, id, tone = '' }) {
  if (id) return `<li class="${selected ? 'on' : ''}${tone ? ` tone-${escapeHtml(tone)}` : ''}"><span>${escapeHtml(time)}</span>
<button type="button" class="open" data-action="select-item" data-id="${escapeHtml(id)}">${tone ? '<i class="calbar" aria-hidden="true"></i>' : ''}<b>${escapeHtml(title)}</b>${detail ? `<small>${escapeHtml(detail)}</small>` : ''}</button></li>`;
  return `<li class="${selected ? "on" : ""}"><span>${escapeHtml(time)}</span>
<div><b>${escapeHtml(title)}</b><small>${escapeHtml(detail)}</small></div></li>`;
}

export function renderWaitingCardWithDeadline({ avatar, sender, question, suggestedReply, deadline }) {
  return `<li>
<button class="open"><img class="ava" src="${escapeHtml(avatar)}" alt=""><span><small>${escapeHtml(sender)}</small><b>${escapeHtml(question)}</b></span></button>
<div class="qrow">
<button class="qs">${escapeHtml(suggestedReply)}</button><span class="due">${escapeHtml(deadline)}</span></div></li>`;
}

export function renderWaitingCard({ avatar, sender, question, suggestedReply }) {
  return `<li>
<button class="open"><img class="ava" src="${escapeHtml(avatar)}" alt=""><span><small>${escapeHtml(sender)}</small><b>${escapeHtml(question)}</b></span></button>
<div class="qrow">
<button class="qs">${escapeHtml(suggestedReply)}</button></div></li>`;
}

export function renderWaitingMailCard({ id, mark, sender, question, reply, deadline, missedId, actions = '', replyBox = '' }) {
  const item = escapeHtml(id);
  return `<li data-key="${item}"${missedId ? ` data-missed-id="${escapeHtml(missedId)}"` : ''}>
<button class="open" data-action="select-item" data-id="${item}">${mark}<span><small>${escapeHtml(sender)}</small><b>${escapeHtml(question)}</b></span></button>
${actions}${replyBox || (reply || deadline ? `<div class="qrow">
${reply ? `<button class="qs" data-action="mail-quick-reply" data-id="${item}" data-n="${reply.index}">${escapeHtml(reply.label)}</button>` : ''}${deadline ? `<span class="due">${escapeHtml(deadline)}</span>` : ''}</div>` : '')}</li>`;
}

export function renderBriefNewsletterRow({ selected, actionLabel, artwork, label, text, text2, heading, paragraph, text3, text4, actionLabel2 }) {
  return `<li class="${selected ? "it k-newsletter on tyr" : "it k-newsletter  tyr"}">
<div class="rr n">
<button class="shb" aria-label="${escapeHtml(actionLabel)}"><span class="sht" aria-hidden="true"><img class="sl" src="${escapeHtml(artwork)}" alt=""><i></i><i></i><i></i><i></i><i></i></span></button>
<div class="rx">
<button class="open"><span class="src1"><span class="ty1 c-newsletter"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"><path d="M4 10.5V20h16v-9.500M4 10.500l8 5 8-5M7 12V4h10v8M10 7.500h4"></path></svg><b>${escapeHtml(label)}</b></span><span class="who">${escapeHtml(text)}</span><span>${escapeHtml(text2)}</span></span>
<h3>${escapeHtml(heading)}</h3><p>${escapeHtml(paragraph)}</p><span class="src1 b2"><span>${escapeHtml(text3)}</span><span>${escapeHtml(text4)}</span></span></button></div>
<button class="ib sv2" aria-label="${escapeHtml(actionLabel2)}"><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" style="fill: none;"><path d="M7 4h10v16l-5-4-5 4z"></path></svg></button></div></li>`;
}

export function renderBriefArticleRow({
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
<button class="open"><span class="src1"><img class="fav" src="${escapeHtml(publisherLogo)}" alt=""><b>${escapeHtml(publisher)}</b><span>${escapeHtml(age)}</span></span>
<h3>${escapeHtml(title)}</h3><p>${escapeHtml(summary)}</p><span class="src1 b2"><span class="ty1 c-article"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"><path d="M6 3.500h9l3.500 3.500v13.500H6zM9 10h6.500M9 13.500h6.500M9 17h4"></path></svg><b>${escapeHtml(kind)}</b></span><span>${escapeHtml(readingTime)}</span></span></button></div>
<button class="tha" aria-label="${escapeHtml(actionLabel)}"><img class="pi" src="${escapeHtml(thumbnail)}" alt=""></button>
<button class="ib sv2" aria-label="${escapeHtml(actionLabel2)}"><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" style="fill: none;"><path d="M7 4h10v16l-5-4-5 4z"></path></svg></button></div></li>`;
}

export function renderBriefPodcastRow({ selected, openLabel, cover, kind, show, age, title, summary, playLabel, remaining, saveLabel }) {
  return `<li class="${selected ? "it k-podcast on tyr" : "it k-podcast  tyr"}">
<div class="rr p">
<button class="cvr" aria-label="${escapeHtml(openLabel)}"><img class="pi" src="${escapeHtml(cover)}" alt=""></button>
<div class="rx">
<button class="open"><span class="src1"><span class="ty1 c-podcast"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"><path d="M12 7a2.500 2.500 0 0 1 2.500 2.500v4a2.500 2.500 0 0 1-5 0v-4A2.500 2.500 0 0 1 12 7zM5.800 15.500a7.500 7.500 0 1 1 12.400 0M12 16v4.500"></path></svg><b>${escapeHtml(kind)}</b></span><span class="who">${escapeHtml(show)}</span><span>${escapeHtml(age)}</span></span>
<h3>${escapeHtml(title)}</h3><p>${escapeHtml(summary)}</p></button>
<div class="lsn">
<button class="plb" aria-label="${escapeHtml(playLabel)}"><svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5l11 7-11 7z"></path></svg>${escapeHtml(remaining)}</button><span class="prg"><i style="width: 65%;"></i></span></div></div>
<button class="ib sv2" aria-label="${escapeHtml(saveLabel)}"><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" style="fill: none;"><path d="M7 4h10v16l-5-4-5 4z"></path></svg></button></div></li>`;
}

export function renderBriefDay({
  title,
  selected,
  buttonLabel,
  selected2,
  buttonLabel2,
  selected3,
  buttonLabel3,
  selected4,
  buttonLabel4,
  text,
  label,
  text2,
  buttonLabel5,
  today,
  text3,
  detail,
  text4,
  detail2,
  waiting,
  worthOpening,
  carryOn,
  text5,
  buttonLabel6,
}) {
  return renderDesignMemo({ day: true, heading: `
<header class="mh">
<div class="row wrap">
<h1 class="h1" tabindex="-1">${escapeHtml(title)}</h1>
<div class="seg push" role="group" aria-label="Edition">
<button class="${selected ? "on" : ""}">${escapeHtml(buttonLabel)}</button>
<button class="${selected2 ? "on" : ""}">${escapeHtml(buttonLabel2)}</button>
<button class="${selected3 ? "on" : ""}" disabled="">${escapeHtml(buttonLabel3)}</button>
<button class="${selected4 ? "on" : ""}" disabled="">${escapeHtml(buttonLabel4)}</button></div></div>

<div class="facts"><span><svg class="ic" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" stroke-width="1.7"><path d="M7 15a4 4 0 0 1 0-8 5.500 5.500 0 0 1 10.500 1.500A3.300 3.300 0 0 1 17.500 15zM8.500 18l-1 2.500M12.500 18l-1 2.500M16.500 18l-1 2.500"></path></svg>${escapeHtml(text)}</span></div>

<div class="row sm mute wrap"></div>
<div class="st4" role="status"><span><b>${escapeHtml(label)}</b> ${escapeHtml(text2)}</span>
<button class="b">${escapeHtml(buttonLabel5)}</button></div></header>`, content: `

<div class="dg4">
<div class="dgl">
<section>
<h2>Today</h2>
<ul class="tl4">
${renderList(today, {
  nowEntry: renderNowEntry,
  todayEvent: renderTodayEvent,
})}</ul></section>
<section class="rv">
<h2>Reminders</h2>
${renderBriefReminder({ title: text3, due: detail })}
${renderBriefReminder({ title: text4, due: detail2 })}</section></div>
<div class="dgr">
<section>
<h2>Waiting for you</h2>
<ul class="wy4 rv">
${renderList(waiting, {
  waitingCardWithDeadline: renderWaitingCardWithDeadline,
  waitingCard: renderWaitingCard,
})}</ul></section>
<section>
<h2>Worth opening</h2>
<ul class="rv rw4">
${renderList(worthOpening, {
  briefNewsletterRow: renderBriefNewsletterRow,
  briefArticleRow: renderBriefArticleRow,
})}</ul></section>
<section class="rv">
<h2>Carry on</h2>
<ul class="rw4">
${renderList(carryOn, {
  briefPodcastRow: renderBriefPodcastRow,
})}</ul></section>
<div class="tp4"><span>${escapeHtml(text5)}</span>
<button class="b t">${escapeHtml(buttonLabel6)}</button>
<button class="ib" aria-label="Dismiss the setup steps"><svg class="ic" aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" stroke-width="1.7"><path d="M6 6l12 12M18 6L6 18"></path></svg></button></div></div></div>
` });
}

export function renderEditionSchedule({
  heading,
  paragraph,
  linkText,
  paragraph2,
  label,
  paragraph3,
  label2,
  paragraph4,
  linkText2,
  paragraph5,
  label3,
  paragraph6,
}) {
  return `<section class="se">
<h2>${escapeHtml(heading)}</h2>
<div><p>${escapeHtml(paragraph)} <a class="cite c-cal" href="#source"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" stroke-width="1.7"><path d="M7 5h10a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3zM4 10h16M8 3v4M16 3v4"></path></svg>${escapeHtml(linkText)}</a> ${escapeHtml(paragraph2)} <b>${escapeHtml(label)}</b>${escapeHtml(paragraph3)} <b>${escapeHtml(label2)}</b>${escapeHtml(paragraph4)} <a class="cite c-mail" href="#source"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" stroke-width="1.7"><path d="M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM4 8l8 6 8-6"></path></svg>${escapeHtml(linkText2)}</a> ${escapeHtml(paragraph5)} <b>${escapeHtml(label3)}</b>${escapeHtml(paragraph6)}</p></div></section>`;
}

export function renderEditionMail({ linkText, paragraph, label, paragraph2, linkText2, paragraph3, buttonLabel, text }) {
  return `<section class="se">
<h2>Mail</h2>
<div><p><a class="cite c-mail" href="#source"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" stroke-width="1.7"><path d="M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM4 8l8 6 8-6"></path></svg>${escapeHtml(linkText)}</a> ${escapeHtml(paragraph)} <b>${escapeHtml(label)}</b>${escapeHtml(paragraph2)} <a class="cite c-mail" href="#source"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" stroke-width="1.7"><path d="M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM4 8l8 6 8-6"></path></svg>${escapeHtml(linkText2)}</a> ${escapeHtml(paragraph3)}</p>
<button class="act"><svg class="ic" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" stroke-width="1.7"><path d="M4 20l1-4L16 5l3 3L8 19z"></path></svg>${escapeHtml(buttonLabel)}<span>${escapeHtml(text)}</span></button></div></section>`;
}

export function renderEditionReading({
  heading,
  paragraph,
  label,
  paragraph2,
  linkText,
  paragraph3,
  linkText2,
  paragraph4,
  label2,
  paragraph5,
  buttonLabel,
  text,
}) {
  return `<section class="se">
<h2>${escapeHtml(heading)}</h2>
<div><p>${escapeHtml(paragraph)} <b>${escapeHtml(label)}</b>${escapeHtml(paragraph2)} <a class="cite c-newsletter" href="#source"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" stroke-width="1.7"><path d="M4 10.500V20h16v-9.500M4 10.500l8 5 8-5M7 12V4h10v8M10 7.500h4"></path></svg>${escapeHtml(linkText)}</a> ${escapeHtml(paragraph3)} <a class="cite c-article" href="#source"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" stroke-width="1.7"><path d="M6 3.500h9l3.500 3.500v13.500H6zM9 10h6.500M9 13.500h6.500M9 17h4"></path></svg>${escapeHtml(linkText2)}</a> ${escapeHtml(paragraph4)} <b>${escapeHtml(label2)}</b>${escapeHtml(paragraph5)}</p>
<button class="act"><svg class="ic" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" stroke-width="1.7"><path d="M4 5h16v11H11l-5 4v-4H4z"></path></svg>${escapeHtml(buttonLabel)}<span>${escapeHtml(text)}</span></button></div></section>`;
}

export function renderEditionListening({ heading, linkText, paragraph, linkText2, paragraph2, label, paragraph3, buttonLabel, text }) {
  return `<section class="se">
<h2>${escapeHtml(heading)}</h2>
<div><p><a class="cite c-article" href="#source"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" stroke-width="1.7"><path d="M6 3.500h9l3.500 3.500v13.500H6zM9 10h6.500M9 13.500h6.500M9 17h4"></path></svg>${escapeHtml(linkText)}</a> ${escapeHtml(paragraph)} <a class="cite c-podcast" href="#source"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" stroke-width="1.7"><path d="M12 7a2.500 2.500 0 0 1 2.500 2.500v4a2.500 2.500 0 0 1-5 0v-4A2.500 2.500 0 0 1 12 7zM5.800 15.500a7.500 7.500 0 1 1 12.400 0M12 16v4.500"></path></svg>${escapeHtml(linkText2)}</a> ${escapeHtml(paragraph2)} <b>${escapeHtml(label)}</b>${escapeHtml(paragraph3)}</p>
<button class="act"><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5l11 7-11 7z"></path></svg>${escapeHtml(buttonLabel)}<span>${escapeHtml(text)}</span></button></div></section>`;
}

export function renderEditionFollowing({ heading, linkText, paragraph, label, paragraph2 }) {
  return `<section class="se">
<h2>${escapeHtml(heading)}</h2>
<div><p><a class="cite c-post" href="#source"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" stroke-width="1.7"><path d="M4 5.500h16v10.500H12l-4.500 4v-4H4zM8 9.500h8M8 12.500h5"></path></svg>${escapeHtml(linkText)}</a> ${escapeHtml(paragraph)} <b>${escapeHtml(label)}</b> ${escapeHtml(paragraph2)}</p></div></section>`;
}

export function renderWrittenEdition({ title, tabs, menu = '', season = '', shortRead, status, facts, byline, sections, extras }) {
  return `<header class="mh">
<div class="row wrap"><h1 class="h1" tabindex="-1">${escapeHtml(title)}</h1>${tabs}
<button class="b t" data-action="brief-short-read" aria-pressed="${Boolean(shortRead)}">Short read</button>${menu}</div>
${season}${status}${facts ? `<div class="facts">${facts}</div>` : ''}
${byline ? `<div class="row sm mute wrap edition-written">${aiMark({ label: 'Written by AI' })}<span>${escapeHtml(byline)}</span></div>` : ''}</header>
<div class="col" style="gap: 28px;">
${sections.map(({ title, key, text, action, picture, media }) => `<section class="se" data-key="${escapeHtml(key)}"><h2>${escapeHtml(title)}</h2>
<div>${picture || ''}${text ? `<p>${text}</p>` : ''}${media || ''}${action || ''}</div></section>`).join('')}
</div>${extras}`;
}

export function renderBriefEdition({
  title,
  selected,
  buttonLabel,
  selected2,
  buttonLabel2,
  selected3,
  buttonLabel3,
  selected4,
  buttonLabel4,
  buttonLabel5,
  text,
  buttonLabel6,
  buttonLabel7,
  buttonLabel8,
  text2,
  editionSchedule,
  editionMail,
  editionReading,
  editionListening,
  editionFollowing,
}) {
  return renderDesignMemo({ day: false, heading: `
<header class="mh">
<div class="row wrap">
<h1 class="h1" tabindex="-1">${escapeHtml(title)}</h1>
<div class="seg push" role="group" aria-label="Edition">
<button class="${selected ? "on" : ""}">${escapeHtml(buttonLabel)}</button>
<button class="${selected2 ? "on" : ""}">${escapeHtml(buttonLabel2)}</button>
<button class="${selected3 ? "on" : ""}">${escapeHtml(buttonLabel3)}</button>
<button class="${selected4 ? "on" : ""}" disabled="">${escapeHtml(buttonLabel4)}</button></div>
<button class="b t">${escapeHtml(buttonLabel5)}</button></div>

<div class="facts"><span><svg class="ic" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" stroke-width="1.7"><path d="M7 15a4 4 0 0 1 0-8 5.500 5.500 0 0 1 10.500 1.500A3.300 3.300 0 0 1 17.500 15zM8.500 18l-1 2.500M12.500 18l-1 2.500M16.500 18l-1 2.500"></path></svg>${escapeHtml(text)}</span>
<button><svg class="ic" aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" stroke-width="1.7"><path d="M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM4 8l8 6 8-6"></path></svg>${escapeHtml(buttonLabel6)}</button>
<button><svg class="ic" aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" stroke-width="1.7"><path d="M7 5h10a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3zM4 10h16M8 3v4M16 3v4"></path></svg>${escapeHtml(buttonLabel7)}</button>
<button><svg class="ic" aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" stroke-width="1.7"><path d="M4 15v-3a8 8 0 0 1 16 0v3M4 14h3v6H5a1 1 0 0 1-1-1zM20 14h-3v6h2a1 1 0 0 0 1-1z"></path></svg>${escapeHtml(buttonLabel8)}</button></div>

<div class="row sm mute wrap"><span>${escapeHtml(text2)}</span></div></header>`, content: `

<div class="col" style="gap: 28px;">
${renderEditionSchedule(editionSchedule)}
${renderEditionMail(editionMail)}
${renderEditionReading(editionReading)}
${renderEditionListening(editionListening)}
${renderEditionFollowing(editionFollowing)}</div>
` });
}

export function renderPausedBriefDay({
  title,
  selected,
  buttonLabel,
  selected2,
  buttonLabel2,
  selected3,
  buttonLabel3,
  selected4,
  buttonLabel4,
  text,
  label,
  text2,
  buttonLabel5,
  today,
  text3,
  detail,
  text4,
  detail2,
  waiting,
  worthOpening,
  carryOn,
}) {
  return `<main class="page">
<div class="memo sc">
<div class="in dayw">
<header class="mh">
<div class="row wrap">
<h1 class="h1" tabindex="-1">${escapeHtml(title)}</h1>
<div class="seg push" role="group" aria-label="Edition">
<button class="${selected ? "on" : ""}">${escapeHtml(buttonLabel)}</button>
<button class="${selected2 ? "on" : ""}">${escapeHtml(buttonLabel2)}</button>
<button class="${selected3 ? "on" : ""}" disabled="">${escapeHtml(buttonLabel3)}</button>
<button class="${selected4 ? "on" : ""}" disabled="">${escapeHtml(buttonLabel4)}</button></div></div>

<div class="facts"><span><svg class="ic" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" stroke-width="1.7"><path d="M7 15a4 4 0 0 1 0-8 5.500 5.500 0 0 1 10.500 1.500A3.300 3.300 0 0 1 17.500 15zM8.500 18l-1 2.500M12.500 18l-1 2.500M16.500 18l-1 2.500"></path></svg>${escapeHtml(text)}</span></div>

<div class="row sm mute wrap"></div>
<div class="st4" role="status"><span><b>${escapeHtml(label)}</b> ${escapeHtml(text2)}</span>
<button class="b">${escapeHtml(buttonLabel5)}</button></div></header>

<div class="dg4">
<div class="dgl">
<section>
<h2>Today</h2>
<ul class="tl4">
${renderList(today, {
  nowEntry: renderNowEntry,
  todayEvent: renderTodayEvent,
})}</ul></section>
<section class="rv">
<h2>Reminders</h2>
${renderBriefReminder({ title: text3, due: detail })}
${renderBriefReminder({ title: text4, due: detail2 })}</section></div>
<div class="dgr">
<section>
<h2>Waiting for you</h2>
<ul class="wy4 rv">
${renderList(waiting, {
  waitingCardWithDeadline: renderWaitingCardWithDeadline,
  waitingCard: renderWaitingCard,
})}</ul></section>
<section>
<h2>Worth opening</h2>
<ul class="rv rw4">
${renderList(worthOpening, {
  briefNewsletterRow: renderBriefNewsletterRow,
  briefArticleRow: renderBriefArticleRow,
})}</ul></section>
<section class="rv">
<h2>Carry on</h2>
<ul class="rw4">
${renderList(carryOn, {
  briefPodcastRow: renderBriefPodcastRow,
})}</ul></section></div></div>
</div></div></main>`;
}
