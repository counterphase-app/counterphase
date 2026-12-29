import { supportedFeedSummary } from './row-copy.js';
import { renderStoryCopies } from '../../shared/storyCopies.js';
import { titleWithoutAddress } from '../../shared/importance.js';
import { isEditorialHome } from '../../frame/navigation.js';
import { playableOf } from '../../player/playable.js';
import { rowDetail, rowProgress } from '../../player/views.js';
import { renderThumb } from '../../reader/pictures.js';
import { xListCopy } from '../../reader/xPost.js';
import { FOR_YOU_INVITE_BUTTON, FOR_YOU_INVITE_LINE, FOR_YOU_REFILLING_LINE } from '../../shared/agentFirst.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg, voiceWaveSvg } from '../../shared/icons.js';
import { canDragFeed } from '../../shared/itemDrag.js';
import { originMark } from '../../shared/origin.js';
import { renderAvatar, renderLock, renderWhy, whyOf } from '../../shared/parts.js';
import { canRelateStory, createRelatedStories, preparedSummary } from '../../shared/relatedStories.js';
import { firstRows, isGroupFolded, renderGroup, rowClasses } from '../../shared/row.js';
import { editionItem, isFeedItem } from './edition.js';
import { socialNetworkLabel, socialNetworkOf } from './socialNetworks.js';
import { renderFeedCard } from './cards.js';
import { feedLookOf } from './flow/state.js';
import { groupMoreItems, sourceNameOf } from './tiers.js';
import { renderFeedEnd } from './views.js';

const RAIL_LIMIT = 4;
const TYPES = { reading: 'Article', podcast: 'Podcast', video: 'Video', social: 'Post' };

export function isEditorialFeed(state) {
  return state.section === 'feed' && state.place?.id === 'feed' && isEditorialHome(state) && state.statusFilter === 'active'
    && !state.query?.trim() && !state.view?.hasFilter && !state.feed?.topic
    && !state.mobileDetailOpen && feedLookOf(state) === 'list';
}

function relatedPool(state) {
  const kinds = state.place.parts ? new Set(state.place.parts.map(({ section }) => section)) : null;
  const edition = state.feed?.edition;
  const known = edition && new Set([...edition.first, ...(edition.rest || [])]);
  const disabled = new Set(state.chosen?.modules?.filter(({ on }) => on === false).map(({ id }) => id));
  const hidden = new Set(state.feed?.hiddenTopicItemIds);
  return state.items.filter((item) => item.status === 'active' && isFeedItem(item)
    && (!kinds || kinds.has(item.kind)) && (!known || known.has(item.id))
    && !hidden.has(item.id) && !disabled.has(item.module)
    && !(state.server?.x?.enabled === false && socialNetworkOf(item) === 'x')).map((item) => editionItem(item, state.feed));
}

function sourceCue(item) {
  const source = sourceNameOf(item);
  const network = socialNetworkOf(item);
  const kind = network ? socialNetworkLabel(network) : TYPES[item.kind];
  const account = network && item.extra?.via === 'grok-x' ? item.author : '';
  return [...new Set([kind, account, source].filter(Boolean))].join(' · ');
}

function renderRelated(matches) {
  if (!matches.length) return '';
  return `<div class="editorial-related">
    <h3>Related coverage</h3>
    <ul>${matches.map(({ item, reason }) => `<li>
      <button type="button" data-action="open-report" data-id="${escapeHtml(item.id)}">
        <span class="editorial-detail">${escapeHtml(sourceCue(item))}</span>
        <strong>${escapeHtml(titleWithoutAddress(item))}</strong>
        <span class="editorial-detail">${escapeHtml(reason)}</span>
      </button>
    </li>`).join('')}</ul>
  </div>`;
}

function renderRailItem(state, { item, group, reason, related }) {
  const id = escapeHtml(item.id);
  const playing = state.podcast.playingId === item.id;
  const title = titleWithoutAddress({ ...item, title: xListCopy(state, item)?.text ?? item.title });
  const detail = [TYPES[item.kind], rowDetail(item)].filter(Boolean).join(' · ');
  const thumb = renderThumb(item);
  const source = sourceCue(item);
  const summary = supportedFeedSummary(item) || preparedSummary(item);
  const canPlay = !state.isReadOnly && playableOf(item, state);
  return `<article class="${rowClasses(state, item, 'item-card editorial-entry')}${related.length ? ' has-related' : ''}" id="item-${id}" data-id="${id}" data-key="${id}"${groupTarget(group)}${canDragFeed(state, item) ? ' draggable="true"' : ''}>
    <button type="button" class="item editorial-entry-open" data-action="select-item" data-id="${id}" aria-current="${state.selectedId === item.id}">
      ${thumb || `<span class="editorial-entry-art tone-${escapeHtml(item.avatarTone)}" aria-hidden="true">${iconSvg(item.kind, 22)}</span>`}
      <span class="editorial-entry-copy">
        <span class="editorial-source">${originMark(state, item) || renderAvatar(state, item)}<span>${escapeHtml(source)}</span>${renderLock(item)}</span>
        <strong>${escapeHtml(title)}</strong>
        <span class="editorial-detail">${escapeHtml(playing ? 'Playing' : detail)}${item.saved ? iconSvg('saved', 13) : ''}</span>
        ${summary ? `<span class="editorial-entry-summary">${escapeHtml(summary)}</span>` : ''}
        ${renderWhy(reason, item)}
        ${state.isServerMode ? rowProgress(item) : ''}
      </span>
    </button>
    ${renderStoryCopies(item)}
    ${renderRelated(related)}
    ${canPlay ? `<button type="button" class="card-act is-icon editorial-entry-play" data-action="pod-play" data-id="${id}" aria-label="${playing ? 'Pause' : 'Play'} ${escapeHtml(titleWithoutAddress(item))}">${iconSvg(playing ? 'pause' : 'play', 16)}</button>` : ''}
  </article>`;
}

function renderPrompt(state, hasPicks) {
  if (state.feed?.refillBusy) return `<div class="editorial-prompt" role="status">${voiceWaveSvg(17)}<span>${FOR_YOU_REFILLING_LINE}</span></div>`;
  if (state.isReadOnly || !state.server?.ask) return '';
  return `<div class="editorial-prompt">${voiceWaveSvg(17)}<span>${hasPicks ? 'What would you like more of?' : FOR_YOU_INVITE_LINE}</span>
    <button type="button" data-action="for-you-tell-agent">${FOR_YOU_INVITE_BUTTON} <span aria-hidden="true">↗</span></button>
  </div>`;
}

const hasRankEvidence = (item) => !item.private && !item.localLabel?.localOnly && !item.lowered
  && (item.priority === 'lifted' || item.pagePlace != null || item.forYouPick || item.ruledBy);

const groupTarget = (group) => ` data-group="${escapeHtml(group.id)}"`
  + (group.dropSection ? ` data-drop-section="${escapeHtml(group.dropSection)}"` : '');

/** Present the visible ranking tiers with a lead and up to four following items. */
export function renderEditorialFeed(state, groups) {
  if (!isEditorialFeed(state)) return '';
  const candidates = groups.flatMap((group) => {
    if (group.dropOnly || isGroupFolded(state, group, `feed:${group.part || group.id}`)) return [];
    const ranked = group.id === 'more'
      ? { ...group, isMoreGroups: false, items: [...group.items].sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0)) }
      : group;
    return firstRows(state, ranked).shown
      .filter((item) => item.sectionChoice !== 'more' && (!item.lowered || item.sectionChoice === 'for-you'))
      .map((item) => ({ item, group, reason: whyOf(state, item) }));
  });
  // Keep the edition order within each set. Explicit placement and pinned
  // items take precedence, then use the existing personal and ranking signals.
  const manual = candidates.filter(({ item }) => item.pinned || item.sectionChoice === 'for-you');
  const personal = candidates.filter(({ group, item, reason }) => group.feedTier && (reason || item.personFavourite)
    && !item.pinned && !item.sectionChoice);
  const ranked = candidates.filter(({ group, item, reason }) => group.feedTier === 'forYou'
    && !item.pinned && !item.sectionChoice && !reason && hasRankEvidence(item));
  const priority = [...manual, ...personal, ...ranked];
  const [lead, ...following] = priority.length ? priority : candidates.filter(({ item }) => !item.read).slice(0, 1);
  const pool = relatedPool(state);
  const relatedTo = createRelatedStories(pool);
  const hidden = new Set(state.feed?.hiddenTopicItemIds);
  const manualIds = new Set(manual.map(({ item }) => item.id));
  const linksFor = (item, exclude, limit) => hidden.has(item.id) ? [] : relatedTo(item, { exclude, limit });
  if (lead) lead.related = linksFor(lead.item, manualIds, 3);
  const featured = new Set(lead ? [lead.item.id, ...lead.related.map(({ item }) => item.id)] : []);
  const next = following.filter(({ item }) => !featured.has(item.id)).slice(0, RAIL_LIMIT);
  for (const { item } of next) featured.add(item.id);
  for (const entry of next) {
    entry.related = linksFor(entry.item, featured, 1);
    for (const { item } of entry.related) featured.add(item.id);
  }
  const relatedIds = new Set(pool.filter(canRelateStory).map(({ id }) => id));
  const rest = groups.flatMap((group) => {
    if (group.dropOnly) return [group];
    if (group.isForYouInvite) return group.dropSection ? [{ ...group, dropOnly: true }] : [];
    const items = group.items.filter(({ id }) => !featured.has(id)).map((item) => item.alsoIn?.length
      ? { ...item, alsoIn: item.private || item.localLabel?.localOnly ? [] : item.alsoIn.filter(({ id }) => relatedIds.has(id) && !featured.has(id)) }
      : item);
    if (!items.length && group.feedTier !== 'favourites') {
      return group.dropSection ? [{ ...group, items, dropOnly: true }] : [];
    }
    const worth = group.feedTier === 'forYou' && items.some((item) => hasRankEvidence(item) || whyOf(state, item));
    const title = worth ? 'Worth your time' : group.id === 'more' ? 'Everything else' : group.title;
    const moreGroups = group.isMoreGroups && (items.length !== group.items.length || items.some((item, index) => item !== group.items[index]))
      ? groupMoreItems(items, {
          grouping: group.grouping,
          trending: state.feed?.trending,
          interestMatchesById: state.interestMatchesById,
          openGroups: state.feed?.openMoreGroups,
        })
      : group.moreGroups;
    return [{ ...group, items, title, moreGroups }];
  });
  if (!lead && !rest.some(({ items }) => items.length) && !state.server?.ask && !state.feed?.refillBusy) return '';

  const hasRemainder = rest.some(({ items }) => items.length);
  const hero = lead ? `<div${groupTarget(lead.group)}>${renderFeedCard(state, lead.item, lead.group, {
    editorial: true,
  })}${renderRelated(lead.related)}</div>` : '';
  const prompt = renderPrompt(state, priority.length > 0);
  return `<div class="editorial-feed">
    ${hero || prompt ? `<div class="editorial-grid">
      <div class="editorial-main">${hero}${prompt}</div>
      ${next.length ? `<section class="editorial-queue" aria-labelledby="editorial-next">
          <header class="editorial-heading"><h2 id="editorial-next">Up next</h2></header>
          ${next.map((entry) => renderRailItem(state, entry)).join('')}
      </section>` : ''}
    </div>` : ''}
    ${rest.length ? `<div class="groups editorial-rest">${rest.map((group) => renderGroup(state, group)).join('')}</div>` : ''}
    ${(lead || hasRemainder) ? renderFeedEnd(state, { isCut: rest.some((group) => firstRows(state, group).more) }) : ''}
  </div>`;
}
