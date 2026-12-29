/** A real page with invented mail, where the stand-in for the agent uses the real tools, and an approved agent outside. */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { AGENT_HEADER, CONTROL_AGENT_PATH, CONTROL_HEADER, CONTROL_SESSION_PATH } from '../server/live-server.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { startAsk } from './ask-helpers.mjs';
import { openBrowser } from './browser.mjs';

/** Everything that the page itself says to the server about the screen, before the server takes anything out. */
const LISTEN = `window.saidByPage = []; { const real = window.fetch; window.fetch = (url, how) => { if (/api\\/(page\\/answer|ask\\/question)/.test(url)) window.saidByPage.push(how.body); return real(url, how); }; }`;

export async function openPage(t, { script, talk, path: place = '/mail', title = 'Kitchen plans', size = {}, ...options } = {}) {
  const app = await startAsk(null, { script, talk, ...options });
  const browser = await openBrowser();
  t.after(async () => {
    await browser.close();
    await app.close();
  });
  const open = async (where = place, named = title, more = {}) => {
    const page = await browser.page(app.origin + where + (named ? `?item=${await app.idOf(named)}` : ''), { before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}'); ${LISTEN}`, ...size, ...more });
    await page.until(() => document.querySelector('.agent-bar'));
    return {
      ...page,
      value: (id) => page.run((one) => document.getElementById(one)?.value, id),
      said: () => page.run(() => window.saidByPage.join('\n')),
      /** Speaks through the small bar, by typing. */
      async tell(text) {
        await page.press('a', { alt: true });
        await page.until(() => document.activeElement?.id === 'agent-input');
        await page.type(text);
        await page.press('Enter');
      },
      bar: () => page.run(() => document.querySelector('.agent-box:not([hidden])')?.innerText.replace(/\s+/g, ' ').trim() || ''),
      done: () => page.until(() => document.querySelector('.agent-bar')?.dataset.kind === 'done'),
    };
  };
  /** An agent in a program of its own, such as the Claude Code in which Counterphase is a plugin. */
  async function addAgent(program = 'Claude Code', { usesPage = true, isApproved = true } = {}) {
    const { controlToken } = JSON.parse(await fs.readFile(path.join(app.dataDir, 'running.json'), 'utf8'));
    const control = { [CONTROL_HEADER]: controlToken };
    const { token } = await (await fetch(app.origin + CONTROL_SESSION_PATH, { method: 'POST', headers: control })).json();
    const key = crypto.randomBytes(32).toString('base64url');
    await fetch(app.origin + CONTROL_AGENT_PATH, { method: 'POST', headers: { ...control, [AGENT_HEADER]: key, 'Content-Type': 'application/json' }, body: JSON.stringify({ program, place: '~/invented' }) });
    const { id } = (await app.call('items')).modules.agents.list.find(({ name }) => name === program);
    if (isApproved) await app.call('agents/approve', { id });
    if (usesPage) await app.call('agents/page', { id, usesPage });
    return {
      id, dataDir: app.dataDir, key,
      async ask(name, body) {
        const answer = await fetch(`${app.origin}/api/${name}`, { method: 'POST', headers: { [SERVER_API.tokenHeader]: token, Origin: app.origin, 'Content-Type': 'application/json', [AGENT_HEADER]: key }, body: JSON.stringify(body) });
        return { status: answer.status, ...(await answer.json()) };
      },
    };
  }
  return { app, open, addAgent };
}
/** The ref of something in what the agent was told. */
export const thing = (text, words) => new RegExp(`- (\\S+) \\w+ (?:i\\d+ )?"${words}`).exec(text.replaceAll('\\"', '"'))?.[1];
