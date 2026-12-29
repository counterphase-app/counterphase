/** People as they stand under To and Cc. `"Byron, Ada" <ada@example.org>` is one person. */
export const peopleIn = (text) => (text.match(/(?:[^,;"]|"[^"]*"?)+/g) || []).map((one) => one.trim()).filter(Boolean);
export const addressIn = (person) => (/<([^<>]*)>\s*$/.exec(person)?.[1] ?? person).trim().toLowerCase();
/** The name alone, without the quotes that mail puts around it, or the address of somebody without a name. */
export const nameIn = (person) => person.replace(/\s*<[^<>]*>\s*$/, '').trim().replace(/^"(.*)"$/, '$1').replace(/\\(["\\])/g, '$1').trim() || addressIn(person);

const isAddress = (person) => /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/u.test(addressIn(person));

/** Keep incomplete addresses in the field so the person can correct them. */
export function recipientParts(value = '', typing = '') {
  const typed = typing && value.endsWith(typing) ? typing : '';
  const chips = [];
  const pending = [];
  for (const person of peopleIn(typed ? value.slice(0, -typed.length) : value)) {
    if (isAddress(person)) chips.push(person);
    else pending.push(person);
  }
  return { chips, pending: [...pending, typed].filter(Boolean).join(', ') };
}
