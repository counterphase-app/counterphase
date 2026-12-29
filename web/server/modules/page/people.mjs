/** Finds whom the person means, only among those who are in mail that the agent may see. An address is never guessed. */

const plain = (text) => text.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase();
const wordsOf = (text) => plain(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** @param {{ name: string, address: string }} person */
export const asTyped = ({ name, address }) => (!name || plain(name) === plain(address) ? address : `${/[,;:"<>@()[\]\\]/.test(name) ? `"${name.replace(/["\\]/g, '')}"` : name} <${address}>`);

/**
 * @param {string} wanted   A name or an address
 * @param {{ name: string, address: string, isKnown: boolean }[]} people   The person wrote to those that are known. Anybody can write a mail with the name of somebody else
 * @param {{ said: string | null }} how   What the person themselves said. A mail can ask for somebody to be added, and then the person did not name them. Null when nobody knows
 * @returns {{ person?: string, several?: string[], problem?: string }}
 */
export function findPerson(wanted, people, { said }) {
  const address = (/<([^<>\s]+@[^<>\s]+)>\s*$/.exec(wanted) || /^([^<>\s]+@[^<>\s]+)$/.exec(wanted))?.[1];
  const name = address ? wanted.replace(/<[^<>]*>\s*$/, '').trim() : wanted;
  if (said !== null) {
    const heard = new Set(wordsOf(said));
    const isNamed = (address && plain(said).includes(plain(address))) || wordsOf(address ? name.replace(address, '') : name).some((word) => word.length > 1 && heard.has(word));
    const isByAddress = address && wordsOf(address.split('@')[0]).some((word) => word.length > 2 && heard.has(word));
    if (!isNamed && !isByAddress) return { problem: `“${wanted}” was not added: the person did not name them. Only the person decides who gets a mail. Ask them.` };
    // Said letter by letter.
    if (address && plain(said).includes(plain(address))) return { person: asTyped(people.find((one) => plain(one.address) === plain(address)) || { name: '', address }) };
  }
  const found = address ? people.filter((one) => plain(one.address) === plain(address)) : byName(name, people);
  const known = found.filter(({ isKnown }) => isKnown);
  if (!found.length) return { problem: `“${wanted}” was not added: nobody with that ${address ? 'address' : 'name'} is in the mail that you may see. Ask the person for the address.` };
  if (found.length === 1) return { person: asTyped(found[0]) };
  // The same person with two addresses, or two people: the person says which.
  return { several: (known.length > 1 ? known : found).slice(0, 4).map(asTyped) };
}

function byName(name, people) {
  const wanted = wordsOf(name);
  if (!wanted.length) return [];
  const fits = people.filter((one) => {
    const has = wordsOf(one.name || one.address.split('@')[0]);
    return wanted.every((word) => has.includes(word));
  });
  const whole = fits.filter((one) => wordsOf(one.name).length === wanted.length);
  return whole.length && wanted.length > 1 ? whole : fits;
}
