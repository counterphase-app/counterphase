/** Everything outside the measured server, in a process of its own: the invented internet and three mailboxes. */
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';

import { letter } from '../mail-page-helpers.mjs';
import { startImap, USER } from '../mail-server.mjs';
import { invented, inventedInternet, makePictures } from './invented.mjs';

const names = await makePictures(path.join(process.argv[2], 'pictures'));
const { fetchFn, count } = inventedInternet((n) => fs.readFile(names[n]), names.length);
const PORTS = [47611, 47612, 47613];
const boxes = await Promise.all(PORTS.map((port, n) => startImap(null, {
  port, messages: invented(n, 160).map((one, index) => letter(one, index)),
  folders: {
    Sent: { mark: '\\Sent', messages: invented(n + 10, 60).map((one, index) => letter({ ...one, from: `Ada <${USER}>`, seen: true }, index)) },
    Archive: { mark: '\\Archive', messages: invented(n + 20, 1250, { days: 85 }).map((one, index) => letter({ ...one, seen: true }, index)) },
  },
})));
const server = http.createServer(async (req, res) => {
  const { status, headers, body } = await fetchFn(new URL(req.url, 'http://x').searchParams.get('url'));
  res.writeHead(status, headers).end(body);
});
server.listen(0, '127.0.0.1', () => process.send({ port: server.address().port }));
let extra = 0;
process.on('message', () => {
  extra += 1;
  const [one] = invented(90, 1, { from: extra });
  boxes[extra % 3].messages.push(letter({ ...one, subject: `${one.subject} new`, ago: 0 }, 5000 + extra));
  if (process.env.COUNT) console.log(count);
});
process.on('disconnect', () => process.exit(0));
