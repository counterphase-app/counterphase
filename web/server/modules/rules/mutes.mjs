import { hostOfLink } from '../../../src/shared/moreLess/muteScope.js';
import { names, sameName } from '../../../src/shared/moreLess/match.js';
import { CounterphaseError } from '../../errors.mjs';
import { cleanLine } from '../../text.mjs';
import { classifyCategory } from '../mail/classify.mjs';
import { newId } from './book.mjs';

const MEDIA = ['reading', 'podcast', 'video', 'social'];
const PROTECTED = ['receipt', 'delivery'];
const PROMOTIONAL = ['newsletter', 'promotion'];

function muteTarget(kind, item, words) {
  const media = MEDIA.includes(item?.kind);
  const mail = item?.kind === 'mail';
  if (kind === 'word' && typeof words === 'string' && words.length <= 80 && names(words, words)) {
    const value = cleanLine(words, 80);
    return { kind, value, label: `Muted “${value}” in Feed titles` };
  }
  if (media && kind === 'feed' && item.sources?.[0] && item.sourceLabel) {
    return { kind, value: item.sources[0], label: `Muted ${item.sourceLabel}` };
  }
  if (media && kind === 'creator' && item.author && names(item.author, item.author)) {
    return { kind, value: item.author, label: `Muted posts by ${item.author}` };
  }
  const domain = media ? hostOfLink(item.sourceUrl || item.originalUrl || item.url) : '';
  if (kind === 'domain' && domain) return { kind, value: domain, label: `Muted ${domain}` };
  if (mail && ['sender', 'promotions'].includes(kind) && item.sender && !item.mail?.isSelf) {
    const name = cleanLine(item.author?.replace(/<[^>]*>\s*$/, '')) || item.sender;
    return { kind, value: item.sender, label: kind === 'sender' ? `Blocked ${name}` : `Hiding promotions and newsletters from ${name}` };
  }
  throw new CounterphaseError('Choose what to mute.', 'invalid_request');
}

export async function makeMute({ items, book, now }, { id, kind, words }) {
  // For an item-based mute the server resolves the target from the same item the reader can see.
  const item = kind === 'word' ? null : (await items.all()).find((entry) => entry.id === id);
  const mute = muteTarget(kind, item, words);
  const previous = book.rules().find((rule) => rule.mute?.kind === kind && (kind === 'creator' || kind === 'word'
    ? sameName(rule.mute.value, mute.value) : rule.mute.value === mute.value));
  const at = now();
  const rule = previous ? { ...previous, paused: undefined, changedAt: at }
    : { id: newId(), at, changedAt: at, origin: 'mute', effect: 'never', what: [], mute };
  const { label } = mute;
  return { label, change: book.change(label, { [rule.id]: rule }, { row: { label } }) };
}

export function fitsMute({ kind, value }, item) {
  if (kind === 'sender' || kind === 'promotions') {
    if (item.kind !== 'mail' || item.sender !== value || item.mail?.isSelf) return false;
    // Both classifiers run here. Orders can be identifiable in the excerpt even with a generic subject.
    const text = { title: item.title, excerpt: item.muteExcerpt };
    const category = classifyCategory({ ...text, author: item.sender });
    const categories = [category, item.mail?.displayCategory, item.mail?.category];
    if (item.activeParcel || categories.some((one) => PROTECTED.includes(one))) return false;
    const bulk = item.mail?.isAutomatedOrBulk || item.mail?.group === 'news';
    return kind === 'sender' || PROMOTIONAL.includes(classifyCategory(text)) || (bulk && categories.some((one) => PROMOTIONAL.includes(one)));
  }
  if (!MEDIA.includes(item.kind)) return false;
  if (kind === 'feed') return item.sources?.includes(value);
  if (kind === 'creator') return sameName(item.author, value);
  if (kind === 'word') return names(item.title, value);
  const host = hostOfLink(item.sourceUrl || item.originalUrl || item.url);
  return kind === 'domain' && (host === value || host.endsWith(`.${value}`));
}
