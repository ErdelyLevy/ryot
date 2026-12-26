import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { get } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browser } from '../jellyfin/browser/support.mjs';

const port = process.env.RYOT_TORR_TEST_PORT;
if (!/^\d+$/.test(port || '')) throw Error('Missing fixture port');
const page = createServer((req, res) => { res.writeHead(200, {'Content-Type':'text/html'}); res.end('<title>Local fixture</title>'); });
await new Promise(resolve => page.listen(0, '127.0.0.1', resolve));
const chrome = await browser();
if (process.env.RYOT_TORR_ALLOW_LOOPBACK === '1') try {
  await chrome.cdp('Browser.setPermission', {permission:{name:'loopback-network'},setting:'granted',origin:'https://example.com'});
  console.log('Origin-specific loopback permission granted');
} catch (error) {
  console.log('Permission API unsupported: ' + error.message);
  await chrome.close();
  await new Promise(resolve => page.close(resolve));
  process.exit(2);
}
const debugPort = (await readFile(join(chrome.profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim();
const targets = await new Promise((resolve, reject) => get({hostname:'127.0.0.1',port:Number(debugPort),path:'/json/list'}, res => { let data=''; res.on('data', chunk => data += chunk); res.on('end', () => resolve(JSON.parse(data))); }).on('error', reject));
const socket = new WebSocket(targets.find(item => item.type === 'page').webSocketDebuggerUrl);
await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, {once:true}); socket.addEventListener('error', reject, {once:true}); });
socket.addEventListener('message', event => { const m = JSON.parse(event.data); if (m.method === 'Network.loadingFailed') console.log(JSON.stringify({event:'loadingFailed',errorText:m.params.errorText,corsErrorStatus:m.params.corsErrorStatus,blockedReason:m.params.blockedReason})); if (m.method === 'Network.responseReceived' && new URL(m.params.response.url).pathname === '/stream') console.log(JSON.stringify({event:'streamResponse',status:m.params.response.status})); });
socket.send(JSON.stringify({id:1,method:'Network.enable'}));
const target = `http://127.0.0.1:${port}/torrents`;
try {
  for (const [label, url] of [['local', `http://127.0.0.1:${page.address().port}/`], ['https', 'https://example.com/']]) {
    await chrome.cdp('Page.navigate', {url});
    await new Promise(resolve => setTimeout(resolve, 3000));
    const origin = await chrome.evaluate('location.origin');
    console.log(JSON.stringify({origin:label,page:await chrome.evaluate('({href:location.href,title:document.title,contentType:document.contentType})')}));
    assert.equal(origin, label === 'https' ? 'https://example.com' : `http://127.0.0.1:${page.address().port}`, 'Fixture origin did not load');
    for (const [name, expression] of [
      ['echo', `fetch(${JSON.stringify(target.replace('/torrents','/echo'))})`],
      ['auth', `fetch(${JSON.stringify(target)}, {method:'POST',headers:{'Content-Type':'application/json','Authorization':'Basic '+btoa('probe:probe-pass')},body:JSON.stringify({action:'list'}),credentials:'omit'})`],
      ['wrong-auth', `fetch(${JSON.stringify(target)}, {method:'POST',headers:{'Content-Type':'application/json','Authorization':'Basic '+btoa('probe:incorrect')},body:JSON.stringify({action:'list'}),credentials:'omit'})`],
    ]) {
      const result = await chrome.evaluate(`${expression}.then(r=>({ok:r.ok,status:r.status}),e=>({error:e.name}))`);
      console.log(JSON.stringify({origin:label,request:name,result}));
      if (label === 'local' || process.env.RYOT_TORR_ALLOW_LOOPBACK === '1') assert.equal(result.status, name === 'wrong-auth' ? 401 : 200);
      else assert.equal(result.error, 'TypeError');
    }
    if (label === 'https' && process.env.RYOT_TORR_ALLOW_LOOPBACK === '1') {
      await chrome.evaluate(`(() => { const v=document.createElement('video'); v.src=${JSON.stringify(target.replace('/torrents','/stream'))}; v.preload='auto'; document.body.appendChild(v); v.load(); })()`);
      await new Promise(resolve => setTimeout(resolve,3000));
    }
  }
} finally { socket.close(); await chrome.close(); await new Promise(resolve => page.close(resolve)); }
