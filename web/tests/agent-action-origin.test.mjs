import test from 'node:test';
import assert from 'node:assert/strict';
import { agentAction, isAgentAction } from '../src/shared/agentAction.js';

test('agent navigation marks only the immediate step and restores provenance even on failure', async () => {
  const root = { dataset: {} };
  const later = agentAction(root, () => {
    assert.ok(isAgentAction());
    assert.equal(root.dataset.agentAction, 'true');
    assert.throws(() => agentAction(root, () => { throw Error('missing control'); }), /missing control/);
    assert.ok(isAgentAction());
    assert.equal(root.dataset.agentAction, 'true');
    return Promise.resolve().then(() => isAgentAction());
  });
  assert.equal(isAgentAction(), false);
  assert.equal(root.dataset.agentAction, undefined);
  assert.equal(await later, false);
});
