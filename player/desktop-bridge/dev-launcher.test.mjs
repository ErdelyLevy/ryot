import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { launchDev } from './dev-launcher.mjs';

test('passes interactive configuration only to bridge and revokes on shutdown', async () => {
  const answers = ['https://ryot.example', '8090', 'alice'];
  const signals = new EventEmitter(), server = new EventEmitter();
  let output = '', captured, revoked = 0, closed = 0;
  server.address = () => ({ port: 43210 }); server.close = () => { closed++; server.emit('close'); };
  const confirm = async () => false;
  const result = await launchDev({ ask: async () => answers.shift(), askSecret: async () => 'private-test-password', write: value => { output += value; }, signals, confirm, start: async config => { captured = config; return { server, revoke() { revoked++; } }; } });
  assert.equal(captured.password, 'private-test-password'); assert.equal(captured.approvePair, confirm);
  assert.equal(output.includes('private-test-password'), false);
  signals.emit('SIGINT'); result.stop();
  assert.equal(revoked, 1); assert.equal(closed, 1);
});

test('failure does not reveal errors or password', async () => {
  let output = '';
  const result = await launchDev({ ask: async () => 'x', askSecret: async () => 'secret', write: value => { output += value; }, start: async () => { throw Error('secret'); } });
  assert.equal(result, null); assert.equal(output.includes('secret'), false);
});
