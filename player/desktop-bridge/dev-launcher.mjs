import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { createBridge } from './bridge.mjs';
import { confirmWindowsOrigin } from './windows-consent.mjs';

export async function launchDev({ ask, askSecret, write, start = createBridge, confirm = confirmWindowsOrigin, signals = process }) {
  write('Experimental development prototype. Do not use in production.\n');
  let bridge;
  try {
    const origin = (await ask('Ryot origin (https://...): ')).trim();
    const upstreamPort = Number((await ask('Local TorrServer port [8090]: ')).trim() || '8090');
    const username = (await ask('TorrServer username: ')).trim();
    const password = await askSecret('TorrServer password (not displayed): ');
    bridge = await start({ origin, upstreamPort, username, password, approvePair: confirm });
  } catch {
    write('Startup failed. Check local configuration and authentication.\n');
    return null;
  }
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    signals.removeListener('SIGINT', stop); signals.removeListener('SIGTERM', stop);
    bridge.revoke(); bridge.server.close();
  };
  signals.once('SIGINT', stop); signals.once('SIGTERM', stop);
  bridge.server.once('close', stop);
  write(`Local bridge is listening on 127.0.0.1:${bridge.server.address().port}. Press Ctrl+C to stop.\n`);
  return { stop };
}

async function readSecret(prompt) {
  const input = process.stdin, output = process.stdout;
  if (!input.isTTY || !output.isTTY || typeof input.setRawMode !== 'function') throw Error('Interactive terminal required');
  output.write(prompt);
  const wasRaw = input.isRaw;
  input.setRawMode(true); input.resume(); input.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    let value = '';
    const done = (error) => {
      input.removeListener('data', onData); input.setRawMode(Boolean(wasRaw)); input.pause(); output.write('\n');
      if (error) reject(Error('Input cancelled')); else resolve(value);
    };
    const onData = chunk => {
      for (const char of chunk) {
        if (char === '\u0003' || char === '\u001b') return done(true);
        if (char === '\r' || char === '\n') return done(false);
        if (char === '\u007f' || char === '\b') value = Array.from(value).slice(0, -1).join('');
        else if (char >= ' ' && value.length < 512) value += char;
      }
    };
    input.on('data', onData);
  });
}

async function main() {
  if (process.platform !== 'win32' || !process.stdin.isTTY || !process.stdout.isTTY || process.argv.length !== 2) { process.stderr.write('Interactive Windows terminal required; arguments are not accepted.\n'); process.exitCode = 1; return; }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const result = await launchDev({ ask: prompt => rl.question(prompt), askSecret: async prompt => { rl.close(); return readSecret(prompt); }, write: text => process.stdout.write(text) });
    if (!result) process.exitCode = 1;
  } finally { rl.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
