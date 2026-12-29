/**
 * Projects page · server wiring.
 *
 * `GET /api/projects/page` is the single person-only route for the Projects
 * surface. Its handler reads the already-authorised person snapshots of the
 * progress and work modules through `ctx.moduleStatus(ctx.doors.person)` and
 * hands them to the synchronous `legacyPersonPage` projection, which keeps the flat
 * legacy rows in their own bucket and reports the version-2 snapshot as
 * unavailable when none is wired yet.
 *
 * This module supplies no version-2 snapshot and no source batches, so no
 * current T3 grant is ever inferred from the person door. It exposes no
 * `status` method, so `moduleStatus` never recurses into this module.
 */
import { legacyPersonPage } from './runtime.mjs';

/** @param {import('../../contract.mjs').ModuleContext} ctx */
async function startProjectsPage(ctx) {
  const { doors, moduleStatus } = ctx;
  return {
    routes: [
      {
        method: 'GET',
        path: '/api/projects/page',
        door: 'person',
        async handle() {
          // `guardRoute` already enforced the person door; the person-filtered
          // progress/work snapshots are read here, and only here.
          const status = moduleStatus ? await moduleStatus(doors.person) : {};
          const result = legacyPersonPage(status?.progress, status?.work);
          return { body: { ok: true, ...result } };
        },
      },
    ],
  };
}

/** @returns {import('../../contract.mjs').ServerModule} */
export function createProjectsPageModule() {
  return { id: 'projects', start: (ctx) => startProjectsPage(ctx) };
}

export default createProjectsPageModule();
