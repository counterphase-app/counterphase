import { when } from '../shared/itemTime.js';
import { markedOverview } from '../shared/aiMark.js';
import { renderDesignList } from './layout.js';
import { renderList } from './rows.js';
import { escapeHtml } from '../shared/html.js';

export function renderNeedsReplyCard({ selected, artwork, label, detail, text, text2, buttonLabel, buttonLabel2, actionLabel }) {
  return `<li class="${selected ? "pc ml it on" : "pc ml it "}" draggable="true">
<button class="open"><span class="pch"><img class="lgo" src="${escapeHtml(artwork)}" alt=""><span style="flex: 1 1 0%; min-width: 0px;"><b style="display: block; font-weight: 600; font-size: 16px;">${escapeHtml(label)}</b><span class="sm mute">${escapeHtml(detail)}</span></span></span><span class="mq">${escapeHtml(text)}</span></button><span class="due">${escapeHtml(text2)}</span>
<div class="qrow">
<button class="qs">${escapeHtml(buttonLabel)}</button>
<button class="qs">${escapeHtml(buttonLabel2)}</button></div>
<button class="ib mc1" aria-label="${escapeHtml(actionLabel)}"><svg class="ic" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" stroke-width="1.7"><path d="M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5.500 11.500a6.500 6.500 0 0 0 13 0M12 18v3"></path></svg></button></li>`;
}

export function renderNeedsReplyCardWithAttachment({ selected, artwork, label, detail, text, artwork2, text2, buttonLabel, buttonLabel2, actionLabel }) {
  return `<li class="${selected ? "pc ml it on" : "pc ml it "}" draggable="true">
<button class="open"><span class="pch"><img class="lgo" src="${escapeHtml(artwork)}" alt=""><span style="flex: 1 1 0%; min-width: 0px;"><b style="display: block; font-weight: 600; font-size: 16px;">${escapeHtml(label)}</b><span class="sm mute">${escapeHtml(detail)}</span></span></span><span class="mq">${escapeHtml(text)}</span></button>
<button class="atc"><img class="pi" src="${escapeHtml(artwork2)}" alt=""><span>${escapeHtml(text2)}</span></button>
<div class="qrow">
<button class="qs">${escapeHtml(buttonLabel)}</button>
<button class="qs">${escapeHtml(buttonLabel2)}</button></div>
<button class="ib mc1" aria-label="${escapeHtml(actionLabel)}"><svg class="ic" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" stroke-width="1.7"><path d="M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5.500 11.500a6.500 6.500 0 0 0 13 0M12 18v3"></path></svg></button></li>`;
}

const overviewCopy = overview => markedOverview(overview, 'span', 'u3');

export function renderPersonMailContent({ mark, sender, age, subject, detail, overview, indicators = '', account = '', quote = '' }) {
  return `<span class="mrw"><span class="mlo">${mark}</span><span class="rx"><span class="src1 u1"><b class="nm who">${escapeHtml(sender)}</b>${indicators}${account}${age ? `<span class="push">${when(age)}</span>` : ''}</span><span class="mrs u2">${escapeHtml(subject)}</span>${overviewCopy(overview)}${quote ? `<span class="u3 item-quote" dir="auto">${escapeHtml(quote)}</span>` : ''}${detail ? `<span class="mr3 u4"><span class="mute">${escapeHtml(detail)}</span></span>` : ''}</span></span>`;
}

export function renderPersonMailRow({ selected, senderLogo, sender, age, subject, detail }) {
  return `<li class="${selected ? "it on mty t-person" : "it  mty t-person"}" draggable="true">
<button class="open">${renderPersonMailContent({ mark: `<img class="lgo" src="${escapeHtml(senderLogo)}" alt="">`, sender, age, subject, detail })}</button></li>`;
}

export function renderAlertMailRowContent({ mark, sender, alertCount, age, subject, timing, overview, indicators = '', account = '' }) {
  return `<span class="mrw"><span class="mlo">${mark}<span class="bdg" title="Alert"><svg class="ic" aria-hidden="true" width="13" height="13" viewBox="0 0 24 24"><path d="M12 8v5M12 16.500h.01"></path></svg><span class="sr-only">Alert</span></span></span><span class="rx"><span class="src1 u1"><b class="nm who">${escapeHtml(sender)}</b>${indicators}${alertCount ? `<span class="cnt">${escapeHtml(alertCount)}</span>` : ''}${account}${age ? `<span class="push">${when(age)}</span>` : ''}</span><span class="mrs u2">${escapeHtml(subject)}</span>${overviewCopy(overview)}${timing ? `<span class="mr3 u4"><span class="mute">${escapeHtml(timing)}</span></span>` : ''}</span></span>`;
}

export function renderAlertMailRow({ selected, senderLogo, sender, alertCount, age, subject, timing }) {
  return `<li class="${selected ? "it on mty t-alert" : "it  mty t-alert"}" draggable="true">
<button class="open">${renderAlertMailRowContent({ mark: `<img class="lgo" src="${escapeHtml(senderLogo)}" alt="">`, sender, alertCount, age, subject, timing })}</button></li>`;
}

export function renderParcelMailRowContent({ mark, sender, age, subject, detail, label2, overview, indicators = '', account = '' }) {
  return `<span class="mrw"><span class="mlo">${mark}<span class="bdg" title="Delivery"><svg class="ic" aria-hidden="true" width="13" height="13" viewBox="0 0 24 24"><path d="M5 9l7-4 7 4v7l-7 4-7-4zM5 9l7 4 7-4M12 13v7"></path></svg><span class="sr-only">Delivery</span></span></span><span class="rx"><span class="src1 u1"><b class="nm who">${escapeHtml(sender)}</b>${indicators}${account}${age ? `<span class="push">${when(age)}</span>` : ''}</span><span class="mrs u2">${escapeHtml(subject)}</span>${overviewCopy(overview)}${detail || label2 ? `<span class="mr3 u4">${detail ? `<span class="mute">${escapeHtml(detail)}</span>` : ''}${label2 ? `<b class="fct">${escapeHtml(label2)}</b>` : ''}</span>` : ''}</span></span>`;
}

export function renderParcelMailRow({ selected, senderLogo, sender, age, subject, detail, label2 }) {
  return `<li class="${selected ? "it on mty t-parcel" : "it  mty t-parcel"}" draggable="true">
<button class="open">${renderParcelMailRowContent({ mark: `<img class="lgo" src="${escapeHtml(senderLogo)}" alt="">`, sender, age, subject, detail, label2 })}</button></li>`;
}

export function renderMoneyMailRowContent({ mark, sender, age, subject, detail, label2, overview, indicators = '', account = '' }) {
  return `<span class="mrw"><span class="mlo">${mark}<span class="bdg" title="Receipt"><svg class="ic" aria-hidden="true" width="13" height="13" viewBox="0 0 24 24"><path d="M15.500 8a4 4 0 0 0-7 2.500V18M7 13h6M7 18h9"></path></svg><span class="sr-only">Receipt</span></span></span><span class="rx"><span class="src1 u1"><b class="nm who">${escapeHtml(sender)}</b>${indicators}${account}${age ? `<span class="push">${when(age)}</span>` : ''}</span><span class="mrs u2">${escapeHtml(subject)}</span>${overviewCopy(overview)}${detail || label2 ? `<span class="mr3 u4">${detail ? `<span class="mute">${escapeHtml(detail)}</span>` : ''}${label2 ? `<b class="fct">${escapeHtml(label2)}</b>` : ''}</span>` : ''}</span></span>`;
}

export function renderMoneyMailRow({ selected, senderLogo, sender, age, subject, detail, label2 }) {
  return `<li class="${selected ? "it on mty t-money" : "it  mty t-money"}" draggable="true">
<button class="open">${renderMoneyMailRowContent({ mark: `<img class="lgo" src="${escapeHtml(senderLogo)}" alt="">`, sender, age, subject, detail, label2 })}</button></li>`;
}

export function renderMailNewsletterCardContent({ mark, publisher, subject, edition, age, preview, overview, account = '' }) {
  return `<span class="nlm">${mark}<b>${escapeHtml(publisher)}</b></span><span class="nlt">${escapeHtml(subject)}</span>${overview ? overviewCopy(overview) : preview ? `<span class="nl-preview">${escapeHtml(preview)}</span>` : ''}<span class="nlf">${edition ? `<span>${escapeHtml(edition)}</span>` : ''}${account}<span>${when(age)}</span></span>`;
}

export function renderMailNewsletterCard({ selected, publisherLogo, publisher, subject, edition, age }) {
  return `<li class="${selected ? "nlc it on" : "nlc it "}">
<button class="open">${renderMailNewsletterCardContent({ mark: `<img class="fav" src="${escapeHtml(publisherLogo)}" alt="">`, publisher, subject, edition, age })}</button></li>`;
}

export function renderMailInbox({
  buttonLabel,
  placeholder,
  selected,
  selected2,
  needsReply,
  worthKnowing,
  heading,
  newsletters,
  artwork,
  artwork2,
  detail,
  detail2,
}) {
  return renderDesignList({ label: 'Messages', controls: `
<div class="row">
<h1 style="margin-right: auto;"><select class="fs" aria-label="Folder"><option selected="">Inbox</option><option>Later</option><option>Drafts</option><option>Sent</option><option>Archived</option></select></h1>
<button class="b p"><svg class="ic" aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" stroke-width="1.7"><path d="M4 20l1-4L16 5l3 3L8 19z"></path></svg>${escapeHtml(buttonLabel)}</button></div>

<div class="row"><input type="search" aria-label="Filter mail" placeholder="${escapeHtml(placeholder)}" style="border-radius: 99px; flex: 1 1 0%; min-width: 0px;">
<div class="seg" role="group" aria-label="Order">
<button class="${selected ? "on" : ""}">Priority</button>
<button class="${selected2 ? "on" : ""}">Newest</button></div></div>
`, rows: `
<h2 class="g1">Needs a reply</h2>
<ul class="pcs">
${renderList(needsReply, {
  needsReplyCard: renderNeedsReplyCard,
  needsReplyCardWithAttachment: renderNeedsReplyCardWithAttachment,
})}</ul>
<h2 class="g2">Worth knowing</h2>
<ul>
${renderList(worthKnowing, {
  personMailRow: renderPersonMailRow,
  alertMailRow: renderAlertMailRow,
  parcelMailRow: renderParcelMailRow,
  moneyMailRow: renderMoneyMailRow,
})}</ul>
<h2 class="g2">${escapeHtml(heading)}</h2>
<ul class="shf">
${renderList(newsletters, {
  mailNewsletterCard: renderMailNewsletterCard,
})}</ul>
<ul></ul>
<button class="fold"><span class="lgs"><img class="lgo s" src="${escapeHtml(artwork)}" alt=""><img class="lgo s" src="${escapeHtml(artwork2)}" alt=""></span>Lower priority<span class="mute" style="font-weight: 400;">${escapeHtml(detail)}</span><span class="push mute" style="font-weight: 500;">${escapeHtml(detail2)}</span></button>
<ul></ul>` });
}

export function renderMessageReader({
  heading,
  artwork,
  label,
  detail,
  paragraph,
  paragraph2,
  paragraph3,
  buttonLabel,
  shortcut,
  buttonLabel2,
  shortcut2,
  buttonLabel3,
  shortcut3,
  buttonLabel4,
  shortcut4,
  actionLabel,
  placeholder,
}) {
  return `<article class="rd m-person" aria-label="Message">
<div class="bx">
<div class="bar" style="position: relative;">
<button class="ib back" aria-label="Back to the list"><svg class="ic" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" stroke-width="1.7"><path d="M15 5l-7 7 7 7"></path></svg></button>
<button class="b p"><svg class="ic" aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" stroke-width="1.7"><path d="M10 6L4 12l6 6M4 12h10a6 6 0 0 1 6 6v1"></path></svg>Reply</button>
<button class="b"><svg class="ic" aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" stroke-width="1.7"><path d="M4 4h16v5H4zM5 9v11h14V9M10 13h4"></path></svg>Archive</button>
<button class="b desk"><svg class="ic" aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" stroke-width="1.7"><path d="M4 5h16v11H11l-5 4v-4H4z"></path></svg>Ask</button>
<button class="b desk"><svg class="ic" aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" stroke-width="1.7"><path d="M12 3.500a8.500 8.500 0 1 1 0 17 8.500 8.500 0 0 1 0-17zM12 7v5l3.500 2"></path></svg>Later</button>
<button class="ib push" aria-label="More actions"><svg class="ic dt" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" stroke-width="1.7"><path d="M5 12h.01M12 12h.01M19 12h.01"></path></svg></button></div>

<h2>${escapeHtml(heading)}</h2>
<div class="row" style="gap: 12px;"><img class="lgo" src="${escapeHtml(artwork)}" alt="">
<div class="sm"><b style="font-weight: 600; font-size: 15px;">${escapeHtml(label)}</b>
<div class="mute">${escapeHtml(detail)}</div></div></div>
<div class="tx"><p>${escapeHtml(paragraph)}</p><p>${escapeHtml(paragraph2)}</p><p>${escapeHtml(paragraph3)}</p></div></div>
<div class="qr" role="group" aria-label="Reply or act">
<div class="qrow w">
<button class="qs"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"><path d="M10 6L4 12l6 6M4 12h10a6 6 0 0 1 6 6v1"></path></svg>${escapeHtml(buttonLabel)}<span class="kb desk">${escapeHtml(shortcut)}</span></button>
<button class="qs"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"><path d="M10 6L4 12l6 6M4 12h10a6 6 0 0 1 6 6v1"></path></svg>${escapeHtml(buttonLabel2)}<span class="kb desk">${escapeHtml(shortcut2)}</span></button>
<button class="qs"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"><path d="M10 6L4 12l6 6M4 12h10a6 6 0 0 1 6 6v1"></path></svg>${escapeHtml(buttonLabel3)}<span class="kb desk">${escapeHtml(shortcut3)}</span></button>
<button class="qs alt"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"><path d="M7 5h10a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3zM4 10h16M8 3v4M16 3v4"></path></svg>${escapeHtml(buttonLabel4)}<span class="kb desk">${escapeHtml(shortcut4)}</span></button></div>

<div class="cmp">
<button class="ib mob" aria-label="Open Ask" style="margin-left: -10px;"><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" stroke-width="1.7"><path d="M4 5h16v11H11l-5 4v-4H4z"></path></svg></button><textarea rows="1" aria-label="${escapeHtml(actionLabel)}" placeholder="${escapeHtml(placeholder)}"></textarea>
<button class="ib" aria-label="Dictate" title="Dictate, D"><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" stroke-width="1.7"><path d="M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5.500 11.500a6.500 6.500 0 0 0 13 0M12 18v3"></path></svg></button></div>



</div></article>`;
}

export function renderMailMessagePage({ mailInbox, messageReader }) {
  return `<main class="page">
<div class="page det">
${renderMailInbox(mailInbox)}

${renderMessageReader(messageReader)}
</div></main>`;
}

export function renderQuietMailInbox({
  buttonLabel,
  placeholder,
  selected,
  selected2,
  worthKnowing,
  heading,
  newsletters,
  artwork,
  artwork2,
  detail,
  detail2,
}) {
  return renderDesignList({ label: 'Messages', controls: `
<div class="row">
<h1 style="margin-right: auto;"><select class="fs" aria-label="Folder"><option selected="">Inbox</option><option>Later</option><option>Drafts</option><option>Sent</option><option>Archived</option></select></h1>
<button class="b p"><svg class="ic" aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" stroke-width="1.7"><path d="M4 20l1-4L16 5l3 3L8 19z"></path></svg>${escapeHtml(buttonLabel)}</button></div>

<div class="row"><input type="search" aria-label="Filter mail" placeholder="${escapeHtml(placeholder)}" style="border-radius: 99px; flex: 1 1 0%; min-width: 0px;">
<div class="seg" role="group" aria-label="Order">
<button class="${selected ? "on" : ""}">Priority</button>
<button class="${selected2 ? "on" : ""}">Newest</button></div></div>
`, rows: `
<h2 class="g2">Worth knowing</h2>
<ul>
${renderList(worthKnowing, {
  personMailRow: renderPersonMailRow,
  alertMailRow: renderAlertMailRow,
  parcelMailRow: renderParcelMailRow,
  moneyMailRow: renderMoneyMailRow,
})}</ul>
<h2 class="g2">${escapeHtml(heading)}</h2>
<ul class="shf">
${renderList(newsletters, {
  mailNewsletterCard: renderMailNewsletterCard,
})}</ul>
<ul></ul>
<button class="fold"><span class="lgs"><img class="lgo s" src="${escapeHtml(artwork)}" alt=""><img class="lgo s" src="${escapeHtml(artwork2)}" alt=""></span>Lower priority<span class="mute" style="font-weight: 400;">${escapeHtml(detail)}</span><span class="push mute" style="font-weight: 500;">${escapeHtml(detail2)}</span></button>
<ul></ul>` });
}

export function renderParcelStatus({ statusTitle, deliveryWindow, orderedLabel, packedLabel, inTransitLabel, deliveredLabel }) {
  return `<section class="fcs"><span class="src1"><svg class="ic" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" stroke-width="1.7"><path d="M3 6h11v10H3zM14 10h4l3 3v3h-7M7 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM17 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"></path></svg><b>${escapeHtml(statusTitle)}</b></span><strong>${escapeHtml(deliveryWindow)}</strong>
<div class="sps"><span class="stp1 d"><i></i>${escapeHtml(orderedLabel)}</span><span class="stp1 d"><i></i>${escapeHtml(packedLabel)}</span><span class="stp1 d n"><i></i>${escapeHtml(inTransitLabel)}</span><span class="stp1 "><i></i>${escapeHtml(deliveredLabel)}</span></div></section>`;
}

export function renderParcelReader({
  subject,
  senderLogo,
  sender,
  addressLine,
  parcelStatus,
  paragraph,
  paragraph2,
  suggestion,
  shortcut,
  placeholder,
}) {
  return `<article class="rd m-parcel" aria-label="Message">
<div class="bx">
<div class="bar" style="position: relative;">
<button class="ib back" aria-label="Back to the list"><svg class="ic" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" stroke-width="1.7"><path d="M15 5l-7 7 7 7"></path></svg></button>
<button class="b"><svg class="ic" aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" stroke-width="1.7"><path d="M4 4h16v5H4zM5 9v11h14V9M10 13h4"></path></svg>Archive</button>
<button class="b desk"><svg class="ic" aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" stroke-width="1.7"><path d="M4 5h16v11H11l-5 4v-4H4z"></path></svg>Ask</button>
<button class="b desk"><svg class="ic" aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" stroke-width="1.7"><path d="M12 3.500a8.500 8.500 0 1 1 0 17 8.500 8.500 0 0 1 0-17zM12 7v5l3.500 2"></path></svg>Later</button>
<button class="ib push" aria-label="More actions"><svg class="ic dt" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" stroke-width="1.7"><path d="M5 12h.01M12 12h.01M19 12h.01"></path></svg></button></div>

<h2>${escapeHtml(subject)}</h2>
<div class="row" style="gap: 12px;"><img class="lgo" src="${escapeHtml(senderLogo)}" alt="">
<div class="sm"><b style="font-weight: 600; font-size: 15px;">${escapeHtml(sender)}</b>
<div class="mute">${escapeHtml(addressLine)}</div></div></div>
${renderParcelStatus(parcelStatus)}
<div class="tx"><p>${escapeHtml(paragraph)}</p><p>${escapeHtml(paragraph2)}</p></div></div>
<div class="qr" role="group" aria-label="Reply or act">
<div class="qrow w">
<button class="qs alt"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"><path d="M7 5h10a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3zM4 10h16M8 3v4M16 3v4"></path></svg>${escapeHtml(suggestion)}<span class="kb desk">${escapeHtml(shortcut)}</span></button></div>

<div class="cmp">
<button class="ib mob" aria-label="Open Ask" style="margin-left: -10px;"><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" stroke-width="1.7"><path d="M4 5h16v11H11l-5 4v-4H4z"></path></svg></button><textarea rows="1" aria-label="Ask about this, or say what to do" placeholder="${escapeHtml(placeholder)}"></textarea>
<button class="ib" aria-label="Dictate" title="Dictate, D"><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" stroke-width="1.7"><path d="M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5.500 11.500a6.500 6.500 0 0 0 13 0M12 18v3"></path></svg></button></div>



</div></article>`;
}

export function renderMailParcelPage({ quietMailInbox, parcelReader }) {
  return `<main class="page">
<div class="page det">
${renderQuietMailInbox(quietMailInbox)}

${renderParcelReader(parcelReader)}
</div></main>`;
}

export function renderMailNewsletterReader({
  artwork,
  label,
  text,
  text2,
  heading,
  paragraph,
  paragraph2,
  paragraph3,
  buttonLabel,
  shortcut,
  placeholder,
}) {
  return `<article class="rd m-news" aria-label="Message">
<div class="bx">
<div class="bar" style="position: relative;">
<button class="ib back" aria-label="Back to the list"><svg class="ic" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" stroke-width="1.7"><path d="M15 5l-7 7 7 7"></path></svg></button>
<button class="b"><svg class="ic" aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" style="fill: none;"><path d="M7 4h10v16l-5-4-5 4z"></path></svg>Save</button>
<button class="b"><svg class="ic" aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" stroke-width="1.7"><path d="M4 4h16v5H4zM5 9v11h14V9M10 13h4"></path></svg>Archive</button>
<button class="b desk"><svg class="ic" aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" stroke-width="1.7"><path d="M4 5h16v11H11l-5 4v-4H4z"></path></svg>Ask</button>
<button class="b desk"><svg class="ic" aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" stroke-width="1.7"><path d="M12 3.500a8.500 8.500 0 1 1 0 17 8.500 8.500 0 0 1 0-17zM12 7v5l3.500 2"></path></svg>Later</button>
<button class="ib push" aria-label="More actions"><svg class="ic dt" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" stroke-width="1.7"><path d="M5 12h.01M12 12h.01M19 12h.01"></path></svg></button></div>

<div class="ppr">
<header class="mst"><img class="mlg" src="${escapeHtml(artwork)}" alt=""><b>${escapeHtml(label)}</b><span class="mln"><span>${escapeHtml(text)}</span><span>${escapeHtml(text2)}</span></span></header>
<h2>${escapeHtml(heading)}</h2>
<div class="tx srf"><p>${escapeHtml(paragraph)}</p><p>${escapeHtml(paragraph2)}</p><p>${escapeHtml(paragraph3)}</p></div></div></div>
<div class="qr" role="group" aria-label="Reply or act">
<div class="qrow w">
<button class="qs alt"><svg class="ic" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"><path d="M11 4.500a6.500 6.500 0 1 1 0 13 6.500 6.500 0 0 1 0-13zM16 16l4.500 4.500"></path></svg>${escapeHtml(buttonLabel)}<span class="kb desk">${escapeHtml(shortcut)}</span></button></div>

<div class="cmp">
<button class="ib mob" aria-label="Open Ask" style="margin-left: -10px;"><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" stroke-width="1.7"><path d="M4 5h16v11H11l-5 4v-4H4z"></path></svg></button><textarea rows="1" aria-label="Ask about this, or say what to do" placeholder="${escapeHtml(placeholder)}"></textarea>
<button class="ib" aria-label="Dictate" title="Dictate, D"><svg class="ic" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" stroke-width="1.7"><path d="M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5.500 11.500a6.500 6.500 0 0 0 13 0M12 18v3"></path></svg></button></div>



</div></article>`;
}

export function renderMailQuietPage({ quietMailInbox, mailNewsletterReader }) {
  return `<main class="page">
<div class="page ">
${renderQuietMailInbox(quietMailInbox)}

${renderMailNewsletterReader(mailNewsletterReader)}
</div></main>`;
}

export function renderReplyComposer({ label, draft, shortcut }) {
  return `<div class="dc">
<div class="row"><b style="font-weight: 600;">${escapeHtml(label)}</b>
<button class="ib push" aria-label="Discard this reply"><svg class="ic" aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" stroke-width="1.7"><path d="M6 6l12 12M18 6L6 18"></path></svg></button></div><textarea class="rt" rows="6" aria-label="Your reply">${escapeHtml(draft)}</textarea>
<div class="bar">
<button class="b p">Send<span class="kb desk">${escapeHtml(shortcut)}</span></button>
<button class="b">Shorter</button>
<button class="b t push"><svg class="ic" aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" stroke-width="1.7"><path d="M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5.500 11.500a6.500 6.500 0 0 0 13 0M12 18v3"></path></svg>Say it instead</button></div></div>`;
}

export function renderReplyReader({ heading, artwork, label, detail, paragraph, paragraph2, paragraph3, replyComposer }) {
  return `<article class="rd m-person" aria-label="Message">
<div class="bx">
<div class="bar" style="position: relative;">
<button class="ib back" aria-label="Back to the list"><svg class="ic" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" stroke-width="1.7"><path d="M15 5l-7 7 7 7"></path></svg></button>
<button class="b p"><svg class="ic" aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" stroke-width="1.7"><path d="M10 6L4 12l6 6M4 12h10a6 6 0 0 1 6 6v1"></path></svg>Reply</button>
<button class="b"><svg class="ic" aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" stroke-width="1.7"><path d="M4 4h16v5H4zM5 9v11h14V9M10 13h4"></path></svg>Archive</button>
<button class="b desk"><svg class="ic" aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" stroke-width="1.7"><path d="M4 5h16v11H11l-5 4v-4H4z"></path></svg>Ask</button>
<button class="b desk"><svg class="ic" aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" stroke-width="1.7"><path d="M12 3.500a8.500 8.500 0 1 1 0 17 8.500 8.500 0 0 1 0-17zM12 7v5l3.500 2"></path></svg>Later</button>
<button class="ib push" aria-label="More actions"><svg class="ic dt" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" stroke-width="1.7"><path d="M5 12h.01M12 12h.01M19 12h.01"></path></svg></button></div>

<h2>${escapeHtml(heading)}</h2>
<div class="row" style="gap: 12px;"><img class="lgo" src="${escapeHtml(artwork)}" alt="">
<div class="sm"><b style="font-weight: 600; font-size: 15px;">${escapeHtml(label)}</b>
<div class="mute">${escapeHtml(detail)}</div></div></div>
<div class="tx"><p>${escapeHtml(paragraph)}</p><p>${escapeHtml(paragraph2)}</p><p>${escapeHtml(paragraph3)}</p></div></div>
<div class="qr" role="group" aria-label="Reply or act">



${renderReplyComposer(replyComposer)}

</div></article>`;
}

export function renderMailReplyPage({ mailInbox, replyReader }) {
  return `<main class="page">
<div class="page det">
${renderMailInbox(mailInbox)}

${renderReplyReader(replyReader)}
</div></main>`;
}

export function renderRouteMailReader({ kind, toolbar, subject, mark, sender, byline, content, dock, readingClass, sheet = '', hidesTitle = false, aiSummary = '', notes = '', account = '', more = '' }) {
  return `<article class="rd m-${kind}${sheet ? ` ${sheet}` : ''}" aria-label="Message">
<div class="bx reader-in ${readingClass}" tabindex="-1">
<div class="bar" data-mail-toolbar data-reader-toolbar role="group" aria-label="Actions for this mail">${toolbar}</div>
 ${kind === 'news' ? `${aiSummary}${notes}<div class="ppr"><header class="mst">${mark}<b>${escapeHtml(sender)}</b>${byline ? `<span class="mln">${byline}</span>` : ''}${account}</header>
<h2 class="detail-title${hidesTitle ? ' sr-only' : ''}" dir="auto">${escapeHtml(subject)}</h2>${content}</div>${more}` : `<h2 class="detail-title" dir="auto">${escapeHtml(subject)}</h2>
<div class="row" style="gap: 12px;">${mark}
<div class="sm"><b style="font-weight: 600; font-size: 15px;">${escapeHtml(sender)}</b>
${byline ? `<div class="mute">${byline}</div>` : ''}</div>${account}</div>
${aiSummary}${notes}${content}${more}`}</div>
${dock ? `<div class="qr" role="group" aria-label="Reply or act">${dock}</div>` : ''}</article>`;
}

export function renderMailFactCard({ title, timing, address, controls }) {
  return `<section class="fcs"><span class="src1"><b>${escapeHtml(title)}</b></span>
${timing ? `<strong>${escapeHtml(timing)}</strong>` : ''}
${address ? `<p>${escapeHtml(address)}</p>` : ''}${controls || ''}</section>`;
}
