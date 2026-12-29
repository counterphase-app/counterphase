import { X_POST_CONSENT } from '../shared/xPost.js';
import { xOriginalOf, xPostUrl } from './xPost.js';
import { readLook, scaleOf, SIZES, sizeOf } from './look.js';

const MAX_ARTICLES = 20;

export function readerSlice(core) {
  const { state, prefs } = core;
  Object.assign(state, {
    xOriginal: null,
    /** The item whose post is shown in X's own frame. */
    xFrame: /** @type {null | string} */ (null),
    /** Why X's own view of this item gave way to the copy here. */
    xFrameProblem: /** @type {null | { id: string, reason: 'gone' | 'failed' }} */ (null),
    transcriptQuery: '',
    readerScale: prefs.get('readerScale', 'normal') === 'large' ? 'large' : 'normal', // 'normal' | 'large'
    look: readLook(prefs.get('look', null)),
    /** Whole articles, by item. The server takes them from the site. */
    articles: /** @type {Record<string, { state: string, blocks?: any[], minutes?: number }>} */ ({}),
    getsArticles: prefs.get('articles', true) !== false,
    /** What is known about the summary of the open item. */
    summaryRequest: /** @type {null | { id: string, detail?: boolean }} */ (null),
    summaryWait: /** @type {null | { id: string, state: string, message?: string, reason?: string, detail?: boolean }} */ (null),
    /** Whether the AI summary above an item, and the Ask bar under it, are open or one line and a small button. For every item. */
    summaryOpen: prefs.get('summaryOpen', false) === true,
    askBarOpen: prefs.get('askBarOpen', false) === true,
    /** The item whose summary the person asked for with Summarise: open, whatever the choice above. */
    summaryShown: /** @type {null | string} */ (null),
    /** The item whose AI summary is open at its longer length, in the reader. */
    summaryExpanded: /** @type {null | string} */ (null),
  });

  function keepOpen(choices) {
    for (const [name, value] of Object.entries(choices)) {
      if (typeof value !== 'boolean') continue;
      state[name] = value;
      prefs.set(name, value);
    }
  }

  /** What the server keeps. See state/viewSettings.js. */
  core.showReaderView = ({ letters, lineLength, wholeArticles, summaryOpen, askBarOpen }) => {
    state.look = readLook({ ...state.look, font: letters, width: lineLength });
    state.getsArticles = wholeArticles;
    prefs.set('look', state.look);
    prefs.set('articles', wholeArticles);
    keepOpen({ summaryOpen, askBarOpen });
  };

  return {
    async showXPost(id) {
      const view = core.getState();
      const item = view.items.find((entry) => entry.id === id);
      const url = xPostUrl(item);
      if (!view.isServerMode || view.isReadOnly || !url || item.private) return;
      const existing = xOriginalOf(view, item);
      if (existing?.state === 'loading' || existing?.post) return;
      const loading = { id, url, state: 'loading' };
      state.xOriginal = loading;
      state.xFrameProblem = null;
      core.notify();
      const answer = await core.own.activeAdapter.callFeature('/api/x/original', { id, consent: X_POST_CONSENT }).catch(() => null);
      if (state.xOriginal !== loading) return;
      const current = core.getState().items.find((entry) => entry.id === id);
      if (xPostUrl(current) !== url || current.private || core.isReadOnly()) {
        state.xOriginal = null;
      } else {
        state.xOriginal = answer?.state === 'shown' && answer.post?.text
          ? { id, url, state: 'shown', post: answer.post }
          : { id, url, state: 'unavailable' };
      }
      core.notify();
    },

    /** X's own page loads only when the person asks for it. */
    showXFrame(id) {
      const view = core.getState();
      const item = view.items.find((entry) => entry.id === id);
      if (!view.isServerMode || view.isReadOnly || !xPostUrl(item) || item.private) return;
      state.xFrame = id;
      state.xFrameProblem = null;
      core.notify();
    },
    failXFrame(id, reason) {
      state.xFrame = null;
      state.xFrameProblem = { id, reason };
      core.notify();
    },
    /** "Show posts in X's own view", for every post that is opened from now on. */
    async setXOwnView(on) {
      if (!state.server?.x || core.isReadOnly()) return;
      const show = (ownView) => {
        state.server = { ...state.server, x: { ...state.server.x, ownView } };
        core.notify();
      };
      const before = Boolean(state.server.x.ownView);
      state.xFrameProblem = null;
      show(on);
      try {
        await core.own.activeAdapter.callFeature('/api/x/own-view', { on });
        core.own.activeAdapter.discardPendingSnapshots?.();
      } catch (err) {
        core.setToast(err.message);
        show(before);
      }
    },

    /** @param {null | { id: string, state: string, message?: string, reason?: string, detail?: boolean }} wait */
    /** "Longer" asks for the deeper summary and shows it in place; null returns to the short one. */
    expandSummary(id) {
      state.summaryExpanded = id || null;
      // Asked for from a menu, it opens the summary too when that is folded.
      if (id) Object.assign(state, { summaryRequest: { id }, summaryShown: id });
      core.notify();
    },

    /** Summarise: the card opens and says what there is. With a short one on it already, it grows to the longer one. */
    showSummary(id, expand) {
      Object.assign(state, { summaryRequest: { id }, summaryShown: id, ...(expand ? { summaryExpanded: id } : {}) });
      core.notify();
    },

    /** The person's choice for every item, kept for the profile. */
    setSummaryOpen(isOpen) {
      keepOpen({ summaryOpen: Boolean(isOpen) });
      state.summaryShown = null;
      core.notify();
    },
    setAskBarOpen(isOpen) {
      keepOpen({ askBarOpen: Boolean(isOpen) });
      core.notify();
    },

    /** Asks again for the summary of the open item that failed, at the length that failed. */
    retrySummary() {
      const wait = state.summaryWait;
      if (wait?.state !== 'failed') return;
      state.summaryRequest = { id: wait.id, detail: Boolean(wait.detail) };
      core.notify();
    },

    setSummaryWait(wait) {
      if (JSON.stringify(wait) === JSON.stringify(state.summaryWait)) return;
      state.summaryWait = wait;
      core.notify();
    },

    /** @param {string} id @param {{ state: string, blocks?: any[], minutes?: number }} article */
    setArticle(id, article) {
      const { [id]: _before, ...others } = state.articles;
      state.articles = Object.fromEntries([...Object.entries(others).slice(-(MAX_ARTICLES - 1)), [id, article]]);
      const item = state.items.find((one) => one.id === id);
      if (item && article.minutes) item.readMinutes = article.minutes;
      core.notify();
    },

    /** Without drawing the page again, because the person is reading. */
    rememberPlace(id, place) {
      const item = state.items.find((one) => one.id === id);
      if (item) {
        item.readPlace = place;
        item.readPlaceAt = Date.now();
      }
    },

    tellPlace() {
      core.setToast('Back where you stopped', false);
      core.notify();
    },

    setGetsArticles(value) {
      state.getsArticles = value;
      prefs.set('articles', value);
      core.notify();
    },

    stepTextSize(delta) {
      const size = sizeOf(state) + delta;
      if (size < 0 || size >= SIZES) return;
      state.readerScale = scaleOf(size);
      prefs.set('readerScale', state.readerScale);
      this.setLook({ size });
    },

    /** @param {{ size?: number, font?: string, width?: string }} change */
    setLook(change) {
      state.look = readLook({ ...state.look, ...change });
      prefs.set('look', state.look);
      core.notify();
    },

    setTranscriptQuery(query) {
      state.transcriptQuery = String(query || '');
      core.notify();
    },

    toggleReaderScale() {
      if (core.isLiveDisconnected()) return;
      this.setReaderScale(state.readerScale === 'normal' ? 'large' : 'normal');
    },

    setReaderScale(scale) {
      state.readerScale = scale === 'large' ? 'large' : 'normal';
      prefs.set('readerScale', state.readerScale);
      core.notify();
    },
  };
}
