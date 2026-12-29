// Forward plain-HTTP proxy requests from one allowed LAN address to 127.0.0.1 only.
import http from 'node:http'; import net from 'node:net';
const [bind, port, allowed] = process.argv.slice(2);
const ok = (req) => req.socket.remoteAddress?.replace('::ffff:', '') === allowed;
const srv = http.createServer((req, res) => {
  let u; try { u = new URL(req.url); } catch { res.writeHead(400).end(); return; }
  if (!ok(req) || u.protocol !== 'http:' || u.hostname !== '127.0.0.1') { res.writeHead(403).end(); return; }
  const up = http.request({ host: '127.0.0.1', port: u.port || 80, method: req.method, path: u.pathname + u.search, headers: req.headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
  up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
  req.pipe(up);
});
srv.on('upgrade', (req, sock, head) => {
  let u; try { u = new URL(req.url); } catch { sock.destroy(); return; }
  if (!ok(req) || u.hostname !== '127.0.0.1') { sock.destroy(); return; }
  const up = net.connect(Number(u.port || 80), '127.0.0.1', () => {
    up.write(`${req.method} ${u.pathname}${u.search} HTTP/1.1\r\n` + Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n\r\n'); up.write(head); up.pipe(sock); sock.pipe(up);
  });
  up.on('error', () => sock.destroy()); sock.on('error', () => up.destroy());
});
srv.on('connect', (req, sock) => sock.destroy());
srv.listen(Number(port), bind, () => console.log(`proxy ${bind}:${port} for ${allowed}`));
