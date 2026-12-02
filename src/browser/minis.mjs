// OpenMinis bridge: every page interaction is one `minis-browser-use` call.
// Contract: minis-browser-use --json '{"action":…}' -> {ok,tool,action,data:{text,…}}
// execute_js runs through callAsyncJavaScript (top-level return/await, 45s bound).
import { spawnSync } from 'node:child_process';

const CLI = process.env.MINIS_BROWSER_CLI || 'minis-browser-use';

// The tab every later call lands on. Without it the app picks `selectedTabId`
// or silently creates a default tab, so a request can drift to a blank page.
let preferredTabId = null;

export function setPreferredTab(id) {
  // Number(null) is 0 — resetting the pin must not silently pin tab 0.
  if (id === null || id === undefined || id === '') {
    preferredTabId = null;
    return;
  }
  const value = Number(id);
  preferredTabId = Number.isFinite(value) ? value : null;
}

export function preferredTab() {
  return preferredTabId;
}
const DEFAULT_TIMEOUT = Number(process.env.MINIS_CALL_TIMEOUT || 50000);
const EVAL_TIMEOUT_CEILING = 44000;

// [T-ios-browser-result-tab-id] The pool appends `  tab_id: <N>` to the text of
// every tab-contextual result, including execute_js. Left in place it corrupts
// JSON payloads and credentials ("Bearer eyJ…  tab_id: 0" is rejected by fetch),
// so the footer is removed at the transport boundary for every action.
const TAB_FOOTER = /\n?\s*tab_id:\s*-?\d+\s*$/;

export function stripTabFooter(value) {
  let text = String(value == null ? '' : value);
  for (let i = 0; i < 3; i++) {
    const next = text.replace(TAB_FOOTER, '');
    if (next === text) break;
    text = next;
  }
  return text;
}

export class MinisError extends Error {
  constructor(code, message, meta) {
    super(message);
    this.name = 'MinisError';
    this.code = code;
    this.meta = meta || {};
  }
}

export function cliName() {
  return CLI;
}

function runOnce(args, timeoutMs) {
  const res = spawnSync(CLI, args, {
    encoding: 'utf8',
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
    maxBuffer: 32 * 1024 * 1024
  });
  if (res.error) {
    if (res.error.code === 'ETIMEDOUT') throw new MinisError('CLI_TIMEOUT', CLI + ' did not answer in ' + timeoutMs + 'ms');
    if (res.error.code === 'ENOENT') throw new MinisError('CLI_MISSING', CLI + ' not found — is the OpenMinis shell mounted?');
    throw new MinisError('CLI_FAILED', String(res.error.message || res.error));
  }
  const out = String(res.stdout || '').trim();
  if (!out) {
    const err = String(res.stderr || '').trim();
    throw new MinisError('CLI_EMPTY', err || (CLI + ' printed nothing (exit ' + res.status + ')'));
  }
  let env = null;
  try {
    env = JSON.parse(out);
  } catch {
    const at = out.indexOf('{');
    try { env = JSON.parse(out.slice(at)); } catch { throw new MinisError('CLI_BAD_JSON', out.slice(0, 300)); }
  }
  if (env && env.ok === false) {
    const e = env.error || {};
    throw new MinisError('CLI_ERROR_' + String(e.code || 'unknown'), String(e.message || 'browser action failed'), { action: env.action });
  }
  const data = (env && env.data) || {};
  if (typeof data.text === 'string') data.text = stripTabFooter(data.text);
  return data;
}

// Sync backoff without a timer: spawnSync blocks the loop anyway.
function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    /* no SharedArrayBuffer — retry right away */
  }
}

// NSURLErrorCancelled (-999) is what WKWebView returns when a load is
// superseded — usually because the tab was still opening. One retry lands on a
// ready WebView, so navigation is worth a second attempt.
function isCancelled(error) {
  return /-999|NSURLErrorCancelled|cancelled|canceled|superseded/i.test(String((error && error.message) || ''));
}

// #245: a wedged tab pool makes calls hang; the app reclaims the tab and the
// retry lands on a fresh WebView, so one transparent retry is worth it.
const TABLESS_ACTIONS = new Set(['list_tabs', 'new_tab', 'close_tab', 'get_cookies', 'set_cookies']);

export function action(name, params, opts = {}) {
  const merged = Object.assign({ action: name }, params || {});
  if (merged.tab_id == null && preferredTabId != null && !TABLESS_ACTIONS.has(name)) {
    merged.tab_id = preferredTabId;
  }
  const payload = JSON.stringify(merged);
  const timeoutMs = Math.min(Number(opts.timeoutMs || DEFAULT_TIMEOUT), EVAL_TIMEOUT_CEILING + 5000);
  const retriable = name === 'execute_js' || name === 'navigate' || name === 'new_tab';
  const attempts = retriable ? 3 : 1;
  let lastErr = null;
  for (let i = 0; i < attempts; i++) {
    try {
      return runOnce(['--json', payload], timeoutMs);
    } catch (e) {
      lastErr = e;
      const recoverable = e.code === 'CLI_TIMEOUT' || isCancelled(e) || /stuck action|replaced|list_tabs/i.test(String(e.message));
      if (!recoverable || i === attempts - 1) break;
      sleepSync(500 + i * 700);
    }
  }
  throw lastErr;
}

export function evalJs(script, opts = {}) {
  const params = { action: 'execute_js', script: String(script) };
  if (opts.tabId != null) params.tab_id = Number(opts.tabId);
  const data = action('execute_js', params, { timeoutMs: opts.timeoutMs });
  const text = data && typeof data.text === 'string' ? data.text : '';
  if (!text) return null;
  try { return JSON.parse(text); } catch { return text; }
}

// OpenMinis 1.16 answers list_tabs with human text, not JSON:
//   Open tabs:
//     Tab 0: Qwen — https://chat.qwen.ai/ *        (* = selected tab)
//   ...or "No tabs open." / "You have no tabs yet (limit 2 per agent)...".
// Parsing it as an array is why the pool always looked empty, so the text
// format is the primary path and JSON stays as a fallback for older builds.
const TAB_LINE = /^\s*Tab\s+(\d+):\s*(.*)$/;
const TAB_SEPARATOR = ' \u2014 ';

function cleanTabUrl(value) {
  return String(value || '')
    .replace(/\s*\*\s*$/, '')
    .replace(/\s*\[agent [^\]]*\]\s*$/, '')
    .trim();
}

export function parseTabs(raw) {
  const text = String(raw == null ? '' : raw);
  if (!text.trim()) return [];
  const head = text.trim();
  if (head[0] === '[' || head[0] === '{') {
    try {
      const parsed = JSON.parse(head);
      const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.tabs) ? parsed.tabs : []);
      return list.map((tab) => ({
        id: Number(tab && (tab.id ?? tab.tab_id ?? tab.tabId)),
        title: String((tab && tab.title) || ''),
        url: cleanTabUrl(tab && tab.url),
        active: !!(tab && tab.active)
      })).filter((tab) => Number.isFinite(tab.id));
    } catch {
      /* fall through to the text format */
    }
  }
  const tabs = [];
  for (const line of text.split(/\r?\n/)) {
    const match = TAB_LINE.exec(line);
    if (!match) continue;
    const rest = match[2].trim();
    const active = /\*\s*$/.test(rest);
    const cut = rest.lastIndexOf(TAB_SEPARATOR);
    const title = cut >= 0 ? rest.slice(0, cut).trim() : '';
    const url = cleanTabUrl(cut >= 0 ? rest.slice(cut + TAB_SEPARATOR.length) : rest);
    tabs.push({ id: Number(match[1]), title, url: url === '(blank)' ? 'about:blank' : url, active });
  }
  return tabs;
}

export function listTabsRaw() {
  const data = action('list_tabs', {});
  return data && typeof data.text === 'string' ? data.text : '';
}

export function listTabs() {
  const raw = listTabsRaw();
  if (process.env.MINIS_DEBUG === '1') {
    process.stderr.write('MINIS list_tabs raw: ' + JSON.stringify(raw) + String.fromCharCode(10));
  }
  return parseTabs(raw);
}

export function navigate(url, opts = {}) {
  const params = { action: 'navigate', url: String(url) };
  if (opts.tabId != null) params.tab_id = Number(opts.tabId);
  return action('navigate', params, { timeoutMs: opts.timeoutMs || 60000 });
}

export function newTab(url) {
  return action('new_tab', url ? { url } : {});
}

// Tabs the app is willing to drive. list_tabs may fail while the app is busy,
// so a failure is "no tabs", not an exception.
export function tabs() {
  try {
    const list = listTabs();
    return Array.isArray(list) ? list : [];
  } catch (e) {
    if (process.env.MINIS_DEBUG === '1') {
      process.stderr.write('MINIS list_tabs failed: ' + String((e && e.message) || e) + String.fromCharCode(10));
    }
    return [];
  }
}

// Opens a real, visible tab with the URL already loading (`new_tab --url`).
// The app answers "Opened new tab 3 at https://… Use tab_id: 3" and stamps
// tab_id in data, so the id comes from either place and is pinned right away.
export function openTab(url) {
  const target = String(url || 'https://chat.qwen.ai/');
  const data = newTab(target);
  const text = String((data && data.text) || '');
  const stamped = data && (data.tab_id ?? data.tabId);
  let id = Number.isFinite(Number(stamped)) ? Number(stamped) : null;
  if (id == null) {
    const match = /Opened new tab\s+(\d+)/i.exec(text) || /tab_id:\s*(\d+)/i.exec(text);
    if (match) id = Number(match[1]);
  }
  if (id != null) setPreferredTab(id);
  if (process.env.MINIS_DEBUG === '1') {
    process.stderr.write('MINIS new_tab raw: ' + JSON.stringify(text) + String.fromCharCode(10));
  }
  return { id, text };
}

export function pageInfo() {
  return action('get_page_info', {});
}

export function health() {
  try {
    const tabs = listTabs();
    return { ok: true, tabs };
  } catch (e) {
    return { ok: false, code: e.code, message: e.message };
  }
}

// Page adapter handed to the transport. Same surface the puppeteer build had,
// so the orchestration code stays transport-agnostic.
export function createPage(opts = {}) {
  const page = {
    kind: 'minis',
    tabId: opts.tabId,
    evalJson(script, o = {}) {
      return evalJs(script, { tabId: o.tabId != null ? o.tabId : page.tabId, timeoutMs: o.timeoutMs });
    },
    navigate(url, o = {}) {
      return navigate(url, { tabId: o.tabId != null ? o.tabId : page.tabId, timeoutMs: o.timeoutMs });
    },
    info() { return pageInfo(); },
    tabs() { return listTabs({}); }
  };
  return page;
}

export function ensureChatPage(page, targetUrl) {
  const url = String(targetUrl || 'https://chat.qwen.ai/');
  let info = null;
  try { info = page.info(); } catch (e) { throw new MinisError('NO_PAGE', 'browser is not reachable: ' + e.message); }
  const text = String((info && info.text) || '');
  const current = (text.match(/https?:\/\/[^\s"']+/) || [])[0] || '';
  if (current && current.indexOf(new URL(url).host) >= 0) {
    const probe = page.evalJson('const a = document.querySelector("textarea"); return JSON.stringify({ok: !!a, url: location.href});', { timeoutMs: 15000 });
    if (probe && probe.ok) return { navigated: false, url: probe.url || current };
  }
  page.navigate(url);
  return { navigated: true, url };
}
