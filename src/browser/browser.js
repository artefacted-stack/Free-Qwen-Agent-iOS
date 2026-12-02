// Browser backend: the OpenMinis WKWebView, driven through `minis-browser-use`.
// No puppeteer, no Chromium, no CDP — the page IS the app browser the user is
// already logged into, which is why risk control never fires.
import { logInfo, logWarn } from '../logger/index.js';
import { CHAT_PAGE_URL, PAGE_TIMEOUT } from '../config.js';
import { action, evalJs, health, listTabs, navigate, pageInfo } from './minis.mjs';

export let isAuthenticated = false;
let contextInstance = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function toJsonLiteral(value) {
  try {
    return JSON.stringify(value === undefined ? null : value);
  } catch {
    return 'null';
  }
}

// Serializes a puppeteer-style evaluate call into a script OpenMinis can run
// through callAsyncJavaScript (top-level await/return are supported there).
function buildEvalScript(fn, arg) {
  const source = typeof fn === 'function' ? String(fn) : String(fn);
  return [
    'const __arg = ' + toJsonLiteral(arg) + ';',
    'const __out = await (' + source + ')(__arg);',
    'if (typeof __out === "string") return __out;',
    'try { return JSON.stringify(__out === undefined ? null : __out); }',
    'catch (e) { return String(__out); }'
  ].join(String.fromCharCode(10));
}

function createMinisPage(meta) {
  let closed = false;
  const page = {
    kind: 'minis',
    meta: meta || {},
    async goto(url) {
      navigate(String(url));
      closed = false;
      return null;
    },
    async reload() {
      const info = pageInfo();
      const found = String((info && info.text) || '').match(/https?:\/\/[^\s"']+/);
      navigate(found ? found[0] : CHAT_PAGE_URL);
      return null;
    },
    async evaluate(fn, arg) {
      return evalJs(buildEvalScript(fn, arg), { timeoutMs: 30000 });
    },
    // Kept for API compatibility: OpenMinis execute_js returns once, so a
    // "stream" is a single delivery. The chat transport does not use it.
    async evaluateStream(fn, arg, onChunk) {
      const value = await page.evaluate(fn, arg);
      if (typeof onChunk === 'function') {
        try { onChunk(typeof value === 'string' ? value : JSON.stringify(value)); } catch { void 0; }
      }
      return value;
    },
    async setUserAgent() { return null; },
    async setViewport() { return null; },
    async screenshot() { return action('screenshot', {}); },
    async close() { closed = true; return null; },
    isClosed() { return closed; },
    on() { return page; },
    once() { return page; },
    off() { return page; }
  };
  return page;
}

function createContext() {
  if (contextInstance) return contextInstance;
  contextInstance = {
    kind: 'minis',
    async newPage() {
      return createMinisPage({ created: Date.now() });
    },
    pages() { return []; },
    async cookies() { return []; },
    async addCookies() { return null; },
    browser() { return null; },
    async close() { return null; }
  };
  return contextInstance;
}

export function getBrowserContext() {
  return contextInstance;
}

export function setAuthenticationStatus(status) {
  isAuthenticated = !!status;
}

export function getAuthenticationStatus() {
  return isAuthenticated;
}

export async function ensureBrowserConnection() {
  const h = health();
  if (!h.ok) return false;
  return true;
}

export async function initBrowser() {
  const h = health();
  if (!h.ok) {
    logWarn('minis-browser-use недоступен: ' + (h.message || h.code));
    logWarn('нужен запущенный OpenMinis (>= 1.14) с открытой вкладкой браузера');
    return false;
  }
  setAuthenticationStatus(true);
  createContext();
  const tabs = Array.isArray(h.tabs) ? h.tabs : [];
  logInfo('OpenMinis: вкладок ' + tabs.length + ', транспорт — WKWebView');

  let onChat = false;
  try {
    const probe = evalJs('const a = document.querySelector("textarea"); return JSON.stringify({ok: !!a, url: location.href});', { timeoutMs: 20000 });
    onChat = !!(probe && probe.ok);
    if (onChat) logInfo('OpenMinis: страница чата готова (' + String(probe.url || '').slice(0, 60) + ')');
  } catch (e) {
    logWarn('OpenMinis: страница не отвечает: ' + ((e && e.message) || e));
  }

  if (!onChat) {
    logInfo('OpenMinis: открываю ' + CHAT_PAGE_URL);
    navigate(CHAT_PAGE_URL);
    const deadline = Date.now() + Math.min(PAGE_TIMEOUT, 45000);
    while (Date.now() < deadline) {
      await sleep(700);
      try {
        const probe = evalJs('const a = document.querySelector("textarea"); return JSON.stringify({ok: !!a});', { timeoutMs: 20000 });
        if (probe && probe.ok) { onChat = true; break; }
      } catch { /* page still loading */ }
    }
  }

  if (!onChat) {
    logWarn('OpenMinis: поле ввода не найдено — вероятно, требуется вход в Qwen');
    return true;
  }
  return true;
}

export async function restartBrowserInHeadlessMode() {
  return true;
}

export async function shutdownBrowser() {
  contextInstance = null;
  return true;
}

export { listTabs };
