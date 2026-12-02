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

const engineMajor = Number((process.versions.node.split('.')[1] || '0'));
if (nodeMajor === 18 && engineMajor < 17) fail('Node ' + process.versions.node + ' is too old', 'need Node 18.17 or newer');

const tokensFile = path.resolve(ROOT, process.env.SESSION_DIR || 'session', 'tokens.json');
const readTokens = () => {
  try { return JSON.parse(fs.readFileSync(tokensFile, 'utf8')); } catch { return []; }
};
const isLive = (t) => !t.invalid && (!t.resetAt || new Date(t.resetAt).getTime() <= Date.now());
const tokens = readTokens();
const live = tokens.filter(isLive);

const { health } = await import('../src/browser/minis.mjs');
const minis = health();
const tabList = Array.isArray(minis.tabs) ? minis.tabs : [];
const tabCount = tabList.length;
const qwenCount = tabList.filter((tab) => /qwen\.ai/i.test(String((tab && tab.url) || ''))).length;
const cliLabel = process.env.MINIS_BROWSER_CLI ? path.basename(process.env.MINIS_BROWSER_CLI) : 'minis-browser-use';
const minisLabel = minis.ok
  ? cliLabel + ' · ' + tabCount + ' tab(s)' + (tabCount ? ', Qwen: ' + qwenCount : '')
  : 'unavailable (' + (minis.code || 'error') + ')';

// The preflight snapshot is taken before login, so the ready panel asks again —
// otherwise it says '0 tab(s)' while two tabs are open.
const tabsLabelNow = () => {
  try {
    const now = health();
    if (!now.ok) return 'unavailable (' + (now.code || 'error') + ')';
    const list = Array.isArray(now.tabs) ? now.tabs : [];
    const qwen = list.filter((tab) => /qwen\.ai/i.test(String((tab && tab.url) || ''))).length;
    return cliLabel + ' · ' + list.length + ' tab(s)' + (list.length ? ', Qwen: ' + qwen : '');
  } catch {
    return cliLabel;
  }
};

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

const runScript = (flag) => new Promise((resolve) => {
  const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'auth.js'), flag], { cwd: ROOT, stdio: 'inherit' });
  child.on('exit', (code) => resolve(code === 0));
});

const runLogin = () => new Promise((resolve) => {
  process.stdout.write(c.gray('  создам вкладку chat.qwen.ai; браузер открой кнопкой в чате — вкладка уже там, войди и токен заберу сам' + NL + NL));
  const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'auth.js'), '--add'], { cwd: ROOT, stdio: 'inherit' });
  child.on('exit', (code) => resolve(code === 0));
});

const askChoice = (promptText) => new Promise((resolve) => {
  process.stdout.write(promptText);
  let buffer = '';
  const stdin = process.stdin;
  const onData = (chunk) => {
    buffer += String(chunk);
    if (buffer.indexOf(NL) >= 0) {
      stdin.removeListener('data', onData);
      stdin.pause();
      resolve(buffer.split(NL)[0].trim());
    }
  };
  stdin.resume();
  stdin.setEncoding('utf8');
  stdin.on('data', onData);
});

// Interactive menu: 0 is the default action, so `npm start` + Enter boots.
const menu = async () => {
  while (true) {
    const now = readTokens();
    const active = now.filter(isLive);
    const lines = [
      kv('прокси', '0 — старт прокси   (Enter = 0)', c.green),
      kv('аккаунты', String(active.length) + ' активных / ' + now.length + ' всего', active.length ? c.green : c.yellow),
      '',
      c.gray('  1') + '  войти в Qwen (добавить аккаунт)',
      c.gray('  2') + '  перелогинить аккаунт с истёкшим токеном',
      c.gray('  3') + '  удалить аккаунт',
      c.gray('  4') + '  список аккаунтов',
      c.gray('  5') + '  выход'
    ];
    process.stdout.write(box(lines, 'меню') + NL + NL);

    const answer = (await askChoice(c.bold('  выбор [0]: '))) || '0';
    process.stdout.write(NL);

    if (answer === '0') {
      if (!active.length) {
        process.stdout.write(c.yellow('  нет активного аккаунта — сначала вход' + NL + NL));
        await runLogin();
        continue;
      }
      return true;
    }
    if (answer === '1') await runScript('--add');
    else if (answer === '2') await runScript('--relogin');
    else if (answer === '3') await runScript('--remove');
    else if (answer === '4') await runScript('--list');
    else if (answer === '5') {
      process.stdout.write(c.gray('  пока' + NL));
      return false;
    } else {
      process.stdout.write(c.yellow('  нет такого пункта' + NL));
    }
    process.stdout.write(c.gray('  Enter — назад в меню…') + NL);
    await askChoice('');
  }
};

const lanList = () => {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const entry of list || []) {
      if (entry.family === 'IPv4' && !entry.internal) out.push(entry.address);
    }
  }
  return out;
};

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
  const interactive = process.stdin.isTTY && !process.env.NON_INTERACTIVE;

  if (wantLogin) {
    if (!process.stdin.isTTY) fail('login needs a terminal', 'run  npm run login  from an interactive shell');
    const ok = await runLogin();
    const after = readTokens().filter(isLive);
    if (!ok || !after.length) fail('login did not produce an active account', 'rerun:  npm run login');
    process.stdout.write(NL + c.green('  ✓ account ready: ' + after[0].id) + NL + NL);
  } else if (interactive) {
    const go = await menu();
    if (!go || !readTokens().filter(isLive).length) process.exit(0);
    process.stdout.write(NL);
  } else if (!live.length) {
    fail('no active Qwen account', 'run  npm run login  once in an interactive shell');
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

  const local = 'http://127.0.0.1:' + port;
  const base = local + '/api/v1';
  const lan = lanList()[0] || '';
  const lanBase = lan ? 'http://' + lan + ':' + port + '/api/v1' : '';

  const ready = [
    kv('BASE URL', base, c.green),
    kv('api key', 'любой (Bearer anything)'),
    kv('model', 'любой из списка ниже'),
    kv('models', 'GET ' + base + '/models'),
    kv('chat', 'POST ' + base + '/chat/completions'),
    kv('dashboard', local + '/')
  ];
  if (lanBase) ready.splice(1, 0, kv('LAN', lanBase));

  process.stdout.write(NL + box(ready, 'ready') + NL + NL);
  process.stdout.write([
    c.bold('  что вписать в клиент'),
    c.gray('    base_url  ') + base,
    c.gray('    api_key   ') + 'anything',
    c.gray('    model     ') + 'qwen3.7-max   (GET /api/models — полный список)',
    lanBase ? c.gray('    с других устройств  ') + lanBase : ' ',
    ' ',
    c.gray('  browser   ') + tabsLabelNow(),
    c.gray('  logs      ') + 'stdout, telemetry lines UISTAT / NATIVE',
    c.gray('  stop      ') + 'Ctrl+C',
    c.gray('  docs      ') + 'README.md · docs/openminis.md · docs/troubleshooting.md',
    ''
  ].join(NL) + NL);
})().catch((e) => fail('unexpected: ' + ((e && e.message) || e)));
