/** Lets a test's agent in, as the person does in Settings: before that an agent reads and changes nothing. */
import os from 'node:os';
import path from 'node:path';

import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { ownKey } from '../server/agents/own-key.mjs';
import { whoIsThis } from '../server/agents/programs.mjs';

/** For `createServerClient({ whoIsIt })`: the agent that `approveAgent(dataDir)` lets in. */
export const testAgent = () => whoIsThis({ named: 'Test agent', env: {} });

/** The register of the server that runs on each data folder now. */
const registers = new Map();

/** Give this to a server of a test, so that `approveAgent` finds its register. */
export const registerKeeper = {
  id: 'register-keeper',
  start: async ({ dataDir, agents }) => {
    registers.set(path.resolve(dataDir), agents);
    return {};
  },
};

/** @param {string} dataDir */
export const hasRegister = (dataDir) => registers.has(path.resolve(dataDir));

/**
 * Makes the key that this program would make, and approves it. One that the person already decided about stays as it is.
 * @param {string} dataDir @param {{ named?: string, clientName?: string, home?: string }} [about] @returns {Promise<string>} its key
 */
export async function approveAgent(dataDir, { named = '', clientName = '', home = os.homedir() } = { named: 'Test agent' }) {
  const register = registers.get(path.resolve(dataDir));
  if (!register) throw new Error('Give registerKeeper to this server first.');
  const who = whoIsThis({ named, clientName, env: {}, home });
  const key = await ownKey({ dataDir, who });
  const { state } = await register.introduce({ key, ...who });
  if (state === 'waiting') await register.approve(register.identify(key).id);
  return key;
}

/**
 * For a server in another process: the person redeems a link of `counterphase open` and approves the agent that waits.
 * @param {string} link @param {string} name
 */
export async function approveByLink(link, name = 'Test agent') {
  const { origin, hash } = new URL(link);
  const send = async (route, body, headers) => {
    const response = await fetch(origin + route, { method: body ? 'POST' : 'GET', headers: { Origin: origin, 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
    if (!response.ok) throw new Error(`${route} answered ${response.status}`);
    return response.json();
  };
  const { token } = await send(SERVER_API.session, {}, { [SERVER_API.launchHeader]: hash.slice('#cap='.length) });
  const session = { [SERVER_API.tokenHeader]: token };
  const one = (await send(SERVER_API.items, undefined, session)).modules.agents.list.find((agent) => agent.name === name);
  if (!one) throw new Error(`No agent ${name} waits`);
  await send('/api/agents/approve', { id: one.id }, session);
}
