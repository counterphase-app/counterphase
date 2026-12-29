import { hasAi } from '../places/ask/words.js';
import { isForAgent } from '../places/mail/voice.js';
import { isFeedItem, isFeedSection } from '../places/feed/edition.js';
import { mailDropTarget, canDragMailboxItem } from '../places/mail/drag.js';
import { sectionChoices } from './sectionChoices.js';

const TARGET = '[data-tab="ask"], .ask-foot, .panel-body.is-ask, [data-drop-section], [data-save-drop], [data-action="nav"][data-section="saved"], [data-action="mail-box"][data-status]';

export const canDragFeed = (state, item) =>
  !state.isReadOnly && isFeedSection(state.section) && isFeedItem(item) && !item.hiddenBy;

export function dragItems(root, store) {
  let dragged = null;
  let startState = null;

  function clear() {
    dragged = null;
    startState = null;
    root.querySelectorAll('.is-drop-available, .is-drop-hover').forEach((el) => el.classList.remove('is-drop-available', 'is-drop-hover'));
  }

  function action(state, target) {
    if (!dragged || !target) return null;
    const { id, kind, section, group, status } = dragged;
    if (state.section !== section || state.statusFilter !== status || state.isReadOnly) return null;
    const current = state.items.find((item) => item.id === id);
    if (target.matches('[data-tab="ask"], .ask-foot, .panel-body.is-ask')) {
      if (!current || current.private || current.hiddenBy || current.lowered || current.localLabel?.localOnly ||
          !hasAi(state) || state.ask.context || (current.mail && !isForAgent(state,current))) return null;
      return {method:'attachToAsk',args:[id]};
    }
    if (target.dataset.dropSection) {
      const next = target.dataset.dropSection;
      const choices = sectionChoices(state, current);
      return choices && Object.hasOwn(choices, next) && next !== group ? { method: 'moveToSection', args: [id, next] } : null;
    }
    const saved = target.dataset.action === 'nav' || target.hasAttribute('data-save-drop');
    if (kind === 'mail') {
      return saved || target.dataset.action === 'mail-box'
        ? mailDropTarget(state, id, saved ? 'saved' : target.dataset.status)
        : null;
    }
    if (!current || !canDragFeed(state, current)) return null;
    return saved && !current.saved ? { method: 'toggleSave', args: [id] } : null;
  }

  function showTargets(state, over) {
    for (const el of root.querySelectorAll(TARGET)) {
      const valid = Boolean(action(state, el));
      el.classList.toggle('is-drop-available', valid);
      el.classList.toggle('is-drop-hover', valid && el === over);
    }
  }

  root.addEventListener('dragstart', (event) => {
    clear();
    const row = event.target.closest?.(':is(.item-card, [data-feed-type], .story-perspective)[draggable="true"]');
    if (!row || row !== event.target || !event.dataTransfer) return;
    const state = store.getState();
    const id = row.dataset.id || row.dataset.storyId;
    const item = state.items.find((one) => one.id === id);
    const kind = item && canDragFeed(state, item) ? 'feed' : canDragMailboxItem(state, id) ? 'mail' : null;
    if (!kind) return;
    startState = state;
    dragged = { id, kind, section: state.section, status: state.statusFilter, group: row.closest('[data-drop-section]')?.dataset.dropSection };
    event.dataTransfer.setData('application/x-counterphase-item', kind);
    event.dataTransfer.effectAllowed = 'copyMove';
    showTargets(state);
  });
  root.addEventListener('dragover', (event) => {
    if (!dragged) return;
    const target = event.target.closest?.(TARGET);
    showTargets(startState, target);
    if (!target?.classList.contains('is-drop-hover')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = target.dataset.section === 'saved' || target.hasAttribute('data-save-drop') ? 'copy' : 'move';
  });
  root.addEventListener('dragleave', (event) => {
    const target = event.target.closest?.('.is-drop-hover');
    if (target && !target.contains(event.relatedTarget)) target.classList.remove('is-drop-hover');
  });
  root.addEventListener('drop', (event) => {
    if (!dragged) return;
    const call = action(store.getState(), event.target.closest?.(TARGET));
    clear();
    if (!call) return;
    event.preventDefault();
    void store[call.method](...call.args);
  });
  root.addEventListener('dragend', clear);
}
