// SECURITY REVIEW REQUIRED
/**
 * Signing in with Google or Microsoft, for mail and calendar accounts. The page starts it, the browser comes back to the landing,
 * and the page then connects the account through the mail and calendar routes with the id of the sign-in.
 *
 * Every route is for the person alone, on the page: an agent can neither start nor finish a sign-in, and no answer holds a token.
 * The keeper itself is shared with mail and calendar, see sign-in/keeper.mjs.
 */
import { CounterphaseError } from '../../errors.mjs';
import { LANDING } from '../../sign-in/providers.mjs';

/** What the tab that came back from the provider says. It has no access to anything, so it says only this. */
export const LANDED = {
  'signed-in': 'You are signed in. Go back to Counterphase to finish. You can close this tab.',
  failed: 'Signing in did not finish. Go back to Counterphase to see why. You can close this tab.',
  unknown: 'This sign-in has already ended. Go back to Counterphase and start again. You can close this tab.',
};

/** @type {import('../../contract.mjs').ServerModule} */
export default {
  id: 'sign-in',
  async start(ctx) {
    const keeper = ctx.signIns;
    if (!keeper) throw new Error('No sign-in keeper.');
    const only = { door: /** @type {const} */ ('person'), onlyPage: true };
    return {
      routes: [
        { method: 'GET', path: '/api/sign-in/options', ...only, handle: async () => ({ body: keeper.available() }) },
        { method: 'POST', path: '/api/sign-in/start', ...only, handle: async ({ body }) => ({ body: await keeper.begin(body) }) },
        { method: 'GET', path: '/api/sign-in/progress', ...only, handle: async ({ query }) => ({ body: keeper.progress(query.get('id') || '') }) },
        {
          method: 'POST', path: '/api/sign-in/cancel', ...only,
          handle: async ({ body }) => {
            if (typeof body?.id !== 'string') throw new CounterphaseError('That request is not valid.', 'invalid_request');
            keeper.cancel(body.id);
            return { body: {} };
          },
        },
      ],
      landing: { path: LANDING, land: async (query) => LANDED[await keeper.land(query)] },
      /** Only whether each can be offered. */
      status: (door) => (door.name === 'person' ? { available: keeper.available() } : {}),
    };
  },
};
