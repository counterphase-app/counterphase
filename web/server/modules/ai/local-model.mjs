import { rateLimit } from './cloud.mjs';
/** One question to llama.cpp, Ollama or LM Studio on this computer. These requests carry no tools and cannot leave the machine. */
import http from 'node:http';

import { listLocalModels, LOCAL_SERVERS } from '../../ai-detect.mjs';
import { AiError } from './errors.mjs';
import { normalizeUsage, withUsage } from './usage-normalize.mjs';

const MAX_ANSWER_CHARS = 1_000_000;

// A model that thinks first can use its whole answer for that, so Ollama is told not to.
const REQUESTS = {
  ollama: {
    path: '/api/chat',
    body: (model, messages, schema) => ({ model, messages, stream: false, think: false, ...(schema ? { format: schema } : {}), options: { temperature: 0, num_ctx: 16_384 } }),
    text: (doc) => doc?.message?.content,
  },
  lmstudio: {
    path: '/v1/chat/completions',
    body: (model, messages, schema) => ({
      model, messages, stream: false, temperature: 0,
      ...(schema ? { response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema } } } : {}),
    }),
    text: (doc) => doc?.choices?.[0]?.message?.content,
  },
};

/**
 * @param {{
 *   server: string, model: string, systemPrompt: string, prompt: string, schema?: object, signal: AbortSignal, timeoutMs?: number,
 *   servers?: typeof LOCAL_SERVERS,
 * }} options
 * @returns {Promise<{ text: string, tokens?: [number, number], model?: string, usage: ReturnType<typeof normalizeUsage> }>}
 */
export async function askLocalModel({ server, model, systemPrompt, prompt, schema, signal, timeoutMs = 5 * 60_000, servers = LOCAL_SERVERS }) {
  const { label, port } = servers[server];
  // Also leaves out Ollama models that run in the cloud.
  const models = await listLocalModels(servers[server]);
  if (signal.aborted) throw new AiError('stopped', 'Counterphase is closing.');
  if (!models) throw new AiError('temporary', `${label} is not running. Start it and Counterphase continues later.`);
  if (!models.includes(model)) throw new AiError('attention', `${label} no longer has the chosen model on this computer. Choose another one in Settings.`);

  const request = REQUESTS[server === 'llamacpp' ? 'lmstudio' : server];
  const body = JSON.stringify(request.body(model, [{ role: 'system', content: systemPrompt }, { role: 'user', content: prompt }], schema));
  const answer = await new Promise((resolve, reject) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    const fail = () => reject(
      signal.aborted ? new AiError('stopped', 'Counterphase is closing.')
        : new AiError(timeout.aborted ? 'unusable' : 'temporary', timeout.aborted ? `${label} took too long to answer.` : `${label} stopped answering. Counterphase tries again later.`),
    );
    const req = http.request(
      {
        host: '127.0.0.1', port, path: request.path, method: 'POST', agent: false, signal: AbortSignal.any([signal, timeout]),
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          text += chunk;
          if (text.length > MAX_ANSWER_CHARS) req.destroy();
        });
        res.on('error', fail);
        res.on('close', fail);
        res.on('end', () => {
          if (res.statusCode === 200) resolve(text);
          else if (res.statusCode === 429) reject(rateLimit(label, res.headers['retry-after'], Date.now()));
          else reject(new AiError('temporary', `${label} could not run the model. Counterphase tries again later.`));
        });
      },
    );
    req.on('error', fail);
    req.end(body);
  });
  let text;
  let doc;
  try {
    doc = JSON.parse(answer);
    text = request.text(doc);
  } catch {
    // Handled below.
  }
  if (typeof text !== 'string' || !text) throw new AiError('unusable', `${label} sent an answer that Counterphase could not use.`);
  const usage = normalizeUsage(server, doc);
  return withUsage({
    text,
    ...(usage.tokens ? { tokens: usage.tokens } : {}),
    ...(usage.model ? { model: usage.model } : {}),
  }, usage);
}
