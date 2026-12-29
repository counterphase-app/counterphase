/**
 * What the phone shows, made from the list the browser shows. Field names and limits are the app's own (Swift
 * `ReadingSnapshot`, `BriefSnapshot`, `ReadingText`). One value it cannot read makes it drop the whole list, so every
 * text and address is checked here.
 */

/** Only these are sent. Mail, events and notes have screens on the phone that this server does not fill yet. */
const PHONE_KINDS = Object.freeze({ reading: 'article', podcast: 'podcast', video: 'video', social: 'post' });

const SAVED_CAP = 60;
const FOR_YOU_CAP = 30;
const FEEDS_CAP = 40;
/** The app's cap for a sealed list is 80 KB. */
const LIST_BYTES = 78_000;
const PICKS = 3;
const TEXT_PICKS = 10;
const TEXT_BYTES = 60_000;
const TEXTS_BYTES = 1_500_000;
/** Shorter than this is a feed's teaser. The phone reads the page itself when no text is sent. */
const FULL_TEXT_CHARS = 1500;

/** Half of an emoji is not valid text in Swift. */
const text = (value, max) => {
  const whole = typeof value === 'string' ? value.trim() : '';
  return (whole.length > max ? `${whole.slice(0, max - 1).trimEnd()}…` : whole).toWellFormed();
};

/** The address in plain RFC 3986 characters, or undefined. Swift refuses some that browsers accept. */
export function phoneUrl(value, { httpsOnly = false } = {}) {
  try {
    const url = new URL(value);
    if (!(url.protocol === 'https:' || (!httpsOnly && url.protocol === 'http:')) || url.username || url.password) return undefined;
    const [beforeHash, hash] = [url.href.slice(0, url.href.length - url.hash.length), url.hash.slice(1)];
    const clean = (part) => part.replace(/%(?![0-9A-Fa-f]{2})/g, '%25').replace(/[^A-Za-z0-9\-._~:/?@!$&'()*+,;=%]/g, (c) => (c === '[' || c === ']' || c === '#' ? `%${c.charCodeAt(0).toString(16).toUpperCase()}` : encodeURIComponent(c)));
    // An IPv6 host keeps its brackets.
    const href = `${url.origin}${clean(beforeHash.slice(url.origin.length))}${hash ? `#${clean(hash)}` : ''}`;
    return href.length <= 2000 ? href : undefined;
  } catch {
    return undefined;
  }
}

function toReadingItem(item, shelf, id) {
  const source = text(item.sourceLabel, 100);
  const author = text(item.author, 100);
  const gist = text(item.gist, 500);
  const why = text(item.why, 200);
  const url = phoneUrl(item.sourceUrl);
  const audioURL = item.kind === 'podcast' ? phoneUrl(item.media?.url, { httpsOnly: true }) : undefined;
  const seconds = Math.round(item.durationSec);
  return {
    id,
    kind: PHONE_KINDS[item.kind],
    shelf,
    title: text(item.title, 300) || source,
    source,
    gist: gist === source ? '' : gist,
    saved: item.publishedAt,
    ...(url ? { url } : {}),
    author: author === source ? '' : author,
    handle: text(item.extra?.handle, 100),
    why: why || (item.status === 'later' ? 'Kept for later' : ''),
    hasText: false,
    // Only an app that knows the mark gets these. It then offers nothing of an AI.
    ...(item.private ? { private: true } : {}),
    ...(seconds > 0 && seconds < 1e7 ? { durationSeconds: seconds } : {}),
    ...(audioURL ? { audioURL } : {}),
  };
}

/** At most `max` bytes of UTF-8, never half a character. */
function clipBytes(value, max) {
  const bytes = Buffer.from(value, 'utf8');
  if (bytes.length <= max) return value;
  let end = max;
  while ((bytes[end] & 0xc0) === 0x80) end -= 1;
  return bytes.toString('utf8', 0, end);
}

/**
 * Saved holds what the person saved or kept for later. For you holds the next unread items in the browser's order, and
 * Feeds the rest, so an item read in the browser moves from For you to Feeds. Dismissed items are not sent, and neither is what a rule of
 * the person hides.
 * What is on the browser's front page comes first, so the Brief picks are the first unread items of that page. An item
 * with a `groupLead` reports an event that another item stands for, so it is never a pick.
 *
 * @param {any[]} items      As the browser shows them
 * @param {{ phoneID: (id: string) => string, bodyOf: (id: string) => string | undefined }} options
 * @returns {{ items: object[], picks: string[], texts: Map<string, { text: string, cut: boolean }> }}
 */
export function composeLists(items, { phoneID, bodyOf }) {
  const known = items.filter((item) => Object.hasOwn(PHONE_KINDS, item.kind) && item.status !== 'done' && !item.hiddenBy && Number.isFinite(item.publishedAt));
  const isKept = (item) => item.saved || item.status === 'later';
  const open = known.filter((item) => !isKept(item));
  const place = ({ pagePlace = Infinity }) => pagePlace;
  const unread = open.filter((item) => !item.read);
  const onPage = unread.filter((item) => place(item) < Infinity).sort((a, b) => place(a) - place(b));
  const forYou = new Set([...new Set([...onPage, ...unread])].slice(0, FOR_YOU_CAP));
  const shelves = [
    ['readingList', known.filter(isKept).slice(0, SAVED_CAP)],
    ['forYou', [...forYou]],
    ['feeds', open.filter((item) => !forYou.has(item)).slice(0, FEEDS_CAP)],
  ];

  let room = LIST_BYTES;
  const listed = [];
  const picks = [];
  const texts = new Map();
  let textRoom = TEXTS_BYTES;
  for (const [shelf, members] of shelves) {
    for (const [index, item] of members.entries()) {
      const id = phoneID(item.id);
      const record = toReadingItem(item, shelf, id);
      const bytes = Buffer.byteLength(JSON.stringify(record)) + 1;
      if (bytes > room) break;
      room -= bytes;
      listed.push(record);
      if (shelf === 'forYou' && picks.length < PICKS && !item.groupLead) picks.push(id);
      if (shelf === 'feeds' || (shelf === 'forYou' && index >= TEXT_PICKS)) continue;
      const body = (bodyOf(item.id) || '').trim().toWellFormed();
      // The phone reads articles itself, and that is better than a teaser.
      if (!body || (item.kind === 'reading' && record.url && body.length < FULL_TEXT_CHARS)) continue;
      const kept = clipBytes(body, TEXT_BYTES);
      const size = Buffer.byteLength(kept);
      if (size > textRoom) continue;
      textRoom -= size;
      record.hasText = true;
      if (item.kind === 'reading') record.minutes = Math.max(1, Math.round(kept.split(/\s+/).length / 220));
      texts.set(id, { text: kept, cut: kept.length < body.length });
    }
  }
  return { items: listed, picks, texts };
}
