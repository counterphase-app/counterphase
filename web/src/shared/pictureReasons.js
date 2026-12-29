/** One sentence for each reason why a picture is not there, for one picture and for more. Mail and articles share them. */
const WHY_MISSING = {
  gone: (site) => [`One picture is no longer on ${site}.`, (n) => `${n} pictures are no longer on ${site}.`],
  refused: (site) => [`${capital(site)} did not hand over one picture.`, (n) => `${capital(site)} did not hand over ${n} pictures.`],
  unsafe: () => ['One picture has an address that is not safe to open.', (n) => `${n} pictures have addresses that are not safe to open.`],
  large: () => ['One picture is too large to show here.', (n) => `${n} pictures are too large to show here.`],
  slow: () => ['One picture took too long to load.', (n) => `${n} pictures took too long to load.`],
  unreachable: () => ['One picture could not be reached.', (n) => `${n} pictures could not be reached.`],
  many: (_, whole) => [`One picture was left out, because ${whole} has more than can be shown here.`, (n) => `${n} pictures were left out, because ${whole} has more than can be shown here.`],
  format: () => ['One picture is in a format that cannot be shown here.', (n) => `${n} pictures are in a format that cannot be shown here.`],
  absent: (_, whole) => [`One picture is missing from ${whole === 'this mail' ? 'the mail' : 'the page'} itself.`, (n) => `${n} pictures are missing from ${whole === 'this mail' ? 'the mail' : 'the page'} itself.`],
};
const capital = (text) => text[0].toUpperCase() + text.slice(1);

/** Without a known reason only that they are not there. @param {string | undefined} reason @param {number} count */
export function pictureSentence(reason, count, { site = 'the sender’s site', whole = 'this mail' } = {}) {
  const [one, more] = (reason && Object.hasOwn(WHY_MISSING, reason) && WHY_MISSING[reason](site, whole)) || ['One picture could not be shown.', (n) => `${n} pictures could not be shown.`];
  return count === 1 ? one : more(count);
}
