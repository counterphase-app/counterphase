/** A whole server as a new person has it: every module, nothing connected. Nothing leaves this computer. */
import { createAiModule } from '../server/modules/ai/index.mjs';
import { createCalendarModule } from '../server/modules/calendar/index.mjs';
import { MODULES } from '../server/modules/index.mjs';
import { createMailModule } from '../server/modules/mail/index.mjs';
import { openBrowser } from './browser.mjs';
import { CLAUDE } from './server-ai-helpers.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';

const STAND_INS = ['choices', 'mail', 'calendar', 'phone', 'ai'];
const everyModule = () => [
  createMailModule({ credentials: fakeCredentials(), tickMs: 50, imapOptions: { plainLoopback: true } }),
  createCalendarModule({ credentials: fakeCredentials(), tickMs: 200 }),
  createAiModule({
    askClaude: async () => ({ tokens: [1, 1], text: '{"items":[]}' }), credentials: fakeCredentials(), platform: 'darwin', tickMs: 50, quietMs: 0,
    detect: async () => ({ clis: [{ id: 'claude', label: 'Claude Code' }], local: [] }),
  }),
  ...MODULES.filter(({ id }) => !STAND_INS.includes(id)),
];

export const openNewServer = (t, options = {}) => openReaders(t, { accounts: [], ai: CLAUDE, modules: everyModule(), ...options });

/** The page of that server. It has no items, so it waits for the menu. */
export async function openNewPage(t, { origin, token }, path = '/', { before = '', flags, ...size } = {}) {
  const browser = await openBrowser({ flags });
  t.after(() => browser.close());
  const page = await browser.page(origin + path, { ...size, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(token)});${before}` });
  await page.until(() => document.querySelector('.nav-list .nav, .hd .nav [data-section]'));
  return page;
}
