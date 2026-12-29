import { fitComposer, leaveComposer } from './composerFit.js';
import { openMenu } from '../../shared/menu.js';
import { INLINE_IMAGE, MAIL_FONTS, MAIL_SIZES, mailBodyHtml, mailLink, mailMarks, moveMailMarks, sameMarks, sameStyle } from '../../shared/mail-format.js';

const BLOCKS = new Set(['DIV', 'P', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
const SKIP = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'IFRAME', 'OBJECT', 'SVG', 'MATH', 'NOSCRIPT', 'HEAD']);
const colourOf = (value) => {
  const parts = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(value);
  return parts ? '#' + parts.slice(1).map((part) => Number(part).toString(16).padStart(2, '0')).join('') : '';
};
const FONT = (value) => MAIL_FONTS.find((font) => font.toLowerCase() === value.split(',')[0].replace(/['"]/g, '').trim().toLowerCase());

/** Read the browser's editable DOM as text and marks, with positions for clients such as dictation. */
function readBody(editor, { pasted = false } = {}) {
  let text = '';
  const marks = [];
  const positions = new Map();
  const parts = [];
  function add(value, style, from, to) {
    const start = text.length;
    text += value;
    parts.push({ start, end: text.length, from, to });
    if (!Object.keys(style).length || !value) return;
    const last = marks.at(-1);
    if (last?.end === start && sameStyle(last, style)) last.end = text.length;
    else marks.push({ start, end: text.length, ...style });
  }
  function walk(node, style) {
    if (node.nodeType === Node.TEXT_NODE) {
      positions.set(node, text.length);
      add(node.data.replaceAll('\u00a0', ' '), style, [node, 0], [node, node.length]);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE || SKIP.has(node.tagName)) return;
    if (pasted && (node.hidden || node.style.display === 'none')) return;
    const next = { ...style };
    const weight = node.style.fontWeight;
    const slant = node.style.fontStyle;
    if (['UL', 'OL', 'BLOCKQUOTE'].includes(node.tagName)) next.block = node.tagName.toLowerCase();
    const decoration = node.style.textDecorationLine || node.style.textDecoration;
    if (node.tagName === 'U' || decoration.includes('underline')) next.underline = true;
    if (['S', 'STRIKE', 'DEL'].includes(node.tagName) || decoration.includes('line-through')) next.strike = true;
    const px = /^(\d+)px$/.exec(node.style.fontSize);
    const size = px ? Number(px[1]) : MAIL_SIZES[Number(node.getAttribute('size')) - 1];
    if (MAIL_SIZES.includes(size)) next.size = size;
    const colour = colourOf(node.style.color || (node.tagName === 'FONT' ? legacyColour(node) : ''));
    if (colour) next.colour = colour;
    const font = FONT(node.style.fontFamily || node.getAttribute('face') || '');
    if (weight === 'normal') delete next.bold;
    else if (['B', 'STRONG'].includes(node.tagName) || weight === 'bold' || Number(weight) >= 600) next.bold = true;
    if (slant === 'normal') delete next.italic;
    else if (['I', 'EM'].includes(node.tagName) || slant === 'italic') next.italic = true;
    if (font) next.font = font;
    if (node.tagName === 'A') {
      const link = mailLink(node.getAttribute('href'));
      if (link) next.link = link;
    }
    if (node.dataset.composeImage && !pasted) {
      const index = Array.prototype.indexOf.call(node.parentNode.childNodes, node);
      add(INLINE_IMAGE, { ...next, image: node.dataset.composeImage }, [node.parentNode, index], [node.parentNode, index + 1]);
      return;
    }
    const offsets = [text.length];
    positions.set(node, offsets);
    let afterBlock = false;
    for (const [index, child] of [...node.childNodes].entries()) {
      const block = BLOCKS.has(child.nodeName);
      if (index && (block || afterBlock)) add('\n', next.block ? { block: next.block } : {}, [node, index], [node, index]);
      offsets[index] = text.length;
      if (child.nodeName === 'BR') {
        // Chromium and WebKit use one trailing break as a caret placeholder.
        if (child.nextSibling || pasted) add('\n', next, [node, index], [node, index + 1]);
      } else walk(child, next);
      offsets[index + 1] = text.length;
      afterBlock = block;
    }
  }
  walk(editor, {});
  return { text, marks: mailMarks(text, marks), positions, parts };
}

function legacyColour(node) {
  const probe = node.ownerDocument.createElement('span');
  probe.style.color = node.getAttribute('color') || '';
  return probe.style.color;
}

function pasteBody(editor, raw) {
  const template = editor.ownerDocument.createElement('template');
  // Template contents stay inert until we render just the allowlisted marks and escaped text.
  template.innerHTML = raw;
  const source = template.content.ownerDocument.createElement('div');
  source.append(template.content);
  return readBody(source, { pasted: true });
}

class MailBodyEditor extends (globalThis.HTMLElement || class {}) {
  #selection = null;
  #composing = false;

  constructor() {
    super();
    this.addEventListener('compositionstart', () => { this.#composing = true; });
    this.addEventListener('compositionend', () => { this.#composing = false; });
  }

  connectedCallback() { fitComposer(this); }
  disconnectedCallback() { leaveComposer(this); }

  read() {
    const { text, marks } = readBody(this);
    return { text, marks };
  }

  // The page morphs around the editor. Local input must keep its DOM and native undo history.
  syncBody(incoming) {
    if (this.#composing) return;
    const current = this.read();
    const next = readBody(incoming);
    const images = (element) => [...element.querySelectorAll('img[data-compose-image]')].map((img) => img.dataset.composeImage).join();
    if (current.text === next.text && sameMarks(current.marks, next.marks) && images(this) === images(incoming)) return;
    this.innerHTML = incoming.innerHTML;
    this.#selection = null;
  }

  // Dictation and the agent field adapter work with plain text and selection offsets.
  get readOnly() { return this.contentEditable === 'false'; }
  get maxLength() { return 200_000; }
  get value() { return this.read().text; }
  set value(text) {
    const before = this.read();
    const images = [...this.querySelectorAll('img[data-compose-image]')].map((img) => ({ cid: img.dataset.composeImage, name: img.alt }));
    this.innerHTML = mailBodyHtml(text, moveMailMarks(before.text, text, before.marks), { editor: true, images });
    this.#selection = null;
  }

  selection() {
    const selection = this.ownerDocument.getSelection();
    if (this.ownerDocument.activeElement === this && selection.rangeCount) {
      const range = selection.getRangeAt(0);
      if (this.contains(range.commonAncestorContainer)) this.#selection = range.cloneRange();
    }
    return this.#selection && this.contains(this.#selection.commonAncestorContainer) ? this.#selection : null;
  }

  restore(range = this.selection()) {
    this.focus({ preventScroll: true });
    if (!range || !this.contains(range.commonAncestorContainer)) return false;
    const selection = this.ownerDocument.getSelection();
    selection.removeAllRanges();
    selection.addRange(range.cloneRange());
    this.#selection = range.cloneRange();
    return true;
  }

  #offset(end, { positions, text } = readBody(this), range = this.selection()) {
    if (!range) return text.length;
    const node = end ? range.endContainer : range.startContainer;
    const at = end ? range.endOffset : range.startOffset;
    const position = positions.get(node);
    return (Array.isArray(position) ? position[at] : position === undefined ? text.length : position + at) ?? text.length;
  }

  get selectionStart() { return this.#offset(false); }
  get selectionEnd() { return this.#offset(true); }

  formattingSelection() {
    const body = readBody(this);
    const range = this.selection();
    return { range, marks: body.marks, start: this.#offset(false, body, range), end: this.#offset(true, body, range) };
  }

  setSelectionRange(from, to) {
    const { parts, text } = readBody(this);
    const point = (index) => {
      const at = Math.max(0, Math.min(index, text.length));
      const part = parts.find(({ start, end, from }) => at < end || (at === end && from[0].nodeType === Node.TEXT_NODE && end > start))
        || parts.at(-1);
      if (!part) return [this, this.childNodes.length];
      if (at === part.end) return part.to;
      const [node, offset] = part.from;
      return [node, offset + (node.nodeType === Node.TEXT_NODE ? at - part.start : 0)];
    };
    const range = this.ownerDocument.createRange();
    range.setStart(...point(from));
    range.setEnd(...point(to));
    this.#selection = range;
    if (this.ownerDocument.activeElement === this) this.restore(range);
  }

  setRangeText(text, from, to) {
    const before = this.value;
    this.value = before.slice(0, from) + text + before.slice(to);
    this.setSelectionRange(from + text.length, from + text.length);
  }
}

if (typeof customElements !== 'undefined') customElements.define('mail-body-editor', MailBodyEditor);

const findEditor = (control) => control.closest('.compose')?.querySelector('#draft-text');
const insideEditor = (target) => target.closest?.('mail-body-editor');

const COLOURS = [
  ['Black', '#222222'], ['Red', '#a12b36'], ['Blue', '#1c568a'], ['Green', '#236537'],
];

function formatOf(editor) {
  const doc = editor.ownerDocument;
  const { range, marks, start, end } = editor.formattingSelection();
  const mark = marks.find((style) => style.start <= start && style.end > start);
  const inBody = doc.activeElement === editor;
  const node = range?.startContainer;
  const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  const insideQuote = Boolean(element?.closest('blockquote') && editor.contains(element.closest('blockquote')));
  return {
    font: (inBody && FONT(doc.queryCommandValue('fontName') || '')) || mark?.font || '',
    size: (inBody && MAIL_SIZES[Number(doc.queryCommandValue('fontSize')) - 1]) || mark?.size || 16,
    colour: (inBody && colourOf(doc.queryCommandValue('foreColor') || '')) || mark?.colour || '',
    insideQuote, range, marks, start, end,
  };
}

export function updateTools(editor) {
  if (!editor || editor.ownerDocument.activeElement !== editor) return;
  const tools = editor.closest('[data-draft-id]')?.querySelector('.compose-format');
  if (!tools) return;
  const { font, size, colour, insideQuote, marks, start, end } = formatOf(editor);
  const markFor = { bold: 'bold', italic: 'italic', underline: 'underline', strikeThrough: 'strike' };
  const blockFor = { insertUnorderedList: 'ul', insertOrderedList: 'ol', quote: 'blockquote' };
  for (const button of tools.querySelectorAll('[aria-pressed]')) {
    const command = button.dataset.format;
    let through = start;
    for (const mark of marks) {
      if (mark.end <= through) continue;
      if (mark.start > through || !(blockFor[command] ? mark.block === blockFor[command] : mark[markFor[command]])) break;
      through = mark.end;
      if (through >= end) break;
    }
    const selected = end > start && through >= end;
    button.setAttribute('aria-pressed', selected || (command === 'quote' ? insideQuote : editor.ownerDocument.queryCommandState(command)));
  }
  // The short reply has bold and italic only, without the style and the colour.
  const display = tools.querySelector('[data-format-display]');
  if (display) display.textContent = `${font || 'Default'} · ${size} px`;
  const swatch = tools.querySelector('[data-format-swatch]');
  if (colour && swatch) swatch.style.setProperty('--text-swatch', colour);
  else swatch?.style.removeProperty('--text-swatch');
}

function openFormatOverflow(control, editor) {
  const bar = control.closest('.compose-format');
  if (!bar || !editor || editor.readOnly) return;
  const hidden = [...bar.querySelectorAll(':scope > button[data-overflowed]:not([data-format="more"])')].filter((btn) => !btn.disabled);
  if (!hidden.length) return;
  const entries = hidden.map((button) => {
    const command = button.dataset.format;
    const label = button.getAttribute('aria-label') || button.textContent.trim();
    const icon = button.dataset.formatIcon || '';
    const isToggle = button.hasAttribute('aria-pressed');
    return {
      label,
      icon,
      ...(isToggle ? { isOn: button.getAttribute('aria-pressed') === 'true', isToggle: true } : {}),
      act: () => {
        if (command === 'link') editLink(editor);
        else if (['textStyle', 'textColour'].includes(command)) openFormatMenu(control, editor, command);
        else apply(editor, command);
      },
    };
  });
  openMenu(control, entries, 'More formatting');
}

function openFormatMenu(control, editor, kind = control.dataset.format) {
  if (!editor || editor.readOnly) return;
  const { range, font, size, colour } = formatOf(editor);
  if (kind === 'textStyle') {
    openMenu(control, [
      ...MAIL_FONTS.map((face) => ({ label: face, isOn: face === font, act: () => apply(editor, 'fontName', face, range) })),
      null,
      ...MAIL_SIZES.map((px, index) => ({ label: `${px} px`, isOn: px === size, act: () => apply(editor, 'fontSize', index + 1, range) })),
    ], 'Text style');
    return;
  }
  const palette = COLOURS.map(([name, value], index) =>
    `<button type="button" role="menuitemradio" aria-checked="${value === colour}" title="${name}" aria-label="${name}" data-index="${index}" style="--text-swatch:${value}"><span aria-hidden="true"></span></button>`).join('');
  const content = `<div class="pals compose-palette">${palette}</div>`;
  openMenu(control, COLOURS.map(([, value]) => ({ act: () => apply(editor, 'foreColor', value, range) })), 'Text colour', [], { content });
}

function fitFormatBar(bar) {
  if (!bar?.isConnected || !bar.clientWidth || bar.classList.contains('rb-format')) return;
  const more = bar.querySelector(':scope > [data-format="more"]');
  if (!more) return;
  const buttons = [...bar.querySelectorAll(':scope > button:not([data-format="more"])')];
  for (const btn of buttons) btn.removeAttribute('data-overflowed');
  more.setAttribute('data-overflowed', '');
  if (bar.scrollWidth <= bar.clientWidth + 1) return;
  more.removeAttribute('data-overflowed');
  // Fold from the end (Clear formatting, Colour, Link, Quote, Lists, Strike, Underline...) while keeping Text style, Bold, Italic longest.
  for (let i = buttons.length - 1; i >= 1; i -= 1) {
    if (bar.scrollWidth <= bar.clientWidth + 1) break;
    buttons[i].setAttribute('data-overflowed', '');
  }
}

function apply(editor, command, value, range) {
  if (!editor || editor.readOnly) return;
  editor.restore(range);
  // Editing commands share the browser's undo history with typing.
  const doc = editor.ownerDocument;
  if (command === 'quote') {
    const node = doc.getSelection().anchorNode;
    const block = (node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement)?.closest('blockquote');
    doc.execCommand('formatBlock', false, block && editor.contains(block) ? 'div' : 'blockquote');
  } else if (command === 'clear') {
    doc.execCommand('removeFormat');
    doc.execCommand('unlink');
  } else doc.execCommand(command, false, value);
  // Some browsers omit input for formatting, or for a command that only changes the caret style.
  editor.dispatchEvent(new Event('input', { bubbles: true }));
  updateTools(editor);
}

const linkRanges = new WeakMap();
function editLink(editor) {
  if (!editor || editor.readOnly) return;
  const original = editor.selection();
  const range = original?.cloneRange();
  const dialog = editor.closest('[data-draft-id]')?.querySelector('dialog.compose-link:not(.compose-discard)');
  if (!range || !dialog || dialog.open) return;
  const start = range.startContainer;
  const anchor = (start.nodeType === Node.ELEMENT_NODE ? start : start.parentElement)?.closest('a');
  const link = anchor?.contains(range.endContainer) && editor.contains(anchor) ? anchor : null;
  // A caret or partial selection inside a link edits the whole link.
  if (link) range.selectNodeContents(link);
  dialog.querySelector('h2').textContent = link ? 'Edit link' : 'Insert link';
  const field = dialog.querySelector('input');
  field.value = link?.getAttribute('href') || '';
  field.removeAttribute('aria-invalid');
  dialog.querySelector('[data-remove-link]').hidden = !link;
  dialog.querySelector('[role="alert"]').textContent = range.collapsed ? 'Select the text you want to link.' : '';
  field.disabled = range.collapsed;
  dialog.querySelector('[type="submit"]').disabled = range.collapsed;
  linkRanges.set(dialog, { original, range });
  dialog.returnValue = '';
  dialog.showModal();
}

function closeLink(dialog, command, value) {
  const { original, range } = linkRanges.get(dialog);
  const editor = findEditor(dialog);
  dialog.close('handled');
  if (command) apply(editor, command, value, range);
  else editor?.restore(original);
}

export function bindBodyEditor(root) {
  root.ownerDocument.addEventListener('selectionchange', () => {
    const editor = insideEditor(root.ownerDocument.activeElement);
    if (editor && root.contains(editor)) updateTools(editor);
  });
  root.addEventListener('pointerdown', ({ target }) => {
    const control = target.closest?.('.compose-format');
    if (control) findEditor(control)?.selection();
  }, true);
  root.addEventListener('mousedown', (event) => {
    if (event.target.closest('.compose-format button')) event.preventDefault();
  });
  root.addEventListener('click', (event) => {
    if (insideEditor(event.target) && event.target.closest('a')) event.preventDefault();
    const control = event.target.closest('[data-format], [data-close-link], [data-remove-link]');
    if (!control) return;
    const editor = findEditor(control);
    const dialog = control.closest('dialog');
    if (control.hasAttribute('data-close-link')) closeLink(dialog);
    else if (control.hasAttribute('data-remove-link')) closeLink(dialog, 'unlink');
    else if (control.dataset.format === 'link') editLink(editor);
    else if (control.dataset.format === 'more') openFormatOverflow(control, editor);
    else if (['textStyle', 'textColour'].includes(control.dataset.format)) openFormatMenu(control, editor);
    else apply(editor, control.dataset.format);
  });
  root.addEventListener('submit', (event) => {
    const dialog = event.target.closest('dialog.compose-link:not(.compose-discard)');
    if (!dialog) return;
    event.preventDefault();
    const field = dialog.querySelector('input');
    const link = mailLink(field.value.trim());
    if (!link || field.disabled) {
      dialog.querySelector('[role="alert"]').textContent = 'Enter a web address beginning with https:// or http://.';
      field.setAttribute('aria-invalid', 'true');
      field.focus();
      return;
    }
    closeLink(dialog, 'createLink', link);
  });
  root.addEventListener('cancel', (event) => {
    if (!event.target.matches('dialog.compose-link:not(.compose-discard)')) return;
    event.preventDefault();
    closeLink(event.target);
  }, true);
  root.addEventListener('keydown', (event) => {
    const editor = insideEditor(event.target);
    if (event.target.closest('dialog.compose-link:not(.compose-discard)[open]') || (editor && event.isComposing)) {
      event.stopPropagation();
      return;
    }
    if (!editor || editor.readOnly || !(event.metaKey || event.ctrlKey) || event.altKey) return;
    const command = event.shiftKey ? { x: 'strikeThrough', '7': 'insertOrderedList', '&': 'insertOrderedList', '8': 'insertUnorderedList', '*': 'insertUnorderedList' }[event.key.toLowerCase()]
      : { b: 'bold', i: 'italic', u: 'underline', k: 'link' }[event.key.toLowerCase()];
    if (!command) return;
    event.preventDefault();
    event.stopPropagation();
    if (command === 'link') editLink(editor);
    else apply(editor, command);
  });
  if (typeof ResizeObserver !== 'undefined') {
    const observed = new WeakSet();
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) fitFormatBar(entry.target);
    });
    const scan = () => {
      for (const bar of root.querySelectorAll('.compose-format:not(.rb-format)')) {
        if (!observed.has(bar)) {
          observed.add(bar);
          ro.observe(bar);
        }
        fitFormatBar(bar);
      }
    };
    scan();
    new MutationObserver(scan).observe(root, { childList: true, subtree: true });
  }
  for (const type of ['paste', 'drop']) {
    root.addEventListener(type, (event) => {
      const editor = insideEditor(event.target);
      if (!editor || editor.readOnly || event.defaultPrevented) return;
      const transfer = event.clipboardData || event.dataTransfer;
      event.preventDefault();
      if (transfer?.files.length) return;
      const raw = transfer?.getData('text/html');
      const rich = raw && raw.length <= 1_000_000 ? pasteBody(editor, raw) : null;
      const plain = transfer?.getData('text/plain');
      if (!rich?.text && !plain) return;
      if (type === 'drop') {
        const range = editor.ownerDocument.caretRangeFromPoint?.(event.clientX, event.clientY);
        if (range && editor.contains(range.startContainer)) editor.restore(range);
      }
      if (rich?.marks.length) editor.ownerDocument.execCommand('insertHTML', false, mailBodyHtml(rich.text, rich.marks, { editor: true }));
      else editor.ownerDocument.execCommand('insertText', false, plain || rich.text);
    });
  }
}


export function insertComposeImage(editor, image, range) {
  if (!editor?.isConnected || editor.readOnly) return;
  const selection = editor.ownerDocument.activeElement;
  apply(editor, 'insertHTML', mailBodyHtml(INLINE_IMAGE, [{ start: 0, end: 1, image: image.cid }], { editor: true, images: [image] }), range);
  if (selection && selection !== editor && selection.isConnected) selection.focus({ preventScroll: true });
}
