import { addDays, civil, longDay, minuteOf } from '../calendar/days.js';
import { relativeSourceDeadline } from '../../shared/importance.js';
import { receiptAmount } from './kinds.js';
import { hasForwardedHeader } from './quotes.js';

/** HTML mail arrives as sanitised text, with table cells separated by a pipe. */
function field(text, label, phrase) {
  const row = new RegExp(`^(?:${label})[ \t]*(?::[ \t]*|[ \t]+\\|[ \t]+)([^|\\r\\n]{1,180})$`, 'iu');
  const values = new Set(text.split(/\r?\n/u).flatMap(line => {
    const words = line.trim();
    const value = (row.exec(words)?.[1] || phrase?.exec(words)?.[1])?.trim();
    return value ? [value] : [];
  }));
  return values.size === 1 ? [...values][0] : '';
}

function originalText(text) {
  const lines = String(text || '').split(/\r?\n/u);
  const history = lines.findIndex(line => /^(?:>|On .+ wrote:|Le .+ a écrit\s*:)/iu.test(line.trim()) || hasForwardedHeader(line));
  return (history < 0 ? lines : lines.slice(0, history)).join('\n');
}

const bookingByItem = new WeakMap();

export function bookingFacts(item, text = item.body || '') {
  if (!/\b(?:booking|appointment|reservation)\b/i.test(item.title || '')) return null;
  const cached = bookingByItem.get(item);
  if (cached?.text === text && cached.publishedAt === item.publishedAt) return cached.facts;
  const facts = readBooking(item, originalText(text));
  bookingByItem.set(item, { text, publishedAt: item.publishedAt, facts });
  return facts;
}

function readBooking(item, text) {
  const date = field(text, 'booking date|appointment date|date');
  const time = field(text, 'appointment time|time');
  const service = field(text, 'service');
  const place = field(text, 'venue|location|address|place');
  if (!date || !time) return null;
  const day = collectionDay(date, item.publishedAt);
  const localDate = day ? new Date(`${day}T00:00:00`) : null;
  // Only plain 24-hour clocks or an explicit numeric offset define a cutoff.
  const lastTime = /^(?:(?:[01]?\d|2[0-3]):[0-5]\d\s*(?:to|[–—-])\s*)?([01]?\d|2[0-3]):([0-5]\d)\s*(Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?$/i.exec(time);
  const offset = lastTime?.[3];
  const at = !localDate || !lastTime ? NaN
    : offset ? Date.parse(`${day}T${lastTime[1].padStart(2, '0')}:${lastTime[2]}${offset}`)
      : localDate.setHours(Number(lastTime[1]), Number(lastTime[2]));
  return {
    timing: [day ? longDay(day) : date, time].join(', '),
    service, place, amount: receiptAmount(text), at,
  };
}

export function collectionFacts(text, parcel) {
  const address = field(text, 'pickup address|collection address|pickup location|collection point|collect from|adresse de retrait|adresse du point relais|point de retrait|point relais');
  const deadline = field(text, "collect by|collection deadline|available until|pickup deadline|date limite de retrait|à retirer avant le|disponible jusqu[’']au",
    /^(?:(?:you (?:can|must) )?collect (?:it|your parcel) by|(?:your parcel is )?available for collection until|(?:votre colis est )?disponible jusqu[’']au)\s+([^.!?]{4,80})[.!]?$/iu);
  const code = parcel?.pickupCode || field(text, 'pickup code|collection code|code de retrait');
  return { address, deadline, code };
}

const frenchMonths = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

function collectionDay(deadline, receivedAt) {
  if (!deadline) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(deadline)) {
    const date = new Date(`${deadline}T00:00:00Z`);
    return Number.isFinite(+date) && date.toISOString().startsWith(deadline) ? deadline : '';
  }
  const arrival = Number.isFinite(receivedAt) ? civil(receivedAt).day : '';
  if (arrival && /^(today|tomorrow)$/i.test(deadline)) return addDays(arrival, /^today$/i.test(deadline) ? 0 : 1);
  const frenchDate = /^(?:(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\s+)?(\d{1,2})\s+(\p{L}+)(?:\s+(\d{4}))?$/iu.exec(deadline);
  const frenchMonth = frenchMonths.indexOf(frenchDate?.[2].toLowerCase());
  if (frenchMonth >= 0) {
    const year = frenchDate[3] || arrival.slice(0, 4);
    if (!year) return '';
    const rollover = !frenchDate[3] && frenchMonth === 0 && arrival.slice(5, 7) === '12';
    return collectionDay(`${Number(year) + Number(rollover)}-${String(frenchMonth + 1).padStart(2, '0')}-${frenchDate[1].padStart(2, '0')}`, receivedAt);
  }
  const match = /^(?:[a-z]{3,9}\s+)?(\d{1,2})\s+([a-z]{3,9})(?:\s+(\d{4}))?$/i.exec(deadline);
  if (!match) return '';
  const [, day, month, year] = match;
  if (!year && !arrival) return '';
  const date = new Date(`${day} ${month} ${year || arrival.slice(0, 4)} UTC`);
  if (!Number.isFinite(+date) || date.getUTCDate() !== Number(day)) return '';
  const iso = date.toISOString().slice(0, 10);
  // A December notice can name a January date without a year.
  return !year && arrival.slice(5, 7) === '12' && iso.slice(5, 7) === '01'
    ? `${date.getUTCFullYear() + 1}${iso.slice(4)}` : iso;
}

const updateKeysByItem = new WeakMap();

function updateKeys(item) {
  const { author, body } = item;
  const account = item.mail?.account;
  const isPrivate = Boolean(item.private);
  const isLocal = Boolean(item.localLabel?.localOnly);
  const parcelId = item.activeParcel?.id;
  const cached = updateKeysByItem.get(item);
  if (cached && cached.author === author && cached.body === body && cached.account === account
      && cached.isPrivate === isPrivate && cached.isLocal === isLocal && cached.parcelId === parcelId) return cached.keys;
  const sender = /<([^<>]+)>$/.exec(author || '')?.[1] || author || '';
  const scope = [account, isPrivate, isLocal];
  const sources = [];
  if (account && sender.includes('@')) {
    const text = originalText(body);
    const address = sender.toLowerCase();
    const references = [
      ['tracking', field(text, 'tracking number|tracking id|numéro de suivi')],
      ['booking', field(text, 'booking reference|reservation number')],
      ['order', field(text, 'order number')],
    ];
    for (const [type, reference] of references) {
      if (/^[a-z0-9][a-z0-9 -]{5,38}$/i.test(reference) && /\d/.test(reference)) {
        sources.push(JSON.stringify([...scope, address, type, reference.toUpperCase()]));
      }
    }
  }
  const keys = { parcel: account && parcelId ? JSON.stringify([...scope, parcelId]) : '', sources };
  updateKeysByItem.set(item, { author, body, account, isPrivate, isLocal, parcelId, keys });
  return keys;
}

/** Collapse only source messages that share a verified identifier within the same account. */
export function latestMailUpdates(items) {
  const rows = items.map((item) => ({ item, ...updateKeys(item) }));
  const aliases = new Map();
  for (const { parcel, sources } of rows) {
    const target = parcel || sources[0];
    for (const source of parcel ? sources : sources.slice(1)) {
      if (!aliases.has(source)) aliases.set(source, new Set());
      aliases.get(source).add(target);
    }
  }
  const keyOf = ({ parcel, sources: [source] }) => {
    if (parcel || !source) return parcel;
    const matches = aliases.get(source);
    if (matches?.size !== 1) return source;
    const [match] = matches;
    const anchored = aliases.get(match);
    return anchored?.size === 1 ? [...anchored][0] : match;
  };
  const latest = new Map();
  for (const row of rows) {
    const key = keyOf(row);
    row.key = key;
    const at = row.item.publishedAt || 0;
    if (key && (!latest.has(key) || (latest.get(key).publishedAt || 0) < at)) latest.set(key, row.item);
  }
  return rows.filter(({ key, item }) => !key || latest.get(key) === item).map(({ item }) => item);
}

const shortCollectionDate = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC',
});

export function parcelFacts(item, text = item.body || '', now = Date.now()) {
  const parcel = item.activeParcel;
  text = originalText(text);
  const evidence = `${item.title || ''}\n${text}`;
  const { day: today, minute } = civil(now);
  const delivered = /^(?:(?:(?:your|the) )?(?:parcel|package) (?:has been |was )?delivered|(?:votre )?colis (?:a été livré|est livré))[.!]?[ \t]*$/imu;
  if (delivered.test(evidence)) {
    const yesterday = addDays(today, -1);
    return {
      status: Number.isFinite(item.publishedAt) && civil(item.publishedAt).day === yesterday ? 'Delivered yesterday' : 'Delivered',
    };
  }
  const frenchReady = /^(?:votre )?colis (?:est )?disponible (?:(?:en|dans (?:votre|le)|au) point relais[®™]?|dans (?:votre|le) locker|pour retrait)[.!]?[ \t]*$/imu;
  if (frenchReady.test(evidence) || /^ready (?:to|for) collect/i.test(parcel?.status || '')
      || /^(?:(?:your|the) )?(?:parcel|package) is ready (?:to collect|for collection|at (?:the |your )?pickup point|in (?:the |your )?locker)[.!]?[ \t]*$/imu.test(evidence)) {
    const pickup = collectionFacts(text, parcel);
    const day = collectionDay(pickup.deadline, item.publishedAt);
    const cutoff = relativeSourceDeadline(`until ${pickup.deadline || ''}`, item.publishedAt);
    if ((day && day < today) || cutoff?.at <= now) {
      return { status: 'Collection deadline passed', address: pickup.address,
        deadline: longDay(day || civil(cutoff.at).day) };
    }
    return {
      status: 'Ready to collect', ...pickup, deadline: day ? longDay(day) : pickup.deadline,
      shortDeadline: day ? shortCollectionDate.format(new Date(`${day}T12:00:00Z`)) : '',
    };
  }
  if (!parcel?.status) return null;
  const eta = parcel.etaDate;
  const windowEnd = /(?:–|-|to)\s*((?:[01]\d|2[0-3]):[0-5]\d)\s*$/i.exec(parcel.deliveryWindow || '')?.[1];
  if (eta === today && windowEnd && minute >= minuteOf(windowEnd)) return { status: parcel.status, deadline: `Was due by ${windowEnd}` };
  if (eta && (eta < today || parcel.late)) return { status: parcel.status, deadline: `Was due ${longDay(eta)}` };
  if (eta) {
    const when = eta === today ? 'today' : eta === addDays(today, 1) ? 'tomorrow' : longDay(eta);
    return { status: parcel.status, deadline: `Arrives ${when}` };
  }
  const staleRelative = !eta && Number.isFinite(item.publishedAt) && civil(item.publishedAt).day < today
    && /\b(today|tomorrow)\b/i.test(parcel.etaPhrase || '');
  return { status: parcel.status, deadline: staleRelative ? '' : parcel.etaPhrase };
}
