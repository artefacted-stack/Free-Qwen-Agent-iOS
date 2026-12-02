#!/usr/bin/env node
// Entry point: pretty preflight against OpenMinis, then hands over to the proxy.
import net from 'node:net';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const NL = String.fromCharCode(10);

const argv = process.argv.slice(2);
const has = (name) => argv.includes(name);
const valueOf = (name, short) => {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === name || (short && argv[i] === short)) return argv[i + 1] || '';
    if (argv[i].startsWith(name + '=')) return argv[i].slice(name.length + 1);
  }
  return '';
};

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (text) => (useColor ? '\u001b[' + code + 'm' + text + '\u001b[0m' : String(text));
const c = {
  dim: paint('2'), bold: paint('1'), red: paint('31'), green: paint('32'),
  yellow: paint('33'), blue: paint('34'), magenta: paint('35'), cyan: paint('36'), gray: paint('90')
};

if (has('--help') || has('-h')) {
  process.stdout.write([
    c.bold(PKG.name) + ' ' + c.dim('v' + PKG.version) + NL,
    c.dim('drives the OpenMinis WKWebView through minis-browser-use - no puppeteer, no Chromium') + NL,
    '',
    '  npm start                    boot the proxy (login prompt on first run)',
    '  npm start -- --login         run the Qwen login flow, then boot',
    '  npm start -- --port 3264     listen port (default 3264)',
    '  npm start -- --host 0.0.0.0',
    '  npm start -- --native        body substitution for every request',
    '  npm start -- --no-transport  pure HTTP API, no page context',
    '  npm start -- --tab 0         pin a specific OpenMinis browser tab',
    '  npm test                     whole suite against the mock WKWebView',
    '  npm run mock                 start the mock daemon by hand',
    '',
    '  env: MINIS_BROWSER_CLI (default minis-browser-use), MINIS_CALL_TIMEOUT (ms)',
    ''
  ].join(NL));
  process.exit(0);
}
if (has('--version') || has('-v')) {
  process.stdout.write(PKG.version + NL);
  process.exit(0);
}

const width = Math.min(78, Math.max(56, (process.stdout.columns || 82) - 2));
const box = (lines, title) => {
  const inner = width - 4;
  const top = title
    ? c.cyan('┌─ ') + c.bold(title) + c.cyan(' ' + '─'.repeat(Math.max(0, inner - title.length - 1)) + '┐')
    : c.cyan('┌' + '─'.repeat(width - 2) + '┐');
  const out = [top];
  for (const raw of lines) {
    const plain = String(raw).replace(/\u001b\[[0-9;]*m/g, '');
    const pad = Math.max(0, inner - plain.length);
    out.push(c.cyan('│') + ' ' + raw + ' '.repeat(pad) + ' ' + c.cyan('│'));
  }
  out.push(c.cyan('└' + '─'.repeat(width - 2) + '┘'));
  return out.join(NL);
};
const kv = (k, v, tone) => c.gray(k.padEnd(13)) + (tone ? tone(v) : v);

const nodeMajor = Number(process.versions.node.split('.')[0]);
const port = Number(valueOf('--port', '-p') || process.env.PORT || 3264);
const host = valueOf('--host') || process.env.HOST || '0.0.0.0';
const wantLogin = has('--login');
const nativeAll = has('--native');
const noTransport = has('--no-transport');
const tab = valueOf('--tab') || process.env.MINIS_TAB_ID || '';

process.env.PORT = String(port);
process.env.HOST = host;
process.env.SKIP_ACCOUNT_MENU = '1';
if (noTransport) delete process.env.QWEN_UI_TRANSPORT;
else process.env.QWEN_UI_TRANSPORT = process.env.QWEN_UI_TRANSPORT || '1';
if (nativeAll) process.env.QWEN_NATIVE_ALL = '1';
if (tab) process.env.MINIS_TAB_ID = tab;
if (!process.env.PAGE_POOL_SIZE) process.env.PAGE_POOL_SIZE = '1';
if (!process.env.LOG_LEVEL) process.env.LOG_LEVEL = 'info';

const TRANSPORT = noTransport ? 'direct HTTP API' : 'OpenMinis page (execute_js)';

const banner = [
  c.magenta(c.bold('Q W E N   A G E N T   P R O X Y')),
  c.dim('OpenAI-compatible Qwen chat + tools, served from the OpenMinis WKWebView'),
].join(NL);

const clipPlain = (text, max) => {
  const plain = String(text).replace(/\u001b\[[0-9;]*m/g, '');
  return plain.length <= max ? plain : plain.slice(0, max - 1) + '…';
};
const fail = (msg, hint) => {
  const budget = width - 6;
  const lines = [c.red(clipPlain('✗ ' + msg, budget))];
  if (hint) {
    lines.push('');
    for (const part of String(hint).split(NL)) lines.push(c.gray(clipPlain(part, budget)));
  }
  process.stdout.write(NL + box(lines, 'stopped') + NL + NL);
  process.exit(1);
};

process.stdout.write(NL + '  ' + banner.split(NL).join(NL + '  ') + NL + NL);

if (nodeMajor < 18) fail('Node ' + process.versions.node + ' is too old', 'need Node 18.17 or newer');

const missing = ['express', 'winston', 'axios'].filter((d) => {
  try { fs.statSync(path.join(ROOT, 'node_modules', d)); return false; } catch { return true; }
});
if (missing.length) fail('dependencies are not installed: ' + missing.join(', '), 'run:  npm install');

const tokensFile = path.join(ROOT, process.env.SESSION_DIR || 'session', 'tokens.json');
const readTokens = () => {
  try { return JSON.parse(fs.readFileSync(tokensFile, 'utf8')); } catch { return []; }
};
const isLive = (t) => !t.invalid && (!t.resetAt || new Date(t.resetAt).getTime() <= Date.now());
const tokens = readTokens();
const live = tokens.filter(isLive);

const { health } = await import('../src/browser/minis.mjs');
const minis = health();
const tabCount = Array.isArray(minis.tabs) ? minis.tabs.length : 0;
const cliLabel = process.env.MINIS_BROWSER_CLI ? path.basename(process.env.MINIS_BROWSER_CLI) : 'minis-browser-use';
const minisLabel = minis.ok ? cliLabel + ' · ' + tabCount + ' tab(s)' : 'unavailable (' + (minis.code || 'error') + ')';

process.stdout.write(box([
  kv('bind', host + ':' + port),
  kv('transport', TRANSPORT, c.green),
  kv('browser', minisLabel, minis.ok ? c.green : c.red),
  kv('accounts', String(live.length) + ' active / ' + tokens.length + ' total', live.length ? c.green : c.yellow),
  kv('node', process.versions.node),
], 'preflight') + NL + NL);

if (!minis.ok) {
  fail('OpenMinis is not reachable: ' + (minis.message || minis.code), [
    'open the Minis app (>= 1.14) with a browser tab, then retry',
    'custom path: MINIS_BROWSER_CLI=/usr/local/bin/minis-browser-use npm start'
  ].join(NL));
}

const runLogin = () => new Promise((resolve) => {
  process.stdout.write(c.gray('  sign in to Qwen in the OpenMinis browser, then confirm here' + NL + NL));
  const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'auth.js')], { cwd: ROOT, stdio: 'inherit' });
  child.on('exit', (code) => resolve(code === 0));
});

const portFree = () => new Promise((resolve) => {
  const srv = net.createServer();
  srv.once('error', () => resolve(false));
  srv.once('listening', () => srv.close(() => resolve(true)));
  srv.listen(port, host === '0.0.0.0' ? '0.0.0.0' : host);
});

const waitListening = async (ms) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const ok = await new Promise((resolve) => {
      const s = net.connect({ port, host: host === '0.0.0.0' ? '127.0.0.1' : host });
      s.once('connect', () => { s.destroy(); resolve(true); });
      s.once('error', () => { s.destroy(); resolve(false); });
      setTimeout(() => { s.destroy(); resolve(false); }, 400);
    });
    if (ok) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
};

(async () => {
  if (wantLogin || !live.length) {
    if (!process.stdin.isTTY) {
      fail('no active Qwen account', 'run  npm run login  once in an interactive shell');
    }
    const ok = await runLogin();
    const after = readTokens().filter(isLive);
    if (!ok || !after.length) fail('login did not produce an active account', 'rerun:  npm run login');
    process.stdout.write(NL + c.green('  ✓ account ready: ' + after[0].id) + NL + NL);
  }

  if (!(await portFree())) {
    fail('port ' + port + ' is already in use', 'pick another one:  npm start -- --port 3265');
  }

  process.stdout.write(c.gray('  starting the proxy…' + NL + NL));
  try {
    await import(path.join(ROOT, 'index.js'));
  } catch (e) {
    fail('boot failed: ' + ((e && e.message) || e), (e && e.stack ? String(e.stack).split(NL).slice(1, 4).join(NL) : ''));
  }

  const up = await waitListening(60000);
  if (!up) fail('the proxy did not start listening within 60s', 'see the log lines above');

  const lan = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.family === 'IPv4' && !i.internal) lan.push(i.address);
    }
  }
  const primary = lan[0] || '127.0.0.1';
  process.stdout.write(NL + box([
    kv('local', 'http://127.0.0.1:' + port),
    kv('lan', 'http://' + primary + ':' + port),
    kv('openai base', 'http://' + primary + ':' + port + '/api/v1', c.green),
    kv('models', 'GET /api/models'),
    kv('chat', 'POST /api/chat/completions'),
  ], 'ready') + NL + NL);
  process.stdout.write([
    c.gray('  client    ') + 'base_url = http://' + primary + ':' + port + '/api/v1   api_key = anything',
    c.gray('  browser   ') + minisLabel,
    c.gray('  logs      ') + 'stdout, telemetry lines UISTAT / NATIVE',
    c.gray('  stop      ') + 'Ctrl+C',
    c.gray('  docs      ') + 'README.md · docs/openminis.md · docs/troubleshooting.md',
    ''
  ].join(NL));
})().catch((e) => fail('unexpected: ' + ((e && e.message) || e)));
