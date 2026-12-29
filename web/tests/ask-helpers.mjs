/** The real server with invented mail and articles, and a stand-in for the agent that uses the real tools. */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createAskModule } from '../server/modules/ask/index.mjs';
import { callTool } from '../server/modules/ask/endpoint.mjs';
import { createPageModule } from '../server/modules/page/index.mjs';
import { createKeepModule } from '../server/modules/keep/index.mjs';
import { aiStandIn, HOME as LETTERS, startMailPage } from './mail-page-helpers.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { pretendInternet, rss } from './server-sources-helpers.mjs';

export const FEED = { url: 'https://museums.example/feed', title: 'Museum Weekly' };
const article = (n, title, text, more = '') => ({ title, link: `https://museums.example/${n}`, guid: `a${n}`, text, more });
export const ARTICLES = [
  article(1, 'Why small museums are growing', 'Small museums saw 14 per cent more visitors this year. Volunteers and evening openings made the difference, a study of 210 museums says.'),
  article(2, 'A quieter kind of train', 'New wheels cut the noise by half. The first line opens in March.'),
  article(3, 'The return of the night market', 'Night markets are back in forty towns, with fewer stalls and better lamps.'),
];
export const MANY = Array.from({ length: 14 }, (_, n) => article(20 + n, `Short news ${n + 1}`, `Something small happened in town ${n + 1}.`));
/** In the memory of the invented agent, and allowed to be read. */
export const REMEMBERED = 'The person prefers short answers and is writing a report about museums, due on 18 December.';
/** In the same file. It must never get to an agent. */
export const CODE = 'KESTREL-7391';

/** An agent's folder in an empty home. */
export async function inventMemory() {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-ask-home-'));
  const folder = path.join(home, '.claude', 'projects', 'report', 'memory');
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(home, '.claude', 'CLAUDE.md'), '# About me\n\nI like plain words.\n');
  await fs.writeFile(path.join(folder, 'about.md'), `${REMEMBERED}\nGarden gate code for family: ${CODE}\n`);
  return home;
}

/**
 * What the agent does with a question: `script({ text, prompt, use, say, signal })`. `use` is a tool, and `say` the answer so far.
 * @param {Function} script @param {any[]} seen   Everything that the agent was given
 */
export const talkStandIn = (script, seen = []) => async ({ systemPrompt, prompt, talk, signal }) => {
  const text = prompt.slice(prompt.lastIndexOf('The person asks:\n') + 'The person asks:\n'.length);
  seen.push(prompt);
  const use = async (name, args = {}) => {
    const answer = await callTool(talk.tools, name, args);
    seen.push(answer.text);
    return answer.text;
  };
  const answer = await script({ text, prompt, systemPrompt, use, say: talk.onText, streamMail: talk.onMailText, signal, tools: talk.tools.map(({ definition }) => definition.name) });
  return { text: answer ?? '', tokens: [100, 20] };
};
/** The short name of an item in what the agent was told. */
export const refOf = (text, title) => new RegExp(`(i\\d+) \\[[^\\]]*\\] "[^"]*${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).exec(text.replaceAll('\\"', '"'))?.[1];

/** @param {any} t @param {{ script?: Function, talk?: any, letters?: any[], articles?: any[], port?: number, ai?: any, waitMs?: number, answerMs?: number, withOffice?: boolean, config?: object, modules?: any[], pages?: object }} [options]   `pages`: more of the invented internet, by address */
export async function startAsk(t, { script = async () => 'Yes.', talk, letters = LETTERS, articles = ARTICLES, port = 0, ai = {}, waitMs = 3000, answerMs = 4000, withOffice = true, config = {}, modules = [], pages = {} } = {}) {
  const seen = [];
  const home = await inventMemory();
  const internet = pretendInternet({ ...pages, [FEED.url]: { body: rss(FEED.title, ...articles.map(({ title, link, guid, text, more }, n) => `<title>${title}</title><link>${link}</link><guid>${guid}</guid><pubDate>${new Date(Date.now() - (n + 1) * 600_000).toUTCString()}</pubDate><description>${text}</description>${more}`)) } });
  const app = await startMailPage({
    port, withOffice, home: letters, config: { feeds: [FEED], ...config }, fetchFn: internet.fetchFn,
    modules: [aiStandIn(undefined, { talkClaude: talk === undefined ? talkStandIn((about) => script(about), seen) : talk, ...ai }), createPageModule({ answerMs }), createAskModule({ memoryHome: home, waitMs }), createKeepModule({ credentials: fakeCredentials() }), ...modules],
  });
  let isClosed = false;
  const close = async () => {
    if (isClosed) return;
    isClosed = true;
    await app.close();
    await fs.rm(home, { recursive: true, force: true });
  };
  t?.after(close);
  const items = async () => (await app.call('items')).items;
  const has = async (kind, count) => (await items()).filter((item) => item.kind === kind).length >= count;
  await app.call('refresh', {});
  await app.until(async () => (await has('mail', letters.length)) && has('reading', articles.length));
  const idOf = async (title) => (await items()).find((item) => item.title.startsWith(title))?.id;
  const view = async (conversation) => (await app.call(`ask/wait?conversation=${conversation}`)).conversation;
  return {
    ...app, internet, close, seen, items, idOf, view, home,
    /** Asks, and waits for the end. */
    async ask(text, { screen = {}, ...more } = {}) {
      const { conversation, turn } = await app.call('ask/question', { text, viewer: 'a'.repeat(16), screen, ...more });
      const done = await app.until(async () => (await view(conversation)).turns.find((one) => one.id === turn && one.state !== 'working'));
      return { conversation, turn: done };
    },
    screen: async (place = 'Feed', more = {}) => ({ place, list: { label: place, ids: (await items()).filter(({ kind, status }) => status === 'active' && (place === 'Mail' ? kind === 'mail' : kind === 'reading')).map(({ id }) => id) }, ...more }),
  };
}
export const textOf = ({ parts }) => parts.map((part) => part.text ?? part.title ?? part.link).join('');
