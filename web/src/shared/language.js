/**
 * Which language a text is in, worked out here and never by a model, so that it also works for private items. Only for
 * the languages Counterphase translates into (translation.js), and only when it is clear: a short or mixed text has none.
 */

/** The commonest short words of each language written in Latin letters, few of them shared. */
const WORDS = {
  en: 'the and you that have for with this are not but from your will was what can all would there their which about our been were they has more when just'.split(' '),
  fr: 'le la les des est une que pour pas vous nous dans sur avec mais sont ont aux cette être leur votre très bien aussi comme fait elle ils'.split(' '),
  de: 'der die das und ist nicht ein eine sie mit sich auf für dem den des auch wir ich ihr sind wird haben noch nach bei oder aber wie'.split(' '),
  es: 'el los las del que una por con para está pero sus más como muy también todo esta ser son hay nos usted ustedes cuando gracias sobre'.split(' '),
  it: 'il che della per non una sono con gli del alla anche come più questo essere ha ma nel dei delle tutti molto grazie siamo sua'.split(' '),
  nl: 'de het een van en dat niet voor zijn met ook maar wij aan als bij jij hij zij nog wel naar onze deze wordt hebben worden kunnen'.split(' '),
  pt: 'que não uma para com por mais como mas dos das seu sua são está também muito você vocês nós pelo pela isso este esta obrigado'.split(' '),
  pl: 'nie jest się że na do to jak ale tak już dla przez jego czy są być może pan pani bardzo oraz który która także'.split(' '),
};
const SCRIPTS = [
  ['ar', /\p{Script=Arabic}/u],
  ['ko', /\p{Script=Hangul}/u],
  ['ja', /[\p{Script=Hiragana}\p{Script=Katakana}]/u],
  ['zh', /\p{Script=Han}/u],
  ['uk', /\p{Script=Cyrillic}/u],
];
/** A word that two languages share counts for both. */
const LOOKUP = new Map();
for (const [language, words] of Object.entries(WORDS)) for (const word of words) LOOKUP.set(word, [...(LOOKUP.get(word) || []), language]);
const MIN_WORDS = 20;

/** @param {string} text @returns {string | null}   A code of TRANSLATION_LANGUAGES, or null when it is not clear */
export function detectLanguage(text) {
  const sample = String(text || '').replace(/https?:\/\/\S+|\S+@\S+/g, ' ').slice(0, 4000);
  const letters = [...sample.matchAll(/\p{L}/gu)].map(([letter]) => letter);
  if (letters.length < 40) return null;
  for (const [language, script] of SCRIPTS) {
    const share = letters.filter((letter) => script.test(letter)).length / letters.length;
    if (share < 0.3) continue;
    // Japanese is written with Han characters too; Ukrainian has letters that Russian has not.
    if (language === 'zh' && letters.some((letter) => SCRIPTS[2][1].test(letter))) return 'ja';
    if (language === 'uk') return /[іїєґ]/iu.test(sample) ? 'uk' : null;
    return language;
  }
  const words = sample.toLowerCase().match(/\p{L}+/gu) || [];
  if (words.length < MIN_WORDS) return null;
  const counts = new Map();
  for (const word of words) {
    for (const language of LOOKUP.get(word) || []) counts.set(language, (counts.get(language) || 0) + 1);
  }
  const [[first, most] = [null, 0], [, next] = [null, 0]] = [...counts].sort((a, b) => b[1] - a[1]);
  return first && most / words.length >= 0.08 && most >= 2 * next && most >= 4 ? first : null;
}
