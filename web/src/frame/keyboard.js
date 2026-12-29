import { typedNote } from '../reader/noteView.js';
import { isEditorialHome } from './navigation.js';
import { isFeedSection } from '../places/feed/edition.js';
import { moveYearFocus } from '../places/calendar/actions.js';
import { canSelectMail, extendMailSelection } from '../places/mail/selection.js';
import { canSelectFeed } from '../places/feed/selection.js';
import { leaveTopic } from '../places/feed/trendingStrip.js';
import { canLeaveStartPage } from '../places/start/escape.js';
import { closeTopicMore } from '../places/brief/topicMore.js';
import { focusKey } from '../reader/focus/keys.js';
import { feedBarOf, rowFor } from './keys.js';
import { jumpOf } from './listJump.js';

const FIELDS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
const NOT_TYPED = new Set(['checkbox', 'radio', 'range', 'button', 'submit']);
const ARROW_CONTROLS = new Set(['radio', 'range']);
// Holding the key may outlast the section and move focus elsewhere.
let batchArchiveKey = '';

/** No key of Counterphase does anything while the person types. */
export function isTypingTarget(target) {
  if (!target || typeof target !== 'object') return false;
  if (target.isContentEditable === true) return true;
  if (FIELDS.has(String(target.tagName || '').toUpperCase())) return true;
  return Boolean(target.closest?.('input, textarea, select, [contenteditable="true"], [contenteditable=""]'));
}

const isControl = (target) => ['BUTTON', 'A', 'SUMMARY'].includes(String(target?.tagName || '').toUpperCase());
/** The space bar ticks a box or presses a button; arrows only move a slider or a radio group. What is in the calendar is a button, where the arrows are free. */
const isOwnKey = (target, key) => (key === ' ' && NOT_TYPED.has(target?.type))
  || (key.startsWith('arrow') && ARROW_CONTROLS.has(target?.type) && !target.closest?.('.cal-body'));

/**
 * @param {{ key: string, metaKey?: boolean, ctrlKey?: boolean, altKey?: boolean, shiftKey?: boolean, repeat?: boolean, target?: any, preventDefault?: () => void }} event
 * @param {any} store
 * @param {{ focusSearch?: () => void, focusNote?: () => void, blurActive?: () => void, openOriginal?: () => void, focusReader?: () => void, isNarrow?: () => boolean, closeMenu?: () => boolean }} [hooks]
 * @returns {boolean} Whether the key did something
 */
export function handleKeydown(event, store, hooks = {}) {
  if (event.isComposing || event.keyCode === 229) return false;
  const key = event.key || '';
  if (!event.repeat && key.toLowerCase() === batchArchiveKey) batchArchiveKey = '';
  const current = store.peek?.();
  if (current && !current.shortcutRecording?.id && isTypingTarget(event.target) && key !== 'Escape'
    && !event.metaKey && !event.ctrlKey && !event.altKey) return false;
  // In the Brief nothing is open beside the list, so a key means the row that has the focus.
  const focused = event.target?.closest?.('.brief .item-card, .brief [data-feed-type], .brief .wy4 [data-action="select-item"]');
  if (focused) store.pointAt(focused.dataset.id);
  const state = event.isTrusted ? (store.inputView?.() ?? store.getState()) : store.getState();
  // First use is one page with its own buttons and fields.
  if (state.start?.isOpen) {
    if (key !== 'Escape' || event.defaultPrevented || !canLeaveStartPage(state.start, event.target?.ownerDocument)) return false;
    event.preventDefault?.();
    store.previousStep();
    return true;
  }
  // While recording a custom shortcut in Settings, capture every key before any app shortcut fires.
  if (state.shortcutRecording?.id) {
    const result = store.recordShortcutEvent?.(event);
    if (result?.ignored) return false;
    event.preventDefault?.();
    event.stopPropagation?.();
    return true;
  }
  const did = (act) => {
    event.preventDefault?.();
    act();
    return true;
  };

  if (key === 'Escape') {
    const copies = event.target?.closest?.('.story-copies[open]');
    if (copies) return did(() => {
      copies.open = false;
      copies.querySelector('summary')?.focus();
    });
    const step = stepBack(event, store, state, hooks);
    return Boolean(step) && (step.isQuiet ? (step.act(), true) : did(step.act));
  }
  // A dialog has the keyboard to itself.
  if (state.showShortcuts || state.customizationOpen || state.find.isOpen || state.progress?.chooser?.isOpen || state.noteView || state.share?.open) return false;

  // Top and bottom of the list or the text. In a text box these keys move the cursor.
  const jump = hooks.jump && !event.defaultPrevented && !state.focus?.isOpen && !isTypingTarget(event.target) && jumpOf(event);
  if (jump && hooks.jump(jump, event.target)) return did(() => {});

  if (event.metaKey || event.ctrlKey) {
    if (event.altKey) return false;
    const lower = key.toLowerCase();
    if (key === 'Enter' && event.isTrusted && !event.shiftKey) {
      const compose = event.target?.closest?.('[data-draft-id]:is(.is-draft, .is-refused)');
      const send = compose?.querySelector('[data-action="draft-send"]:not([disabled]), [data-action="draft-send-online"]:not([disabled])');
      if (compose) return did(() => {
        if (send && !event.repeat) void store.sendDraft(send.dataset.id, { whenOnline: send.dataset.action === 'draft-send-online' });
      });
    }
    if (lower === 'k') return did(() => store.openFind());
    if (lower === ',') return did(() => store.setSection('settings'));
    if (lower === 'f' && state.section === 'settings') return did(() => hooks.focusSearch?.());
    // In a text field this takes back what was typed.
    if (lower === 'z' && !event.shiftKey && !isTypingTarget(event.target) && !state.isReadOnly) return did(() => store.undo());
    return false;
  }
  if (event.altKey && !event.shiftKey) {
    const tab = { Digit1: 'glance', Digit2: 'summary', Digit3: 'ask' }[event.code];
    if (tab === 'ask' && state.focus?.isOpen) return did(() => store.toggleFocusAsk());
    if (tab && (tab !== 'ask' || state.server.ask || state.ask?.context)) {
      return did(() => {
        if (state.panel.isOpen && state.panel.tab === tab) store.togglePanel(false);
        else store.openPanel(tab, { rememberChoice: true });
      });
    }
  }
  if (event.altKey || isTypingTarget(event.target)) return false;
  if (state.focus?.isOpen) {
    if ((key === 'Enter' || key === ' ') && isControl(event.target)) return false;
    if (isOwnKey(event.target, key.toLowerCase())) return false;
    // With the keyboard in Ask, no letter moves to another item or changes this one.
    if (event.target?.closest?.('.focus-ask') && !['a', 'z', '?'].includes(key.toLowerCase())) return false;
    const step = focusKey(key, state);
    return step === 'browser' ? false : did(() => step?.run({ store, state, hooks, event }));
  }

  if (state.section === 'event' && state.calendar.view === 'year' && moveYearFocus(event, store)) return true;
  if (extendMailSelection(event, store, state)) return true;

  if (!event.shiftKey && (key === '1' || key === '2')) {
    const suggestion = rowFor(key, state);
    if (suggestion) return did(() => {
      if (!event.repeat) suggestion.run({ store, state, hooks, event });
    });
  }
  const place = state.places.find((entry) => entry.key === key);
  if (place) {
    if (state.tracking?.focused) store.trackingLeave?.();
    return did(() => store.setSection(place.sections[0]));
  }

  // Tracking keyboard navigation remains available with the original panel.
  if (key === '}' && state.server?.tracking) {
    return did(() => store.trackingFocusIn?.());
  }
  if (state.panel?.isOpen && state.panel?.tab === 'tracking' && state.tracking?.focused) {
    if (key === 'ArrowDown') return did(() => store.trackingStep?.(1));
    if (key === 'ArrowUp') return did(() => store.trackingStep?.(-1));
    if (key === 'Enter' && state.tracking.selection) {
      return did(() => void store.trackingOpenMail?.(state.tracking.selection, { isNarrow: hooks.isNarrow?.() }));
    }
  }

  // Enter and the space bar press the button that has the focus.
  // The space bar also plays an episode when the focus is on its row.
  const isRow = key === ' ' && event.target?.dataset?.action === 'select-item' && rowFor(key, state)?.group === 'play';
  if ((key === 'Enter' || key === ' ') && isControl(event.target) && !isRow) return false;
  if (isOwnKey(event.target, key.toLowerCase())) return false;
  // On the bar of a Feed section, Right opens it and Left closes it. Enter is the bar's own.
  const bar = !event.shiftKey && ['ArrowLeft', 'ArrowRight'].includes(key) && feedBarOf(event.target);
  if (bar) return did(() => { if (bar.parentElement.open !== (key === 'ArrowRight')) bar.click(); });
  // Left and Right walk a row of chips; Enter or the space bar chooses.
  const chip = !event.shiftKey && ['ArrowLeft', 'ArrowRight'].includes(key) && event.target?.closest?.('.social-network-chip');
  if (chip) return did(() => chip[key === 'ArrowRight' ? 'nextElementSibling' : 'previousElementSibling']?.focus());
  // On a trending topic, in the Brief and over the Feed, Right opens it and Left closes it.
  const topic = !event.shiftKey && ['ArrowLeft', 'ArrowRight'].includes(key) && event.target?.closest?.('[data-action="topic-toggle"]');
  if (topic) return did(() => { if ((topic.getAttribute('aria-expanded') === 'true') !== (key === 'ArrowRight')) topic.click(); });
  const effectiveKey = event.shiftKey && key.startsWith('Arrow') ? `${key}+shift` : key;
  const target = event.target;
  const archiveSelection = state.mailSelection?.ids.size && !state.mail.writing && !state.mobileDetailOpen
    && !target?.closest?.('.panel, dialog[open]')
    && target?.ownerDocument?.querySelector('[data-action="mail-act-selected"][data-id="archive"]');
  const archiveGroup = state.section === 'mail' && !state.isReadOnly && target === target?.ownerDocument?.activeElement
    && target.matches?.('.group-head > :is(.group-fold, [data-action="mail-archive-all"])')
    && target.parentElement.querySelector('[data-action="mail-archive-all"]:enabled');
  const archiveBatch = archiveSelection || archiveGroup;
  const row = rowFor(effectiveKey, state, { mailGroup: Boolean(archiveBatch) });
  if (!row && key === 'x' && canSelectMail(state) && !state.mail.writing && !state.mobileDetailOpen) {
    return did(() => { if (!event.repeat) store.toggleMailSelection(); });
  }
  if (!row && key === 'x' && canSelectFeed(state) && !state.mobileDetailOpen) {
    return did(() => { if (!event.repeat) store.toggleFeedSelection(); });
  }
  if (state.feedSelection && ['done', 'later'].includes(row?.id) && !target?.closest?.('.panel, dialog[open]')) {
    return did(() => {
      if (!event.repeat) target?.ownerDocument?.querySelector(`[data-action="feed-act-selected"][data-id="${row.id}"]`)?.click();
    });
  }
  if (state.mailSelection && row?.id === 'later' && !state.mail.writing && !state.mobileDetailOpen && !target?.closest?.('.panel, dialog[open]')) {
    return did(() => {
      if (!event.repeat) target?.ownerDocument?.querySelector('[data-action="mail-act-selected"][data-id="later"]')?.click();
    });
  }
  if (event.repeat && key.toLowerCase() === batchArchiveKey) return did(() => {});
  if (row?.id === 'done' && archiveBatch) {
    return did(() => {
      if (event.repeat) return;
      batchArchiveKey = key.toLowerCase();
      archiveBatch.click();
    });
  }
  if (row?.id === 'done' && state.mailSelection && !state.mail.writing && !state.mobileDetailOpen) return did(() => {});
  if (state.section === 'settings' && row?.group !== 'all' && row?.id !== 'playPauseAny') return false;
  return row ? did(() => row.run({ store, state, hooks, event })) : false;
}

/** Escape always goes back one step, and only one. */
function stepBack(event, store, state, hooks) {
  if (state.progress?.chooser?.isOpen) return { act: () => store.closeProjectChooser() };
  if (state.showShortcuts) return { act: () => store.toggleShortcuts(false) };
  if (state.noteView) return { act: () => store.closeNote(typedNote()) };
  if (state.share?.open) return { act: () => store.closeShare() };
  if (state.customizationOpen) return { act: () => store.toggleCustomization(false) };
  if (state.find.isOpen) return { act: () => store.closeFind() };
  if (state.section === 'event' && state.calendar.card) return { act: () => store.closeCard() };
  // Ask in Focus closes first, also from its box. The next Escape leaves Focus.
  if (state.focus?.isOpen && state.focus.isAsking) return { act: () => (state.focus.isLeaving ? store.stayInFocus() : store.closeFocusAsk()) };
  if (state.panel.isOpen && event.target?.closest?.('.panel')) {
    if (state.ask?.isWide && state.panel.tab === 'ask') return { act: () => store.setAskWide(false) };
    if (hooks.isNarrow?.() || state.panel.tab === 'summary') return { act: () => store.togglePanel(false) };
  }
  if (state.mobileDetailOpen && hooks.isNarrow?.() && event.target?.closest?.('.detail-col') && !isTypingTarget(event.target)) {
    return { act: () => (hooks.back ? hooks.back(() => store.closeMobileDetail()) : store.closeMobileDetail()) };
  }
  // In the search of Settings it clears first, and then leaves.
  if (event.target?.id === 'settings-search') return { act: () => (state.settings.query ? store.setSettingsQuery('') : store.leaveSettings()) };
  if (isTypingTarget(event.target)) return { act: () => hooks.blurActive?.(), isQuiet: true };
  if (state.focus?.isOpen) return { act: () => store.toggleFocus(false) };
  if (state.composerOpen) return { act: () => store.toggleComposer(false) };
  if (state.interestsEditorOpen) return { act: () => store.toggleInterestsEditor(false) };
  if (state.tracking?.renamingKey) return { act: () => store.trackingCancelRename?.() };
  if (state.tracking?.focused) return { act: () => store.trackingLeave?.() };
  if (state.feedSelection && !event.target?.closest?.('dialog[open]')) return { act: () => {
    const target = event.target;
    const row = target?.closest?.('[data-feed-type]');
    store.clearFeedSelection();
    (row?.querySelector('[data-feed-selectable]') || target?.ownerDocument?.querySelector('[data-action="feed-select-mode"]'))?.focus({ preventScroll: true });
  } };
  if (state.mailSelection && !state.mail.writing && !event.target?.closest?.('dialog[open]')) return { act: () => {
    const target = event.target;
    const rowId = target?.closest?.('.item-card, [data-feed-type]')?.id;
    store.clearMailSelection();
    const doc = target?.ownerDocument;
    (doc?.getElementById(rowId)?.querySelector('[data-action="select-item"]') || doc?.querySelector('[data-action="mail-select-mode"]'))?.focus({ preventScroll: true });
  } };
  if (state.ask?.isWide && state.panel.isOpen && state.panel.tab === 'ask') return { act: () => store.setAskWide(false) };
  if (state.panel.isOpen && hooks.isNarrow?.()) return { act: () => store.togglePanel(false) };
  if (isFeedSection(state.section) && state.feed?.sourceFilter && !state.query && event.target?.closest?.('[data-part="list"]')) {
    return { act: () => store.clearFeedSource() };
  }
  // Only while it is on the page, and not from the reader or the panel beside it.
  if (state.feed?.openTopic && !event.target?.closest?.('.detail-col, .panel') && event.target?.ownerDocument?.querySelector('.tm')) {
    return { act: () => closeTopicMore(store, event.target.ownerDocument) };
  }
  if (isFeedSection(state.section) && state.feed?.topic && !state.query && !(state.mobileDetailOpen && (hooks.isNarrow?.() || event.target?.closest?.('.detail-col')))) {
    return { act: () => leaveTopic(store, event.target?.ownerDocument) };
  }
  if (state.section === 'mail' && state.mail.expanded) return { act: () => store.expandReply(state.mail.expanded, false) };
  if (state.mobileDetailOpen || (state.section === 'feed' && !isEditorialHome(state))) return { act: () => (hooks.back ? hooks.back(() => store.closeMobileDetail()) : store.closeMobileDetail()) };
  if (state.fromBrief && !state.query) return { act: () => (hooks.back ? hooks.back(() => store.setSection('today')) : store.setSection('today')) };
  if (state.settings.query) return { act: () => store.setSettingsQuery('') };
  if (state.query) return { act: () => store.setQuery('') };
  if (isFeedSection(state.section) && state.feed?.sourceFilter) return { act: () => store.clearFeedSource() };
  if (state.section === 'today' && state.pinsOpen) return { act: () => store.togglePins() };
  if (state.section === 'settings') return { act: () => store.leaveSettings() };
  return null;
}
