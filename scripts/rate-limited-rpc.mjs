/**
 * A proxy in front of a local validator that refuses requests the way Solana's public Devnet server
 * does: HTTP 429 above `total` requests, or `perMethod` of one method, in 10 seconds.
 * WebSocket traffic (the next port, as web3.js expects) passes through.
 */
import { createServer, request } from 'node:http';
import { connect, createServer as createTcpServer } from 'node:net';

const WINDOW_MS = 10_000;
const listen = (server, port) => new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });

export async function startRateLimitedRpc(rpcUrl, { total = 100, perMethod = 40 } = {}) {
  const target = Number(new URL(rpcUrl).port);
  const accepted = [];
  const calls = {};
  let refused = 0;
  const http = createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const { method } = JSON.parse(body.toString('utf8'));
      const now = Date.now();
      while (accepted.length && accepted[0].at <= now - WINDOW_MS) accepted.shift();
      if (accepted.length >= total || accepted.filter((c) => c.method === method).length >= perMethod) {
        refused += 1;
        res.writeHead(429, 'Too Many Requests', { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: 429, message: 'Too many requests for a specific RPC call' } }));
        return;
      }
      accepted.push({ at: now, method });
      calls[method] = (calls[method] ?? 0) + 1;
      const upstream = request({ host: '127.0.0.1', port: target, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': body.length } }, (answer) => {
        res.writeHead(answer.statusCode, { 'content-type': 'application/json' });
        answer.pipe(res);
      });
      upstream.on('error', () => res.destroy());
      upstream.end(body);
    });
  });
  const sockets = new Set();
  const ws = createTcpServer((socket) => {
    const upstream = connect(target + 1, '127.0.0.1');
    for (const [from, to] of [[socket, upstream], [upstream, socket]]) {
      sockets.add(from);
      from.pipe(to);
      from.on('error', () => to.destroy());
    }
  });
  const port = target + 100;
  await listen(http, port);
  await listen(ws, port + 1);
  return {
    url: `http://127.0.0.1:${port}`,
    stats: () => ({ calls: { ...calls }, refused }),
    close: async () => {
      for (const socket of sockets) socket.destroy();
      http.closeAllConnections();
      await Promise.all([http, ws].map((server) => new Promise((resolve) => server.close(resolve))));
    },
  };
}
