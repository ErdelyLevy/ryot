import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { confirmWindowsOrigin } from './windows-consent.mjs';

test('passes origin only through stdin and defaults to denial', async () => {
  let observed, originInput = '';
  const fakeSpawn = (file, args, options) => {
    observed = { file, args, options };
    const child = new EventEmitter(); child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.kill = () => {};
    child.stdin.on('data', chunk => { originInput += chunk.toString(); });
    child.stdin.on('finish', () => { child.stdout.write('APPROVED\n'); child.emit('close', 0); });
    return child;
  };
  const systemRoot = 'C:\\Windows';
  assert.equal(await confirmWindowsOrigin('https://ryot.example', { spawnProcess: fakeSpawn, platform: 'win32', systemRoot }), true);
  assert.equal(originInput, 'https://ryot.example\n');
  assert.equal(observed.file, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'); assert.equal(observed.options.shell, false);
  assert.equal(observed.args.join(' ').includes('ryot.example'), false);
  assert.equal(await confirmWindowsOrigin('https://ryot.example\nspoof', { spawnProcess: fakeSpawn, platform: 'win32', systemRoot }), false);
  assert.equal(await confirmWindowsOrigin('http://evil.example', { spawnProcess: fakeSpawn, platform: 'win32', systemRoot }), false);
  assert.equal(await confirmWindowsOrigin('https://ryot.example', { spawnProcess: () => { throw Error(); }, platform: 'win32', systemRoot }), false);
  assert.equal(await confirmWindowsOrigin('https://ryot.example', { spawnProcess: fakeSpawn, platform: 'linux' }), false);
});

test('timeout, rejection and subprocess errors deny', async () => {
  let killed = false;
  const fakeSpawn = () => { const child = new EventEmitter(); child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.kill = () => { killed = true; }; return child; };
  assert.equal(await confirmWindowsOrigin('https://ryot.example', { spawnProcess: fakeSpawn, platform: 'win32', systemRoot: 'C:\\Windows', timeoutMs: 5 }), false);
  assert.equal(killed, true);
  const denySpawn = () => { const child = fakeSpawn(); child.stdin.on('finish', () => { child.stdout.write('DENIED'); child.emit('close', 0); }); return child; };
  assert.equal(await confirmWindowsOrigin('https://ryot.example', { spawnProcess: denySpawn, platform: 'win32', systemRoot: 'C:\\Windows' }), false);
});
