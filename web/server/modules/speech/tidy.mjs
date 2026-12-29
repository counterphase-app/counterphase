/**
 * Tidies spoken words before they appear: removes sure hesitation sounds, filler phrases, repeated words, broken-off starts
 * and false capitals at part seams, while leaving names, numbers, addresses, quotes and meaning untouched.
 */

/** Words that are grammatical or idiomatic when said twice. */
const KEEP_DOUBLED = new Set([
  'had', 'that', 'no', 'yes', 'very', 'really', 'so', 'far', 'long', 'many', 'well', 'wait', 'bye',
  'ha', 'ho', 'blah', 'knock', 'hear', 'there', 'now', 'please', 'tut', 'tsk', 'chop', 'chomp',
  'much', 'more', 'little', 'pretty', 'super', 'way', 'too', 'ever', 'never',
]);

/** Common non-proper words that a recogniser capitalises at a part seam or after a pause. */
const COMMON_LOWER = new Set([
  'the', 'a', 'an', 'and', 'but', 'or', 'so', 'nor', 'yet', 'for', 'of', 'to', 'in', 'on', 'at', 'by', 'with',
  'from', 'into', 'onto', 'over', 'under', 'through', 'during', 'before', 'after', 'between', 'without', 'within',
  'about', 'against', 'along', 'around', 'since', 'until', 'while', 'though', 'although', 'because', 'whether',
  'than', 'as', 'if', 'that', 'this', 'these', 'those', 'which', 'who', 'whom', 'whose', 'what', 'when', 'where',
  'why', 'how', 'it', 'its', "it's", "that's", "there's", "here's", "we're", "we've", "we'll", "we'd",
  "they're", "they've", "they'll", "they'd", "you're", "you've", "you'll", "you'd", "he's", "she's",
  "isn't", "aren't", "wasn't", "weren't", "don't", "doesn't", "didn't", "won't", "can't", "couldn't",
  "wouldn't", "shouldn't", "haven't", "hasn't", "hadn't",
  'he', 'she', 'they', 'we', 'you', 'my', 'our', 'your', 'their', 'his', 'her', 'me', 'us', 'them', 'him',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'am', 'have', 'has', 'had', 'do', 'does', 'did',
  'will', 'would', 'shall', 'should', 'can', 'could', 'may', 'might', 'must',
  'not', 'no', 'yes', 'just', 'only', 'also', 'even', 'still', 'already', 'always', 'never', 'often',
  'sometimes', 'usually', 'probably', 'actually', 'basically', 'really', 'very', 'quite', 'rather', 'almost',
  'maybe', 'perhaps', 'then', 'now', 'here', 'there', 'all', 'some', 'any', 'each', 'every', 'both', 'few',
  'more', 'most', 'other', 'such', 'own', 'same', 'too', 'much', 'many', 'everything', 'something', 'nothing',
  'anything', 'everyone', 'someone', 'anyone', 'nobody', 'please', 'thanks', 'thank', 'sorry',
  // Dutch, German and French common function words for seam lowercasing.
  'de', 'het', 'een', 'en', 'maar', 'met', 'voor', 'naar', 'dat', 'die', 'dit', 'ik', 'je', 'ze', 'hij', 'zij',
  'zijn', 'hebben', 'heeft', 'kan', 'zal', 'wil', 'moet', 'ook', 'niet', 'nog', 'wel', 'bij', 'aan', 'uit', 'van',
  'und', 'aber', 'oder', 'für', 'von', 'zu', 'das', 'der', 'ein', 'eine', 'ich', 'wir', 'sie', 'ist', 'sind',
  'war', 'haben', 'hat', 'kann', 'wird', 'muss', 'nicht', 'auch', 'noch', 'schon', 'wenn', 'dass', 'auf', 'aus',
  'et', 'mais', 'ou', 'avec', 'pour', 'dans', 'sur', 'le', 'la', 'les', 'un', 'une', 'des', 'nous', 'vous',
  'ils', 'elles', 'est', 'sont', 'que', 'qui', 'pas', 'plus', 'très',
]);

/** Words that should not end a sentence when another part immediately continues it. */
const DANGLING_END = new Set([
  'and', 'or', 'but', 'that', 'the', 'a', 'an', 'to', 'of', 'in', 'on', 'for', 'with', 'at', 'by', 'from',
  'is', 'are', 'was', 'were', 'have', 'has', 'had', 'will', 'would', 'could', 'should', 'can', 'may', 'might',
  'my', 'our', 'your', 'their', 'his', 'her', 'its', 'this', 'these', 'those', 'because', 'if', 'when',
  'where', 'while', 'which', 'who', 'de', 'het', 'een', 'en', 'maar', 'met', 'voor', 'van', 'dat',
  'und', 'aber', 'oder', 'mit', 'für', 'von', 'das', 'der', 'die', 'ein', 'eine',
]);

/** Words that are real short English words, never treated as a broken-off prefix unless marked with a dash. */
const REAL_SHORT = new Set([
  'able', 'also', 'back', 'call', 'came', 'care', 'case', 'come', 'cost', 'data', 'date', 'deal', 'done',
  'down', 'each', 'east', 'even', 'ever', 'fact', 'fall', 'fast', 'feel', 'file', 'fill', 'find', 'fine',
  'fire', 'firm', 'five', 'flat', 'flow', 'food', 'foot', 'form', 'four', 'free', 'from', 'full', 'fund',
  'game', 'gave', 'give', 'glad', 'goal', 'goes', 'gold', 'gone', 'good', 'grow', 'half', 'hall', 'hand',
  'hang', 'hard', 'have', 'head', 'hear', 'heat', 'held', 'help', 'here', 'high', 'hill', 'hold', 'home',
  'hope', 'hour', 'huge', 'idea', 'into', 'item', 'join', 'just', 'keep', 'kept', 'kill', 'kind', 'king',
  'knew', 'know', 'lack', 'land', 'last', 'late', 'lead', 'left', 'less', 'life', 'lift', 'like', 'line',
  'link', 'list', 'live', 'load', 'loan', 'lock', 'long', 'look', 'lord', 'lose', 'loss', 'lost', 'love',
  'made', 'mail', 'main', 'make', 'male', 'many', 'mark', 'mass', 'mean', 'meet', 'mile', 'milk', 'mind',
  'mine', 'miss', 'mode', 'mood', 'moon', 'more', 'most', 'move', 'much', 'must', 'name', 'near', 'neck',
  'need', 'news', 'next', 'nice', 'nine', 'none', 'noon', 'norm', 'nose', 'note', 'okay', 'once', 'only',
  'onto', 'open', 'over', 'pace', 'pack', 'page', 'paid', 'pain', 'pair', 'park', 'part', 'pass', 'past',
  'path', 'peak', 'pick', 'pile', 'pine', 'pink', 'pipe', 'plan', 'play', 'plot', 'plus', 'poem', 'poet',
  'poll', 'pool', 'poor', 'port', 'post', 'pour', 'pull', 'pure', 'push', 'race', 'rain', 'rank', 'rare',
  'rate', 'read', 'real', 'rear', 'rely', 'rent', 'rest', 'rice', 'rich', 'ride', 'ring', 'rise', 'risk',
  'road', 'rock', 'role', 'roll', 'roof', 'room', 'root', 'rope', 'rose', 'rule', 'rush', 'safe', 'said',
  'sail', 'sake', 'sale', 'salt', 'same', 'sand', 'save', 'seat', 'seed', 'seek', 'seem', 'seen', 'self',
  'sell', 'send', 'sent', 'ship', 'shoe', 'shop', 'shot', 'show', 'shut', 'sick', 'side', 'sign', 'silk',
  'sing', 'sink', 'site', 'size', 'skin', 'slip', 'slow', 'snow', 'soft', 'soil', 'sold', 'sole', 'some',
  'song', 'soon', 'sort', 'soul', 'spot', 'star', 'stay', 'step', 'stop', 'such', 'suit', 'sure', 'swim',
  'tail', 'take', 'tale', 'talk', 'tall', 'tank', 'tape', 'task', 'team', 'tear', 'tell', 'tend', 'tent',
  'term', 'test', 'text', 'than', 'that', 'them', 'then', 'they', 'thin', 'this', 'thus', 'tide', 'till',
  'time', 'tiny', 'tire', 'told', 'toll', 'tone', 'tony', 'took', 'tool', 'tops', 'tore', 'torn', 'tour',
  'town', 'tree', 'trip', 'true', 'tube', 'tune', 'turn', 'twin', 'type', 'unit', 'upon', 'used', 'user',
  'vast', 'very', 'vice', 'view', 'vote', 'wage', 'wait', 'wake', 'walk', 'wall', 'want', 'ward', 'warm',
  'warn', 'wash', 'wave', 'weak', 'wear', 'week', 'well', 'went', 'were', 'west', 'what', 'when', 'whom',
  'wide', 'wife', 'wild', 'will', 'wind', 'wine', 'wing', 'wire', 'wise', 'wish', 'with', 'wood', 'word',
  'wore', 'work', 'worm', 'worn', 'wrap', 'yard', 'yeah', 'year', 'your', 'zero', 'zone',
]);

/** German markers: when present, "er" ("he") and "um" ("at"/"around") are real words and stay untouched. */
const GERMAN = /\b(ich|nicht|und|das|der|die|dem|den|des|ein|eine|einen|einem|ist|sind|war|für|von|auf|aus|auch|aber|noch|schon|oder|wenn|dass|weil|wir|sie|haben|hat|kann|wird|muss|sehr|über|nach|zum|zur|hier|dort|heute|gestern|guten|danke|bitte|seit|drei|zwei|vier|zehn|uhr|arbeitet|kommt|geht|macht|sagte|weiß|seine|ihm|büro|projekt)\b|[äöüß]/i;
/** Dutch markers: when present, "er" ("there") is a real word and stays untouched. */
const DUTCH = /\b(ik|het|een|de|van|niet|met|voor|zijn|ook|maar|naar|bij|aan|uit|nog|wel|kan|wil|heeft|hebben|deze|mijn|jij|wij|zij|hij|staan|staat|drie|twee|vier|vijf|goed|dag|graag|samen|genoeg|veel|vandaag|vanmiddag|gisteren|gaan|vergadering|voorstel|bestanden|helaas|vragen|kijken|gebruiken|nagedacht)\b/i;

const END_PUNCT = /[.!?…:]["'”’)]?$/;

/** Matches spans we never touch: quotes, code, URLs, emails. */
const PROTECTED = /`[^`]+`|“[^”]+”|"[^"\n]+"|«[^»]+»|\bhttps?:\/\/\S+|\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

function maskProtected(text) {
  const kept = [];
  const masked = text.replace(PROTECTED, (match) => {
    const token = `\uE000${kept.length}\uE001`;
    kept.push(match);
    return token;
  });
  return { masked, restore: (value) => value.replace(/\uE000(\d+)\uE001/g, (_, index) => kept[Number(index)]) };
}

function capitaliseFirst(word) {
  return word ? word[0].toUpperCase() + word.slice(1) : word;
}

/** Joins consecutive recogniser parts at their seam, repairing false breaks, capitals and seam duplicates. */
function joinAtSeams(parts) {
  let out = '';
  for (const rawPart of parts) {
    const part = String(rawPart || '').trim();
    if (!part) continue;
    if (!out) {
      out = part;
      continue;
    }
    let left = out;
    let right = part;

    // Remove a spurious full stop after a dangling function word at the end of a cut part.
    const dangling = left.match(/\b([A-Za-zÀ-ÿ]+)\.$/);
    if (dangling && DANGLING_END.has(dangling[1].toLowerCase()) && /^[A-Za-zÀ-ÿ]/.test(right)) {
      left = left.slice(0, -1);
    }

    // Lowercase a common word that the recogniser capitalised at the start of the next part.
    if (!END_PUNCT.test(left)) {
      right = right.replace(/^([A-ZÀ-Ý][a-zà-ÿ']+)(?=\s|[,.;:!?]|$)/, (word) => (
        COMMON_LOWER.has(word.toLowerCase()) ? word.toLowerCase() : word
      ));
    }

    // Collapse a repeated word right across the seam (unless it is kept when doubled).
    const lastLeft = left.match(/\b([A-Za-zÀ-ÿ']+)$/);
    const firstRight = right.match(/^([A-Za-zÀ-ÿ']+)\b/);
    if (lastLeft && firstRight) {
      const a = lastLeft[1].toLowerCase();
      const b = firstRight[1].toLowerCase();
      if (a === b && !KEEP_DOUBLED.has(a) && !/^\d+$/.test(a)) {
        right = right.slice(firstRight[0].length).replace(/^\s+/, '');
      }
    }

    if (!right) {
      out = left;
    } else if (/^[,.;:!?]/.test(right)) {
      out = left + right;
    } else {
      out = `${left} ${right}`;
    }
  }
  return out;
}

/**
 * Tidies a single text string (after parts have been joined).
 * @param {string} input
 * @returns {string}
 */
export function tidySpeech(input) {
  const original = String(input || '').trim();
  if (!original) return '';

  const isDutch = DUTCH.test(original);
  const isGerman = GERMAN.test(original) && !isDutch;
  const keepEr = isGerman || isDutch;
  const { masked, restore } = maskProtected(original);
  let text = masked;

  // 1. Broken-off words with explicit dash/ellipsis before restart: "wan— wanted", "go- going".
  text = text.replace(/\b([A-Za-zÀ-ÿ]{2,})(?:-|—|–|\.\.\.)\s+([A-Za-zÀ-ÿ]{3,})\b/g, (match, prefix, full) => (
    full.toLowerCase().startsWith(prefix.toLowerCase()) ? full : match
  ));

  // 2. Broken-off non-word prefix directly before its full word: "notific Notifications" -> "Notifications".
  text = text.replace(/\b([A-Za-zÀ-ÿ]{4,})\s+([A-Za-zÀ-ÿ]{5,})\b/g, (match, prefix, full) => {
    const low = prefix.toLowerCase();
    if (REAL_SHORT.has(low) || COMMON_LOWER.has(low)) return match;
    if (full.toLowerCase().startsWith(low) && full.length > prefix.length) return full;
    return match;
  });

  // 3. Mid-sentence recogniser split contraction: "everything It's" / "everything it's" -> "everything's".
  text = text.replace(/\b(everything|something|nothing|anything|everyone|someone)\s+it's\b/gi, "$1's");

  // 4. Mid-sentence false capitals on common words/contractions (lookbehind avoids skipping adjacent words).
  text = text.replace(/(?<=[a-zà-ÿ,]\s+)([A-Z][a-z']+)\b/g, (word) => {
    const low = word.toLowerCase();
    if (COMMON_LOWER.has(low) && low !== 'i' && low !== 'may') return low;
    return word;
  });

  // 5. Closing ", <filler> thank you." / ", <filler> thanks." -> ". Thank you." / ". Thanks."
  // In German, both "er" and "um" are real words; in Dutch, "er" is a real word.
  const fillerCore = isGerman
    ? '(?:uh+|uhm+|erm+|hm+m|äh+m?|öhm+|euh+|heu|ehm+)'
    : keepEr
      ? '(?:um+|uh+|uhm+|erm+|hm+m|äh+m?|öhm+|euh+|heu|ehm+)'
      : '(?:um+|uh+|uhm+|erm+|hm+m|äh+m?|öhm+|euh+|heu|ehm+|er)';

  text = text.replace(new RegExp(`,\\s+${fillerCore}(?:\\.{3}|,)?\\s+(thank you|thanks)(?=[.!?]?$)`, 'gi'), (_, closing) => (
    `. ${capitaliseFirst(closing.toLowerCase())}`
  ));

  // 6. Sure hesitation sounds (with surrounding commas cleaned).
  // Sentence-start or after terminal punctuation: "Um, we..." / "Um we..." / "Done. Um we..." -> capitalise next word.
  const leadFiller = new RegExp(`(^|[.!?…]\\s+)(?:${fillerCore}(?:\\.{3}|,)?\\s+)+([a-zà-ÿ])`, 'gi');
  text = text.replace(leadFiller, (_, lead, nextChar) => lead + nextChar.toUpperCase());

  // Sentence-start before an already-capitalised word: "Um, We..." or "Um, Nora..."
  const leadFillerCap = new RegExp(`(^|[.!?…]\\s+)(?:${fillerCore}(?:\\.{3}|,)?\\s+)+(?=[A-ZÀ-Ý\\uE000])`, 'gi');
  text = text.replace(leadFillerCap, '$1');

  // Comma-bracketed hesitation: ", um, " -> " " (also mid-sentence ", ah, " which Parakeet hears for "uh").
  const keepCommaBefore = /^(?:yes|no|well|sorry|please|hi|hello|hey|thanks|okay|ok|sure|actually|however|meanwhile|otherwise|first|second|finally)$/i;
  const commaBracketed = new RegExp(`(\\b[A-Za-zÀ-ÿ']+)?,\\s+(?:${fillerCore}|ah+)(?:\\.{3})?,\\s+`, 'gi');
  text = text.replace(commaBracketed, (_, prevWord = '', offset, whole) => {
    const before = whole.slice(0, offset);
    const isVocative = (offset === 0 || /^(?:you know|i mean|like),\s+$/i.test(before)) && /^[A-ZÀ-Ý][a-zà-ÿ]+$/.test(prevWord) && !COMMON_LOWER.has(prevWord.toLowerCase());
    if (keepCommaBefore.test(prevWord) || isVocative) return `${prevWord}, `;
    return prevWord ? `${prevWord} ` : ' ';
  });

  // Comma before hesitation, no comma after: ", uh on track" -> " on track" (unless preceded by yes/no/well/etc.).
  const commaBefore = new RegExp(`(\\b[A-Za-zÀ-ÿ']+)?,\\s+${fillerCore}(?:\\.{3})?\\s+`, 'gi');
  text = text.replace(commaBefore, (_, prevWord = '') => (
    keepCommaBefore.test(prevWord) ? `${prevWord}, ` : (prevWord ? `${prevWord} ` : ' ')
  ));

  // Hesitation followed by comma mid-sentence: "is um, ready" -> "is ready".
  const commaAfter = new RegExp(`\\s+${fillerCore}(?:\\.{3})?,\\s+`, 'gi');
  text = text.replace(commaAfter, ' ');

  // Trailing hesitation before punctuation: "that's it, um." / "that's it um." -> "that's it."
  const trailingFiller = new RegExp(`(?:,\\s*|\\s+)${fillerCore}(?:\\.{3})?(?=[.!?]?$)`, 'gi');
  text = text.replace(trailingFiller, '');

  // Standalone mid-sentence hesitation: "it is uh on track" -> "it is on track".
  const midFillerCore = isGerman
    ? '(?:uh+|uhm+|erm+|hm+m|äh+m?|öhm+|euh+|heu|ehm+)'
    : '(?:um+|uh+|uhm+|erm+|hm+m|äh+m?|öhm+|euh+|heu|ehm+)';
  text = text.replace(new RegExp(`\\s+${midFillerCore}(?:\\.{3})?(?=\\s|$|[,.!?])`, 'gi'), '');
  if (!keepEr) {
    text = text.replace(/\s+er(?:\.{3})?(?=\s+[a-z])/gi, '');
  }

  // Standalone single-word utterance that was only a filler -> return "".
  if (new RegExp(`^${fillerCore}[.!?…]?$`, 'i').test(text.trim())) return '';

  // 7. Sure parenthetical discourse fillers: "like", "you know", "I mean" — ONLY where unequivocally filler.
  text = text.replace(/(^|[.!?…]\s+)You know,\s+([a-z])/g, (_, lead, ch) => lead + ch.toUpperCase());
  text = text.replace(/(^|[.!?…]\s+)You know,\s+(?=[A-Z\uE000])/g, '$1');
  text = text.replace(/(?<!\b(?:as|if|do|did|let|before|than|what|how))\s*,\s*you know\s*,\s+/gi, ' ');
  text = text.replace(/(?<!\b(?:as|if|do|did|let|before|than|what|how))\s*,\s*you know(?=[.!?](?:\s|$))/gi, '');

  // "I mean, ..." / ", I mean, " (never "I mean it/that/this/to/business/well").
  text = text.replace(/(^|[.!?…]\s+)I mean,\s+([a-z])/g, (_, lead, ch) => lead + ch.toUpperCase());
  text = text.replace(/(^|[.!?…]\s+)I mean,\s+(?=[A-Z\uE000])/g, '$1');
  text = text.replace(/(\b[A-Za-zÀ-ÿ']+)?\s*,\s*I mean\s*,\s+/gi, (_, prevWord = '') => (
    keepCommaBefore.test(prevWord) ? `${prevWord}, ` : (prevWord ? `${prevWord} ` : ' ')
  ));

  // ", like, " / "Like, ..." (never "the like button", "would like", "looks like", etc.).
  text = text.replace(/(^|[.!?…]\s+)Like,\s+([a-z])/g, (_, lead, ch) => lead + ch.toUpperCase());
  text = text.replace(/(^|[.!?…]\s+)Like,\s+(?=[A-Z\uE000])/g, '$1');
  text = text.replace(/\s*,\s*like\s*,\s+/gi, ' ');

  // 8. Short 2-word or 3-word immediate stutter: "I need to, I need to" -> "I need to", "we support, we support" -> "we support".
  text = text.replace(/\b((?:[A-Za-zÀ-ÿ']+\s+){1,2}[A-Za-zÀ-ÿ']+),?\s+\1\b/gi, (match, phrase) => {
    const words = phrase.toLowerCase().split(/\s+/);
    if (words.every((w) => KEEP_DOUBLED.has(w))) return match;
    // Preserve proper-noun phrases (all words capitalised mid-sentence).
    if (words.length >= 2 && phrase.split(/\s+/).every((w) => /^[A-Z]/.test(w) && !COMMON_LOWER.has(w.toLowerCase()))) return match;
    return phrase;
  });

  // 9. Single repeated words (stutters): "the the" -> "the", "to, to" -> "to", preserving KEEP_DOUBLED, numbers and proper names.
  text = text.replace(/\b([A-Za-zÀ-ÿ']+)\s+\1\b/gi, (match, first, offset, whole) => {
    const low = first.toLowerCase();
    if (KEEP_DOUBLED.has(low)) return match;
    // Preserve repeated proper nouns like "Bora Bora" or "Walla Walla" (capitalised and not at sentence start unless not a common word).
    const second = match.slice(first.length).trim();
    if (/^[A-ZÀ-Ý]/.test(first) && /^[A-ZÀ-Ý]/.test(second) && low !== 'i' && !COMMON_LOWER.has(low)) return match;
    // Keep sentence-initial capitalisation from first occurrence.
    if (offset === 0 || /[.!?…]\s+$/.test(whole.slice(0, offset))) return capitaliseFirst(first);
    return first;
  });

  // Comma-separated stutter of a function word: "the, the", "to, to", "we, we", "I, I".
  text = text.replace(/\b([A-Za-zÀ-ÿ']+),\s+\1\b/gi, (match, first) => {
    const low = first.toLowerCase();
    if (KEEP_DOUBLED.has(low)) return match;
    if (low === 'i' || COMMON_LOWER.has(low)) return first;
    return match;
  });

  // 10. Clean punctuation and spacing artefacts left by removals.
  text = text
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/,{2,}/g, ',')
    .replace(/([.!?…])\s*,/g, '$1')
    .replace(/^[,;:]+\s*/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  // Capitalise after sentence-ending punctuation if filler removal left a lowercase start.
  text = text.replace(/([.!?…]\s+)([a-zà-ÿ])/g, (_, sep, ch) => sep + ch.toUpperCase());

  // Preserve original starting capitalisation if the original started with a capital and removal left lowercase.
  if (/^[A-ZÀ-Ý]/.test(original) && /^[a-zà-ÿ]/.test(text)) {
    text = text[0].toUpperCase() + text.slice(1);
  }

  return restore(text);
}

/**
 * Joins consecutive recogniser parts and tidies them.
 * @param {string[]} parts
 * @param {{ tidy?: boolean }} [options]
 * @returns {string}
 */
export function tidyParts(parts, { tidy = true } = {}) {
  const clean = parts.map((part) => String(part || '').trim()).filter(Boolean);
  if (!clean.length) return '';
  if (!tidy) return clean.join(' ');
  return tidySpeech(joinAtSeams(clean));
}

// ---- Safety check for fast AI polish ------------------------------------------------------------

const META_REPLY = /^(?:here(?:'s| is)\b|sure[,!:]|certainly[,!:]|cleaned\s*:|corrected\s*:|revised\s*:|tidied\s*:|output\s*:|i (?:can|cannot|can't|have|am)\b|as an ai\b)/i;
const NUMBERS = /\d+(?:[.,:/-]\d+)*/g;
const ADDRESSES = /\bhttps?:\/\/\S+|\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

function extractNames(text) {
  const names = new Set();
  // Mid-sentence capitalised words that are not common words or "I".
  const matches = text.matchAll(/(?<=^|[a-zà-ÿ,;:]\s+)([A-ZÀ-Ý][a-zà-ÿ]{1,})\b/g);
  for (const [, word] of matches) {
    const low = word.toLowerCase();
    if (!COMMON_LOWER.has(low) && low !== 'i') names.add(word);
  }
  return [...names];
}

const wordSet = (text) => new Set((text.toLowerCase().match(/[a-zà-ÿ0-9']+/g) || []).map((w) => w.replace(/^'+|'+$/g, '')).filter(Boolean));

/**
 * Decides whether an AI polish result is safe to accept.
 * Drops anything that answers instead of repairing, adds too much, removes too much, or changes names, numbers or addresses.
 * @param {string} before
 * @param {string} after
 * @returns {string | null}  The accepted polished text, or null if it should be dropped.
 */
export function acceptPolish(before, after) {
  const src = String(before || '').trim();
  const out = String(after || '').trim();
  if (!src || !out || out === src) return null;
  if (META_REPLY.test(out)) return null;
  // Reject markdown fences or added surrounding quotes that were not in the source.
  if (/^```/.test(out) || (/^["“].*["”]$/.test(out) && !/^["“].*["”]$/.test(src))) return null;

  // Must not add significant length or many words.
  if (out.length > src.length + Math.max(12, Math.round(src.length * 0.12))) return null;
  const srcWords = src.split(/\s+/).filter(Boolean);
  const outWords = out.split(/\s+/).filter(Boolean);
  if (outWords.length > srcWords.length + 2) return null;
  if (srcWords.length > 4 && outWords.length < Math.ceil(srcWords.length * 0.55)) return null;

  // Every number must match exactly in count and values.
  const srcNums = (src.match(NUMBERS) || []).sort();
  const outNums = (out.match(NUMBERS) || []).sort();
  if (srcNums.length !== outNums.length || srcNums.some((n, i) => n !== outNums[i])) return null;

  // Every email/URL must survive verbatim.
  for (const addr of src.match(ADDRESSES) || []) {
    if (!out.includes(addr)) return null;
  }

  // Every mid-sentence proper noun / name must still appear in the output.
  const outLower = out.toLowerCase();
  for (const name of extractNames(src)) {
    if (!outLower.includes(name.toLowerCase())) return null;
  }

  // Reject if too many words in the output are brand new (not in source, ignoring simple contractions/suffixes).
  const srcSet = wordSet(src);
  const outList = [...wordSet(out)];
  const novel = outList.filter((w) => !srcSet.has(w) && ![...srcSet].some((s) => s.startsWith(w) || w.startsWith(s)));
  if (outList.length > 0 && novel.length > Math.max(2, Math.floor(outList.length * 0.25))) return null;

  return out;
}
