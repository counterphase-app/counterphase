/** What an agent can ask for the page and the topics: small steps, checked like a pasted configuration. */
import { sectionsInOrderOf } from '../../../src/shared/moduleOrder.js';
import { CustomizationConfigError, parseServerLayout } from '../../../src/state/customization.js';
import { MAX_INTERESTS, normalizeInterestKey } from '../../../src/state/interests.js';
import { CounterphaseError } from '../../errors.mjs';

const invalid = (message) => new CounterphaseError(message, 'invalid_request');

export function check(patch) {
  try {
    return parseServerLayout(patch);
  } catch (err) {
    if (err instanceof CustomizationConfigError) throw invalid(err.message);
    throw err;
  }
}

/** Small steps instead of a whole layout, so that an agent cannot undo what it has not seen. */
export function readPageRequest(body) {
  const { first, hide, show, ...rest } = body;
  if (!Object.keys(rest).every((key) => ['theme', 'textSize'].includes(key)) || !Object.keys(body).length) {
    throw invalid('Choose sections to put first, hide or show, a theme or a text size.');
  }
  const ids = (value) => (value === undefined ? [] : check({ sections: value }).sections);
  const [toFront, toHide, toShow] = [first, hide, show].map(ids);
  if (toHide.some((id) => toFront.includes(id) || toShow.includes(id))) throw invalid('A section cannot be both hidden and shown.');
  return ({ sections }, modules = []) => {
    const shown = sectionsInOrderOf([...sections, ...toShow.filter((id) => !sections.includes(id))], modules);
    const next = [...toFront, ...shown.filter((id) => !toFront.includes(id))].filter((id) => !toHide.includes(id));
    return { sections: next, ...rest };
  };
}

export function readTopicRequest(body) {
  const { more, less, forget, ...rest } = body;
  if (Object.keys(rest).length || !Object.keys(body).length) throw invalid('Choose topics for more, less or forget.');
  const topics = (value) => (value === undefined ? [] : check({ less: value }).less);
  const [wanted, unwanted, forgotten] = [more, less, forget].map(topics);
  const keys = [...wanted, ...unwanted, ...forgotten].map(normalizeInterestKey);
  if (!keys.length) throw invalid('Choose topics for more, less or forget.');
  if (new Set(keys).size !== keys.length) throw invalid('Name each topic once.');
  return ({ interests, less: lower }) => {
    // A topic that is already there keeps its place.
    const merge = (list, added) => {
      const known = list.map(normalizeInterestKey);
      const addedKeys = added.map(normalizeInterestKey);
      return [
        ...list.filter((_, index) => !keys.includes(known[index]) || addedKeys.includes(known[index])),
        ...added.filter((_, index) => !known.includes(addedKeys[index])),
      ];
    };
    const next = { interests: merge(interests, wanted), less: merge(lower, unwanted) };
    if (next.interests.length > MAX_INTERESTS) {
      throw invalid(`Up to ${MAX_INTERESTS} topics fit. Now: ${interests.join(', ')}. Ask the person which one to drop, and name it in "forget".`);
    }
    return next;
  };
}
