/** A whole server with an open page and agents that can be approved, muted and removed. No feeds, so no AI has anything to do. */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { AGENT_HEADER, CONTROL_AGENT_PATH, CONTROL_HEADER, CONTROL_SESSION_PATH } from '../server/live-server.mjs';
import agents from '../server/modules/agents/index.mjs';
import ai from '../server/modules/ai/index.mjs';
import brief from '../server/modules/brief/index.mjs';
import calendar from '../server/modules/calendar/index.mjs';
import choices from '../server/modules/choices/index.mjs';
import keep from '../server/modules/keep/index.mjs';
import { createLayoutModule } from '../server/modules/layout/index.mjs';
import mail from '../server/modules/mail/index.mjs';
import rules from '../server/modules/rules/index.mjs';
import sources from '../server/modules/sources/index.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { launch } from './server-tell-agent-helpers.mjs';

const town = (name, country, latitude) => ({ name, admin1: '', country, latitude, longitude: 4.8 });
export const TOWNS_URL = 'https://geocoding-api.open-meteo.com/v1/search';
/** Two towns with one name. */
export const PAGES = { [TOWNS_URL]: (url) => ({ body: JSON.stringify({ results: url.includes('Nowhere') ? [] : [town('Lyon', 'Elsewhere', 10), town('Lyon', 'France', 45.7)] }) }) };
/** Without its key, so nothing is ever asked of it. */
export const CLOUD_AI = { type: 'api', provider: 'anthropic', model: 'default' };

export async function openSettings(t, { ai: chosenAi, ...options } = {}) {
  const app = await launch(t, { feeds: [], pages: {}, modules: [choices, sources, mail, calendar, ai, createLayoutModule({ waitMs: 60 }), rules, brief, keep, agents], ...options });
  if (chosenAi) await app.config.write({ ...(await app.config.read()), ai: chosenAi });
  const { port, controlToken } = JSON.parse(await fs.readFile(path.join(app.dataDir, 'running.json'), 'utf8'));
  const origin = `http://127.0.0.1:${port}`;
  const control = { [CONTROL_HEADER]: controlToken };
  const { token } = await (await fetch(origin + CONTROL_SESSION_PATH, { method: 'POST', headers: control })).json();
  /** A program that says nothing about itself when it has no key. */
  const agentWith = (key) => async (pathname, body) => {
    const response = await fetch(origin + pathname, {
      method: body === undefined ? 'GET' : 'POST', headers: { [SERVER_API.tokenHeader]: token, Origin: origin, 'Content-Type': 'application/json', ...(key ? { [AGENT_HEADER]: key } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, text, ...(text.startsWith('{') ? JSON.parse(text) : {}) };
  };
  const page = await app.openPage();
  const agentList = async () => {
    await page.store.syncServer();
    return page.state().server.agents.list;
  };
  /** @param {string} [program] @param {{ isApproved?: boolean }} [how] */
  async function addAgent(program = 'Codex', { isApproved = true } = {}) {
    const key = crypto.randomBytes(32).toString('base64url');
    await fetch(origin + CONTROL_AGENT_PATH, { method: 'POST', headers: { ...control, [AGENT_HEADER]: key, 'Content-Type': 'application/json' }, body: JSON.stringify({ program, place: `~/.${program}` }) });
    const { id } = (await agentList()).find(({ name }) => name === program);
    if (isApproved) await page.ask('/api/agents/approve', { id });
    const ask = agentWith(key);
    return {
      id, key, ask,
      /** `set({ appearance: 'dark' })` */
      set: (values) => ask('/api/layout/agent/settings', { changes: Object.entries(values).map(([setting, value]) => ({ setting, value })) }),
      list: async () => Object.fromEntries((await ask('/api/layout/agent/settings')).settings.map((one) => [one.id, one])),
    };
  }
  const nameless = { ask: agentWith(null), set: (values) => agentWith(null)('/api/layout/agent/settings', { changes: Object.entries(values).map(([setting, value]) => ({ setting, value })) }) };
  const sync = async () => {
    await page.store.syncServer();
    return page.state();
  };
  const changes = async () => (await page.ask('/api/keep/changes')).changes;
  return { ...app, origin, page, addAgent, nameless, sync, changes, choices: async () => (await page.ask('/api/brief/choices')).choices };
}
