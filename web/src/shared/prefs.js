/** How this browser shows things. What the person chose for their content is on the server. */
export const PREFS_KEY = 'counterphase.web.view.v1';

/** One choice out of what the browser holds, such as what another tab just wrote. */
export function readPref(stored, name) {
  try {
    return JSON.parse(stored)?.[name];
  } catch {
    return undefined;
  }
}

/** @param {{ canWrite?: () => boolean }} [options]   Nothing is written while someone else's snapshot is open */
export function createPrefs(storage, { canWrite = () => true } = {}) {
  let saved = {};
  const stored = () => {
    try {
      return JSON.parse(storage?.getItem(PREFS_KEY)) || saved;
    } catch {
      return saved;
    }
  };
  saved = stored();
  return {
    get: (name, fallback) => saved[name] ?? fallback,
    set(name, value) {
      saved = { ...saved, [name]: value };
      try {
        // Only this choice is written over what is there: another tab may have written others since this page read them.
        if (canWrite()) storage?.setItem(PREFS_KEY, JSON.stringify({ ...stored(), [name]: value }));
      } catch {
        // It only lasts until the page closes.
      }
    },
  };
}
