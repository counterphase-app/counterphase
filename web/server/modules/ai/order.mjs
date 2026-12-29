import { sourceContainsClaim } from '../../../src/shared/source-sentence.js';
import { isSocialPost } from '../../../src/shared/socialSummary.js';
import { isGrokX } from '../../../src/shared/xPost.js';
/** The order of every item, and what the list says about each: summary, reason, event and place on the front page. */
import crypto from 'node:crypto';

import { isSpecificFeedInterest } from '../../../src/shared/importance.js';
import { sameName } from '../../../src/shared/moreLess/match.js';
import { matchItemAgainstInterests, withOwnText } from '../../../src/state/interests.js';
import { loweredBy } from '../layout/less.mjs';
import { addCheck, checkId } from './daily-check.mjs';
import { evaluateItemGoals, goalsPromptHash, isPrivateGoal, publicGoalsForPrompt } from './goals.mjs';
import { headlineShare, itemText, publicReason } from './prompt.mjs';
import { matchesOutputLanguage } from './output-language.mjs';
import { feedLiftedScore, feedLowBelow } from './selectivity.mjs';
import { FEED_FAVOURITE_FLOOR } from './decide.mjs';
import { isUnsure, reviewableState, reviewedRank } from './experience.mjs';
import { SENT_KINDS } from './limits.mjs';
import { behaviourEvidence, showStats, sourceEngagement } from './source-evidence.mjs';
import { decideFeed, isFavouriteForRanking, isTopPlace } from '../../../src/shared/feed-decision.js';
import { ROTATION } from '../../../src/shared/pickRotation.js';
import { isRested, notNowPoints, topBand } from './rotation.mjs';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const MAX_ALSO_IN = 8;
const PRIORITY_POINTS = Object.freeze({ high: 32, normal: 0, low: -20 });
/** Local-only sort boost for private / No-AI items on the person's own screen (never used on non-person doors). */
const PRIVATE_LABEL_SORT = Object.freeze({ family: 4, health: 4, money: 3, work: 2 });

export const titleHash = (title) => crypto.createHash('sha256').update(title).digest('hex').slice(0, 16);
const MAX_CONTENT_HASH_CACHE = 6000;
/** @type {Map<string, { title: any, body: any, excerpt: any, hash: string }>} */
const contentHashCache = new Map();
export const feedContentHash = (item) => {
  const id = item?.id;
  const title = item?.title;
  const body = item?.body;
  const excerpt = item?.excerpt;
  if (id) {
    const cached = contentHashCache.get(id);
    if (cached && cached.title === title && cached.body === body && cached.excerpt === excerpt) return cached.hash;
  }
  const hash = titleHash(JSON.stringify([title, itemText(item)]));
  if (id) {
    if (contentHashCache.size >= MAX_CONTENT_HASH_CACHE) contentHashCache.clear();
    contentHashCache.set(id, { title, body, excerpt, hash });
  }
  return hash;
};
export function feedResultIsCurrent(item, result) {
  return Boolean(result && (result.contentHash
    ? result.contentHash === feedContentHash(item)
    : result.titleHash === titleHash(item.title)));
}
/** Carry a settled ranking to a richer copy. Text and quotes stay with the version the model saw. */
export function resultForStory(desk, raw) {
  const result = desk.data.results[raw.id];
  if (feedResultIsCurrent(raw, result) && result.state === 'ok') return result;
  const known = desk.items.storyCopySort?.(raw.id);
  return known?.state === 'ok' ? { ...known, contentHash: feedContentHash(raw) } : result;
}

export function currentFeedSummary(item, result) {
  if (!feedResultIsCurrent(item, result) || isSocialPost(item) || isGrokX(item) || headlineShare(item) || !matchesOutputLanguage(result.summary)) return '';
  if (!sourceContainsClaim(item.body || item.excerpt, result.summary)) return '';
  return result.summary;
}
/** The Feed sorting window, as in calls.mjs. */
const SORT_WINDOW_MS = 14 * DAY_MS;
/** `model`, `skipped` (the model could not take it), `provisional` (simple order until the model answers) or `outside`. */
function feedSortState(raw, result, isCurrent, at) {
  if (isCurrent && result.state === 'ok') return isUnsure(result) ? 'provisional' : 'model';
  if (at - (raw.publishedAt ?? at) > SORT_WINDOW_MS) return 'outside';
  if (isCurrent && (result.state === 'local' || (result.state === 'failed' && !Number.isFinite(result.retryAt)))) return 'skipped';
  return 'provisional';
}
const hoursOld = (time, at) => Math.max(0, at - time) / HOUR_MS;
/** The prompts ask for less than 20 for advertising and thin promotion. */
const ADVERTISING_BELOW = 20;
const SHOPPING_HEADLINE = /\b(?:buy(?:er|ing)'?s? guide|the best .{1,42} deals|(?:black friday|cyber monday) deals|on sale for|save \d+%|\d+% off)\b/iu;

/**
 * What learning adds to an item that a model scored: a share of the learnt points, within a cap. The model is already
 * told the habits, so it is a share and not the whole. It never lowers family or a friend, a strong reason (the model's
 * top mark, which is how asking for the reader's action shows) or a favourite below its floor, and never raises
 * advertising. The doubt in habits.mjs keeps a few actions from moving much.
 */
export function learntForScored(learnt, { score, personCue, isFriend = false, order }) {
  const share = order.learntShare ?? 0.5;
  const most = order.learntMost ?? 25;
  let points = Math.max(-most, Math.min(most, (Number(learnt) || 0) * share));
  if (points < 0 && (isFriend || personCue === 'friend' || score >= order.liftedScore)) points = 0;
  if (points < 0 && personCue === 'favourite' && score >= ADVERTISING_BELOW) points = Math.max(points, Math.min(0, FEED_FAVOURITE_FLOOR - score));
  if (points > 0 && score < ADVERTISING_BELOW) points = 0;
  return points;
}

/** @param {import('./index.mjs').Desk} desk */
export function createOrder(desk) {
  let summaryTopIds = [];
  const { store, now, data } = desk;

  /** With `isChoosing`, as the next page sees them: with every change that this page does not show yet. */
  const listEntries = (options) => rank(desk.items.listItems(desk.feeds).filter(({ id }) => !desk.items.storyLead || desk.items.storyLead(id) === id), options).flatMap(({ entry }) => entry || []);

  const asked = (rule, weights) => (rule?.effect === 'more' ? weights.order.morePoints : 0);

  const isRotating = () => data.replacesSeen && !desk.learning.isLearningOff();

  const yieldTick = () => new Promise((resolve) => setImmediate(resolve));

  function prepareRank(items, rawById, rawList, { isChoosing = false, goals: customGoals, weightsOverride, skipGrouping = false, agentGoalScores = null, door } = {}) {
    const weights = weightsOverride || desk.weights;
    const isPersonDoor = door?.name === 'person';
    const goals = customGoals ?? (desk.overrides?.activeGoals() || []);
    const publicGoals = goals.filter((goal) => !isPrivateGoal(goal, { door: desk.items }));
    const activeGoals = door?.name === 'agents' ? publicGoals : goals;
    const privateGoals = activeGoals.filter((goal) => goal.enabled !== false && isPrivateGoal(goal, { door: desk.items }));
    const currentPublicGoalsHash = goalsPromptHash(publicGoalsForPrompt(publicGoals, { door: desk.items }));
    const peoplePrefs = desk.overrides?.peoplePreferences() || {};
    const reader = isPersonDoor ? desk.calls?.reader?.() : null;
    const preferences = {
      interest: new Set(reader?.interests || []),
      goal: new Set(reader?.goals || []),
      habit: new Set(reader?.habits?.often || []),
    };
    const at = now();
    const page = desk.briefSignal?.().aborted ? null : data.page;
    const onPage = new Set(page ? [...data.page.top, ...data.page.more] : []);
    // Asked for since the page was chosen, and not taken back.
    const lessOnPage = page ? data.page.less.filter((topic) => desk.topics.less.includes(topic)) : [];
    const singleAuthorFeeds = desk.peopleLift && !desk.learning.isLearningOff()
      ? desk.peopleLift.detectSingleAuthorFeeds(rawList)
      : new Set();
    // What the person does with sources and which shows they follow, for Feed Priority. Local only, see source-evidence.mjs.
    const behaviour = isPersonDoor ? {
      engagement: desk.learning.isLearningOff() ? new Map() : sourceEngagement(data.signals, at),
      shows: showStats(items, (item) => { const raw = rawById.get(item.id); return raw ? desk.learning.sourceKey(raw) : undefined; }, at),
    } : null;
    // What kept being scrolled past, for the person's own screen only. See rotation.mjs.
    const notNow = isPersonDoor && isRotating() ? notNowPoints(data.signals, at, weights) : null;
    // A local reason comes from the item's own words, never from what its source repeats on every item.
    const ownText = desk.topics.interests.length > 0 ? new Map(withOwnText(items).map((own) => [own.id, own])) : null;
    let time = at;
    const scoreItem = (item) => {
      const raw = rawById.get(item.id);
      // Notes carry no date. They keep their place next to the item before them.
      time = item.publishedAt ?? time;
      // An event is as near as it is far away in time, also one that has not begun.
      const age = item.kind === 'event' ? Math.abs(at - time) / HOUR_MS : hoursOld(time, at);
      // A note, a private item, or a No-AI item. On the person's own screen only, private/No-AI items
      // may get a deterministic local-only label (computed without AI, never persisted) to sort and show them.
      if (!raw) {
        const privateLabel = isPersonDoor ? desk.labels?.localOnlyLabelOf(item.id, door) : null;
        const labelBoost = privateLabel ? (PRIVATE_LABEL_SORT[privateLabel.label] || 0) + (privateLabel.action === 'person-rule' ? 2 : 0) : 0;
        const localSignalBoost = isPersonDoor ? desk.learning.localOnlyBoost(item, door) : 0;
        const localBoost = labelBoost + localSignalBoost;
        const shown = privateLabel
          ? { ...item, localLabel: { label: privateLabel.label, action: privateLabel.action, localOnly: true } }
          : item;
        return { item: shown, rank: weights.order.neutralScore + asked(desk.ruleOf(item), weights) + localBoost - age, score: 0 };
      }
      const result = resultForStory(desk, raw);
      const feed = desk.learning.feedOf(raw);
      const topic = desk.learning.topicOf(raw, feed);
      const source = desk.learning.sourceKey(raw);
      const parts = desk.taste.partsOf(raw, topic, feed);
      const subjects = desk.taste.subjectsOf(item.id);
      const isWanted = desk.topics.interests.length > 0 && Boolean(matchItemAgainstInterests(ownText?.get(item.id) || item, desk.topics.interests));
      // A changed headline can make the old summary wrong.
      const isCurrent = feedResultIsCurrent(raw, result);
      // An unsure decision is not a score: the item is placed as if unsorted until Intelligence settles it.
      const unsure = isCurrent && result.state === 'ok' && isUnsure(result);
      const isActive = item.status === 'active' && !item.pinned && !item.briefDay;
      const agentPriority = desk.labels?.priorityOf(item.id) || null;
      const itemLabel = isPersonDoor ? desk.labels?.labelOf(item.id) : null;
      const hasSummary = currentFeedSummary(raw, result);
      const keyPoints = hasSummary && Array.isArray(result.keyPoints) && result.keyPoints.filter((point) => matchesOutputLanguage(point) && sourceContainsClaim(raw.body || raw.excerpt, point));
      const shown = {
        ...item,
        ...(data.signals[item.id]?.mattered ? { mattered: true } : {}),
        ...(hasSummary ? { gist: result.summary, summaryBy: result.summaryBy || result.by } : {}),
        ...(isCurrent && result.state === 'ok' && !unsure && Number.isFinite(result.at) ? { sortedByAgentAt: result.at } : {}),
        // Who placed this item, for the person's screen. See docs/SORTING-STATUS.md.
        ...(isPersonDoor && SENT_KINDS.includes(raw.kind || 'reading') ? { sortState: feedSortState(raw, result, isCurrent, at) } : {}),
        ...(isPersonDoor && unsure ? { sortNote: 'unsure' } : {}),
        ...(keyPoints?.length ? { keyPoints } : {}),
        // Suggested questions, for the reader's chips and the Ask panel alike. The person's screen only.
        // The summary line of cards and rows, written to the person about the whole item. See overview.mjs.
        ...(isPersonDoor && !isSocialPost(raw) && isCurrent && result.state === 'ok' && typeof result.overview === 'string' && result.overview ? { overview: result.overview, overviewBy: result.overviewBy || result.by } : {}),
        ...(isPersonDoor && isCurrent && result.state === 'ok' && Array.isArray(result.asks) && result.asks.length ? { asks: result.asks } : {}),
        ...(subjects.length ? { subjects } : {}),
        ...(desk.events.isPublic(raw) && !desk.labels?.isSensitive(item.id) ? {
          ...(topic ? { topic } : {}),
          ...(parts.angle ? { angle: parts.angle } : {}),
        } : {}),
        ...(topic && !item.chips?.length ? { chips: [{ label: topic, tone: 'grey' }] } : {}),
        ...(isPersonDoor && agentPriority ? { agentPriority } : {}),
        ...(isPersonDoor && itemLabel && itemLabel.label !== 'unknown'
          ? { localLabel: { label: itemLabel.label, action: itemLabel.action, localOnly: false } }
          : {}),
      };
      const isOnPage = onPage.has(item.id);
      const rule = desk.ruleOf(shown);
      // An older rule whose answer came while the page is being read waits for the next one.
      const isLate = isOnPage && !isChoosing && rule?.madeAt < data.page.at && rule.since > data.page.at;
      const isLowered = isActive && ((Boolean(rule) && rule.effect !== 'more' && !isLate) || loweredBy(shown, isOnPage && !isChoosing ? lessOnPage : desk.topics.less) !== undefined);
      const isExplicitMore = isWanted || rule?.effect === 'more';
      const isExplicitLess = Boolean(rule && rule.effect !== 'more') || loweredBy(shown, isOnPage && !isChoosing ? lessOnPage : desk.topics.less) !== undefined;

      // Precedence (Astra line 44): Privacy > Rules & explicit More/Less > Approved goals > Habits.
      // Agent-first (Step 9): compact habits, people cues and goals go into SYSTEM_PROMPT so the agent's
      // importance sets the rank. Goal points apply in full only when an item is unscored (or private); learnt
      // habits and people points add a capped share to a scored item, see learntForScored. Keep the confirmed-friend guard.
      const personMatch = activeGoals.length && desk.peopleLift?.matchItemPerson ? desk.peopleLift.matchItemPerson(raw) : null;
      const evalCtx = { sourceKey: source, sourceTitle: feed?.title || raw.sourceLabel || '', topic: topic || '', subjects, personMatch, peoplePrefs };
      const previewAgentScore = agentGoalScores?.get?.(item.id) || null;
      const review = isCurrent && result.state === 'ok' && !rule && !isExplicitMore && !isExplicitLess
        && !agentPriority && reviewableState(item) && !desk.learning.isLearningOff() && !desk.learning.isLearningPaused?.()
        ? result.priorityReview
        : null;
      const baseAiScore = previewAgentScore ? previewAgentScore.score : reviewedRank(isCurrent && !unsure ? result.score : undefined, review);
      const hasAgentScore = baseAiScore !== undefined;
      const agentAppliedPublicGoals = Boolean(
        previewAgentScore
        || (publicGoals.length && isCurrent && result?.goalAppliedByAgent && result.goalsHash === currentPublicGoalsHash),
      );
      // Only carry a topic that passed the goal's exceptions into the personal Feed.
      const raisedTopics = [];
      const recordTopic = isPersonDoor && !isExplicitLess && !isLowered
        ? (goal, name) => { if (publicGoals.includes(goal)) raisedTopics.push(name); }
        : undefined;
      const structuralEval = activeGoals.length
        ? evaluateItemGoals(raw, evalCtx, activeGoals, recordTopic)
        : { delta: 0, isGoalFriend: false, isGoalOtherNews: false, why: '' };
      if (structuralEval.delta > 0 && raisedTopics.length) {
        const match = matchItemAgainstInterests(item, raisedTopics);
        if (match) shown.priorityInterest = match.matchedInterests[0].interest;
      }
      const privateEval = hasAgentScore && privateGoals.length
        ? evaluateItemGoals(raw, evalCtx, privateGoals)
        : { delta: 0, why: '' };
      // L6 invariant: a confirmed friend sharing news counts as a friend, never lowered as news.
      // Keep the confirmed-friend guard on scored items as well as unscored fallback items.
      const friendLiftDelta = hasAgentScore && structuralEval.isGoalFriend && structuralEval.delta > 0
        ? structuralEval.delta
        : 0;
      const goalEval = hasAgentScore
        ? {
          delta: privateEval.delta + friendLiftDelta,
          isGoalFriend: structuralEval.isGoalFriend,
          isGoalOtherNews: structuralEval.isGoalOtherNews,
          why: privateEval.why || structuralEval.why,
        }
        : structuralEval;
      const goalPoints = isExplicitMore ? Math.max(0, goalEval.delta) : isExplicitLess ? Math.min(0, goalEval.delta) : goalEval.delta;

      // Habits (learning) can NEVER reverse an explicit wish OR an approved goal.
      let [least, most] = [-Infinity, Infinity];
      if (isExplicitMore) [least, most] = [0, Infinity];
      else if (isExplicitLess) [least, most] = [-Infinity, 0];
      else if (goalPoints > 0) [least, most] = [0, Infinity];
      else if (goalPoints < 0) [least, most] = [-Infinity, 0];

      let peopleLift = null;
      if (desk.peopleLift && !desk.learning.isLearningOff() && !['mail', 'event', 'note'].includes(raw.kind)) {
        const baseWithoutCreator = desk.lessons.points(source, topic, { ...parts, creator: undefined });
        const lift = desk.peopleLift.feedLift({
          item: raw,
          sourceKey: source,
          sourceAverageScore: desk.lessons.points(source),
          isSingleAuthorFeed: singleAuthorFeeds.has(source),
          otherPoints: baseWithoutCreator,
          now: at,
        });
        if (lift?.personId) peopleLift = lift;
      }
      // Habits and people points count in full when an item is unscored, and as a share within a cap when a model
      // scored it, see learntForScored.
      const learnt = peopleLift ? peopleLift.combinedPoints : desk.lessons.points(source, topic, parts);
      const scoredBy = { score: baseAiScore, personCue: isCurrent ? result.personCue : undefined, isFriend: structuralEval.isGoalFriend, order: weights.order };
      const isLearningOn = !desk.learning.isLearningOff();
      const forScored = (value) => (isLearningOn ? learntForScored(value, scoredBy) : 0);
      const rawPoints = hasAgentScore ? forScored(learnt) : learnt;
      const points = Math.max(least, Math.min(most, rawPoints));
      const linksFree = desk.lessons.points(source, topic, undefined);
      const withoutLinks = Math.max(least, Math.min(most, hasAgentScore ? forScored(linksFree) : linksFree));
      // L6 invariant: if a friend shares news, never let an agent's "less news" score drop them below neutral.
      const guardedAiScore = structuralEval.isGoalFriend && baseAiScore !== undefined && baseAiScore < weights.order.neutralScore
        ? weights.order.neutralScore
        : baseAiScore;
      const rawPriorityPoints = agentPriority ? (PRIORITY_POINTS[agentPriority] || 0) : 0;
      const priorityPoints = isExplicitMore ? Math.max(0, rawPriorityPoints) : isExplicitLess ? Math.min(0, rawPriorityPoints) : rawPriorityPoints;
      // Never against what the person asked for, a goal or a pin, and with the same protections as the rest of learning.
      const isWished = isExplicitMore || goalPoints > 0 || item.pinned;
      const weakPoints = notNow && !isWished ? notNow(source, subjects) : 0;
      const notNowHere = weakPoints && hasAgentScore ? learntForScored(weakPoints, scoredBy) : weakPoints;
      const score = (guardedAiScore ?? weights.order.neutralScore) + goalPoints + priorityPoints + points + notNowHere;
      const requestedPoints = asked(rule, weights);
      const aiWhy = publicReason(previewAgentScore?.why) || (isCurrent ? publicReason(result.why) : '');
      const goalWhy = !isExplicitLess && (goalPoints !== 0 || (agentAppliedPublicGoals && goalEval.why)) ? goalEval.why : '';
      const peopleWhy = peopleLift?.why && !isExplicitLess ? peopleLift.why : '';
      const learntWhy = isExplicitLess ? '' : (peopleWhy || desk.lessons.why(source, topic, { ...parts, kind: raw.kind || item.kind }));
      // When learning moved a scored item across Lower priority or the top mark, the reason says what was learnt.
      const selectivity = desk.selectivity?.('feed');
      const tierOf = (value) => (value < feedLowBelow(selectivity) ? 0 : value < feedLiftedScore(weights.order.liftedScore, selectivity) ? 1 : 2);
      const learningDecided = hasAgentScore && points !== 0 && Boolean(learntWhy) && tierOf(score) !== tierOf(score - points);
      const modelWhy = learningDecided ? '' : aiWhy;
      const why = modelWhy || goalWhy || learntWhy;
      const isCurrentSort = (result?.sortGeneration || 0) === (data.sortGeneration || 0);
      if (isPersonDoor && isCurrent && result.state === 'ok' && SENT_KINDS.includes(raw.kind)
        && !isLowered && !isExplicitLess && isCurrentSort) {
        const match = result.priorityMatch;
        const matchesPreference = match && preferences[match.kind]?.has(match.value) && aiWhy
          && (match.kind === 'goal' || isSpecificFeedInterest(match.value))
          && (match.kind !== 'interest' || sameName(topic, match.value)
            || matchItemAgainstInterests({ title: raw.title, body: itemText(raw) }, [match.value]));
        const likesSubject = !desk.learning.isLearningOff() && subjects.some(name => isSpecificFeedInterest(name) && desk.lessons.likesSubject(name));
        const isFavourite = desk.favouritesRankHigher?.() !== false && score >= feedLowBelow(selectivity) && !SHOPPING_HEADLINE.test(raw.title)
          && (desk.calls?.isStarred?.(raw) || desk.peopleLift?.itemFavourite?.(raw)) && result.personCue !== 'notImportant';
        const confirmedFriend = result.personCue === 'friend' || structuralEval.isGoalFriend;
        const facts = rule?.rule?.what;
        const subject = facts?.length === 1 && facts[0].by === 'subject' ? facts[0].value : '';
        // Use the same More boost in the visible tiers for the primary subject the person chose.
        const moreOfSubject = requestedPoints > 0 && subject && baseAiScore >= ADVERTISING_BELOW && sameName(subjects[0], subject);
        if (isFavourite || confirmedFriend || matchesPreference || likesSubject || rule?.effect === 'more') {
          const reason = moreOfSubject ? `You asked for more of ${subject}.` : aiWhy;
          shown.priorityEvidence = {
            kind: confirmedFriend ? 'friend' : matchesPreference ? match.kind : isFavourite ? 'favourite' : 'habit',
            score: score + (moreOfSubject ? requestedPoints : 0),
            ...(reason ? { why: reason } : {}),
          };
        }
      }
      // Without a stated preference for it, what the person plays, saves, finishes or opens, and the shows they follow,
      // still count. This does not depend on the model's answer, so it holds while a re-sort runs.
      if (behaviour && !shown.priorityEvidence && isCurrent && result.state === 'ok' && !unsure && SENT_KINDS.includes(raw.kind)
        && !isLowered && !isExplicitLess && !item.private && result.personCue !== 'notImportant' && !SHOPPING_HEADLINE.test(raw.title)) {
        const found = behaviourEvidence({ ...item, kind: raw.kind || item.kind }, {
          sourceKey: source, isFollowed: Boolean(feed), score: baseAiScore, isLearningOn: !desk.learning.isLearningOff(), at, ...behaviour,
        });
        if (found) shown.priorityEvidence = found;
      }
      // A specific interest the person stated, named in the item's own text: their explicit choice, so it counts locally
      // too, unless the model rated the item as advertising or thin.
      if (isPersonDoor && !shown.priorityEvidence && isWanted && !isLowered && !isExplicitLess && !item.private
        && (!hasAgentScore || baseAiScore >= ADVERTISING_BELOW)) {
        const wanted = matchItemAgainstInterests(ownText?.get(item.id) || item, desk.topics.interests.filter(isSpecificFeedInterest))?.matchedInterests?.[0]?.interest;
        if (wanted) shown.priorityEvidence = { kind: 'interest', score: Math.max(score, 50), why: aiWhy || `Matches your interest in ${wanted}.` };
      }
      if (why) shown.why = why;
      if (!modelWhy && goalWhy) shown.whyGoal = true;
      if (!modelWhy && !goalWhy && peopleWhy && peopleLift?.personId) shown.whyPersonId = peopleLift.personId;
      if (!modelWhy && (goalWhy || learntWhy)) shown.whyLearnt = true;
      // One point is worth one hour, so the order stays the same as time passes.
      const place = score + requestedPoints - age;
      const frozen = page?.frozen[item.id];
      if (frozen) shown.pageView = frozen;
      return {
        raw,
        points,
        // Orders only within a group of the Feed, see decideFeedPlaces: never the score, so never what is on top.
        orderLift: isLearningOn && !isExplicitLess && !isLowered && !goalPoints ? desk.lessons.earlyPoints(subjects) * (hasAgentScore ? weights.order.learntShare ?? 0.5 : 1) : 0,
        goalPoints,
        entry: {
          id: item.id, title: raw.title, kind: item.kind, source, topic, creator: parts.creator && `${source} ${parts.creator}`, subjects, liked: subjects.filter((name) => desk.lessons.likesSubject(name)), rank: place, rankWithout: place - points, rankWithoutLinks: place - points + withoutLinks, base: baseAiScore ?? weights.order.neutralScore, learnt: points, goalPoints, publishedAt: raw.publishedAt,
          ...(baseAiScore === undefined ? {} : { score }),
          sources: 1 + (raw.alsoIn?.length || 0),
          isWanted,
          isRaised: rule?.effect === 'more',
          isGoalFriend: goalEval.isGoalFriend && !isExplicitLess,
          isGoalOtherNews: goalEval.isGoalOtherNews && !isExplicitMore,
          goalWhy,
          isKept: item.pinned || Boolean(item.briefDay) || item.status === 'later',
          isDone: (frozen?.status ?? item.status) !== 'active',
          isActive, isLowered, isUnread: !item.read, isOpen: isActive && !item.read && !isLowered,
          ...(item.kind === 'event' ? { startsAt: raw.extra?.startsAt ?? raw.publishedAt, endsAt: raw.extra?.endsAt ?? raw.publishedAt } : {}),
        },
        item: shown,
        rank: place,
        score: (baseAiScore === undefined && agentPriority !== 'high') || at - time > weights.order.liftedDays * DAY_MS ? 0 : score,
      };
    };
    const finish = (ranked) => {
      if (!skipGrouping) desk.events.groupEvents(ranked.filter(({ raw }) => desk.events.isPublic(raw)));
      return ranked.sort((a, b) => b.rank - a.rank);
    };
    return { scoreItem, finish };
  }

  function rank(items, options = {}) {
    const rawById = new Map();
    const rawList = [];
    for (const item of items) {
      const raw = desk.items.getItem(item.id);
      if (raw) {
        rawById.set(item.id, raw);
        rawList.push(raw);
      }
    }
    const { scoreItem, finish } = prepareRank(items, rawById, rawList, options);
    return finish(items.map(scoreItem));
  }

  async function rankAsync(items, options = {}) {
    const rawById = new Map();
    const rawList = [];
    for (let i = 0; i < items.length; i += 1) {
      if (i > 0 && i % 200 === 0) await yieldTick();
      const item = items[i];
      const raw = desk.items.getItem(item.id);
      if (raw) {
        rawById.set(item.id, raw);
        rawList.push(raw);
      }
    }
    await yieldTick();
    const { scoreItem, finish } = prepareRank(items, rawById, rawList, options);
    const ranked = new Array(items.length);
    for (let i = 0; i < items.length; i += 1) {
      if (i > 0 && i % 150 === 0) await yieldTick();
      ranked[i] = scoreItem(items[i]);
    }
    await yieldTick();
    return finish(ranked);
  }

  /**
   * Which stories give way because the person kept scrolling past them. One that is very likely wanted stays longer:
   * from a favourite, asked for by a rule, an interest or "More like this", or in the top band of the week's scores.
   * Nothing here is ever given to an agent or a model.
   */
  function restedStories(stories, entryOf, at) {
    /** By story, because its lead can change to a richer copy. */
    const exposed = new Map();
    for (const [id, signal] of Object.entries(isRotating() ? data.signals : {})) {
      if (!signal.exposed) continue;
      const lead = desk.items.storyLead?.(id) || id;
      const other = exposed.get(lead);
      if (!other || signal.exposed.out || (!other.out && signal.exposed.count > other.count)) exposed.set(lead, signal.exposed);
    }
    if (!exposed.size) return new Map();
    const band = topBand(stories.filter(({ score, publishedAt }) => Number.isFinite(score) && at - publishedAt <= ROTATION.topWindowMs).map(({ score }) => score));
    const favourites = new Set((desk.favourites?.() || []).map((name) => String(name).trim().toLowerCase()).filter(Boolean));
    const interests = desk.topics.interests.filter(isSpecificFeedInterest);
    const isCertain = (story) => {
      const raw = desk.items.getItem(story.id);
      return story.score >= band || entryOf.get(story.id)?.isRaised || data.signals[story.id]?.feedback?.wish === 'more'
        || isFavouriteForRanking(story, favourites) || Boolean(raw && (desk.calls?.isStarred?.(raw) || desk.peopleLift?.itemFavourite?.(raw)))
        || (interests.length > 0 && Boolean(matchItemAgainstInterests(story, interests)));
    };
    return new Map(stories.flatMap((story) => {
      const seen = exposed.get(story.id);
      return seen && isRested(seen, seen.count >= ROTATION.exposures && isCertain(story), at) ? [[story.id, seen]] : [];
    }));
  }

  /**
   * One decision per Feed story, for the person's screen: place, reason and evidence (src/shared/feed-decision.js).
   * Feed shows it, and the Brief chooses only from its top. Story copies follow their lead and are never placed apart.
   */
  function decideFeedPlaces(ranked) {
    const isCopy = (id) => Boolean(desk.items.storyLead) && desk.items.storyLead(id) !== id;
    const stories = ranked.filter(({ item }) => SENT_KINDS.includes(item.kind || 'reading') && !isCopy(item.id))
      .map(({ item, entry, orderLift }, sortOrder) => ({
        ...item, sortOrder, ...(desk.store.isUnfinished?.(item.id) ? { unfinished: true } : {}), ...(orderLift ? { orderLift } : {}), ...(Number.isFinite(entry?.score) ? { score: entry.score } : {}), ...(entry?.isLowered ? { lowered: true } : {}),
        ...(item.status === 'active' && !entry?.isLowered && data.forYouPicks?.[item.id] ? { forYouPick: true, why: item.why || data.forYouPicks[item.id].why } : {}),
      }));
    const job = desk.calls?.job?.();
    const at = now();
    const rested = restedStories(stories, new Map(ranked.map(({ item, entry }) => [item.id, entry])), at);
    for (const story of stories) if (rested.has(story.id)) story.rested = true;
    const decisions = decideFeed(stories, {
      sortingOff: job?.state === 'off',
      amount: desk.selectivity?.('feed'),
      favourites: desk.favourites?.() || [],
      favouritesRankHigher: desk.favouritesRankHigher?.() !== false,
      keepDays: desk.store.getLimits?.().feedDays,
      now: at,
    });
    // From now on it is out, and a weak "not now". With nothing to take its place it stays, and says nothing.
    for (const [id, seen] of rested) {
      if (seen.out || decisions.get(id)?.place !== 'more') continue;
      seen.out = at;
      desk.saved?.saveSoon();
    }
    for (const { item } of ranked) {
      if (SENT_KINDS.includes(item.kind || 'reading') && !decisions.has(item.id)) decisions.set(item.id, { place: 'lower', copy: true });
    }
    return decisions;
  }

  function finishDecorate(items, door, ranked) {
    const weights = desk.weights;
    const isAgentDoor = Boolean(door && door.name !== 'person');
    const entries = ranked.flatMap(({ entry }) => entry || []);
    const showBrief = !desk.briefSignal?.().aborted;
    const byId = new Map(items.map((item) => [item.id, item]));
    const feedPlaces = door?.name === 'person' ? decideFeedPlaces(ranked) : null;
    if (feedPlaces) summaryTopIds = [...feedPlaces].filter(([id, decision]) => isTopPlace(decision) && !decision.provisional && !isSocialPost(byId.get(id))).map(([id]) => id);
    // The Brief highlights only what the Feed has on top, so every pick opens on an entry the Feed shows first.
    const inFeedTop = (id) => !feedPlaces?.has(id) || isTopPlace(feedPlaces.get(id));
    if (showBrief) desk.frontPage.update(feedPlaces ? entries.filter(({ id }) => inFeedTop(id)) : entries);
    desk.wasListed = true;
    if (showBrief && data.page && !desk.learning.isLearningPaused() && !desk.learning.isLearningOff() && !data.checks[checkId(now())]?.places) {
      addCheck(data.checks, entries.filter(({ kind, isOpen, nextLead }) => isOpen && !nextLead && SENT_KINDS.includes(kind)), now());
      desk.saved.saveSoon();
    }
    const { top = [], more = [] } = (showBrief && desk.frontPage.view()) || {};
    const places = new Map([...top, ...more].map((id, index) => [id, index]));
    /** What a client needs to know about the event of an item. */
    const eventOf = (id) => {
      if (desk.groups.leads.has(id)) return { groupLead: desk.groups.leads.get(id) };
      const alsoIn = (desk.groups.members.get(id) || []).map((member) => byId.get(member)).filter(Boolean).slice(0, MAX_ALSO_IN)
        .map((item) => ({ id: item.id, source: item.sourceLabel, title: item.title, ...(item.sourceUrl ? { url: item.sourceUrl } : {}) }));
      return alsoIn.length ? { alsoIn } : {};
    };
    const stays = new Set(showBrief && data.page ? [...data.page.top, ...data.page.more] : []);
    const forYouPicks = data.forYouPicks || {};
    let lifted = 0;
    // The person's choice of how much Feed shows sets where Lower priority begins and how high the top mark is.
    const selectivity = desk.selectivity?.('feed');
    const lowBelow = feedLowBelow(selectivity);
    const liftedScore = feedLiftedScore(weights.order.liftedScore, selectivity);
    return ranked.map(({ item: shown, entry, score }) => {
      let base = shown;
      if (isAgentDoor && (base.whyPersonId || base.whyLearnt || base.whyGoal || base.localLabel || base.agentPriority || base.sortedByAgentAt || base.sortState || base.sortNote)) {
        const { why: _why, whyPersonId: _pid, whyLearnt: _learnt, whyGoal: _goal, localLabel: _ll, agentPriority: _ap, sortedByAgentAt: _sat, sortState: _ss, sortNote: _sn, ...clean } = base;
        base = clean;
      }
      const refillPick = !isAgentDoor && base.status === 'active' && !entry?.isLowered ? forYouPicks[base.id] : null;
      // A fallback can reuse a previous model reason. Only the current rank
      // can attest that a reason came from local learning.
      const refillWhy = refillPick?.fallback ? '' : publicReason(refillPick?.why);
      const refillFields = refillPick
        ? {
          forYouPick: true,
          ...(!base.why && refillWhy ? { why: refillWhy } : {}),
        }
        : {};
      let item = { ...base, ...refillFields, ...(stays.has(base.id) && !entry?.isLowered ? { pageKeeps: true } : {}), ...eventOf(base.id), ...(entry?.isOpen && places.has(entry.id) && inFeedTop(entry.id) ? { pagePlace: places.get(entry.id) } : {}), ...(feedPlaces?.has(base.id) ? { feedPlace: feedPlaces.get(base.id) } : {}) };
      // Keep weak, completed rankings accessible without folding pending or protected picks.
      const isBelowLine = door?.name === 'person' && item.status === 'active' && entry?.score < lowBelow;
      if (isBelowLine && !item.pinned && !item.saved && !item.forYouPick
        && item.pagePlace == null && !entry?.isWanted && !entry?.isRaised && !entry?.isGoalFriend
        && !item.agentPriority) return { ...item, lowPriority: true };
      // Kept up for another reason, such as a Brief pick, but rated below the line: the Feed's top-up leaves it out.
      if (isBelowLine) item = { ...item, belowLine: true };
      if (item.status !== 'active' || entry?.isLowered || score < liftedScore || lifted >= weights.order.liftedItems) return item;
      lifted += 1;
      return { ...item, priority: 'lifted' };
    });
  }

  function decorate(items, door) {
    return finishDecorate(items, door, rank(items, { door }));
  }

  async function decorateAsync(items, door) {
    const ranked = await rankAsync(items, { door });
    await yieldTick();
    return finishDecorate(items, door, ranked);
  }

  return { listEntries, rank, decorate, decorateAsync, summaryTopIds: () => summaryTopIds };
}
