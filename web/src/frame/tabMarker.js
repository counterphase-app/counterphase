/**
 * The mark on the browser tab: one dot on the icon, and a number in the title, for what is new and matters. Three reasons:
 * unread mail in Matters now, a Brief edition not opened yet, and a new story under Don’t miss. Opening the place with the
 * tab in front clears its reason. What was looked at is kept by the server with the Mail choices (`tabSeen`), so a reload
 * or another browser does not bring the dot back. Private items never count. The mark is drawn from the state that the
 * page already has. A hidden tab keeps that state fresh once a minute, see `checkWhileHidden`.
 */
import { afterNextPaint } from '../shared/afterPaint.js';

/** Where a story of each kind is listed. A kind whose place is hidden never counts. */
const STORY_SECTIONS = { reading: 'reading', video: 'video', podcast: 'podcast', social: 'social' };
const FEED_SECTIONS = ['feed', ...Object.values(STORY_SECTIONS)];
const NOTHING = Object.freeze({ mail: [], brief: 0, stories: [] });

export function markerEnabled(state) {
  return Boolean(state.server?.mail?.settings?.tabMarker && !state.isReadOnly);
}

const isNewStory = (item, since, shown) => item.feedPlace?.place === 'lead' && shown.includes(STORY_SECTIONS[item.kind])
  && item.status === 'active' && !item.read && !item.private && !item.localLabel?.localOnly && !item.hiddenBy && !item.lowered
  && item.sectionChoice !== 'more' && !item.storyLead && (item.firstSeenAt || item.publishedAt) > since;

/** What is new in each place. Each tick box is on unless the person took it off. */
export function tabNews(state) {
  if (!markerEnabled(state)) return NOTHING;
  const settings = state.server.mail.settings;
  const seen = settings.tabSeen || {};
  const shown = state.visibleSectionIds || [];
  const seenMail = new Set(seen.mail);
  const edition = state.server.brief?.edition;
  return {
    mail: settings.tabMarkerMail !== false && shown.includes('mail') ? (state.unreadImportantMailIds || []).filter((id) => !seenMail.has(id)) : [],
    // Until the server holds a first look, what was there before counts as looked at.
    brief: settings.tabMarkerBrief !== false && shown.includes('today') && seen.brief && edition?.paragraphs?.length && edition.at > seen.brief ? 1 : 0,
    stories: settings.tabMarkerStories !== false && seen.feed ? (state.items || []).filter((item) => isNewStory(item, seen.feed, shown)) : [],
  };
}

export function tabCount(state) {
  const { mail, brief, stories } = tabNews(state);
  return mail.length + brief + stories.length;
}

export function tabTitle(state) {
  const count = tabCount(state);
  return `${count ? `(${count}) ` : ''}${state.place.label} · Counterphase`;
}

/** After asking for the mail to be read, how long it gets before the state is fetched. */
const MAIL_READ_MS = 10_000;

/**
 * The look a hidden tab takes once a minute while the mark is on. The server reads mail every five minutes unless an open
 * page says that someone is waiting for it, so with mail counted the tab says so first, as a visible page does.
 */
export async function checkWhileHidden({ state, call, poll, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  if (!markerEnabled(state)) return;
  const { settings, list } = state.server.mail;
  if (settings.tabMarkerMail !== false && state.visibleSectionIds?.includes('mail') && list?.length) {
    const answer = await call('/api/mail/watching', { place: 'other' }).catch(() => null);
    if (answer?.reading) await wait(MAIL_READ_MS);
  }
  await poll();
}

/** Tells the server what the person has in front of them now. */
function followLooks(store, doc) {
  let lookingAt = '';
  return function look(state) {
    if (!state.ready || !markerEnabled(state) || !store.markTabSeen) return;
    const place = doc.visibilityState === 'hidden' ? ''
      : state.section === 'mail' ? 'mail' : state.section === 'today' ? 'brief' : FEED_SECTIONS.includes(state.section) ? 'feed' : '';
    const isEntering = place !== lookingAt;
    lookingAt = place;
    const seen = state.server.mail.settings.tabSeen || {};
    const news = tabNews(state);
    const patch = {};
    const editionAt = state.server.brief?.edition?.at;
    if (state.server.brief && (!seen.brief || (place === 'brief' && editionAt > seen.brief))) patch.brief = editionAt || 1;
    if (!seen.feed || (place === 'feed' && (isEntering || news.stories.length))) patch.feed = true;
    if (place === 'mail' && news.mail.length) patch.mail = news.mail.slice(-2000);
    if (Object.keys(patch).length) void store.markTabSeen(patch);
  };
}

export function followTabMarker(store, doc = document) {
  const icon = doc.querySelector('link[rel="icon"]');
  const original = icon?.getAttribute('href');
  if (!original?.startsWith('data:image/svg+xml,')) return;
  const dot = '<circle cx="49" cy="15" r="13" fill="#ff625c" stroke="#151418" stroke-width="4"/>';
  const marked = original.replace(/%3C\/svg%3E$/i, encodeURIComponent(dot) + '%3C/svg%3E');
  const look = followLooks(store, doc);
  let showing = false;
  let wanted = false;
  let pending = false;
  let stopped = false;
  const setWanted = state => { wanted = tabCount(state) > 0; };
  function update() {
    if (stopped || showing === wanted) return;
    showing = wanted;
    icon.setAttribute('href', wanted ? marked : original);
  }
  function follow(state) {
    look(state);
    setWanted(state);
    if (pending || wanted === showing) return;
    const paint = afterNextPaint();
    if (!paint) return update();
    pending = true;
    void paint.then(() => {
      pending = false;
      update();
    });
  }
  look(store.getState());
  setWanted(store.getState());
  update();
  const unsubscribe = store.subscribe(follow);
  const onVisibility = () => follow(store.getState());
  doc.addEventListener?.('visibilitychange', onVisibility);
  return () => {
    stopped = true;
    unsubscribe();
    doc.removeEventListener?.('visibilitychange', onVisibility);
  };
}
