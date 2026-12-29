/**
 * Suggested actions under the summary of an open mail or Feed item: an event to add to the calendar, from an invitation in
 * the mail or a booking with a labelled date and time (both read here, never by a model, so also for private mail), and
 * Translate when the text is in a language the person does not read. At most two. A chip never acts by itself: the event
 * opens the event form, and Translate asks Intelligence only on the click. A dismissed chip stays dismissed.
 */
import { canTranslate } from '../../panel/translation.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { detectLanguage } from '../../shared/language.js';
import { TRANSLATION_LANGUAGES, languagesRead } from '../../shared/translation.js';
import { bookingFacts } from './designFacts.js';

const MAX_CHIPS = 2;
const pad = (n) => String(n).padStart(2, '0');
const dayOfDate = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const clockOfDate = (date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;
const SHORT_DAY = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const shortDay = (day) => SHORT_DAY.format(new Date(`${day}T12:00:00`)).replace(',', '');

export const readLanguagesOf = (state) => languagesRead(state.server?.mail?.settings?.readLanguages);
const dismissedOf = (state, id) => state.server?.mail?.settings?.dismissedActions?.[id] || [];

/** The event of an invitation, in this browser's days and clock. @returns {any} */
function invitationPlan(item, now) {
  const one = item.mail?.invitation;
  if (!one?.title) return null;
  if (one.allDay) return one.day && (one.endDay || one.day) >= dayOfDate(new Date(now)) ? { title: one.title, allDay: true, day: one.day, endDay: one.endDay || one.day, place: one.place } : null;
  if (Number.isFinite(one.start)) {
    if ((one.end ?? one.start) < now) return null;
    const start = new Date(one.start);
    const end = Number.isFinite(one.end) ? new Date(one.end) : null;
    return { title: one.title, day: dayOfDate(start), time: clockOfDate(start), ...(end ? { endDay: dayOfDate(end), endTime: clockOfDate(end) } : {}), place: one.place };
  }
  return one.day && one.time ? { title: one.title, day: one.day, time: one.time, endDay: one.endDay, endTime: one.endTime, place: one.place } : null;
}

/** A booking or appointment with its date and a 24-hour time each on a labelled line. */
function bookingPlan(item, text, now) {
  const facts = item.kind === 'mail' ? bookingFacts(item, text) : null;
  if (!facts || !Number.isFinite(facts.at) || facts.at < now) return null;
  const at = new Date(facts.at);
  return { title: facts.service || item.title, day: dayOfDate(at), time: clockOfDate(at), place: facts.place || undefined };
}

const labelOf = (plan) => `Add to calendar · ${shortDay(plan.day)}${plan.time ? ` ${plan.time}` : ''}${plan.place ? `, ${plan.place}` : ''}`;

/**
 * @param {any} state @param {any} item @param {{ now?: number }} [options]
 * @returns {{ key: 'ics' | 'booking' | 'translate', label: string, plan?: any, from?: string }[]}
 */
export function smartActionsOf(state, item, { now = Date.now() } = {}) {
  if (!item || state.isReadOnly || !state.isServerMode) return [];
  const dismissed = dismissedOf(state, item.id);
  const text = state.mail?.details?.[item.id]?.text || item.body || '';
  const found = [];
  const invitation = invitationPlan(item, now);
  // An invitation is the event; a labelled booking only when there is none, never both.
  const event = invitation ? { key: 'ics', plan: invitation } : (() => { const plan = bookingPlan(item, text, now); return plan ? { key: 'booking', plan } : null; })();
  if (event && !dismissed.includes(event.key)) found.push({ ...event, label: labelOf(event.plan) });
  if (!dismissed.includes('translate') && canTranslate(state, item)) {
    const language = detectLanguage(`${item.title || ''}\n${text}`);
    if (language && !readLanguagesOf(state).includes(language)) found.push({ key: 'translate', from: language, label: `Translate from ${TRANSLATION_LANGUAGES[language]}` });
  }
  return found.slice(0, MAX_CHIPS);
}

/** The chips. While a translation is shown its chip says Show original. */
export function renderSmartActions(state, item) {
  const chips = smartActionsOf(state, item);
  if (!chips.length) return '';
  const id = escapeHtml(item.id);
  const shown = state.translated?.[item.id];
  return `<div class="smart-actions" role="group" aria-label="Suggested actions" data-key="smart-${id}">${chips.map(({ key, label }) => {
    const isTranslate = key === 'translate';
    const text = isTranslate && shown?.pending ? 'Translating…' : isTranslate && shown?.text && !shown.isOriginal ? 'Show original' : label;
    const icon = isTranslate ? 'translate' : 'calendar';
    return `<span class="sa-chip-wrap"><button type="button" class="sa-chip" data-action="smart-action" data-id="${id}" data-key="${key}" ${isTranslate && shown?.pending ? 'aria-busy="true"' : ''}>${iconSvg(icon, 14)}<span>${escapeHtml(text)}</span></button><button type="button" class="sa-x" data-action="smart-dismiss" data-id="${id}" data-key="${key}" aria-label="Dismiss: ${escapeHtml(label)}" title="Dismiss">${iconSvg('close', 12)}</button></span>`;
  }).join('')}${shown?.problem ? `<p class="sa-note" role="status">${escapeHtml(shown.problem)}</p>` : ''}</div>`;
}

/** In place of the text, while it is shown: the translation, said to be one. Empty otherwise. */
export function renderTranslated(state, item) {
  const shown = state.translated?.[item.id];
  if (!shown?.text || shown.isOriginal) return '';
  return `<div class="translated tx" lang="${escapeHtml(shown.language)}" dir="auto" data-key="translated-${escapeHtml(item.id)}">
    <p class="translated-note">Translated into ${escapeHtml(TRANSLATION_LANGUAGES[shown.language] || shown.language)} by Intelligence${shown.partial ? ', only the first part' : ''}.</p>
    ${shown.text.split(/\n{2,}/).map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, '<br>')}</p>`).join('')}
  </div>`;
}
