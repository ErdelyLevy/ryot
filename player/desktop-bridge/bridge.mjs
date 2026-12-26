import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';

const MAX = 65536;
export async function createBridge({ origin, username, password, port = 0, upstreamPort = 8090, approvePair, pairTimeoutMs = 30000, tokenTtlMs = 900000, clock = Date.now }) {
  let allowed;
  try { allowed = new URL(origin); } catch { throw Error('Invalid origin'); }
  if (allowed.origin !== origin || (allowed.protocol !== 'https:' && !(allowed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(allowed.hostname)))) throw Error('Invalid origin');
  if (typeof username !== 'string' || !username || /[:\r\n]/.test(username) || typeof password !== 'string' || password.length < 32 || /[\r\n]/.test(password)) throw Error('Local authentication required');
  if (!Number.isInteger(upstreamPort) || upstreamPort < 1 || upstreamPort > 65535) throw Error('Invalid upstream port');
  if (typeof approvePair !== 'function' || typeof clock !== 'function' || !Number.isInteger(pairTimeoutMs) || pairTimeoutMs < 1 || pairTimeoutMs > 30000) throw Error('Local approval required');
  if (!Number.isInteger(tokenTtlMs) || tokenTtlMs < 1 || tokenTtlMs > 3600000) throw Error('Invalid token lifetime');
  const upstream = `http://127.0.0.1:${upstreamPort}`;
  const probe = await fetch(`${upstream}/torrents`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3000), headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'list' }) });
  await probe.body?.cancel();
  if (probe.status !== 401) throw Error('TorrServer must require authentication');
  const auth = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
  try {
    const verified = await fetch(`${upstream}/torrents`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3000), headers: { 'content-type': 'application/json', authorization: auth }, body: JSON.stringify({ action: 'list' }) });
    if (!verified.ok || !verified.body) { await verified.body?.cancel(); throw Error(); }
    let size = 0; const chunks = [];
    for await (const chunk of verified.body) { size += chunk.length; if (size > MAX) throw Error(); chunks.push(chunk); }
    if (!Array.isArray(JSON.parse(Buffer.concat(chunks).toString('utf8')))) throw Error();
  } catch { throw Error('TorrServer authentication verification failed'); }
  let token = null, tokenExpires = 0, pairing = false, lastPair = -Infinity, generation = 0;
  let active = 0;
  const server = createServer(async (req, res) => {
    const deny = status => { res.writeHead(status, { 'Cache-Control': 'no-store' }); res.end(); };
    if (active >= 8) return deny(429);
    active++; res.once('close', () => { active--; });
    try {
      if (req.headers.host !== `127.0.0.1:${server.address().port}` || req.headers.origin !== origin || !['/v1/torrents', '/v1/pair'].includes(req.url)) return deny(403);
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      if (req.method === 'OPTIONS') {
        if (req.headers['access-control-request-method'] !== 'POST') return deny(403);
        res.writeHead(204, { 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'content-type,x-ryot-bridge-token', 'Cache-Control': 'no-store' }); return res.end();
      }
      if (req.method !== 'POST') return deny(405);
      if (req.url === '/v1/pair') {
        if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') return deny(415);
        let length = 0; const chunks = [];
        for await (const chunk of req) { length += chunk.length; if (length > 128) return deny(413); chunks.push(chunk); }
        let input; try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return deny(400); }
        if (!input || Array.isArray(input) || typeof input !== 'object' || Object.keys(input).length) return deny(400);
        if (pairing || clock() - lastPair < 5000) return deny(429);
        pairing = true; lastPair = clock(); token = null; tokenExpires = 0; const current = ++generation;
        let timer; let approved = false;
        try { approved = await Promise.race([Promise.resolve().then(() => approvePair(origin)), new Promise(resolve => { timer = setTimeout(() => resolve(false), pairTimeoutMs); })]); }
        catch { approved = false; } finally { clearTimeout(timer); pairing = false; }
        if (approved !== true || generation !== current || res.destroyed) return deny(403);
        token = randomBytes(32).toString('base64url');
        tokenExpires = clock() + tokenTtlMs;
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); return res.end(JSON.stringify({ token }));
      }
      const received = Buffer.from(String(req.headers['x-ryot-bridge-token'] || ''));
      if (!token || clock() >= tokenExpires) { token = null; return deny(403); }
      const expected = Buffer.from(token);
      if (received.length !== expected.length || !timingSafeEqual(received, expected)) return deny(403);
      const requestGeneration = generation;
      if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') return deny(415);
      let size = 0; const chunks = [];
      for await (const chunk of req) { size += chunk.length; if (size > MAX) return deny(413); chunks.push(chunk); }
      let input; try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return deny(400); }
      if (!input || input.action !== 'get' || typeof input.hash !== 'string' || !/^[a-f0-9]{40}$/i.test(input.hash) || Object.keys(input).some(k => !['action', 'hash'].includes(k))) return deny(400);
      const response = await fetch(`${upstream}/torrents`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000), headers: { 'content-type': 'application/json', authorization: auth }, body: JSON.stringify(input) });
      if (!response.ok || !response.body) { await response.body?.cancel(); return deny(502); }
      size = 0; const data = [];
      for await (const chunk of response.body) { size += chunk.length; if (size > MAX) return deny(502); data.push(chunk); }
      let result; try { result = JSON.parse(Buffer.concat(data).toString('utf8')); } catch { return deny(502); }
      if (generation !== requestGeneration || !token || clock() >= tokenExpires) return deny(403);
      if (!result || typeof result.hash !== 'string' || result.hash.toLowerCase() !== input.hash.toLowerCase()) return deny(502);
      if (result.file_stats == null) {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); return res.end(JSON.stringify({ pending: true, files: [] }));
      }
      if (!Array.isArray(result.file_stats) || result.file_stats.length > 1000) return deny(502);
      const files = result.file_stats.map(f => ({ id: f.id, path: f.path, length: f.length }));
      if (files.some(f => !Number.isSafeInteger(f.id) || f.id < 0 || typeof f.path !== 'string' || !f.path || f.path.length > 1024 || /[\0\r\n]/.test(f.path) || !Number.isSafeInteger(f.length) || f.length < 0) || new Set(files.map(f => f.id)).size !== files.length) return deny(502);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify({ pending: false, files }));
    } catch { if (!res.headersSent) deny(502); else res.destroy(); }
  });
  server.headersTimeout = 5000;
  server.requestTimeout = 10000;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  return { server, revoke() { generation++; token = null; tokenExpires = 0; } };
}
