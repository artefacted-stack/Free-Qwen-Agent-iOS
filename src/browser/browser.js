// Browser backend: the OpenMinis WKWebView, driven through `minis-browser-use`.
// No puppeteer, no Chromium, no CDP — the page IS the app browser the user is
// already logged into, which is why risk control never fires.
import { logInfo, logWarn } from '../logger/index.js';
import { CHAT_PAGE_URL, PAGE_TIMEOUT } from '../config.js';
import { action, evalJs, health, listTabs, navigate, openVisibleTab, pageInfo, tabs as listOpenTabs } from './minis.mjs';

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

const CHAT_PROBE = 'const a = document.querySelector("textarea"); return JSON.stringify({ok: !!a, url: location.href});';
const TOKEN_PROBE = 'return localStorage.getItem("token") || "";';

function pageReady() {
  try {
    const probe = evalJs(CHAT_PROBE, { timeoutMs: 20000 });
    return probe && probe.ok ? probe : null;
  } catch {
    return null;
  }
}

// Brings an actual tab to the front before anything is driven. `navigate` on an
// empty pool is what fails with NSURLErrorCancelled (-999): the app has no
// WebView yet, so the load is cancelled before it starts.
export async function initBrowser(forceVisible = false) {
  const h = health();
  if (!h.ok) {
    logWarn('minis-browser-use недоступен: ' + (h.message || h.code));
    logWarn('нужен запущенный OpenMinis (>= 1.14) с открытой вкладкой браузера');
    return false;
  }
  setAuthenticationStatus(true);
  createContext();
  const known = Array.isArray(h.tabs) ? h.tabs : [];
  logInfo('OpenMinis: вкладок ' + known.length + ', транспорт — WKWebView');

  let probe = pageReady();
  if (probe) {
    logInfo('OpenMinis: страница чата готова (' + String(probe.url || '').slice(0, 60) + ')');
    return true;
  }

  if (forceVisible || !known.length) {
    logInfo('OpenMinis: открываю вкладку на переднем плане — ' + CHAT_PAGE_URL);
  } else {
    logInfo('OpenMinis: открываю ' + CHAT_PAGE_URL);
  }
  try {
    const opened = openVisibleTab(CHAT_PAGE_URL);
    if (opened && opened.opened) logInfo('OpenMinis: вкладка создана, вкладок сейчас ' + listOpenTabs().length);
  } catch (error) {
    logWarn('OpenMinis: не удалось открыть вкладку: ' + ((error && error.message) || error));
  }

  const deadline = Date.now() + Math.min(PAGE_TIMEOUT, 60000);
  let reopened = false;
  while (Date.now() < deadline) {
    await sleep(700);
    probe = pageReady();
    if (probe) {
      logInfo('OpenMinis: страница чата готова (' + String(probe.url || '').slice(0, 60) + ')');
      return true;
    }
    if (!reopened && Date.now() > deadline - 40000) {
      reopened = true;
      try { openVisibleTab(CHAT_PAGE_URL); } catch { /* still loading */ }
    }
  }

  logWarn('OpenMinis: поле ввода не найдено — откройте вкладку браузера в приложении и войдите в Qwen');
  return true;
}

// Login helper: the user signs in in the visible tab, so the proxy waits for
// the token instead of reading it once and giving up after two seconds.
export async function waitForLogin(timeoutMs = 300000) {
  const deadline = Date.now() + timeoutMs;
  let lastReport = 0;
  let failures = 0;
  let reopened = false;

  while (Date.now() < deadline) {
    let token = '';
    try {
      const value = evalJs(TOKEN_PROBE, { timeoutMs: 20000 });
      token = typeof value === 'string' ? value.trim() : '';
      failures = 0;
    } catch (error) {
      failures += 1;
      if (!reopened && failures >= 2) {
        reopened = true;
        logWarn('OpenMinis: вкладка не отвечает (' + ((error && error.message) || error).toString().slice(0, 80) + '), переоткрываю');
        try { openVisibleTab(CHAT_PAGE_URL); } catch { /* the app owns the retry */ }
      }
    }

    if (token.length > 20) {
      logInfo('OpenMinis: вход выполнен, токен получен');
      return token;
    }

    const waited = Math.round((timeoutMs - (deadline - Date.now())) / 1000);
    if (waited - lastReport >= 15) {
      lastReport = waited;
      logInfo('OpenMinis: жду вход в Qwen в открытой вкладке… ' + waited + ' с');
    }
    await sleep(3000);
  }

  return null;
}

export async function restartBrowserInHeadlessMode() {
  return true;
}

export async function shutdownBrowser() {
  contextInstance = null;
  return true;
}

export { listTabs };
