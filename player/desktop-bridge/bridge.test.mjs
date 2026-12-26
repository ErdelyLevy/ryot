import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { createBridge } from './bridge.mjs';

test('requires authentication and checks origin, host, token and request shape', async t => {
  let protectedServer = false;
  let mode = 'ok', release, started;
  const upstream = createServer(async (req, res) => {
    if (!protectedServer) { res.end('{}'); return; }
    if (req.headers.authorization !== `Basic ${Buffer.from(`test:${'a'.repeat(32)}`).toString('base64')}`) { res.writeHead(401); res.end(); return; }
    let body = ''; for await (const chunk of req) body += chunk;
    if (JSON.parse(body).action === 'list') { res.end('[]'); return; }
    if (mode === 'wait') { started(); await new Promise(resolve => { release = resolve; }); }
    const files = mode === 'pending' ? null : mode === 'duplicates' ? [{ id: 1, path: 'x', length: 1 }, { id: 1, path: 'y', length: 2 }] : [{ id: 1, path: 'example.mp4', length: 10 }];
    res.end(JSON.stringify({ hash: mode === 'wrong' ? 'b'.repeat(40) : 'a'.repeat(40), file_stats: files, secret: 'private' }));
  });
  await new Promise((resolve, reject) => upstream.listen(0, '127.0.0.1', resolve).once('error', reject));
  t.after(() => upstream.close());
  let time = 0, approval = false, presented;
  const config = { origin: 'https://ryot.example', username: 'test', password: 'a'.repeat(32), upstreamPort: upstream.address().port, pairTimeoutMs: 100, tokenTtlMs: 10000, clock: () => time, approvePair: origin => { presented = origin; return approval; } };
  await assert.rejects(createBridge(config), /must require authentication/);
  protectedServer = true;
  await assert.rejects(createBridge({ ...config, password: 'b'.repeat(32) }), /authentication verification failed/);
  const { server, revoke } = await createBridge(config);
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/v1/torrents`;
  const pairUrl = `http://127.0.0.1:${server.address().port}/v1/pair`;
  const pair = origin => fetch(pairUrl, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}' });
  const pairBadHost = await new Promise((resolve, reject) => {
    const req = request(pairUrl, { method: 'POST', headers: { origin: config.origin, host: 'evil.example', 'content-type': 'application/json' } }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject); req.end('{}');
  });
  assert.equal(pairBadHost, 403);
  let response = await pair('https://evil.example'); assert.equal(response.status, 403); assert.equal(await response.text(), '');
  response = await pair(config.origin); assert.equal(response.status, 403); assert.equal(await response.text(), ''); assert.equal(presented, config.origin);
  approval = true; response = await pair(config.origin); assert.equal(response.status, 429); assert.equal(await response.text(), '');
  time += 5000; approval = new Promise(() => {}); const pending = pair(config.origin); await new Promise(resolve => setTimeout(resolve, 5)); response = await pair(config.origin); assert.equal(response.status, 429); assert.equal(await response.text(), ''); response = await pending; assert.equal(response.status, 403); assert.equal(await response.text(), '');
  time += 5000; approval = true; response = await pair(config.origin); assert.equal(response.status, 200); let { token } = await response.json();
  response = await pair(config.origin); assert.equal(response.status, 429); assert.equal(await response.text(), '');
  const body = JSON.stringify({ action: 'get', hash: 'a'.repeat(40) });
  const call = (headers, b = body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: b });
  const firstToken = token; time += 5000; response = await pair(config.origin); assert.equal(response.status, 200); token = (await response.json()).token; assert.notEqual(token, firstToken);
  assert.equal((await call({ origin: config.origin, 'x-ryot-bridge-token': firstToken })).status, 403);
  assert.equal((await call({ origin: 'https://evil.example', 'x-ryot-bridge-token': token })).status, 403);
  assert.equal((await call({ origin: config.origin })).status, 403);
  const badHost = await new Promise((resolve, reject) => {
    const req = request(url, { method: 'POST', headers: { origin: config.origin, host: 'evil.example', 'x-ryot-bridge-token': token } }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject); req.end(body);
  });
  assert.equal(badHost, 403);
  assert.equal((await call({ origin: config.origin, 'x-ryot-bridge-token': token }, JSON.stringify({ action: 'list' }))).status, 400);
  const ok = await call({ origin: config.origin, 'x-ryot-bridge-token': token });
  assert.equal(ok.status, 200); assert.deepEqual(await ok.json(), { pending: false, files: [{ id: 1, path: 'example.mp4', length: 10 }] });
  mode = 'wrong'; assert.equal((await call({ origin: config.origin, 'x-ryot-bridge-token': token })).status, 502);
  mode = 'duplicates'; assert.equal((await call({ origin: config.origin, 'x-ryot-bridge-token': token })).status, 502);
  mode = 'pending'; response = await call({ origin: config.origin, 'x-ryot-bridge-token': token }); assert.deepEqual(await response.json(), { pending: true, files: [] });
  mode = 'wait'; const waitStarted = new Promise(resolve => { started = resolve; }); const inFlight = call({ origin: config.origin, 'x-ryot-bridge-token': token }); await waitStarted; revoke(); release(); assert.equal((await inFlight).status, 403);
  response = await call({ origin: config.origin, 'x-ryot-bridge-token': token }); assert.equal(response.status, 403); assert.equal(await response.text(), '');
  time += 5000; approval = false; response = await pair(config.origin); assert.equal(response.status, 403);
  time += 5000; approval = true; response = await pair(config.origin); token = (await response.json()).token; assert.ok(token);
  time += 10000; response = await call({ origin: config.origin, 'x-ryot-bridge-token': token }); assert.equal(response.status, 403); assert.equal(await response.text(), '');
});
