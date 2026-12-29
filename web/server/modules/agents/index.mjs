/** The agents that connect to Counterphase, and what the person decides about them. Everything here is for the person alone. */
import { CounterphaseError } from '../../errors.mjs';

/** @type {import('../../contract.mjs').ServerModule} */
export default {
  id: 'agents',
  async start({ agents }) {
    if (!agents) return {};
    const state = () => ({ list: agents.list(), ...(agents.lostAt() ? { lostAt: agents.lostAt() } : {}) });
    /** @param {string} name @param {(body: any) => Promise<void>} work */
    const route = (name, work) => ({
      method: /** @type {const} */ ('POST'), path: `/api/agents/${name}`, door: /** @type {const} */ ('person'),
      async handle({ body }) {
        if (typeof body?.id !== 'string') throw new CounterphaseError('Say which agent.', 'invalid_request');
        await work(body);
        return { body: { ok: true, ...state() } };
      },
    });
    return {
      routes: [
        route('approve', ({ id }) => agents.approve(id)),
        route('rename', ({ id, name }) => agents.rename(id, name)),
        route('mute', ({ id, isMuted }) => {
          if (typeof isMuted !== 'boolean') throw new CounterphaseError('Say whether it is muted.', 'invalid_request');
          return agents.mute(id, isMuted);
        }),
        route('page', ({ id, usesPage }) => {
          if (typeof usesPage !== 'boolean') throw new CounterphaseError('Say whether it may use the page.', 'invalid_request');
          return agents.allowPage(id, usesPage);
        }),
        route('remove', ({ id }) => agents.remove(id)),
      ],
      // One agent hears nothing about the others.
      status: (door) => (door.name === 'person' ? state() : {}),
    };
  },
};
