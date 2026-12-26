import { spawn } from 'node:child_process';
import { win32 } from 'node:path';

const script = `Add-Type -AssemblyName System.Windows.Forms
$site = [Console]::In.ReadLine()
if ([string]::IsNullOrWhiteSpace($site)) { exit 1 }
$message = 'Разрешить этому сайту подключиться к локальному помощнику Ryot Player?' + [Environment]::NewLine + [Environment]::NewLine + $site + [Environment]::NewLine + [Environment]::NewLine + 'Разрешайте только знакомый вам адрес.'
$choice = [System.Windows.Forms.MessageBox]::Show($message, 'Ryot Player: подтверждение сайта', [System.Windows.Forms.MessageBoxButtons]::YesNo, [System.Windows.Forms.MessageBoxIcon]::Warning, [System.Windows.Forms.MessageBoxDefaultButton]::Button2)
if ($choice -eq [System.Windows.Forms.DialogResult]::Yes) { [Console]::Out.WriteLine('APPROVED') } else { [Console]::Out.WriteLine('DENIED') }`;
const command = Buffer.from(script, 'utf16le').toString('base64');

export async function confirmWindowsOrigin(origin, { spawnProcess = spawn, platform = process.platform, timeoutMs = 30000, systemRoot = process.env.SystemRoot } = {}) {
  if (platform !== 'win32' || typeof origin !== 'string' || origin.length > 512 || /[^\x21-\x7e]/.test(origin) || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) return false;
  if (typeof systemRoot !== 'string' || !win32.isAbsolute(systemRoot) || /[\0\r\n]/.test(systemRoot)) return false;
  let url;
  try { url = new URL(origin); } catch { return false; }
  if (url.origin !== origin || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))) return false;
  return new Promise(resolve => {
    let child, output = '', finished = false, timer;
    const finish = result => { if (finished) return; finished = true; clearTimeout(timer); resolve(result); };
    try {
      child = spawnProcess(win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', command], { windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'] });
      child.once('error', () => finish(false));
      child.stdout.on('data', chunk => { output += chunk.toString(); if (output.length > 32) { child.kill(); finish(false); } });
      child.once('close', code => finish(code === 0 && output.trim() === 'APPROVED'));
      child.stdin.on('error', () => finish(false));
      timer = setTimeout(() => { child.kill(); finish(false); }, timeoutMs);
      child.stdin.end(`${origin}\n`);
    } catch { if (child) child.kill(); finish(false); }
  });
}
