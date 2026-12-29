/** The words of Ask that stand in more than one place. */
import { isNoReply, mailKind } from '../mail/kinds.js';

export const PLACE_NAMES = { brief: 'Brief', mail: 'Mail', feed: 'Feed', calendar: 'Calendar', saved: 'Saved', settings: 'Settings' };
const KIND_NAMES = { mail: 'mail', reading: 'article', video: 'video', podcast: 'episode', social: 'post', event: 'event', note: 'note' };
export const kindName = ({ kind } = {}) => KIND_NAMES[kind] || 'item';
export const PRIVATE_LEFT = 'Private items are not included.';
export const UNREACHED = 'Counterphase did not answer. Your question is still here.';

/** Whether an AI could answer at all. */
export const hasAi = (state) => Boolean(state.server?.ask) && Boolean(state.server.ai) && !['none', 'unsupported', 'off'].includes(state.server.ai.state);

const ASKS = /^(what|why|who|whom|whose|when|where|which|how|is|are|was|were|do|does|did|can|could|should|would|will|compare|explain|summari[sz]e|tell me|remind me|archive|delete|keep|mark|save|show me (?:fewer|less)|put|write|add|highlight)\b/i;
/** A question or a task, and not the name of something. With one or two words it is always a name. */
export function isQuestion(text) {
  const words = text.trim().split(/\s+/).filter(Boolean);
  return words.length > 2 && (/[?？]\s*$/.test(text) || ASKS.test(text.trim()));
}

/** The suggested questions Intelligence wrote for this item. The reader's chips and the Ask panel show the same ones. */
export function suggestionsFor(item) {
  if (!item || item.private || item.localLabel?.localOnly) return [];
  const asks = item.kind === 'mail' ? item.mail?.asks : item.asks;
  return Array.isArray(asks) ? asks.filter((one) => typeof one === 'string' && one.trim()).slice(0, 3) : [];
}

const ARTICLE = ['Explain this', 'What are the author’s main arguments?', 'What should I take away?'];
const SPOKEN = ['What do they discuss?', 'What are the main points?', 'What should I take away?'];
const PERSON_MAIL = ['What do they need from me?', 'Draft a reply'];
const POST = ['What is this about?', 'What are people saying about it?'];

/**
 * The fixed questions of a kind, under an item beside those written for it. They are there at once, with no model.
 * All of an episode's or a video's need what was said, so there are none where no transcript can be had.
 */
export function generalFor(item) {
  if (!item || item.private || item.localLabel?.localOnly) return [];
  if (item.kind === 'reading') return ARTICLE;
  if (item.kind === 'social') return POST;
  if (item.kind === 'podcast' || item.kind === 'video') return item.noTranscriptWay || String(item.id).startsWith('linked-youtube-') ? [] : SPOKEN;
  if (item.kind !== 'mail') return [];
  const kind = mailKind(item);
  if (kind === 'newsletter') return ARTICLE;
  return kind === 'person' && !isNoReply(item) ? PERSON_MAIL : [];
}

/** Whether any question stands under this item. */
export const hasSuggestions = (item) => suggestionsFor(item).length > 0 || generalFor(item).length > 0;

const FEED_SECTIONS = ['feed', 'reading', 'video', 'podcast', 'social', 'saved'];
/**
 * What can be asked here, for who has no question yet. In the panel, for an item only what Intelligence wrote about it;
 * the fixed questions stand under the item itself. For a list only what fits that list.
 */
export function examplesFor(item, list, { section = '', statusFilter = 'active' } = {}) {
  if (item) return suggestionsFor(item);
  if (list) {
    // Only an inbox has mail that waits for an answer: not Sent, Drafts, Archive or another folder.
    if (section === 'mail') return statusFilter === 'active' ? ['Which of these need an answer from me today?'] : [];
    // Three of two is not a choice.
    return FEED_SECTIONS.includes(section) && ['active', 'later'].includes(statusFilter) && list.ids.length > 3 ? ['Which three of these are worth my time?'] : [];
  }
  return ['What matters most today?'];
}
