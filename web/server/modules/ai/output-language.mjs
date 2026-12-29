/** Language of app-generated prose. Source text and reply drafts do not pass through this check. */
export const ENGLISH_PROSE = 'Write the generated prose in British English, regardless of the language of the source, examples or preferences. Keep original names, titles and direct quotations as written.';

// Distinct grammatical cues are more reliable than the language of a title, name or technical term.
const cues = Object.entries({
  en: 'a an the this these those that which who with from about says said asks will would has have were their you your for and of to by is its now',
  es: 'el la los las un una unos unas del al que este esta estos estas sobre trata según por para con sin entre sus como nuevo nueva también más donde cuando quien alguien sigue sigues hay dice pide explica presenta confirma confirme responde responda envía envíe incluye mejora actualización seguridad',
  fr: 'le la les une des du aux qui avec dans chez pour selon sans sur cette ces leur leurs est sont était prévoit annonce demande présente nouveau nouvelle déjà très vous',
  pt: 'o os as um uma uns umas do da dos das ao aos que com sem sobre segundo pelo pela para você vocês seu sua seus suas mais não também novo nova são mostra pede',
  it: 'il lo gli le una uno del dello della degli delle nel nella che con senza per secondo questo questa questi queste sono anche viene nuovo nuova tratta chiede presenta',
  de: 'der die das den dem des ein eine einer einen einem und ist sind wird werden über aus mit für ohne laut sich von zum zur neue neuen diese dieser dieses stellt fordert zeigt',
  nl: 'het een deze dit die dat van voor over met zonder volgens naar door zijn wordt worden heeft hebben nieuwe vraagt toont',
}).map(([language, words]) => [language, new Set(words.split(' '))]);

const quoted = /“[^”]*”|„[^“]*“|«[^»]*»|「[^」]*」|"[^"\n]*"|‘[^’]*’|(?<!\p{L})'[^'\n]+'(?!\p{L})/gu;
const nonLatinScript = /[\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Devanagari}\p{Script=Greek}\p{Script=Hebrew}\p{Script=Thai}]/gu;

/** Reject clear mismatches. Short or ambiguous phrases can legitimately be names or technical terms. */
export function matchesOutputLanguage(text) {
  if (typeof text !== 'string' || !text.trim()) return false;
  const prose = text.normalize('NFC').replace(quoted, ' ');
  const letters = prose.match(/\p{L}/gu)?.length || 0;
  if (letters < 4) return true;
  if ((prose.match(nonLatinScript)?.length || 0) > letters / 2) return false;

  const words = new Set(prose.toLowerCase().match(/\p{L}+/gu));
  const scores = cues.map(([lang, markers]) => [lang, [...words].filter((word) => markers.has(word)).length]);
  const wanted = scores.find(([lang]) => lang === 'en')?.[1] || 0;
  const ranked = scores.sort((a, b) => b[1] - a[1]);
  const [likely, score] = ranked[0];
  return likely === 'en' || score < 2 || score <= wanted || (score === 2 && score === ranked[1][1]);
}
