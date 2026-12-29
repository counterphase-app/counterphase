import { openItem } from '../places/ask/screen.js';
import { isForAgent } from '../places/mail/voice.js';
import { escapeHtml } from '../shared/html.js';
import { TRANSLATABLE_KINDS, TRANSLATION_LANGUAGES } from '../shared/translation.js';

export function canTranslate(state, item) {
  return Boolean(state.isServerMode && state.server?.ai && !state.isReadOnly && item
    && !item.private && !item.noAi && !item.localLabel?.localOnly && TRANSLATABLE_KINDS.includes(item.kind)
    && (item.kind !== 'mail' || isForAgent(state, item)));
}

export function renderTranslation(state, item) {
  if (!canTranslate(state, item)) return '';
  const translation = state.panel.translation?.id === item.id ? state.panel.translation : null;
  const label = translation ? 'Hide translation' : 'Translate…';
  return `<section class="context-translation">
    <button type="button" class="btn" data-action="toggle-translation" aria-expanded="${Boolean(translation)}"${translation ? ' aria-controls="translate-context"' : ''}>${label}</button>
    ${translation ? renderForm(translation) : ''}
  </section>`;
}

function renderForm({ language, pending, partial, text, problem }) {
  const options = Object.entries(TRANSLATION_LANGUAGES).map(([code, name]) => `<option value="${code}"${code === language ? ' selected' : ''}>${name}</option>`).join('');
  return `<form id="translate-context" class="ai-section">
    <p class="ai-dim">Intelligence reads this item when you translate it.</p>
    <div class="ai-row">
      <label>Translate to <select name="language" ${pending ? 'disabled' : ''}>${options}</select></label>
      <button type="submit" class="btn" ${pending ? 'disabled' : ''}>Translate</button>
    </div>
    <p class="ai-dim" role="status">${pending ? 'Translating…' : text ? 'Translation ready' : ''}</p>
    ${problem ? `<p class="ai-problem" role="alert">${escapeHtml(problem)}</p>` : ''}
    ${partial ? '<p class="ai-dim">Only the first part of this item was translated.</p>' : ''}
    ${text ? `<div class="context-translation-text" lang="${language}" dir="auto">${escapeHtml(text)}</div>` : ''}
  </form>`;
}

export function translationState(core) {
  const { state } = core;
  const set = (translation) => {
    state.panel = { ...state.panel, translation };
    core.notify();
  };
  const pending = new Map();
  state.translated ||= {};
  const putTranslated = (id, value) => {
    state.translated = { ...state.translated, [id]: value };
    core.notify();
  };
  return {
    /**
     * The translation in place of the text, from the Translate chip (mail/smartActions.js): one request on the click, kept by
     * the server; a second click shows the original again, and a third the translation, without asking again.
     * @param {string} id @param {string} language   Into which
     */
    async translateInPlace(id, language) {
      const view = core.getState();
      const item = view.selectedItem?.id === id ? view.selectedItem : view.items.find((one) => one.id === id);
      const shown = state.translated[id];
      if (shown?.pending) return;
      if (shown?.text) return putTranslated(id, { ...shown, isOriginal: !shown.isOriginal });
      if (!canTranslate(view, item) || !Object.hasOwn(TRANSLATION_LANGUAGES, language)) return;
      putTranslated(id, { language, pending: true });
      try {
        const { text, partial } = await core.own.activeAdapter.callFeature('/api/ai/translate', { id, language, keep: true });
        putTranslated(id, { language, text, partial: Boolean(partial), isOriginal: false });
      } catch (error) {
        putTranslated(id, { language, problem: error.message || 'Intelligence could not translate this item. Try again.' });
      }
    },
    toggleTranslation() {
      const view = core.getState();
      const item = openItem(view);
      if (!canTranslate(view, item)) return;
      if (state.panel.translation?.id === item.id) set(null);
      else set(pending.get(item.id) || { id: item.id, language: 'en' });
    },
    async translateItem(language) {
      const view = core.getState();
      const item = openItem(view);
      const draft = state.panel.translation;
      if (!canTranslate(view, item) || draft?.id !== item.id || pending.has(item.id) || !Object.hasOwn(TRANSLATION_LANGUAGES, language)) return;
      const request = { id: item.id, language, pending: true };
      pending.set(item.id, request);
      set(request);
      try {
        const { text, partial } = await core.own.activeAdapter.callFeature('/api/ai/translate', { id: item.id, language });
        if (state.panel.translation === request) set({ id: item.id, language, text, partial });
      } catch (error) {
        if (state.panel.translation === request) set({ id: item.id, language, problem: error.message });
      } finally {
        pending.delete(item.id);
      }
    },
  };
}
