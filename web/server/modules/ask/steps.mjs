/**
 * The same tools for an AI that has none: a model with a key, one on this computer, and Codex with everything switched
 * off. It answers with one step at a time, and Counterphase does it. So it can reach nothing that Ask has not.
 */
import { AiError } from '../ai/errors.mjs';
import { callTool } from './endpoint.mjs';

const MAX_STEPS = 12;
/** Of what the tools gave, the latest part. A long newsletter read in full is well inside it. */
const MAX_DONE = 120_000;

const describe = ({ definition: { name, description, inputSchema } }) => `${name}: ${description} Arguments: ${JSON.stringify(inputSchema.properties)}${inputSchema.required ? `. Needed: ${inputSchema.required.join(', ')}` : ''}`;

const FORM = `Answer with one JSON object and nothing else. To use a tool: {"tool": "NAME", "args": {…}}. You then get its result and go on. To answer the person: {"answer": "TEXT"}. Never invent the result of a tool.`;

const schemaFor = (tools) => ({
  type: 'object', properties: { tool: { type: 'string', enum: tools.map(({ definition }) => definition.name) }, args: { type: 'object' }, answer: { type: 'string' } },
});

/** Some models write around the JSON. @returns {{ tool?: string, args?: any, answer?: string } | null} */
export function readStep(text) {
  const from = text.indexOf('{');
  const to = text.lastIndexOf('}');
  if (from < 0 || to < from) return null;
  try {
    return JSON.parse(text.slice(from, to + 1));
  } catch {
    return null;
  }
}

/**
 * @param {(request: { systemPrompt: string, prompt: string, schema: object, codexOutputSchema?: object }) => Promise<{ text: string }>} ask
 * @param {{ systemPrompt: string, prompt: string, codex?: boolean, talk: { tools: import('./endpoint.mjs').Tool[], onText: (text: string) => void } }} question
 */
export async function talkInSteps(ask, { systemPrompt, prompt, codex = false, talk: { tools, onText } }) {
  // The CLI must only write a decision. Counterphase validates and performs each action.
  const form = codex
    ? 'Never invoke native tools. Write one JSON object. For a Counterphase action, set operation to the action name and value to its arguments encoded as a JSON string. For a final reply, set operation to "answer" and value to the reply text. Wait for action results before reporting success.'
    : FORM;
  const system = `${systemPrompt}\n\nTools:\n${tools.map(describe).join('\n')}\n\n${form}`;
  const schema = schemaFor(tools);
  const codexOutputSchema = codex ? {
    type: 'object', additionalProperties: false, required: ['operation', 'value'],
    properties: { operation: { type: 'string', enum: ['answer', ...schema.properties.tool.enum] }, value: { type: 'string' } },
  } : undefined;
  let done = '';
  let before = '';
  for (let step = 0; step < MAX_STEPS; step += 1) {
    const { text } = await ask({ systemPrompt: system, prompt: `${prompt}${done && `\n\n<done>\n${done.slice(-MAX_DONE)}\n</done>\nGo on. Answer as soon as you can.`}`, schema, ...(codex ? { codexOutputSchema } : {}) });
    const next = codex ? decodeDecision(text, codexOutputSchema.properties.operation.enum) : readStep(text);
    if (!next?.tool) {
      // A small model sometimes only writes the answer.
      const answer = typeof next?.answer === 'string' ? next.answer : next ? '' : text;
      if (!answer.trim() && !done) throw new AiError('unusable', 'Counterphase couldn’t use the model’s answer. Try again or choose another model in Settings.');
      onText(answer);
      return { text: answer };
    }
    const same = JSON.stringify([next.tool, next.args || {}]);
    // A small model can ask for the same thing again instead of going on.
    const result = same === before ? { text: 'You did this already, just now. Answer the person.' } : await callTool(tools, next.tool, next.args || {});
    before = same;
    done += `You used ${next.tool} with ${JSON.stringify(next.args || {}).slice(0, 2000)}\nResult: ${result.text}\n\n`;
  }
  throw new AiError('unusable', 'The AI did not get to an answer. Ask for a smaller part.');
}

function decodeDecision(text, operations) {
  try {
    const { operation, value } = JSON.parse(text);
    if (typeof value === 'string' && operations.includes(operation)) {
      if (operation === 'answer') return { answer: value };
      const args = JSON.parse(value);
      if (args && typeof args === 'object' && !Array.isArray(args)) return { tool: operation, args };
    }
  } catch {
    // Malformed decisions must never be executed or shown as answers.
  }
  throw new AiError('unusable', 'Counterphase couldn’t use the model’s answer. Try again or choose another model in Settings.');
}
