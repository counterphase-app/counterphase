/**
 * Who an item is from, as a person reads it. A podcast is named by its show ("The Rest Is History"),
 * not by the company that produces it ("Goalhanger"), which feeds give as the author. A video keeps
 * its channel, a post its author.
 */
export const isPodcastItem = (item) => item?.kind === 'podcast' || item?.itemType === 'podcast';

/** Words that make an author field a byline with a job, not a name: "Josh Halliday North of England editor". */
const ROLE_RE = /\b(?:editor|correspondent|reporter|columnist|writer|producer|presenter|chief|analyst|critic|contributor)\b/i;

/**
 * A person's name from an author field, or '' when the field is something else: a live blog's list
 * ("Lucy Campbell (now); Léonie Chao-Fong, Kirsty McEwen and Tom Ambrose (earlier)") or a name with a job title.
 * The caller then names the source instead.
 */
export function personName(name) {
  const text = String(name || '').trim();
  if (!text || /[;()]/.test(text) || (text.match(/,/g) || []).length >= 2 || ROLE_RE.test(text) || text.split(/\s+/).length > 5) return '';
  return text;
}

export function creatorName(item) {
  if (!item) return '';
  if (isPodcastItem(item)) return String(item.publisherName || item.sourceLabel || item.author || '').trim();
  // A mail sender is shown as the mail gives it; only a Feed byline can be a list or carry a job title.
  if (item.kind === 'mail' || item.mail) return String(item.author || '').trim();
  return personName(item.author);
}
