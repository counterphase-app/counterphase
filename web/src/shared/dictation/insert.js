/** Puts spoken words into a text field, where the cursor is, as one step that can be undone. */

const isSpace = (char) => !char || /\s/.test(char);
const OPENS = /[(\[{“‘"'«¿¡/@#-]$/;
const CLOSES = /^[\s,.;:!?)\]}”’»%]/;
const ENDS = /[.!?…:]["'”’)]?\s*$/;

/**
 * The words as they fit between what is there already. The model ends everything with a full stop, which is wrong in a line
 * such as a title or a search, and in the middle of a sentence.
 * @param {string} words @param {{ before: string, after: string, isLine: boolean }} place
 */
export function fitText(words, { before, after, isLine }) {
  let text = words.trim();
  if (!text) return '';
  const isOneSentence = !/[.!?]\s/.test(text);
  if (/[^.]\.$/.test(text) && ((isLine && isOneSentence) || (after.trim() && !/^\s*\n/.test(after) && !/^\s*\p{Lu}/u.test(after)) || /^[.!?]/.test(after))) text = text.slice(0, -1);
  // In the middle of a sentence a word starts small, when it was only the recogniser that began a sentence there.
  if (/\S\s*$/.test(before) && !ENDS.test(before) && !/\n\s*$/.test(before)) text = text.replace(/^(The|A|An|And|But|Or|With|For|To|In|On|At|De|Het|Een|En|Maar|Of|Met|Voor|Naar|Und|Aber|Oder|Mit|Für)(?=\s)/, (word) => word.toLowerCase());
  const space = isSpace(before.at(-1)) || OPENS.test(before) || /^[,.;:!?]/.test(text) ? '' : ' ';
  return space + text + (after && !CLOSES.test(after) ? ' ' : '');
}

/** Cut at a word. @param {string} text @param {number} room */
export function cutToRoom(text, room) {
  if (text.length <= room) return { text, rest: '' };
  const at = isSpace(text[room]) ? room : Math.max(0, text.lastIndexOf(' ', room));
  return { text: text.slice(0, at).trimEnd(), rest: text.slice(at).trim() };
}

const isLine = (field) => field.tagName === 'INPUT' || field.rows === 1;
const tell = (field) => field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromDictation' }));

function write(field, from, to, text, isNative) {
  if (isNative) {
    field.focus({ preventScroll: true });
    field.setSelectionRange(from, to);
    const wanted = field.value.slice(0, from) + text + field.value.slice(to);
    const command = text ? 'insertText' : 'delete';
    if (document.execCommand(command, false, text) && field.value === wanted) return;
    if (field.value === wanted) return;
  }
  field.setRangeText(text, from, to, 'end');
  tell(field);
}

/**
 * @param {HTMLInputElement | HTMLTextAreaElement} field
 * @param {string} words
 * @param {{ isAtEnd: boolean, takesFocus: boolean, raw?: string }} options   At the end of a field that had no cursor yet. The focus stays with someone who types elsewhere
 * @returns {{ rest: string, didAdd: boolean, undo: () => void, isUntouched: () => boolean, replace: (nextWords: string) => boolean }}
 */
export function insertWords(field, words, { isAtEnd, takesFocus, raw = words }) {
  const before = field.value;
  const from = isAtEnd ? before.length : field.selectionStart ?? before.length;
  const to = isAtEnd ? before.length : field.selectionEnd ?? before.length;
  const room = field.maxLength >= 0 ? field.maxLength - (before.length - (to - from)) : Infinity;
  const place = { before: before.slice(0, from), after: before.slice(to), isLine: isLine(field) };
  const { text, rest } = cutToRoom(fitText(words, place), room);
  if (text.trim()) write(field, from, to, text, takesFocus);
  let currentText = text;
  let after = field.value;
  let wasPolished = false;
  const isUntouched = () => field.isConnected && field.value === after;
  return {
    rest,
    didAdd: after !== before,
    isUntouched,
    /** Replaces the inserted span with AI-polished text only if the person has not touched the field, without a scroll jump. */
    replace(nextWords) {
      if (!isUntouched() || after === before) return false;
      const next = cutToRoom(fitText(nextWords, place), room);
      if (!next.text.trim() || next.text === currentText) return false;
      const scrollTop = field.scrollTop;
      const hadFocus = document.activeElement === field;
      write(field, from, from + currentText.length, next.text, hadFocus);
      field.scrollTop = scrollTop;
      currentText = next.text;
      after = field.value;
      wasPolished = true;
      return true;
    },
    undo() {
      if (!isUntouched() || after === before) return;
      if (wasPolished) {
        const asSaid = cutToRoom(fitText(raw, place), room).text;
        const scrollTop = field.scrollTop;
        const hadFocus = document.activeElement === field;
        write(field, from, from + currentText.length, asSaid, hadFocus);
        field.scrollTop = scrollTop;
        currentText = asSaid;
        after = field.value;
        wasPolished = false;
        return;
      }
      if (document.activeElement === field) document.execCommand('undo');
      if (field.value === before) return;
      field.value = before;
      field.setSelectionRange(to, to);
      tell(field);
    },
  };
}
