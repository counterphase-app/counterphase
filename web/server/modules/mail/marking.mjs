import { CounterphaseError } from '../../errors.mjs';
import { RULE_TYPES, ruleFor } from '../../privacy.mjs';

/**
 * The mark for mail that is only in Mail, such as archived mail. What is in the inbox is an item, and those have the
 * mark of every other item. Both are the same choice of the person, so a mail keeps its mark wherever it goes.
 * @param {{ store: any, placeOf: (id: string) => any, folderName: (place: any) => string, now: () => number }} options
 */
export function createMarking({ store, placeOf, folderName, now }) {
  const { choices, privacy } = store;

  const asMail = (place) => {
    const { address } = place.data.from;
    return {
      id: place.id, kind: 'mail', sourceId: place.source, thread: place.thread || [], folder: place.role === 'inbox' ? 'INBOX' : place.shownIn,
      ...(address ? { sender: address.toLowerCase() } : {}),
    };
  };

  function ruleOf(place, type) {
    const rule = RULE_TYPES.includes(type) && ruleFor(asMail(place), type);
    if (!rule) throw new CounterphaseError('This privacy rule can’t be applied to this message.', 'invalid_request');
    return type === 'folder' ? { ...rule, label: folderName(place) || rule.label } : rule;
  }

  /** The rest of the conversation goes along, also what is in the inbox or still comes. */
  function markOf({ id, thread = [] }) {
    const at = { at: now(), by: 'person' };
    return [['mark', id, at], ...thread.filter((key) => !choices.get('thread', key)).map((key) => ['thread', key, { by: 'item', from: id }])];
  }

  /** @param {{ id?: string, private?: boolean, alwaysFor?: string }} body */
  return async function mark({ id, private: isPrivate, alwaysFor }) {
    if (typeof isPrivate !== 'boolean') throw new CounterphaseError('Say whether this mail is private.', 'invalid_request');
    const place = placeOf(id);
    const changes = [];
    if (alwaysFor !== undefined) {
      const rule = ruleOf(place, alwaysFor);
      const ruleId = `${rule.type}:${rule.value}`;
      if (Boolean(choices.get('rule', ruleId)) !== isPrivate) changes.push(['rule', ruleId, isPrivate ? { ...rule, at: now(), by: 'person' } : null]);
    } else if (isPrivate) {
      if (!choices.get('mark', id)) changes.push(...markOf(place));
    } else {
      const cause = privacy.causeOfMail(asMail(place));
      if (cause?.by === 'item') changes.push(['mark', cause.from, null]);
    }
    if (changes.length) await store.choose(changes, { by: 'person', title: place.data.title });
    const cause = privacy.causeOfMail(asMail(place));
    return { private: cause ? { by: cause.by } : null };
  };
}
