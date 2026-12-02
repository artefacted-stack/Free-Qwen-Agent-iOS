// Boots the mock OpenMinis daemon for a test and points the transport at the
// mock CLI, so every test runs through the real spawn/parse path.
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
export const MOCK_CLI = path.join(ROOT, 'mock', 'minis-browser-use');
const DAEMON = path.join(ROOT, 'mock', 'daemon.mjs');

const waitPort = (port, ms) => new Promise((resolve, reject) => {
  const until = Date.now() + ms;
  const tick = () => {
    const s = net.connect({ host: '127.0.0.1', port });
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => {
      s.destroy();
      if (Date.now() > until) reject(new Error('mock daemon did not listen on ' + port));
      else setTimeout(tick, 80);
    });
  };
  tick();
});

export async function startMock(env = {}) {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const nonce = String(Date.now()) + '-' + Math.random().toString(16).slice(2);
  const child = spawn(process.execPath, [DAEMON], {
    env: Object.assign({}, process.env, env, { MOCK_PORT: String(port), MOCK_NONCE: nonce }),
    stdio: 'ignore'
  });
  await waitPort(port, 8000);
  // handshake: a stale daemon on the same port would not know this nonce
  let ready = false;
  for (let i = 0; i < 40 && !ready; i++) {
    try {
      const r = await fetch('http://127.0.0.1:' + port + '/action', { method: 'POST', body: JSON.stringify({ action: '__ping' }) });
      const j = await r.json();
      ready = j && j.nonce === nonce;
    } catch { void 0; }
    if (!ready) await new Promise((r) => setTimeout(r, 120));
  }
  if (!ready) throw new Error('mock daemon handshake failed on ' + port);
  process.env.MINIS_BROWSER_CLI = MOCK_CLI;
  process.env.MOCK_PORT = String(port);
  return {
    port,
    stop() { try { child.kill('SIGKILL'); } catch { void 0; } }
  };
}

export function freshImport() {
  return import('../src/browser/uiChat.mjs?t=' + Date.now() + Math.random());
}

export function minisModule() {
  return import('../src/browser/minis.mjs?t=' + Date.now() + Math.random());
}
