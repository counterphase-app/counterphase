/** What a parcel's row says at a glance: one word, its colour, the expected day and the steps. All from the Tracking model. */
import { addDays, civil } from '../calendar/days.js';
import { TRACKING_WORDS } from './words.js';

const dayFormat = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** "Thu 24 Dec" for 2026-12-24. */
function shortDate(day) {
  const at = new Date(`${day}T12:00:00`);
  return Number.isFinite(+at) ? dayFormat.format(at).replace(',', '') : '';
}

/** The word and its tone. The tone is a class in tracking.css; the word always says the same thing. */
function statusOf(entry, today) {
  const { rank, collect, late, etaDay } = entry.parcel;
  const words = TRACKING_WORDS.stage;
  if (entry.probablyDelivered) return ['arrived', TRACKING_WORDS.probablyDelivered];
  if (entry.group === 'delivered' || rank >= 5) return ['arrived', words.delivered];
  if (entry.needsChoice) return ['problem', words.choice];
  if (late || (etaDay && etaDay < today)) return ['problem', TRACKING_WORDS.latePill];
  if (collect) return ['van', words.collect];
  if (rank === 4) return ['van', words.van];
  if (etaDay === today) return ['arriving', words.today];
  if (etaDay && etaDay === addDays(today, 1)) return ['arriving', words.tomorrow];
  return rank === 3 ? ['shipped', words.shipped] : ['ordered', words.ordered];
}

/** What the pill and the day already say goes out of the grey line, and so does the title said again. */
function detailOf(entry, tone) {
  const said = /^(?:ordered|shipped|delivered|probably delivered|ready to collect|needs a delivery choice|arrives .+)$/i;
  const parts = entry.subtitle.split(' · ')
    .map((part) => part.replace(/^out for delivery(?:,\s*)?/i, '').trim())
    .filter((part) => part && !said.test(part) && !same(part, entry.title));
  const isSellerOnly = entry.parcel.seller && same(entry.title, entry.parcel.seller);
  if (isSellerOnly && entry.parcel.hint) parts.unshift(entry.parcel.hint);
  if (tone === 'problem' && entry.parcel.etaDay && !parts.some((part) => /^was due/i.test(part)) && !entry.needsChoice) parts.push(`Was due ${shortDate(entry.parcel.etaDay)}`);
  return parts.join(' · ');
}

/**
 * @returns {{ tone: string, word: string, day: string, detail: string, steps: { label: string, done: boolean, isNow: boolean }[] | null } | null}
 *   Null for what is not a parcel on its way here: a booking, a receipt or a return
 */
export function parcelLook(entry, now = Date.now()) {
  if (!entry.parcel) return null;
  const today = civil(now).day;
  const [tone, word] = statusOf(entry, today);
  const { rank, etaDay, collect, stageKnown } = entry.parcel;
  // "Arrives tomorrow" is the day already. Saying "Tomorrow" beside it would only take room from the title.
  const day = tone === 'arrived' || tone === 'problem' || tone === 'arriving' || !etaDay || (collect && etaDay > today) ? ''
    : etaDay === today ? 'Today' : etaDay === addDays(today, 1) ? 'Tomorrow' : shortDate(etaDay);
  const { ordered, shipped, van, collect: ready, delivered } = TRACKING_WORDS.stage;
  const steps = stageKnown && !entry.probablyDelivered
    ? [ordered, shipped, collect ? ready : van, delivered].map((label, at) => ({ label, done: at + 2 <= rank, isNow: at + 2 === rank })) : null;
  return { tone, word, day, detail: detailOf(entry, tone), steps };
}
