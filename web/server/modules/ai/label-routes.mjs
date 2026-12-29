/**
 * Routes for L5/L5b labels:
 * - Person-only management routes (`door: 'person'`): overview, on/off, clear, explicit label rules.
 * - Agent-door labelling routes (`door: 'agents'`): read unlabelled permitted items, apply agent labels and priority.
 *   Private and "No AI" items are never exposed or accepted on agent routes.
 */
import { CounterphaseError } from '../../errors.mjs';

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const invalid = (message = 'That request isn’t valid.') => new CounterphaseError(message, 'invalid_request');

/** @param {import('./index.mjs').Desk} desk @returns {import('../../contract.mjs').Route[]} */
export function createLabelRoutes(desk) {
  const { store } = desk;
  const reply = (extra = {}) => ({
    body: { ok: true, ...extra, status: desk.status(desk.doors.person), labels: desk.labels.overview() },
  });

  return [
    {
      method: 'GET',
      path: '/api/ai/labels',
      door: 'person',
      async handle() {
        return reply();
      },
    },
    {
      method: 'GET',
      path: '/api/ai/labels/unlabelled',
      door: 'agents',
      async handle({ query }) {
        const kind = query?.get('kind') || undefined;
        const rawLimit = query?.get('limit');
        const limit = rawLimit !== null && rawLimit !== undefined && rawLimit !== '' ? Number(rawLimit) : undefined;
        if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 50)) {
          throw invalid('Choose a limit between 1 and 50.');
        }
        const rawFallback = query?.get('includeFallback');
        const includeFallback = rawFallback === 'false' || rawFallback === '0' ? false : true;
        return { body: { ok: true, ...desk.labels.listUnlabelled({ kind, limit, includeFallback }) } };
      },
    },
    {
      method: 'POST',
      path: '/api/ai/labels/apply',
      door: 'agents',
      async handle({ body }) {
        if (!isRecord(body) || !Array.isArray(body.items)) throw invalid('Send an "items" list.');
        const outcome = desk.labels.applyAgentLabels(body.items);
        if (outcome.applied > 0 || outcome.keptByRule > 0) {
          await desk.saved.save();
          store.touch();
        }
        return { body: { ok: true, ...outcome } };
      },
    },
    {
      method: 'POST',
      path: '/api/ai/labels/off',
      door: 'person',
      async handle({ body }) {
        if (!isRecord(body) || typeof body.off !== 'boolean') throw invalid('Say whether local labels should be off.');
        desk.labels.setOff(body.off);
        await desk.saved.save();
        store.touch();
        return reply();
      },
    },
    {
      method: 'POST',
      path: '/api/ai/labels/clear',
      door: 'person',
      async handle() {
        desk.labels.clearAll();
        await desk.saved.save();
        store.touch();
        return reply();
      },
    },
    {
      method: 'POST',
      path: '/api/ai/labels/rules',
      door: 'person',
      async handle({ body }) {
        if (!isRecord(body)) throw invalid();
        const rule = desk.labels.addRule({ matchType: body.matchType, value: body.value, label: body.label });
        await desk.saved.save();
        store.touch();
        return reply({ rule });
      },
    },
    {
      method: 'POST',
      path: '/api/ai/labels/rules/remove',
      door: 'person',
      async handle({ body }) {
        if (!isRecord(body) || typeof body.id !== 'string') throw invalid('Choose a label rule to remove.');
        desk.labels.removeRule(body.id);
        await desk.saved.save();
        store.touch();
        return reply();
      },
    },
  ];
}
