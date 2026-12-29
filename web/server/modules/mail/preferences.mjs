/** What the person chose for Mail, the same in every browser. */
import { MAIL_RANGE_CHOICES } from '../../../src/shared/intake.js';
import { TRANSLATION_LANGUAGES } from '../../../src/shared/translation.js';
import { CounterphaseError } from '../../errors.mjs';
import { checkAttachFolder } from './attachments.mjs';

/** Each choice, with its first value in front. */
const CHOICES = {
  /** How far back mail is fetched. */
  days: MAIL_RANGE_CHOICES,
  fullInbox: [false, true],
  /** What the check mark does. */
  done: ['archive', 'bin'],
  asksSection: [true, false],
  /** The dot and the number on the browser tab, and what they count. */
  tabMarker: [true, false],
  tabMarkerMail: [true, false],
  tabMarkerBrief: [true, false],
  tabMarkerStories: [true, false],
  marksRead: [false, true],
  /** Whether “Sign mail as” is added to mail written here. */
  signsMail: [true, false],
  /** Whether pictures from elsewhere wait for a click. */
  asksPictures: [true, false],
};
const MAX_ATTACH_FOLDERS = 20;
/** Senders whose mail the person reads in Reading view instead of in the sender's own layout. */
const MAX_READING_VIEW_SENDERS = 500;
const cleanSenders = (value) => (Array.isArray(value)
  ? [...new Set(value.filter((one) => typeof one === 'string' && one.length <= 254 && /^[^\s@<>]+@[^\s@<>]+$/.test(one.trim())).map((one) => one.trim().toLowerCase()))].slice(-MAX_READING_VIEW_SENDERS)
  : []);
/** Languages the person reads: Translate is offered for anything else. Empty until chosen; the page then follows the browser’s. */
const cleanLanguages = (value) => (Array.isArray(value) ? [...new Set(value.filter((one) => typeof one === 'string' && Object.hasOwn(TRANSLATION_LANGUAGES, one)))] : []);
const isLanguages = (value) => Array.isArray(value) && value.length > 0 && value.length <= 20 && new Set(value).size === value.length
  && value.every((one) => typeof one === 'string' && Object.hasOwn(TRANSLATION_LANGUAGES, one));
/** Suggested actions (mail.js smartActions) the person dismissed, by item: they stay dismissed. */
const MAX_DISMISSED = 1000;
const cleanDismissed = (value) => (value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).filter(([id, keys]) => id.length <= 200 && Array.isArray(keys))
    .map(([id, keys]) => [id, [...new Set(keys.filter((key) => typeof key === 'string' && key.length <= 40))].slice(0, 4)])
    .filter(([, keys]) => keys.length).slice(-MAX_DISMISSED))
  : {});
const isDismissed = (value) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length <= MAX_DISMISSED + 1;
/**
 * What the person last looked at, for the mark on the browser tab: the unread mail of Matters now that they saw, the time
 * of the Brief edition that they opened and when they last had the Feed in front.
 */
const MAX_SEEN_MAIL = 2000;
const isIds = (value) => Array.isArray(value) && value.length <= MAX_SEEN_MAIL && value.every((id) => typeof id === 'string' && id.length <= 200);
const isTime = (value) => Number.isFinite(value) && value > 0;
const cleanSeen = (value) => ({
  ...(isIds(value?.mail) ? { mail: value.mail } : {}),
  ...(isTime(value?.brief) ? { brief: value.brief } : {}),
  ...(isTime(value?.feed) ? { feed: value.feed } : {}),
});
/** A page says what it saw now. The time of the Feed is this computer's, so `feed` is only `true`. */
const isLook = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0
  && Object.entries(value).every(([name, one]) => (name === 'mail' ? isIds(one) : name === 'brief' ? isTime(one) : name === 'feed' && one === true));
const addSeen = (before, look, at) => ({
  ...before, ...look,
  ...(look.feed ? { feed: at } : {}),
  ...(look.mail ? { mail: [...new Set([...(before.mail || []), ...look.mail])].slice(-MAX_SEEN_MAIL) } : {}),
});
const MAX_SIGN_AS = 80;
const cleanSignAs = (value) => (typeof value === 'string' ? value.replace(/[\r\n]+/g, ' ').trim().slice(0, MAX_SIGN_AS) : '');

/**
 * @param {{ read: () => Promise<any>, write: (value: unknown) => Promise<void> }} file
 * @param {{ read: () => Promise<any> }} [legacy]
 * @param {() => number} [now]
 */
export async function openPreferences(file, legacy, now = Date.now) {
  const saved = await file.read();
  const old = saved === null ? await legacy?.read() : null;
  const clean = (value) => ({
    ...Object.fromEntries(Object.entries(CHOICES).map(([name, options]) => [name, options.includes(value[name]) ? value[name] : options[0]])),
    attachFolders: Array.isArray(value.attachFolders) ? [...new Set(value.attachFolders.filter((one) => typeof one === 'string' && one.trim()))].slice(0, MAX_ATTACH_FOLDERS) : [],
    signAs: cleanSignAs(value.signAs),
    readingViewSenders: cleanSenders(value.readingViewSenders),
    readLanguages: cleanLanguages(value.readLanguages),
    dismissedActions: cleanDismissed(value.dismissedActions),
    tabSeen: cleanSeen(value.tabSeen),
  });
  let current = clean(saved || old || {});
  // Move legacy choices before an account change can replace the old document.
  if (old && [...Object.keys(CHOICES), 'attachFolders', 'signAs'].some((name) => Object.hasOwn(old, name))) {
    await file.write(current);
  }
  return {
    get: () => current,
    /** @param {Record<string, unknown>} patch */
    async set(patch) {
      const isKnown = Object.entries(patch).every(([name, value]) => (name === 'signAs' ? typeof value === 'string' && value.length <= MAX_SIGN_AS * 2
        : name === 'readingViewSenders' ? Array.isArray(value) && value.length <= MAX_READING_VIEW_SENDERS && cleanSenders(value).length === value.length
          : name === 'readLanguages' ? isLanguages(value)
            : name === 'dismissedActions' ? isDismissed(value)
            : name === 'tabSeen' ? isLook(value)
          : Object.hasOwn(CHOICES, name) && CHOICES[name].includes(/** @type {never} */ (value))));
      if (!isKnown || !Object.keys(patch).length) throw new CounterphaseError('That is not one of the choices.', 'invalid_request');
      const next = { ...current, ...patch, ...(Object.hasOwn(patch, 'signAs') ? { signAs: cleanSignAs(patch.signAs) } : {}),
        ...(Object.hasOwn(patch, 'readingViewSenders') ? { readingViewSenders: cleanSenders(patch.readingViewSenders) } : {}),
        ...(Object.hasOwn(patch, 'dismissedActions') ? { dismissedActions: cleanDismissed(patch.dismissedActions) } : {}),
        ...(Object.hasOwn(patch, 'tabSeen') ? { tabSeen: addSeen(current.tabSeen, patch.tabSeen, now()) } : {}) };
      await file.write(next);
      current = next;
      return current;
    },
    async addAttachFolder(raw) {
      const folder = await checkAttachFolder(raw);
      if (current.attachFolders.includes(folder)) return current;
      if (current.attachFolders.length >= MAX_ATTACH_FOLDERS) throw new CounterphaseError(`You can allow at most ${MAX_ATTACH_FOLDERS} folders.`, 'invalid_request');
      const next = { ...current, attachFolders: [...current.attachFolders, folder] };
      await file.write(next);
      current = next;
      return current;
    },
    async removeAttachFolder(folder) {
      const next = { ...current, attachFolders: current.attachFolders.filter((one) => one !== folder) };
      await file.write(next);
      current = next;
      return current;
    },
  };
}
