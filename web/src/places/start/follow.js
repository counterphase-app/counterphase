/** While the setup is open, an agent can send a suggestion and another tab can go on. The server says so at once, and this looks again when that was missed. */
const LOOK_EVERY_MS = 2500;

/** @param {ReturnType<typeof import('../../state/store.js').createStore>} store */
export function followStart(store) {
  let timer = null;
  let wasOpen = false;
  async function look() {
    clearTimeout(timer);
    if (document.visibilityState === 'visible') await store.readStart();
    if (store.getState().start.isOpen) timer = setTimeout(look, LOOK_EVERY_MS);
  }
  const follow = ({ start }) => {
    const justOpened = start.isOpen && !wasOpen;
    wasOpen = start.isOpen;
    if (justOpened) void look();
  };
  window.addEventListener('pagehide', () => store.sendStartNow());
  store.subscribe(follow);
  follow(store.getState());
}
