/**
 * The line to the server while Ask is open or an answer is on its way. Only then: a browser has few connections, and the
 * rest of the page needs them too. It also does what the agent asked for on the screen, in the window that asked.
 */
import { isNarrow } from '../../shared/widths.js';
import { hasOwnText } from '../mail/signature.js';
import { isAskShown } from './screen.js';

const WORKING_MS = 8000;
/** Another window can go on with the same conversation. */
const IDLE_MS = 3000;
const AWAY_MS = 2000;
const BREATH_MS = 50;
const SECTIONS = { brief: 'today', mail: 'mail', feed: 'feed', calendar: 'event', saved: 'saved', settings: 'settings' };

/** @param {{ store: any, call: (path: string) => Promise<any> }} options */
export function followAsk({ store, call }) {
  let after = 0;
  let seen = 0;
  let of = '';
  let kicked = () => {};
  let key = '';

  const now = () => store.getState();
  const isOpen = (state) => isAskShown(state) || state.find.isOpen;
  const isWorking = ({ ask, server }) => Boolean(ask.id) && (Boolean(ask.awaits) || (ask.conversation?.id === ask.id ? Boolean(ask.conversation.isWorking || ask.conversation.turns.some(({ state }) => state === 'held')) : server.ask?.working > 0));
  const isWanted = (state) => document.visibilityState === 'visible' && Boolean(state.server.ask) && (isOpen(state) || isWorking(state));
  const wait = (ms) => new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    kicked = () => {
      clearTimeout(timer);
      resolve(undefined);
    };
  });

  async function look() {
    const state = now();
    const { id, viewer } = state.ask;
    if (id !== of) [after, of] = [0, id];
    const query = new URLSearchParams({ after: String(after), seen: String(seen), viewer, wait: String(isWorking(state) && after ? WORKING_MS : 0), ...(id ? { conversation: id } : {}) });
    const answer = await Promise.race([call(`/api/ask/wait?${query}`), new Promise((resolve) => {
      kicked = () => resolve(null);
    })]);
    // Something else is open by now.
    if (!answer || now().ask.id !== id) return BREATH_MS;
    [after, seen] = [answer.revision, answer.revision];
    const { hasChanged } = store.takeAsk(answer);
    for (const step of answer.steps) doStep(step);
    if (hasChanged) void store.syncServer();
    return isWorking(now()) ? BREATH_MS : IDLE_MS;
  }

  /** In Focus, what would take the person away waits for them. */
  function doStep(step) {
    const { focus, selectedId } = now();
    const stays = (step.type === 'open' || step.type === 'write') && step.id === selectedId;
    if (focus?.isOpen && focus.isAsking && !stays) return store.askToLeaveFocus(() => runStep(step));
    return runStep(step);
  }

  /** On the screen. What the agent names went through the agents' door, and a place is one of a fixed list. */
  function runStep({ type, id, place, text, subject }) {
    if (type === 'write') return void writeMail({ id, text, subject });
    if (type === 'open') return store.openInPlace(id, { isNarrow: isNarrow() });
    if (type === 'place') return place === 'algorithm' ? store.openSetting('you.rules') : SECTIONS[place] && store.setSection(SECTIONS[place]);
    if (['today', 'event', 'settings'].includes(now().section)) return text ? store.openFind(text) : undefined;
    store.showFilter(Boolean(text));
    return store.setQuery(text);
  }

  /** In the reply to that mail, or in the new mail that is open. The person reads it and sends it. */
  async function writeMail({ id, text, subject }) {
    if (id && !store.reviewReplyHere(id) && now().selectedItem?.id !== id) store.openInPlace(id, { isNarrow: isNarrow() });
    if (id) await store.answerMail(id);
    else if (!now().mail.writing) await store.writeMail();
    const { mail } = now();
    const draft = id ? mail.details[id]?.answer : mail.writing;
    if (hasOwnText(now(), mail.drafts[draft])) return;
    store.writeInDraft(draft, { text, ...(subject ? { subject } : {}) });
  }

  async function follow() {
    for (;;) {
      if (!isWanted(now())) await wait(2 ** 30);
      else {
        const pause = await look().catch(() => {
          // After a restart the numbers of the server can be others.
          after = 0;
          store.setAskLost(true);
          return AWAY_MS;
        });
        await wait(pause);
      }
    }
  }

  function onState(state) {
    const next = [state.ask.id, isOpen(state), isWorking(state), isWanted(state), state.ask.asked].join();
    if (next === key) return;
    key = next;
    if (isOpen(state) && !state.find.isOpen) store.seeAskNews();
    store.rememberAsk();
    kicked();
  }
  store.subscribe(onState);
  document.addEventListener('visibilitychange', () => onState(now()));
  void follow();
}
