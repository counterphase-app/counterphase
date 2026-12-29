/** The item menu keeps a few actions in sight and the rest one step away, in Save, Tune, View and Privacy. */

/** Every entry of a menu, with those of its submenus in place. */
export const allEntries = (entries) => entries.filter(Boolean).flatMap((entry) =>
  (entry.submenu ? allEntries(typeof entry.submenu === 'function' ? entry.submenu() : entry.submenu) : [entry]));

/** Waits for an entry of the open menu, and opens the submenu it stands in. */
export const showEntry = (page, label) => page.until((name) => {
  const isThere = () => [...document.querySelectorAll('.pop button b')].some((el) => el.textContent.trim() === name);
  if (isThere()) return true;
  for (const group of document.querySelectorAll('.pop[data-menu-level="0"] .has-submenu')) {
    group.click();
    if (isThere()) return true;
  }
  return false;
}, label);

export const focusEntry = (page, label) => page.run((name) => [...document.querySelectorAll('.pop button b')]
  .find((el) => el.textContent.trim() === name).closest('button').focus(), label);

export async function chooseEntry(page, label) {
  await showEntry(page, label);
  await page.run((name) => [...document.querySelectorAll('.pop button b')]
    .find((el) => el.textContent.trim() === name).closest('button').click(), label);
}
