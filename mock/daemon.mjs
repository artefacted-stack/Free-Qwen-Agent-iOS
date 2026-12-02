// Mock OpenMinis browser daemon: one long-lived JS context that survives CLI
// invocations, exactly like the WKWebView does on device.
import http from 'node:http';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { createEnvironment, buildChatPage } from './dom.mjs';

const PORT = Number(process.env.MOCK_PORT || 8399);
const NL = String.fromCharCode(10);

const env = createEnvironment();
const scenario = {
  mode: process.env.MOCK_MODE || 'grow',
  answer: process.env.MOCK_ANSWER || 'MOCK_ANSWER',
  old: process.env.MOCK_OLD || 'MOCK_OLD_ANSWER',
  chunkMs: Number(process.env.MOCK_CHUNK_MS || 120),
  chunk: Number(process.env.MOCK_CHUNK || 8),
  startedAt: 0
};
const hangMs = Number(process.env.MOCK_HANG_MS || 0);
// Device case: the app has no browser tab yet, so every action that needs a
// WebView dies with NSURLErrorCancelled (-999) until a tab is created.
const coldStart = /^(1|true|yes|on)$/i.test(String(process.env.MOCK_COLD_START || ''));
const pool = { tabOpen: !coldStart, opens: coldStart ? 0 : 1 };
const CANCELLED = 'The operation couldn\u2019t be completed. (NSURLErrorDomain error -999.)';
// [T-ios-browser-result-tab-id] The app stamps `  tab_id: N` onto the text of
// every tab-contextual result. Reproduce it, or a parser that forgets to strip
// it looks correct here and corrupts credentials on the device.
const stampTab = (obj) => {
  if (!obj || typeof obj.text !== 'string' || obj.text.includes('tab_id:')) return obj;
  const needsNewline = obj.text.length > 0 && !obj.text.endsWith(NL);
  return Object.assign({}, obj, { text: obj.text + (needsNewline ? NL : '') + '  tab_id: 0', tab_id: 0 });
};

function sseChunk(obj) {
  return 'data: ' + JSON.stringify(obj) + NL + NL;
}

class MockXHR {
  constructor() {
    this.readyState = 0;
    this.status = 0;
    this.responseText = '';
    this.listeners = {};
    this.responseType = '';
    this.__url = '';
  }
  open(method, url) { this.__url = String(url); this.readyState = 1; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  removeEventListener() {}
  setRequestHeader() {}
  fire() { for (const fn of (this.listeners.readystatechange || []).slice()) fn({ type: 'readystatechange' }); }
  send(body) {
    const payload = (() => { try { return JSON.parse(body); } catch { return null; } })();
    const answer = String(scenario.answer);
    const pieces = answer.match(/[\s\S]{1,24}/g) || [answer];
    const tools = scenario.mode === 'native_tools';
    const self = this;
    this.status = 200;
    let i = 0;
    const tick = () => {
      if (tools) {
        if (i === 0) {
          self.responseText += sseChunk({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_mock', type: 'function', function: { name: 'get_weather', arguments: '' } }] } }] });
          self.responseText += sseChunk({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"city":"Berlin"}' } }] } }] });
        }
        self.readyState = 4;
        self.responseText += sseChunk({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
        self.fire();
        return;
      }
      if (i < pieces.length) {
        self.readyState = 3;
        self.responseText += sseChunk({ choices: [{ index: 0, delta: { content: pieces[i] } }] });
        i += 1;
        self.fire();
        setTimeout(tick, Math.max(20, scenario.chunkMs / 3));
        return;
      }
      self.readyState = 4;
      self.responseText += 'data: [DONE]' + NL + NL;
      self.fire();
      void payload;
    };
    setTimeout(tick, 60);
  }
}

function rebuild() {
  const built = buildChatPage(env, scenario, Date.now());
  built.button.addEventListener('click', () => {
    if (scenario.startedAt) return;
    scenario.startedAt = Date.now();
    if (scenario.mode === 'native' || scenario.mode === 'native_tools') {
      const xhr = new env.window.XMLHttpRequest();
      xhr.open('POST', '/api/v2/chat/completions');
      xhr.send(JSON.stringify({ model: 'qwen3.7-plus', messages: [{ role: 'user', content: 'mock' }] }));
    }
  });
  return built;
}

env.window.XMLHttpRequest = MockXHR;
env.window.TextDecoder = class { decode(v) { return String(v); } };
const store = { token: process.env.MOCK_TOKEN || 'mock-token' };
env.window.localStorage = {
  getItem: (k) => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); },
  removeItem: (k) => { delete store[k]; },
  clear: () => { for (const k of Object.keys(store)) delete store[k]; }
};
const fakeResponse = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  clone() { return fakeResponse(status, body); }
});
// MOCK_LOAD_FAILS=1: the first API call throws exactly what WebKit throws when
// a fetch starts while the tab is still navigating.
const loadFails = Number(process.env.MOCK_LOAD_FAILS || 0);
const loadFailSeen = new Set();

env.window.fetch = async (url, init) => {
  const u = String(url || '');
  if (loadFails > 0 && !loadFailSeen.has(u) && !/^minis:/.test(u)) {
    loadFailSeen.add(u);
    throw new TypeError('Load failed');
  }
  if (u.indexOf('/chats/new') >= 0) {
    return fakeResponse(200, { success: true, request_id: 'mock-req', data: { id: 'mock-chat-1' } });
  }
  if (u.indexOf('/chat/completions') >= 0) {
    const answer = String(scenario.answer);
    const pieces = answer.match(/[\s\S]{1,24}/g) || [answer];
    let body = '';
    for (const p of pieces) body += 'data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: p } }] }) + NL + NL;
    body += 'data: [DONE]' + NL + NL;
    return fakeResponse(200, body);
  }
  return fakeResponse(200, { success: true, data: {} });
};
env.window.setTimeout = setTimeout;
env.window.setInterval = setInterval;
env.window.clearTimeout = clearTimeout;
env.window.clearInterval = clearInterval;

const sandbox = {
  window: env.window,
  document: env.document,
  location: env.window.location,
  XMLHttpRequest: MockXHR,
  localStorage: env.window.localStorage,
  crypto: { randomUUID: () => crypto.randomUUID() },
  Event: env.window.Event,
  TextDecoder: env.window.TextDecoder,
  fetch: env.window.fetch,
  setTimeout, setInterval, clearTimeout, clearInterval,
  console, JSON, Math, Date, Object, Array, String, Number, Boolean, Error, Promise, RegExp
};
sandbox.globalThis = sandbox;
const context = vm.createContext(sandbox);

rebuild();

async function executeScript(script) {
  rebuild();
  const ticker = setInterval(rebuild, 50);
  const body = '(async function () {' + NL + script + NL + '})()';
  const timeout = Number(process.env.MOCK_EXEC_TIMEOUT || 45000);
  let timer = null;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('JS_TIMEOUT')), timeout);
  });
  try {
    const value = await Promise.race([vm.runInContext(body, context, { timeout }), guard]);
    const text = typeof value === 'string' ? value : JSON.stringify(value === undefined ? null : value);
    return { ok: true, text, page_url: env.window.location.href };
  } finally {
    if (timer) clearTimeout(timer);
    clearInterval(ticker);
  }
}

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', async () => {
    let input = {};
    try { input = JSON.parse(raw || '{}'); } catch { input = {}; }
    const action = String(input.action || '');
    const reply = (obj, code) => {
      res.writeHead(code || 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    try {
      if (hangMs && action === 'execute_js') {
        await new Promise((r) => setTimeout(r, hangMs));
      }
      if (action === '__ping') {
        return reply({ ok: true, text: 'noop:__ping', nonce: String(process.env.MOCK_NONCE || '') });
      }
      if (!pool.tabOpen && action !== 'list_tabs' && action !== 'new_tab') {
        return reply({ ok: false, error: { code: 'internal_error', message: CANCELLED } });
      }
      if (action === 'execute_js') {
        const out = await executeScript(String(input.script || ''));
        return reply(stampTab(out));
      }
      if (action === 'navigate') {
        env.window.location.href = String(input.url || 'about:blank');
        scenario.startedAt = 0;
        rebuild();
        return reply(stampTab({ ok: true, text: 'navigated to ' + env.window.location.href, page_url: env.window.location.href }));
      }
      if (action === 'list_tabs') {
        // Same human-readable format the app returns (1.16): tab lines are
        // `Tab <id>: <title> — <url><marker>`.
        if (!pool.tabOpen) return reply({ ok: true, text: 'No tabs open.' });
        const url = env.window.location.href;
        const blank = url === 'about:blank' || !url;
        const title = /qwen\.ai/.test(url) ? 'Qwen' : '(untitled)';
        const shown = blank ? '(blank)' : url;
        // Every new_tab is a real tab: reporting them all is what catches a
        // login flow that opens a second one by mistake.
        const lines = ['Open tabs:'];
        for (let i = 0; i < Math.max(1, pool.opens); i++) {
          lines.push('  Tab ' + i + ': ' + title + ' \u2014 ' + shown + (i === pool.opens - 1 ? ' *' : ''));
        }
        return reply({ ok: true, text: lines.join(NL) });
      }
      if (action === 'get_page_info') {
        return reply({ ok: true, text: 'url: ' + env.window.location.href + ' title: mock', page_url: env.window.location.href });
      }
      if (action === 'new_tab') {
        pool.tabOpen = true;
        pool.opens += 1;
        const url = String(input.url || 'about:blank');
        env.window.location.href = url;
        scenario.startedAt = 0;
        rebuild();
        // Same wording the app uses, so parsers cannot silently drift.
        return reply({
          ok: true,
          text: 'Opened new tab 0 at ' + url + '. You now have 1 tab(s). Use tab_id: 0 to target this tab.',
          tab_id: 0,
          page_url: url
        });
      }
      if (action === 'close_tab') {
        pool.tabOpen = false;
        pool.opens = 0;
        env.window.location.href = 'about:blank';
        scenario.startedAt = 0;
        rebuild();
        return reply({ ok: true, text: 'closed' });
      }
      return reply({ ok: true, text: 'noop:' + action });
    } catch (e) {
      const msg = String((e && e.message) || e);
      req.destroy();
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: { code: msg === 'JS_TIMEOUT' ? 'JavaScript timed out after 45s' : 'MOCK_FAIL', message: msg } }));
    }
  });
});

server.listen(PORT, '127.0.0.1', () => {
  if (process.env.MOCK_VERBOSE) process.stdout.write('mock-daemon listening ' + PORT + NL);
});
