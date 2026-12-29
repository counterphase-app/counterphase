/** A pretend model for the real Claude Code. It records what it receives, and answers with the tools and texts of a script. */
import http from 'node:http';

/** @param {(body: any, n: number) => { tool: string, input: object } | { text: string | string[], pauseMs?: number } | { status: number, body: object, headers?: object }} script */
export async function startModelServer(script) {
  const seen = [];
  let n = 0;
  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    if (!req.url.startsWith('/v1/messages') || req.url.includes('count_tokens')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return void res.end('{"input_tokens":10}');
    }
    const body = JSON.parse(text);
    seen.push(body);
    n += 1;
    const step = script(body, n);
    if ('status' in step) {
      res.writeHead(step.status, { 'Content-Type': 'application/json', ...step.headers });
      return void res.end(JSON.stringify(step.body));
    }
    const send = (type, more) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    send('message_start', { message: { id: `msg_${n}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    const isTool = 'tool' in step;
    send('content_block_start', { index: 0, content_block: isTool ? { type: 'tool_use', id: `toolu_${n}`, name: step.tool, input: {} } : { type: 'text', text: '' } });
    for (const part of isTool ? [JSON.stringify(step.input)] : [step.text].flat()) {
      send('content_block_delta', { index: 0, delta: isTool ? { type: 'input_json_delta', partial_json: part } : { type: 'text_delta', text: part } });
      if (res.destroyed) return;
      if (!isTool && step.pauseMs) await new Promise((resolve) => setTimeout(resolve, step.pauseMs));
    }
    send('content_block_stop', { index: 0 });
    send('message_delta', { delta: { stop_reason: isTool ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 1 } });
    send('message_stop', {});
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  return { url: `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`, seen, stop: () => { server.close(); server.closeAllConnections(); } };
}
