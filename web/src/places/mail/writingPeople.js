import { addressIn, peopleIn } from './people.js';

/** Names under To and Cc while the person types, from the mail that is here. */

/** @param {any} core @param {any} parts   How writing.js keeps and changes a draft */
export function suggestPeople(core, { set, find, put, saveSoon, call }) {
  const { state } = core;
  let people = null;
  const load = async () => (people ||= call('people').then((answer) => answer.people, () => ((people = null), [])));

  async function look(id, field, value) {
    const words = lastName(value).toLowerCase();
    const all = words ? await load() : [];
    if (find(id)?.fields[field] !== value) return;
    const fields = find(id).fields;
    const taken = new Set(peopleIn([fields.to, fields.cc, fields.bcc].join(', ')).map(addressIn));
    const starts = ({ name, address }) => [...`${name} ${address}`.toLowerCase().split(/[\s.@]+/), name.toLowerCase(), address.toLowerCase()].some((word) => word.startsWith(words));
    const found = all.filter((one) => !taken.has(one.address.toLowerCase()) && starts(one)).slice(0, 5);
    const had = Boolean(state.mail.suggest);
    set({ suggest: found.length ? { id, field, index: 0, people: found } : null });
    if (found.length || had) core.notify();
  }

  const actions = {
    /** @param {number} step */
    moveInPeople(step) {
      const { suggest } = state.mail;
      if (!suggest) return;
      set({ suggest: { ...suggest, index: (suggest.index + step + suggest.people.length) % suggest.people.length } });
      core.notify();
    },
    closePeople() {
      if (!state.mail.suggest) return;
      set({ suggest: null });
      core.notify();
    },
    takePerson(index = state.mail.suggest?.index) {
      const { suggest } = state.mail;
      if (!suggest) return;
      const { id, field, people: found } = suggest;
      const { name, address } = found[index];
      const value = find(id).fields[field];
      const before = value.slice(0, value.length - lastName(value).length).trimEnd();
      const person = name ? `${/[,;:"<>@()[\]\\]/.test(name) ? `"${name.replace(/["\\]/g, '')}"` : name} <${address}>` : address;
      set({ suggest: null });
      const one = find(id);
      put(id, { fields: { ...one.fields, [field]: `${before ? `${before} ` : ''}${person}` }, typingRecipient: { ...one.typingRecipient, [field]: '' }, save: 'typing' });
      saveSoon(id);
      core.notify();
    },
  };
  return { load, look, actions };
}

/** What is typed after the last comma that is not inside quotes. @param {string} value */
export function lastName(value) {
  let from = 0;
  let isQuoted = false;
  [...value].reduce((at, char) => {
    if (char === '"') isQuoted = !isQuoted;
    else if (!isQuoted && /[,;]/.test(char)) from = at + char.length;
    return at + char.length;
  }, 0);
  return value.slice(from).trimStart();
}
