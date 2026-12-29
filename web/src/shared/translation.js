export const TRANSLATION_LANGUAGES = Object.freeze({
  en: 'English', ar: 'Arabic', zh: 'Chinese (simplified)', nl: 'Dutch', fr: 'French', de: 'German',
  it: 'Italian', ja: 'Japanese', ko: 'Korean', pl: 'Polish', pt: 'Portuguese', es: 'Spanish', uk: 'Ukrainian',
});


/** The languages of this browser that can be translated, the preferred one first. English when there is none. */
export function browserLanguages(tags = globalThis.navigator?.languages) {
  const found = [...new Set((tags || []).map((tag) => String(tag).split('-')[0].toLowerCase()))].filter((code) => Object.hasOwn(TRANSLATION_LANGUAGES, code));
  return found.length ? found : ['en'];
}
/** What the person ticked. Until they do, what their browser says they read. */
export const languagesRead = (ticked) => (ticked?.length ? ticked : browserLanguages());

export const TRANSLATABLE_KINDS = Object.freeze(['mail', 'reading', 'podcast', 'video', 'social']);
