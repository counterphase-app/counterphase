import { isNarrow } from '../../shared/widths.js';

/** A line goes after most clicks on it. The keyboard then stays where it was, on the next one. */
async function andStay(el, work) {
  const rows = () => [...document.querySelectorAll('.taste-line, .taste-row .btn')];
  const at = rows().findIndex((one) => one.closest('li') === el.closest('li'));
  await work;
  if (document.activeElement && document.activeElement !== document.body) return;
  const left = rows();
  /** @type {HTMLElement | undefined} */ (left[Math.min(Math.max(at, 0), left.length - 1)])?.focus({ preventScroll: true });
}

/** Confirmation dialog for Reset learning: says what is forgotten and what stays, with one main action. */
function openResetLearningDialog(store) {
  if (document.querySelector('.ai-dialog')) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'ai-dialog keep-dialog reset-learning-dialog';
  dialog.setAttribute('aria-labelledby', 'reset-learning-title');
  dialog.innerHTML = `
    <form class="ai-dialog-inner" method="dialog">
      <div class="ai-dialog-head"><h2 id="reset-learning-title">Reset learning</h2></div>
      <p>Reset everything Counterphase has learnt?</p>
      <ul class="look-list">
        <li><strong>Forgotten:</strong> learnt signals, taste, what Counterphase has learnt about people, and local labels.</li>
        <li><strong>Stays:</strong> your choices, rules, label rules, goals, topics, More/Less and saved items.</li>
      </ul>
      <p class="ai-dim" id="reset-learning-note" role="status" hidden></p>
      <div class="keep-dialog-buttons">
        <button type="button" class="btn" id="reset-learning-cancel">Cancel</button>
        <button type="submit" class="btn is-first" id="reset-learning-confirm">Reset learning</button>
      </div>
    </form>`;
  const cancel = /** @type {HTMLButtonElement} */ (dialog.querySelector('#reset-learning-cancel'));
  const confirmBtn = /** @type {HTMLButtonElement} */ (dialog.querySelector('#reset-learning-confirm'));
  const note = /** @type {HTMLElement} */ (dialog.querySelector('#reset-learning-note'));
  let isBusy = false;

  dialog.addEventListener('keydown', (event) => event.stopPropagation());
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('click', (event) => {
    const target = /** @type {HTMLElement} */ (event.target);
    if (target === dialog || target.id === 'reset-learning-cancel') dialog.close();
  });
  dialog.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (isBusy) return;
    isBusy = true;
    confirmBtn.disabled = true;
    try {
      const ok = await store.resetLearning();
      if (ok) dialog.close();
      else {
        note.textContent = 'Couldn’t reset learning. Try again.';
        note.className = 'ai-problem';
        note.hidden = false;
      }
    } catch (err) {
      note.textContent = err?.message || 'Couldn’t reset learning. Try again.';
      note.className = 'ai-problem';
      note.hidden = false;
    } finally {
      isBusy = false;
      confirmBtn.disabled = false;
    }
  });
  document.body.append(dialog);
  dialog.showModal();
  cancel.focus();
}

export const tasteActions = {
  'load-taste': ({ store }) => void store.loadTaste(),
  'open-taste': ({ store, id }) => store.openTaste(id),
  'show-all-taste': ({ store, id }) => store.showAllTaste(id),
  'open-evidence': ({ store, id }) => void store.openEvidence(id, { isNarrow: isNarrow() }),
  'less-taste': ({ store, el, id }) => void andStay(el, store.lessOfTaste(id)),
  'wrong-taste': ({ store, el, id }) => void andStay(el, store.setTasteWrong(id, true)),
  'right-taste': ({ store, el, id }) => void andStay(el, store.setTasteWrong(id, false)),
  'forget-taste': ({ store, el, id }) => void andStay(el, store.forgetTaste(id)),
  'forget-taste-actions': ({ store, el, id }) => void andStay(el, store.forgetTaste(id, { actions: true })),
  'part-subjects': ({ store, el }) => void andStay(el, store.joinSubjects(el.dataset.name, null)),
  mattered({ store, id, event }) {
    event?.stopPropagation();
    void store.toggleMattered(id);
  },
  'reset-learning'({ store }) {
    if (store.getState().isReadOnly) return;
    openResetLearningDialog(store);
  },
  'load-labels': ({ store }) => void store.loadLocalLabels(),
  'clear-labels'({ store }) {
    if (store.getState().isReadOnly) return;
    if (window.confirm('Clear all stored local labels? Your own label rules stay.')) {
      void store.clearLocalLabels();
    }
  },
  'remove-label-rule': ({ store, id }) => void store.removeLabelRule(id),
};

export const tasteForms = {
  'taste-same-form'({ store, form }) {
    const as = form.elements.as.value;
    if (as) void andStay(form, store.joinSubjects(form.dataset.name, as));
    else form.elements.as.focus();
  },
  async 'label-rule-form'({ store, form }) {
    const matchType = form.elements.matchType?.value || 'sender';
    const value = form.elements.value?.value || '';
    const label = form.elements.label?.value || 'work';
    const saved = await store.addLabelRule({ matchType, value, label });
    if (saved && form.elements.value) form.elements.value.value = '';
  },
};
