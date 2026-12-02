// Browser backend: the OpenMinis WKWebView, driven through `minis-browser-use`.
// No puppeteer, no Chromium, no CDP — the page IS the app browser the user is
// already logged into, which is why risk control never fires.
import { logInfo, logWarn } from '../logger/index.js';
import { CHAT_PAGE_URL } from '../config.js';
import { cleanToken } from '../utils/token.js';
import { MinisError, action, evalJs, health, listTabs, openTab, preferredTab, setPreferredTab, tabs as listOpenTabs } from './minis.mjs';

export let isAuthenticated = false;
let contextInstance = null;

// The one tab the proxy is allowed to create. The app releases tabs when the
// process that used them exits, so a later process has to recognise — and if
// needed re-open — exactly this tab instead of piling up new ones.
let ownTabId = null;
let ownTabUrl = CHAT_PAGE_URL;
// Tab id whose page is known to be loaded. A fetch started while the tab is
// still navigating is aborted by WebKit and surfaces as "TypeError: Load failed".
let readyTabId = null;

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

// Picks the tab every call lands on. When the app released the tabs of an
// earlier process there is nothing left to drive, so with MINIS_AUTO_TAB on the
// proxy re-opens its single tab instead of failing a chat request.
function ensureDrivable() {
  const pinned = preferredTab();
  if (pinned != null) return pinned;

  if (ownTabId != null) {
    setPreferredTab(ownTabId);
    return ownTabId;
  }

  const open = listOpenTabs();
  const chosen = open.find((tab) => QWEN_TAB.test(String((tab && tab.url) || ''))) || open[0] || null;
  if (chosen) {
    setPreferredTab(chosen.id);
    return chosen.id;
  }

  if (autoTab()) {
    const created = ensureQwenTab();
    if (created.tab && created.tab.id != null) return created.tab.id;
  }

  throw new MinisError('NO_TAB', 'в OpenMinis нет открытых вкладок — открой браузер в этом чате и зайди на chat.qwen.ai');
}

// The pinned id outlives the tab it points at: the app drops tabs when the
// process that used them exits, and every later call then fails with -999. This
// recognises that shape so the call can be retried on a fresh tab.
function isStaleTabError(error) {
  const message = String((error && error.message) || error);
  return /-999|NSURLErrorCancelled|no tabs|no such tab|tab not found|stale|closed|replaced/i.test(message);
}

function forgetTab() {
  setPreferredTab(null);
  ownTabId = null;
  readyTabId = null;
}

// Waits until the pinned tab has a live Qwen document. Without this the first
// request after a tab is created races the navigation and dies with
// "TypeError: Load failed" instead of reaching the server.
async function waitForPageReady(timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    const target = preferredTab();
    if (target == null) return null;
    const state = pageState();
    if (state && QWEN_TAB.test(state.url) && state.ready !== 'loading') {
      readyTabId = target;
      if (last !== state.url) logInfo('OpenMinis: страница готова (' + shortUrl(state.url) + ')');
      return state;
    }
    last = state ? state.url : null;
    await sleep(400);
  }
  return null;
}

// Runs a script in the pinned tab; if that tab is gone, pins a live one (opening
// it when allowed) and retries once.
async function evaluateInTab(script) {
  ensureDrivable();
  if (readyTabId !== preferredTab()) await waitForPageReady();
  try {
    return evalJs(script, { timeoutMs: 30000 });
  } catch (error) {
    if (!isStaleTabError(error)) throw error;
    logWarn('OpenMinis: вкладка пропала (' + String((error && error.message) || error).slice(0, 60) + '), беру/создаю заново');
    forgetTab();
    ensureDrivable();
    await waitForPageReady();
    return evalJs(script, { timeoutMs: 30000 });
  }
}

function createMinisPage(meta) {
  let closed = false;
  const page = {
    kind: 'minis',
    meta: meta || {},
    // Navigation is the user's job now: going anywhere would move their tab and
    // on a cold pool it dies with NSURLErrorCancelled (-999). The proxy only
    // reads, so goto just pins the tab it found.
    async goto() {
      closed = false;
      ensureDrivable();
      return null;
    },
    async reload() {
      ensureDrivable();
      return null;
    },
    async evaluate(fn, arg) {
      return await evaluateInTab(buildEvalScript(fn, arg));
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

// Reads whatever the page keeps the session in: `localStorage.token`, any JWT
// looking value in local storage, or a `token` cookie. The proxy has no idea
// which one this Qwen build uses, so it takes the first that looks like a token.
const SESSION_PROBE = [
  'const out = { token: "", where: "", url: location.href, input: false };',
  'try { out.input = !!document.querySelector("textarea"); } catch (e) {}',
  'try { const t = localStorage.getItem("token"); if (t) { out.token = String(t); out.where = "localStorage.token"; } } catch (e) {}',
  'if (!out.token) {',
  '  try {',
  '    for (let i = 0; i < localStorage.length; i++) {',
  '      const key = localStorage.key(i);',
  '      const value = String(localStorage.getItem(key) || "");',
  '      if (/^ey[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\./.test(value)) { out.token = value; out.where = "localStorage." + key; break; }',
  '    }',
  '  } catch (e) {}',
  '}',
  'if (!out.token) {',
  '  try {',
  '    const m = String(document.cookie || "").match(/(?:^|;\\s*)token=([^;]+)/);',
  '    if (m) { out.token = decodeURIComponent(m[1]); out.where = "cookie.token"; }',
  '  } catch (e) {}',
  '}',
  'return JSON.stringify(out);'
].join(String.fromCharCode(10));

const QWEN_TAB = /^https?:\/\/([a-z0-9-]+\.)*qwen\.ai(?:[/:?#]|$)/i;

// What the tab is actually showing. The app presents the browser as a SwiftUI
// sheet inside the chat, so a tab created from the shell is invisible until the
// user opens that sheet — saying "log in" without saying "where" is useless.
const PAGE_STATE = [
  'const area = document.querySelector("textarea");',
  'const password = !!document.querySelector("input[type=password]");',
  'const signin = /\\/auth|signin|login/i.test(String(location.pathname || "") + String(location.search || ""));',
  'return JSON.stringify({ url: location.href, title: document.title, ready: document.readyState, input: !!area, password: password, signin: signin });'
].join(String.fromCharCode(10));

function unwrap(value) {
  let depth = 0;
  let current = value;
  while (typeof current === 'string' && depth < 3) {
    const text = current.trim();
    if (!text || (text[0] !== '{' && text[0] !== '"')) break;
    try {
      current = JSON.parse(text);
    } catch {
      break;
    }
    depth += 1;
  }
  return current && typeof current === 'object' ? current : null;
}

function tabIdOf(tab) {
  if (!tab || typeof tab !== 'object') return undefined;
  const id = tab.tab_id ?? tab.tabId ?? tab.id;
  const num = Number(id);
  return Number.isFinite(num) ? num : undefined;
}

// Every tab the app is willing to drive that points at Qwen. The proxy never
// opens or navigates anything itself: the user keeps their tab, we only read.
export function qwenTabs() {
  return listOpenTabs()
    .filter((tab) => QWEN_TAB.test(String((tab && tab.url) || '')))
    .map((tab) => ({ id: tabIdOf(tab), url: String(tab.url || '') }));
}

function probeTab(tabId) {
  try {
    const data = unwrap(evalJs(SESSION_PROBE, { tabId, timeoutMs: 20000 }));
    if (!data) return null;
    return {
      tabId,
      url: String(data.url || ''),
      where: String(data.where || ''),
      token: cleanToken(data.token),
      input: !!data.input
    };
  } catch {
    return null;
  }
}

function readSession(tabId) {
  try {
    const data = unwrap(evalJs(SESSION_PROBE, { tabId, timeoutMs: 20000 }));
    if (!data) return null;
    const token = String(data.token || '');
    if (token.length <= 20) return null;
    return { token, where: String(data.where || ''), url: String(data.url || ''), input: !!data.input, tabId };
  } catch {
    return null;
  }
}

// Looks for a Qwen session across all open tabs, not just the active one.
// The current tab is probed first: that is one call and covers the common case
// where the user is simply sitting on chat.qwen.ai.
// Opens (or reuses) exactly one Qwen tab. The app releases tabs when the
// process that used them exits, so this is idempotent: while the tab we made is
// alive it is reused, and only a dead one is replaced.
export function ensureQwenTab(url = CHAT_PAGE_URL) {
  ownTabUrl = String(url || CHAT_PAGE_URL);

  if (ownTabId != null) {
    const mine = probeTab(ownTabId);
    if (mine) {
      setPreferredTab(ownTabId);
      return { tab: { id: ownTabId, url: mine.url }, created: false, text: '' };
    }
    ownTabId = null;
  }

  const open = listOpenTabs();
  const existing = open.filter((tab) => QWEN_TAB.test(String((tab && tab.url) || '')));
  if (existing.length) {
    const pick = existing.find((tab) => tab.active) || existing[0];
    setPreferredTab(pick.id);
    ownTabId = Number(pick.id);
    return { tab: pick, created: false, text: '' };
  }

  const opened = openTab(ownTabUrl);
  const after = listOpenTabs();
  const fresh = (opened.id != null ? after.find((tab) => tab.id === opened.id) : null)
    || after.find((tab) => QWEN_TAB.test(String((tab && tab.url) || '')))
    || null;
  const id = opened.id != null ? opened.id : (fresh ? fresh.id : null);
  if (id != null) {
    ownTabId = Number(id);
    setPreferredTab(ownTabId);
  }
  logInfo('OpenMinis: создал вкладку ' + shortUrl(ownTabUrl) + (id != null ? ' (tab ' + id + ')' : ''));
  return { tab: fresh || (id != null ? { id, url: ownTabUrl } : null), created: true, text: opened.text };
}

export function findQwenSession() {
  const listed = listOpenTabs();
  const tried = new Set();

  const attempt = (id) => {
    const key = String(id == null ? 'current' : id);
    if (tried.has(key)) return null;
    tried.add(key);
    const probe = probeTab(id);
    if (!probe) return null;
    if (probe.token && QWEN_TAB.test(probe.url)) {
      if (id != null) setPreferredTab(id);
      return probe;
    }
    return null;
  };

  // Tabs we already know about first: the one we created, the pinned one, then
  // any tab the app lists on Qwen, then whatever the app considers selected.
  const own = attempt(preferredTab());
  if (own) return own;
  const mine = attempt(ownTabId);
  if (mine) return mine;
  for (const tab of listed) {
    if (!QWEN_TAB.test(String((tab && tab.url) || ''))) continue;
    const found = attempt(tab.id);
    if (found) return found;
  }
  if (listed.length) {
    const found = attempt(listed.find((tab) => tab.active) ? listed.find((tab) => tab.active).id : listed[0].id);
    if (found) return found;
  }
  if (!listed.length && ownTabId == null && preferredTab() == null) return null;
  const current = attempt(undefined);
  return current || null;
}

// Read-only snapshot of the page in the preferred tab.
export function pageState() {
  if (preferredTab() == null && ownTabId == null && !listOpenTabs().length) return null;
  try {
    const value = unwrap(evalJs(PAGE_STATE, { timeoutMs: 15000 }));
    if (!value || !value.url) return null;
    return {
      url: String(value.url),
      title: String(value.title || ''),
      ready: String(value.ready || ''),
      input: !!value.input,
      password: !!value.password,
      signin: !!value.signin
    };
  } catch {
    return null;
  }
}

function shortUrl(url) {
  return String(url || '').replace(/^https?:\/\//, '').slice(0, 60);
}

function autoTab() {
  return String(process.env.MINIS_AUTO_TAB || '1') !== '0';
}

function announceIdle() {
  const seen = listOpenTabs();
  if (seen.length) {
    logWarn('OpenMinis: вижу ' + seen.length + ' вкладк(и), но ни одна не на Qwen:');
    for (const tab of seen.slice(0, 5)) logWarn('  · Tab ' + tab.id + ': ' + shortUrl(tab.url || 'about:blank'));
  } else {
    logWarn('OpenMinis: приложение не отдало ни одной вкладки');
  }
  logWarn('  1. открой браузер именно в ЭТОМ чате (где запущен терминал) и перейди на https://chat.qwen.ai');
  logWarn('  2. войди в аккаунт (это твой обычный вход в Qwen)');
  logWarn('  3. вернись в терминал — токен подхватится сам, перезапуск не нужен');
}

async function waitForTab(timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let reported = 0;
  while (Date.now() < deadline) {
    const session = findQwenSession();
    if (session) {
      logInfo('OpenMinis: нашёл вкладку Qwen (' + shortUrl(session.url) + '), токен в ' + (session.where || 'localStorage'));
      return session;
    }
    const waited = Math.round((timeoutMs - Math.max(0, deadline - Date.now())) / 1000);
    if (waited - reported >= 15) {
      reported = waited;
      logInfo('OpenMinis: ' + label + ' — жду открытую вкладку Qwen… ' + waited + ' с');
    }
    await sleep(2000);
  }
  return null;
}

// Startup: never navigates. If the user already has a Qwen tab we use it, and if
// not we say so plainly and give them a window to open one.
export async function initBrowser(options = {}) {
  const announce = !options || options.announce !== false;
  const h = health();
  if (!h.ok) {
    logWarn('minis-browser-use недоступен: ' + (h.message || h.code));
    logWarn('нужен запущенный OpenMinis (>= 1.14) с открытой вкладкой браузера');
    return false;
  }
  setAuthenticationStatus(true);
  createContext();
  const known = Array.isArray(h.tabs) ? h.tabs : [];
  const qwenCount = known.filter((tab) => QWEN_TAB.test(String((tab && tab.url) || ''))).length;
  logInfo('OpenMinis: вкладок ' + known.length + ' (Qwen: ' + qwenCount + '), транспорт — WKWebView');

  // Start listening immediately: a missing tab is a message, not a reason to
  // block boot. When allowed, the proxy opens the tab itself so the user only
  // has to sign in.
  const session = findQwenSession();
  if (session) {
    logInfo('OpenMinis: вкладка Qwen готова (' + shortUrl(session.url) + ')');
    return true;
  }

  if (autoTab()) {
    try {
      ensureQwenTab();
      if (announce) explainWhere();
    } catch (error) {
      logWarn('OpenMinis: не удалось открыть вкладку: ' + ((error && error.message) || error));
      if (announce) announceIdle();
    }
  } else if (announce) {
    announceIdle();
  }
  return true;
}

// The app shows the browser as a sheet inside the chat; nothing in the shell can
// raise it. So the only honest instruction is where the tab became visible.
function explainWhere() {
  logWarn('OpenMinis: вкладку chat.qwen.ai создал, но из терминала браузер не показать');
  logWarn('  открой браузер кнопкой в этом чате — вкладка уже там, войди в Qwen');
  logWarn('  токен заберу сам, как только вход появится (ничего перезапускать не нужно)');
}

// Login: open a Qwen tab once, let the user sign in, then read the session from
// that tab. If the tab disappears (app reclaimed it) it is opened again, but at
// most once every 30s so a failing app cannot spawn tabs in a loop.
export async function waitForLogin(timeoutMs = 600000) {
  const deadline = Date.now() + timeoutMs;
  let lastReport = 0;
  let lastUrl = '';
  let opened = false;
  let nextOpenAt = 0;
  let refused = false;

  // At most one tab, and only when there is nothing to read yet.
  const openOnce = () => {
    if (!autoTab() || refused || Date.now() < nextOpenAt) return;
    nextOpenAt = Date.now() + 30000;
    try {
      const made = ensureQwenTab();
      if (made.created && !opened) {
        opened = true;
        explainWhere();
        logInfo('OpenMinis: жду до ' + Math.round(timeoutMs / 60000) + ' мин');
      } else if (!opened) {
        opened = true;
      }
    } catch (error) {
      const message = String((error && error.message) || error);
      logWarn('OpenMinis: вкладку открыть не вышло: ' + message);
      if (/tab limit|Maximum of|quota/i.test(message)) {
        refused = true;
        logWarn('OpenMinis: лимит вкладок в приложении — закрой лишнюю вкладку и перезапусти login');
      }
    }
  };

  if (!findQwenSession()) openOnce();

  while (Date.now() < deadline) {
    const session = findQwenSession();
    if (session) {
      logInfo('OpenMinis: токен получен (' + (session.where || 'localStorage') + ')');
      return cleanToken(session.token);
    }

    // The app drops tabs when the process that used them exits; re-open ours
    // instead of waiting on a tab that no longer exists.
    const state = pageState();
    if (!state) openOnce();

    if (state && state.url !== lastUrl) {
      lastUrl = state.url;
      if (state.signin || state.password) logWarn('OpenMinis: вкладка на странице входа Qwen — нужен логин (' + shortUrl(state.url) + ')');
      else if (state.input) logInfo('OpenMinis: страница чата загружена, жду токен (' + shortUrl(state.url) + ')');
      else logInfo('OpenMinis: вкладка грузится: ' + shortUrl(state.url) + ' [' + (state.ready || '?') + ']');
    }

    const waited = Math.round((timeoutMs - Math.max(0, deadline - Date.now())) / 1000);
    if (waited - lastReport >= 15) {
      lastReport = waited;
      logInfo('OpenMinis: жду вход в Qwen… ' + waited + ' с');
    }
    await sleep(2000);
  }

  if (!opened && !findQwenSession()) announceIdle();
  logWarn('OpenMinis: токен не появился за ' + Math.round(timeoutMs / 1000) + ' с');
  logWarn('  открой браузер кнопкой в этом чате, зайди на chat.qwen.ai и повтори: npm run login');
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
