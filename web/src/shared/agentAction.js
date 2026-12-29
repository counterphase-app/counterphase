// Only the synchronous page action belongs to the agent. Never include time
// waiting for a field, a server response or a person's confirmation.
let depth = 0;
export const isAgentAction = () => depth > 0;

export function agentAction(root, perform) {
  const previous = root.dataset.agentAction;
  root.dataset.agentAction = 'true';
  depth++;
  try {
    return perform();
  } finally {
    depth--;
    if (previous === undefined) delete root.dataset.agentAction;
    else root.dataset.agentAction = previous;
  }
}
