/** Starts one feature without a server, with the doors and the guarded routes that the server gives it. */
import { guardRoute, openDoors, withoutItems } from '../server/door.mjs';

/** @param {import('../server/contract.mjs').ServerModule} module @param {any} ctx */
export async function startFeature(module, ctx) {
  const doors = openDoors(ctx.store);
  const running = await module.start({ ...ctx, doors, store: withoutItems(ctx.store) });
  return { ...running, doors, routes: (running.routes || []).map((route) => guardRoute(route, doors)) };
}

/** For tests that are not about who may read what: the person has allowed these accounts. */
export const allow = (store, ...sources) => store.choose(sources.map((source) => ['account', source, { ai: 'agent' }]));
