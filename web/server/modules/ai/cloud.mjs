/**
 * One question to a service with the person's own key. No tools, no files and no web search are ever sent along.
 *
 * The key comes from the system's password store for each question and goes only into a header, to the address it was
 * saved for. What a service says about an error is never passed on: it can repeat the key or the question.
 */
import { PROVIDERS } from '../../credentials.mjs';
import { AiError } from './errors.mjs';
import { MAX_ANSWER_TOKENS } from './meter.mjs';
import { normalizeUsage, withUsage } from './usage-normalize.mjs';

const MAX_ANSWER_BYTES = 2_000_000;

/** Models that think count their thoughts in the same limit, so a short answer still gets this much room. */
const THINKING_ROOM = 4096;
const roomFor = (maxAnswerTokens, thinks = true) => (maxAnswerTokens > 0
  ? Math.min(MAX_ANSWER_TOKENS, thinks ? Math.max(maxAnswerTokens, THINKING_ROOM) : maxAnswerTokens)
  : MAX_ANSWER_TOKENS);
const bearer = (key) => (key ? { Authorization: `Bearer ${key}` } : {});
/** OpenAI, OpenRouter and everything that speaks the same format. */
const chat = {
  path: () => '/chat/completions',
  headers: bearer,
  models: '/models',
  body: ({ model, systemPrompt, prompt, maxAnswerTokens }) => ({ model, messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: prompt }], stream: false, max_tokens: roomFor(maxAnswerTokens) }),
  text: (doc) => doc.choices?.[0]?.message?.content,
  tokens: ({ usage }) => [usage?.prompt_tokens, usage?.completion_tokens],
};

export const SERVICES = {
  anthropic: {
    address: 'https://api.anthropic.com/v1',
    path: () => '/messages',
    headers: (key) => ({ 'x-api-key': key, 'anthropic-version': '2023-06-01' }),
    models: '/models',
    // Thinking is not turned on, so the limit is the answer alone.
    body: ({ model, systemPrompt, prompt, maxAnswerTokens }) => ({ model, system: systemPrompt, messages: [{ role: 'user', content: prompt }], max_tokens: roomFor(maxAnswerTokens, false) }),
    text: (doc) => doc.content?.filter?.(({ type }) => type === 'text').map(({ text }) => text).join(''),
    tokens: ({ usage }) => [usage?.input_tokens + (usage?.cache_creation_input_tokens || 0) + (usage?.cache_read_input_tokens || 0), usage?.output_tokens],
  },
  openai: {
    ...chat,
    address: 'https://api.openai.com/v1',
    body: ({ schema, ...request }) => {
      const { max_tokens: longest, ...body } = chat.body(request);
      return { ...body, max_completion_tokens: longest, reasoning_effort: 'low', ...(schema ? { response_format: { type: 'json_object' } } : {}) };
    },
  },
  google: {
    address: 'https://generativelanguage.googleapis.com/v1beta',
    path: (model) => `/models/${encodeURIComponent(model)}:generateContent`,
    headers: (key) => ({ 'x-goog-api-key': key }),
    models: '/models',
    body: ({ systemPrompt, prompt, schema, maxAnswerTokens }) => ({
      systemInstruction: { parts: [{ text: systemPrompt }] }, contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens: roomFor(maxAnswerTokens), ...(schema ? { responseMimeType: 'application/json' } : {}) },
    }),
    text: (doc) => doc.candidates?.[0]?.content?.parts?.filter(({ thought }) => !thought).map(({ text }) => text || '').join(''),
    tokens: ({ usageMetadata: usage }) => [usage?.promptTokenCount, usage?.candidatesTokenCount + (usage?.thoughtsTokenCount || 0)],
  },
  openrouter: { ...chat, address: 'https://openrouter.ai/api/v1', models: '/key', cost: ({ usage }) => usage?.cost },
  custom: chat,
};

/** The key for an own address is kept together with that address. */
export const bindKey = (address, key) => `${new URL(address).origin}|${key}`;
function unbindKey(address, stored) {
  if (!stored) return '';
  const { origin } = new URL(address);
  return stored.startsWith(`${origin}|`) ? stored.slice(origin.length + 1) : '';
}

/**
 * @param {{ provider: string, address?: string, model: string, getKey: () => Promise<string | null>, systemPrompt: string, prompt: string,
 *   schema?: object, signal: AbortSignal, timeoutMs?: number, services?: typeof SERVICES, now?: () => number }} options
 * @returns {Promise<{ text: string, tokens?: [number, number], cost?: number, model?: string, usage: ReturnType<typeof normalizeUsage> }>}
 */
export async function askCloud({ provider, address, model, getKey, systemPrompt, prompt, schema, maxAnswerTokens, services = SERVICES, ...options }) {
  const service = services[provider];
  const doc = await request({ provider, address, getKey, services, ...options, path: service.path(model), body: service.body({ model, systemPrompt, prompt, schema, maxAnswerTokens }) });
  const label = labelOf(provider, address);
  let text;
  try {
    text = service.text(doc);
  } catch {
    // Handled below.
  }
  if (typeof text !== 'string' || !text.trim()) throw new AiError('unusable', `${label} sent an answer that Counterphase could not use.`);
  const usage = normalizeUsage(provider, doc);
  return withUsage({
    text,
    ...(usage.tokens ? { tokens: usage.tokens } : {}),
    // Only OpenRouter reports a cost with its answer; the others never have this key.
    ...(provider === 'openrouter' && Number.isFinite(usage.cost) ? { cost: usage.cost } : {}),
    ...(usage.model ? { model: usage.model } : {}),
  }, usage);
}

/** Whether a service takes a key. Asks for its list of models, which costs nothing. Throws an AiError when it does not. */
export async function checkKey({ provider, address, key, signal, services = SERVICES }) {
  await request({ provider, address, getKey: async () => key && (address ? bindKey(address, key) : key), services, signal, timeoutMs: 15_000, path: services[provider].models });
}

/** Only OpenRouter says what is left of a key. @returns {Promise<import('./meter.mjs').Window[]>} */
export async function readCredit({ provider, getKey, signal, services = SERVICES }) {
  const { data } = await request({ provider, getKey, services, signal, timeoutMs: 15_000, path: services[provider].models });
  return Number.isFinite(data?.limit_remaining) ? [{ name: 'credit', left: data.limit_remaining }] : [];
}

const labelOf = (provider, address) => provider === 'jev' ? 'Jev' : (address ? new URL(address).hostname : PROVIDERS[provider].label);

export async function request({ provider, address, getKey, services, path, body, signal, timeoutMs = 120_000, now = Date.now }) {
  const service = services[provider];
  const label = labelOf(provider, address);
  const stored = await getKey().catch(() => {
    throw new AiError('temporary', 'The password store of this computer could not be read. Unlock it, and Counterphase continues later.', { isAccount: true });
  });
  const key = address ? unbindKey(address, stored) : stored;
  // An own address can do without one.
  if (!key && !address) throw new AiError('attention', `There is no ${label} key. Enter it in Settings.`, { isAccount: true });

  const timeout = AbortSignal.timeout(timeoutMs);
  let response;
  try {
    response = await fetch(`${address || service.address}${path}`, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.any([signal, timeout]),
      headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...service.headers(key) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) {
      const text = await readText(response).catch(() => '');
      throw errorFor(response, text, label, now());
    }
    return JSON.parse(await readText(response));
  } catch (err) {
    if (err instanceof AiError) throw err;
    if (signal.aborted) throw new AiError('stopped', 'Counterphase is closing.');
    if (timeout.aborted) throw new AiError('unusable', `${label} took too long to answer.`);
    // Once an answer has begun, it was made and can be paid for.
    if (response) throw new AiError('unusable', `${label} sent an answer that Counterphase could not use.`);
    throw new AiError('temporary', `${label} could not be reached. Counterphase tries again later.`);
  }
}

async function readText(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_ANSWER_BYTES) throw new Error('too long');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function rateLimit(label, retryAfter, at) {
  const until = /^\d+$/.test(retryAfter || '') ? at + Number(retryAfter) * 1000 : Date.parse(retryAfter || '');
  return new AiError('limit', `${label} takes no more questions for now.`, { until: Number.isFinite(until) ? until : undefined });
}

/** @param {string} text   Only looked at for a few known words */
function errorFor({ status, headers }, text, label, at) {
  if (status === 402 || /insufficient_quota|credit balance|insufficient credits/i.test(text)) return new AiError('attention', `${label} says that there is no credit left. Add some there, then try again here.`, { isAccount: true });
  if (status === 401 || status === 403 || /API_KEY_INVALID/.test(text)) return new AiError('attention', `${label} did not accept the key. Enter it again in Settings.`, { isAccount: true });
  if (status === 429) return rateLimit(label, headers.get('retry-after'), at);
  if (status === 404) return new AiError('attention', `${label} does not offer the chosen model. Choose another one in Settings.`);
  if (status >= 500 || status === 408) return new AiError('temporary', `${label} has a problem. Counterphase tries again later.`);
  return new AiError('unusable', `${label} did not accept the request.`);
}
