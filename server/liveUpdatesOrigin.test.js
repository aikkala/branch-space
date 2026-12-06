import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { routeUpgrade } from './pty.js';

test('the live-updates connection refuses other web sites but accepts the app\'s own page', async () => {
  const added = [];
  const project = { addClient: (ws) => { added.push(ws); ws.send('hello'); } };
  const wss = new WebSocketServer({ noServer: true });
  const terminalWss = new WebSocketServer({ noServer: true });
  const server = http.createServer();
  server.on('upgrade', (req, socket, head) => routeUpgrade(req, socket, head, { projectOf: (id) => (id === 'p1' ? project : null), wss, terminalWss }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const host = `127.0.0.1:${server.address().port}`;
  const sockets = [];
  try {
    const evil = new WebSocket(`ws://${host}/ws/p1`, { origin: 'https://evil.example.com' });
    sockets.push(evil);
    const status = await new Promise((r) => {
      evil.on('unexpected-response', (_q, res) => r(res.statusCode));
      evil.on('error', () => r('error'));
    });
    assert.equal(status, 403);
    assert.equal(added.length, 0);

    for (const origin of [`http://${host}`, undefined]) {
      const ok = new WebSocket(`ws://${host}/ws/p1`, origin ? { origin } : {});
      sockets.push(ok);
      const msg = await new Promise((r, j) => { ok.on('message', (m) => r(String(m))); ok.on('error', j); });
      assert.equal(msg, 'hello');
    }
  } finally {
    for (const ws of sockets) ws.terminate();
    wss.close(); terminalWss.close();
    await new Promise((r) => server.close(r));
  }
});
