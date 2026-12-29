import { renderMediaActs, renderMediaSummary } from '../player/mediaActs.js';
import { episodeNotes } from '../player/show-notes.js';
import { supportedFeedSummary } from '../places/feed/row-copy.js';
import { designGlanceWidgets } from '../design/glance.js';
import { renderOpenGlance } from '../design/panels.js';
import { designSurface, renderRouteRail, usesDesign } from '../design/production.js';
import { canShowSummary, summaryIsPrivate } from '../reader/openedSummary.js';
import { isSocialPost } from '../shared/socialSummary.js';
import { aiMark } from '../shared/aiMark.js';
import { summaryButton } from '../reader/summaryControl.js';
import { summaryProblem, summaryRetry } from '../reader/summaryStatus.js';
import { longerParagraphs, renderAiSummary, writtenSummary } from '../reader/aiSummary.js';
import { contextEvidence } from './related.js';
import { renderTranslation } from './translation.js';
import { contextButtons } from '../places/ask/context.js';
import { openItem, readerItem } from '../places/ask/screen.js';
import { escapeHtml } from '../shared/html.js';
import { creatorName } from '../shared/showName.js';
import { shortcutLabelOf } from '../shared/shortcuts.js';
import { iconSvg } from '../shared/icons.js';
import { PRIVATE_LINE } from '../shared/privacy.js';
import { chaptersOf, renderChapters } from '../player/chapters.js';
import { hasDeclaredTranscript, renderTranscript } from '../player/transcript.js';
import { renderPlayingStrip } from '../player/views.js';
import { renderAsk, renderAskDot, renderAskFoot, renderAskHead } from '../places/ask/views.js';
import { renderTrackingDot, renderTrackingPanel } from '../places/tracking/views.js';
import { TRACKING_WORDS } from '../places/tracking/words.js';
import { hasTrackingContent } from '../places/mail/trackingRoute.js';
import { renderLearningRow } from './learningRow.js';
import { renderWidgetEmpty, widgetsFor } from './widgets.js';

/** While Focus is open Ask is there, and only there: one box, not two. */
function uncovered(render) {
  return (state) => (state.focus?.isOpen ? '' : render(state));
}

/** The tabs of the panel. One can have a part above and below what scrolls. */
const TABS = [
  { id: 'glance', label: 'Glance', icon: 'widgets', render: renderGlance, foot: renderGlanceControls },
  { id: 'tracking', label: TRACKING_WORDS.tabLabel, icon: 'parcel', render: renderTrackingPanel, dot: renderTrackingDot, exists: (state) => Boolean(state.server?.tracking) || hasTrackingContent(state) },
  { id: 'summary', label: 'Context', icon: 'summary', render: renderSummary, exists: state => !usesDesign(state) || Boolean(readerItem(state)) || Boolean(contextTranscriptItem(state)) },
  { id: 'ask', label: 'Ask', icon: 'ask', render: uncovered(renderAsk), head: uncovered(renderAskHead), foot: uncovered(renderAskFoot), dot: renderAskDot, exists: (state) => Boolean(state.server.ask || state.ask?.context) },
];
const tabsFor = (state) => TABS.filter(({ exists }) => !exists || exists(state));

const titleOf = (widget, state) => (typeof widget.title === 'function' ? widget.title(state) : widget.title);

export function renderPanel(state) {
  if (state.isLiveMode && state.live?.status === 'disconnected') return '';
  const { isOpen, tab } = state.panel;
  const panelKey = shortcutLabelOf(state.shortcuts, 'panel');
  const askKey = shortcutLabelOf(state.shortcuts, 'ask');
  if (!isOpen) {
    return `<aside class="panel-rail" aria-label="Side panel">${tabsFor(state).filter(({ id }) => id !== 'tracking').map(({ id, label, icon, dot }) => `<button type="button" class="icon-btn" data-action="open-panel" data-tab="${id}" aria-expanded="false" aria-label="Open ${label}" title="${label}${{ glance: ` (${escapeHtml(panelKey)})`, ask: ` (${escapeHtml(askKey)})` }[id] || ''}">${iconSvg(icon, 20)}${dot?.(state) || ''}</button>`).join('')}</aside>`;
  }
  const tabs = tabsFor(state);
  if (usesDesign(state)) {
    if (!tabs.some(candidate => candidate.id === tab)
        || (tab === 'summary' && !openItem(state) && !contextTranscriptItem(state))
        || (tab === 'tracking' && !hasTrackingContent(state)
            && !state.tracking?.undo && !state.tracking?.busy)) {
      return renderRouteRail(state);
    }
  }
  if (tab === 'glance' && usesDesign(state)) {
    const widgets = designGlanceWidgets(state);
    if (!widgets && !state.panel.editing) return renderRouteRail(state);
    return designSurface(state, renderOpenGlance({
      tabs: tabs.map(({ id, label, dot }) => ({ id, label, badge: dot?.(state, true) })),
      widgets,
      editing: state.panel.editing,
      canEdit: !state.isReadOnly,
      canAdd: widgetsFor(state).some(({ id }) => !state.panel.order.includes(id)),
      canReset: state.panel.order.length > 0,
      strip: renderPlayingStrip(state),
    }), 'route-design-glance');
  }
  if (tab === 'tracking' && usesDesign(state)) {
    return designSurface(state, `<aside class="ask panel pn-tracking" aria-label="Side panel">
<div class="ah">
<div class="seg" role="tablist" aria-label="Side panel">
${tabs.map(({ id, label, dot }) => `<button class="${id === 'tracking' ? 'on' : ''}" role="tab" data-action="open-panel" data-tab="${id}" id="panel-tab-${id}" aria-controls="panel-body" aria-selected="${id === 'tracking'}" tabindex="${id === 'tracking' ? 0 : -1}">${escapeHtml(label)}${dot?.(state, true) || ''}</button>`).join('')}</div>
<button class="ib" aria-label="Close the side panel" title="Close (${escapeHtml(panelKey)})" data-action="toggle-panel">${iconSvg('close', 19)}</button></div>
${renderPlayingStrip(state)}<div class="ab panel-body is-tracking" style="padding: 0 14px 14px;" id="panel-body" role="tabpanel" tabindex="0" aria-labelledby="panel-tab-tracking">${renderTrackingPanel(state)}</div></aside>`, 'route-design-glance route-design-tracking');
  }
  if (tab === 'summary' && usesDesign(state)) {
    // Context in the reference's panel frame (styles.css .ask, .ah, .seg, .ab, .cx), like Glance.
    return designSurface(state, `<aside class="ask panel" aria-label="Side panel">
<div class="ah">
<div class="seg" role="tablist" aria-label="Side panel">
${tabs.map(({ id, label, dot }) => `<button class="${id === 'summary' ? 'on' : ''}" role="tab" data-action="open-panel" data-tab="${id}" id="panel-tab-${id}" aria-controls="panel-body" aria-selected="${id === 'summary'}" tabindex="${id === 'summary' ? 0 : -1}">${escapeHtml(label)}${dot?.(state, true) || ''}</button>`).join('')}</div>
<button class="ib" aria-label="Close the side panel" title="Close (${escapeHtml(panelKey)})" data-action="toggle-panel">${iconSvg('close', 19)}</button></div>
${renderPlayingStrip(state)}<div class="ab panel-body is-summary" style="padding: 6px 14px 18px;" id="panel-body" role="tabpanel" tabindex="0" aria-labelledby="panel-tab-summary">${renderSummary(state)}</div></aside>`, 'route-design-glance route-design-context');
  }
  const current = tabs.find(({ id }) => id === tab) || tabs[0];
  return `
    <aside class="panel" aria-label="Side panel">
      <span class="panel-grab" aria-hidden="true"></span>
      <header class="panel-head">
        <div class="panel-tabs" role="tablist" aria-label="Side panel">
          ${tabs.map(({ id, label, dot }) => `<button type="button" role="tab" id="panel-tab-${id}" data-action="open-panel" data-tab="${id}" aria-selected="${id === current.id}" aria-controls="panel-body" tabindex="${id === current.id ? 0 : -1}"><span>${label}</span>${dot?.(state) || ''}</button>`).join('')}
        </div>
        <button type="button" class="icon-btn" data-action="toggle-panel" aria-label="Close the side panel" title="Close (${escapeHtml(panelKey)})">${iconSvg('close', 17)}</button>
      </header>
      ${usesDesign(state) ? designSurface(state, renderPlayingStrip(state), 'route-design-strip') : ''}
      ${current.head?.(state) || ''}
      <div class="panel-body is-${current.id}" id="panel-body" role="tabpanel" tabindex="0" aria-labelledby="panel-tab-${current.id}">${current.render(state)}</div>
      ${current.foot?.(state) || ''}
    </aside>
  `;
}

function renderGlance(state) {
  const { order, folded, editing, widgetOptions = {} } = state.panel;
  const available = widgetsFor(state);
  const widgets = order.map((id) => available.find((widget) => widget.id === id)).filter(Boolean)
    .map(widget => {
      const options = widgetOptions[widget.id] || {};
      return { ...widget, ...options, html: options.visibility === 'Off' ? '' : widget.render(state) };
    }).filter(({ html, visibility }) => editing || html || visibility === 'Always');
  return `
    ${!order.length ? '<p class="glance-empty">Choose what to show in Glance.</p>' : ''}
    <div class="glance-grid">${widgets
      .map((widget) => {
        const isFolded = folded.includes(widget.id);
        const isInlineOpen = state.panel.inlineWidget === widget.id;
        const showMenu = editing || (!state.isReadOnly && (widget.id === 'clocks' || widget.id === 'countdowns'));
        return `
        <section class="widget ${!isInlineOpen && widget.size === 'Small' ? 'is-small-widget' : ''} ${isFolded ? 'is-folded' : ''}" data-widget="${widget.id}" data-key="widget-${widget.id}">
          <h2 class="widget-head">
            <button type="button" class="widget-fold" data-action="fold-widget" data-id="${widget.id}" aria-expanded="${!isFolded}" draggable="${editing}">
              <span class="tile is-small tone-${widget.tone}">${iconSvg(widget.icon, 13)}</span><span>${escapeHtml(titleOf(widget, state))}</span><span class="group-chevron">${iconSvg('down', 14)}</span>
            </button>
            ${showMenu ? `<button type="button" class="widget-more" data-action="open-menu" data-menu="widget" data-id="${widget.id}" aria-haspopup="menu" aria-label="Change ${escapeHtml(titleOf(widget, state))}">${iconSvg('dots', 15)}</button>` : ''}
          </h2>
          ${isFolded ? '' : widget.html || renderWidgetEmpty(state, widget.id)}
        </section>`;
      })
      .join('')}${renderLearningRow(state)}</div>
  `;
}

function renderGlanceControls(state) {
  if (state.isReadOnly) return '';
  const { order, editing } = state.panel;
  const canAdd = widgetsFor(state).some(({ id }) => !order.includes(id));
  return `
    <div class="glance-actions">
      <button type="button" class="btn" data-action="edit-glance" aria-pressed="${Boolean(editing)}">${editing ? 'Done' : 'Edit'}</button>
      ${editing && canAdd ? `<button type="button" class="add-widget" data-action="open-menu" data-menu="add-widget" aria-haspopup="menu">${iconSvg('plus', 14)}<span>Add widgets</span></button>` : ''}
      ${editing && order.length ? '<button type="button" class="reset-glance" data-action="reset-glance">Reset Glance</button>' : ''}
    </div>
  `;
}

function contextTranscriptItem(state) {
  const id = state.panel?.transcriptId;
  if (!id) return null;
  const item = state.items?.find((entry) => entry.id === id) || null;
  return item && hasDeclaredTranscript(state, item) ? item : null;
}

export function renderSummary(state) {
  const transcriptItem = contextTranscriptItem(state);
  const item = openItem(state) || transcriptItem;
  if (!item) return '<p class="panel-empty">Open something to see its summary.</p>';
  if (transcriptItem && openItem(state)?.id !== transcriptItem.id) {
    return `<div class="cx summary">
      <section class="context-intro"><h3>${escapeHtml(transcriptItem.title)}</h3></section>
      ${renderMediaActs(state, transcriptItem, 'panel')}
      ${renderMediaSummary(state, transcriptItem)}
      ${renderTranscript(state, transcriptItem, { designed: usesDesign(state) })}
    </div>`;
  }
  const wait = state.summaryWait?.id === item.id ? state.summaryWait : null;
  const isPrivate = summaryIsPrivate(item) || wait?.state === 'private';
  const heading = item.kind === 'social' ? item.title?.replace(/\s+https?:\/\/\S+(?:\s+#[\p{L}\p{N}_]+)*\s*$/iu, '').trim() || item.title : item.title;
  const detail = isPrivate ? null : item.contextSummary;
  const summary = isPrivate ? '' : detail?.text || (item.kind === 'mail'
    ? item.overview || item.mail?.summary?.text
    : state.isServerMode ? supportedFeedSummary(item) : item.gist);
  const points = isPrivate ? [] : detail?.points || item.keyPoints || [];
  const hasFailed = !isPrivate && wait?.state === 'failed' && state.isServerMode && !state.isReadOnly && canShowSummary(item);
  const control = hasFailed ? summaryRetry(item, 'b') : summaryButton(state, item);
  const loading = !isPrivate && ['waiting', 'working'].includes(wait?.state) && (wait.detail ? !detail : !summary);
  const status = isPrivate ? 'This item is private.' : wait?.message || summaryProblem(item, wait) || {
    paused: 'Summaries are paused. Activity shows when they continue.',
    off: state.server?.ai?.state === 'off' ? 'Intelligence is off in Settings.' : 'Choose a model for Intelligence to get summaries.',
    none: 'There is too little text to summarise.',
    unavailable: 'This item cannot be summarised here.',
  }[wait?.state];
  const copy = summary ? longerParagraphs(summary, 'sum')
    : isSocialPost(item) && !status ? ''
      : `<p class="sum mute" role="status">${escapeHtml(status || (canShowSummary(item) ? 'No summary yet.' : 'There is no summary for this item.'))}</p>`;
  const skeleton = `<div class="context-loading" role="status" aria-label="Writing a summary">
    ${Array.from({ length: 6 }, () => '<i class="sk" aria-hidden="true"></i>').join('')}
  </div>`;
  const links = item.kind === 'podcast' ? episodeNotes(item.body).links : [];
  const chapters = item.kind === 'podcast' ? chaptersOf(state, item) : [];
  const { related, privateNotes } = contextEvidence(state.items, item);
  if (usesDesign(state)) {
    // The reference's Context: who it is from, the summary, its next steps, then sections only when they have something.
    const byline = [...new Set([creatorName(item).split('<')[0].trim(), item.kind === 'mail' ? item.title : item.sourceLabel].filter(Boolean))].join(', ');
    const buttons = isPrivate ? '' : contextButtons(state, item, '', 2, 'b');
    const section = (title, body, name = '', mark = false) => body ? `<section${name ? ` class="${name}" aria-label="${escapeHtml(title)}"` : ''}><h3>${mark ? aiMark({ label: 'AI' }) : ''}${escapeHtml(title)}</h3>${body}</section>` : '';
    // The reader opens with the AI summary block, so Context does not say it again: it starts at the takeaways.
    const readerSays = state.isServerMode && canShowSummary(item) && !isPrivate;
    // The summary is on the card above the item, at both lengths, so Context does not say it again. A post has no card.
    const onCard = readerSays && !isSocialPost(item) && Boolean(renderAiSummary(state, item));
    const asked = onCard && state.mediaSummary?.state === 'done' ? '' : renderMediaSummary(state, item, { withPoints: false });
    const saysMore = !onCard && !asked && readerSays && Boolean(detail?.text) && state.summaryExpanded !== item.id && detail.text !== writtenSummary(state, item);
    const writer = item.overviewWriter?.by || 'Counterphase';
    const what = item.kind === 'mail' ? 'message' : item.kind === 'podcast' ? 'episode' : item.kind === 'video' ? 'video' : 'item';
    const relatedLink = ({ item: other, reason }) => `<button type="button" class="ln ask-source" data-action="open-ask-source" data-id="${escapeHtml(other.id)}">${iconSvg(other.kind, 17)}<span><b>${escapeHtml(other.title)}</b><span class="sm mute">${escapeHtml(reason)}</span></span></button>`;
    const otherViews = isPrivate ? [] : (item.storyEvents?.different || []).flatMap(id => {
      const other = state.items.find(one => one.id === id);
      return other && !summaryIsPrivate(other) ? [{ item: other, reason: other.sourceLabel || other.author || '' }] : [];
    });
    const overlap = new Set(otherViews.map(({ item }) => item.id));
    if (loading && !onCard) return `<div class="cx summary">${skeleton}${wait.detail ? '' : control}</div>`;
    return `<div class="cx summary">
      ${onCard && !hasFailed || readerSays && !saysMore && (summary || !status) && !(summary && wait?.detail && status) ? '' : `<section class="context-intro">${byline ? `<h3>${escapeHtml(byline)}</h3>` : ''}${readerSays && !saysMore ? (summary || !status ? '' : copy) : saysMore ? longerParagraphs(summary, 'sum', `${aiMark({ label: 'AI' })} `) : copy}
      ${summary && wait?.detail && status ? `<p class="sm mute" role="status">${escapeHtml(status)}</p>` : ''}${hasFailed && readerSays && !loading ? control : ''}</section>`}
      ${asked}
      ${buttons ? buttons.replace('class="context-actions', 'class="col context-actions') : ''}
      ${!isPrivate ? renderTranslation(state, item) : ''}
      ${section('Takeaways', !onCard && points.length ? `<ul>${points.slice(0, 5).map(point => `<li>${escapeHtml(point)}</li>`).join('')}</ul>` : '', '', true)}
      ${chapters.length && !isPrivate ? renderChapters(chapters, item) : ''}
      ${!isPrivate && transcriptItem?.id === item.id ? renderTranscript(state, item, { designed: true }) : ''}
      ${section('Episode links', !isPrivate && links.length ? links.map(([url, host]) => `<a class="ln" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${iconSvg('link', 17)}<span><b>${escapeHtml(host)}</b></span></a>`).join('') : '', 'context-links')}
      ${section('Other reports', otherViews.map(relatedLink).join(''))}
      ${section('Related', related.filter(({ item }) => !overlap.has(item.id)).map(relatedLink).join('')
        + (privateNotes ? `<p class="sm mute">${privateNotes === 1 ? 'One related private note was' : `${privateNotes} related private notes were`} excluded.</p>` : ''), 'context-related')}
      ${control && !readerSays ? `<div class="context-summary-control">${control}</div>` : ''}
      ${!onCard && points.length ? `<p class="context-ai-note">${aiMark({ label: 'AI' })}<span>Lines with this mark were written by ${escapeHtml(writer)} from this ${what}. Check the ${what} before you rely on them.</span></p>` : ''}
    </div>`;
  }
  if (isPrivate) return `<div class="panel-private">${iconSvg('lock', 22)}<b>${PRIVATE_LINE}</b>${control}</div>`;
  return `
    <article class="summary">
      <h2>${escapeHtml(heading)}</h2>
      ${loading ? skeleton : copy}
      ${control}
      ${contextButtons(state, item, '', 2)}
      ${renderTranslation(state, item)}
      ${points.length ? `<ul>${points.map((point) => `<li>${escapeHtml(point)}</li>`).join('')}</ul>` : ''}
      ${chapters.length ? renderChapters(chapters, item) : ''}
      ${links.length ? `<section aria-label="Episode links"><h3>Episode links</h3><ul>${links.map(([url, host]) => `<li><a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(host)}</a></li>`).join('')}</ul></section>` : ''}
      <section class="context-related" aria-label="Related items">
        <h3>Related items</h3>
        ${related.length ? related.map(({ item: other, reason }) => `<button type="button" class="ask-source" data-action="open-ask-source" data-id="${escapeHtml(other.id)}">${iconSvg(other.kind, 16)}<span><b>${escapeHtml(other.title)}</b><small>${escapeHtml(reason)}</small></span></button>`).join('') : '<p>No related items found.</p>'}
        ${privateNotes ? `<p>${privateNotes === 1 ? 'One related private note was' : `${privateNotes} related private notes were`} excluded.</p>` : ''}
      </section>
    </article>`;
}
