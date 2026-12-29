/**
 * The person's own signature at the end of a mail. The app adds it; no model writes or reads it. Only text goes in and
 * out here, so that the page and the server find it in the same way: line by line, whatever the case and the spaces.
 */
export const MAX_SIGNATURE = 1000;

/** Closing words in the languages that quoted-reply stripping knows (English, French, German, Spanish, Italian, Dutch, Portuguese). */
const CLOSINGS = new Set([
  'regards', 'best', 'best regards', 'kind regards', 'warm regards', 'warmest regards', 'many thanks', 'thanks', 'thank you', 'thanks again', 'thanks a lot', 'thanks so much', 'with thanks',
  'yours', 'yours faithfully', 'yours sincerely', 'yours truly', 'sincerely', 'sincerely yours', 'cheers', 'best wishes', 'all the best', 'warmly', 'love', 'take care', 'see you', 'see you soon', 'talk soon',
  'cordialement', 'bien cordialement', 'très cordialement', 'bien à vous', 'bien à toi', 'amicalement', 'sincèrement', 'salutations', 'meilleures salutations', 'sincères salutations', 'merci', 'merci beaucoup', 'merci d\'avance', 'bonne journée', 'à bientôt', 'bises',
  'mit freundlichen grüßen', 'mit freundlichen grüssen', 'mit freundlichem gruß', 'freundliche grüße', 'freundliche grüsse', 'viele grüße', 'viele grüsse', 'beste grüße', 'beste grüsse', 'liebe grüße', 'liebe grüsse', 'herzliche grüße', 'herzliche grüsse', 'schöne grüße', 'grüße', 'gruß', 'hochachtungsvoll', 'danke', 'vielen dank', 'besten dank', 'mfg', 'lg', 'vg',
  'saludos', 'un saludo', 'saludos cordiales', 'un cordial saludo', 'cordialmente', 'atentamente', 'muy atentamente', 'le saluda atentamente', 'gracias', 'muchas gracias', 'un abrazo', 'abrazos',
  'cordiali saluti', 'distinti saluti', 'un cordiale saluto', 'saluti', 'un saluto', 'tanti saluti', 'grazie', 'grazie mille', 'molte grazie', 'a presto', 'un abbraccio', 'cari saluti',
  'met vriendelijke groet', 'met vriendelijke groeten', 'vriendelijke groet', 'vriendelijke groeten', 'hartelijke groet', 'hartelijke groeten', 'groet', 'groeten', 'groetjes', 'hoogachtend', 'bedankt', 'alvast bedankt', 'dank je wel', 'dank u wel', 'mvg',
  'atenciosamente', 'com os melhores cumprimentos', 'melhores cumprimentos', 'cumprimentos', 'cordiais cumprimentos', 'atentamente', 'obrigado', 'obrigada', 'muito obrigado', 'muito obrigada', 'um abraço', 'abraço', 'abraços',
]);
const PARTICLES = new Set(['von', 'van', 'der', 'den', 'de', 'del', 'della', 'di', 'da', 'do', 'dos', 'du', 'la', 'le', 'zu', 'ten', 'ter', 'y', 'e']);

const squash = (line) => line.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const filled = (text) => text.split('\n').filter((line) => line.trim());
const lastLine = (text) => filled(text).at(-1)?.trim() || '';

/** @param {string} line */
export const isClosing = (line) => CLOSINGS.has(line.normalize('NFC').toLowerCase().replaceAll('’', '\'').replace(/[\s.,!;:–—-]+$/u, '').replace(/\s+/g, ' ').trim());
/** A line after which only a name is missing. @param {string} line */
export const isSignOff = (line) => /,$/.test(line.trim()) || isClosing(line);

/** One to four words that each start as a name does: never a number, an address or a sentence. @param {string} line */
export function isNameLine(line) {
  const words = line.trim().split(/\s+/);
  return line.trim().length <= 60 && words.length <= 4 && !isClosing(line) && /^\p{Lu}/u.test(words[0])
    && words.every((word) => /^\p{Lu}[\p{L}\p{M}'’.-]*$/u.test(word) || PARTICLES.has(word));
}

/**
 * @param {string} text @param {string} signature
 * @returns {{ body: string, tail: string }}   `tail` is the signature as it stands at the end, or ''. Together they are the text
 */
export function splitSignature(text, signature) {
  const wanted = filled(signature).map(squash);
  let end = text.length;
  while (wanted.length) {
    const start = end ? text.lastIndexOf('\n', end - 1) + 1 : 0;
    const line = squash(text.slice(start, end));
    if (line && line !== wanted.pop()) break;
    if (!wanted.length) return { body: text.slice(0, start), tail: text.slice(start) };
    if (!start) break;
    end = start - 1;
  }
  return { body: text, tail: '' };
}

/** `Thanks, Ada` on one line, or the name that already stands under a closing. */
function isSigned(text, signature) {
  const lines = filled(text);
  const last = lines.at(-1).trim();
  const name = signature.trim();
  if (last.toLowerCase().endsWith(name.toLowerCase()) && isClosing(last.slice(0, -name.length))) return true;
  return lines.length > 1 && isClosing(lines.at(-2)) && isNameLine(last);
}

/** The text with the signature at its end, once. @param {string} text @param {string} signature */
export function signText(text, signature) {
  const name = signature.trim();
  if (!name) return text;
  const body = text.trimEnd();
  if (!body) return `\n\n${name}`;
  if (splitSignature(body, name).tail || isSigned(body, name)) return text;
  return `${body}${isSignOff(lastLine(body)) ? '\n' : '\n\n'}${name}`;
}

/** A new text in place of one that was signed: the same signature, as far from the text as it was when the last line is the same. */
export function signAgain(text, { body: before, tail }) {
  const body = text.trimEnd();
  if (body && lastLine(body) === lastLine(before) && !splitSignature(body, tail).tail) return body + before.slice(before.trimEnd().length) + tail;
  return signText(text, tail);
}

/** The signature wherever it stands on lines of its own, for hiding it. @param {string} signature @returns {RegExp | null} */
export function signatureLines(signature) {
  const lines = filled(signature).map((line) => line.trim().split(/\s+/).map((word) => word.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&')).join('[^\\S\\n]+'));
  return lines.length ? new RegExp(`^[^\\S\\n]*${lines.join('[^\\S\\n]*\\n\\s*')}[^\\S\\n]*$`, 'gimu') : null;
}
