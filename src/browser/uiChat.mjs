// Page transport over OpenMinis (`minis-browser-use execute_js`).
// No puppeteer, no CDP: every step is one execute_js call, page state lives on
// window.__FQ so it survives between calls (same WKWebView JS context).
const NL = String.fromCharCode(10);

// ── page scripts ─────────────────────────────────────────────────────────────

import { createPage } from './minis.mjs';

// chat.js may hand us its pooled page object; with OpenMinis there is exactly
// one real page (the app WebView), so anything that cannot evaluate is replaced
// by the shared minis page adapter.
let sharedPage = null;
function bindPage(page) {
  if (page && typeof page.evalJson === 'function') return page;
  if (!sharedPage) sharedPage = createPage({});
  return sharedPage;
}

const SCRIPT_INSTALL = `
if (!window.__FQ) {
  const S = { armed: false, hits: 0, raw: '', done: false, status: 0, err: '', transport: '', url: '', origKeys: '', origLen: 0, replace: null, baseText: '', t0: 0, submitted: false };
  window.__FQ = S;
  if (!window.__FQHooked) {
    window.__FQHooked = 1;
    const XO = XMLHttpRequest.prototype.open;
    const XS = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function () { try { this.__fqu = String(arguments[1]); } catch (e) {} return XO.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function (b) {
      const st = window.__FQ;
      if (st && st.armed && this.__fqu && this.__fqu.indexOf('/chat/completions') >= 0) {
        st.armed = false; st.hits += 1; st.url = this.__fqu; st.transport = 'xhr';
        try {
          const ob = (typeof b === 'string') ? b : '';
          st.origLen = ob.length;
          if (ob) st.origKeys = Object.keys(JSON.parse(ob)).join(',');
        } catch (e) { st.origKeys = 'unparsed'; }
        const self = this;
        this.addEventListener('readystatechange', function () {
          try {
            if (self.readyState === 3 || self.readyState === 4) {
              const t = String(self.responseText || '');
              if (t.length > st.raw.length) st.raw = t;
            }
            if (self.readyState === 4) { st.status = self.status; st.done = true; }
          } catch (e) { st.err = String((e && e.message) || e); }
        });
        if (st.replace) return XS.call(this, st.replace);
        return XS.apply(this, arguments);
      }
      return XS.apply(this, arguments);
    };
    const OF = window.fetch;
    if (typeof OF === 'function') {
      window.fetch = function (u, init) {
        const url = (typeof u === 'string') ? u : ((u && u.url) || '');
        const st = window.__FQ;
        if (st && st.armed && url.indexOf('/chat/completions') >= 0) {
          st.armed = false; st.hits += 1; st.url = url; st.transport = 'fetch';
          try {
            const ob = (init && typeof init.body === 'string') ? init.body : '';
            st.origLen = ob.length;
            if (ob) st.origKeys = Object.keys(JSON.parse(ob)).join(',');
          } catch (e) { st.origKeys = 'unparsed'; }
          const ni = Object.assign ? Object.assign({}, init || {}) : {};
          if (st.replace) ni.body = st.replace;
          return OF.call(this, u, ni).then(function (r) {
            st.status = r.status;
            try {
              const clone = r.clone();
              const rd = clone.body.getReader();
              const dec = new TextDecoder();
              (async function () {
                while (true) {
                  const out = await rd.read();
                  if (out.done) break;
                  const t = dec.decode(out.value, { stream: true });
                  if (t) st.raw += t;
                }
                st.done = true;
              })();
            } catch (e) { st.err = String((e && e.message) || e); st.done = true; }
            return r;
          });
        }
        return OF.apply(this, arguments);
      };
    }
  }
  S.leaves = function () {
    const all = document.querySelectorAll('[class*="markdown"]');
    const out = [];
    for (let i = 0; i < all.length; i++) {
      if (!all[i].querySelector('[class*="markdown"]')) out.push(all[i]);
    }
    return out;
  };
  S.text = function () {
    const l = S.leaves();
    return l.length ? String(l[l.length - 1].textContent || '') : '';
  };
  S.mark = function () {
    const l = S.leaves();
    S.baseText = l.length ? String(l[l.length - 1].textContent || '') : '';
  };
  S.answer = function () {
    const t = S.text();
    if (S.baseText && t.length > S.baseText.length && t.indexOf(S.baseText) === 0) return t.slice(S.baseText.length);
    return t;
  };
}
return JSON.stringify({ok: true, hooked: true, url: location.href});
`;

const SCRIPT_SUBMIT = `
const S = window.__FQ;
if (!S) return JSON.stringify({ err: 'NO_STATE' });
S.mark();
S.armed = true; S.hits = 0; S.raw = ''; S.done = false; S.status = 0;
S.origKeys = ''; S.origLen = 0; S.err = ''; S.replace = __a.replace || null;
S.submitted = false;
const area = document.querySelector('textarea');
if (!area) return JSON.stringify({ err: 'NO_TEXTAREA' });
const setV = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
area.focus();
setV.call(area, __a.prompt);
area.dispatchEvent(new Event('input', { bubbles: true }));
let btn = null;
for (let k = 0; k < __a.sendTries && !btn; k++) {
  btn = document.querySelector('button[aria-label="Send"]');
  if (!btn) btn = document.querySelector('.send-button');
}
if (!btn) return JSON.stringify({ err: 'NO_SEND_BUTTON' });
btn.click();
S.submitted = true;
S.t0 = Date.now();
return JSON.stringify({ ok: true, base: S.baseText.length, replace: !!S.replace });
`;

const SCRIPT_WAIT = `
const S = window.__FQ;
const started = Date.now();
const deadline = started + __a.maxMs;
let last = S.answer();
let lastChange = Date.now();
const hold = __a.native ? 0 : __a.minRun;
while (Date.now() < deadline) {
  await new Promise(function (r) { setTimeout(r, __a.pollMs); });
  if (__a.native) {
    if (S.hits && S.done) return JSON.stringify({ native: true, done: true, text: S.answer(), ms: Date.now() - started });
    if (!S.hits && Date.now() - S.t0 > __a.armWait) return JSON.stringify({ native: true, no_request: true, ms: Date.now() - started });
    if (S.hits && !S.done && Date.now() - started > __a.maxMs - 1000) return JSON.stringify({ native: true, stalled: true, text: S.answer(), ms: Date.now() - started });
    continue;
  }
  const t = S.answer();
  if (t !== last) { last = t; lastChange = Date.now(); }
  if (last && Date.now() - lastChange >= __a.quietMs && Date.now() - started >= hold) {
    return JSON.stringify({ settled: true, text: last, ms: Date.now() - started });
  }
}
return JSON.stringify({ settled: false, text: S.answer(), ms: Date.now() - started });
`;

const SCRIPT_SNAP = `
const S = window.__FQ;
return JSON.stringify({
  text: S.answer(), base: S.baseText.length, hits: S.hits, done: S.done,
  status: S.status, err: S.err, ms: Date.now() - S.t0
});
`;

const SCRIPT_NATIVE_READ = `
const S = window.__FQ;
return JSON.stringify({
  hits: S.hits, status: S.status, transport: S.transport, url: S.url,
  origKeys: S.origKeys, origLen: S.origLen, err: S.err, done: S.done,
  raw: String(S.raw || '').slice(0, __a.maxRaw)
});
`;

const withArgs = (script, args) => 'const __a = ' + JSON.stringify(args || {}) + ';' + NL + script;

// ── helpers ──────────────────────────────────────────────────────────────────

function textOf(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const parts = [];
    for (const q of value) { if (q && typeof q.text === 'string') parts.push(q.text); }
    return parts.join(NL);
  }
  return '';
}

function toolProtocol(tools) {
  const list = [];
  for (const t of tools) {
    const fn = t && t.function ? t.function : t;
    if (!fn || !fn.name) continue;
    list.push({ name: fn.name, description: fn.description || '', parameters: fn.parameters || {} });
  }
  if (!list.length) return '';
  return [
    'TOOLS AVAILABLE (call only if truly needed):',
    JSON.stringify(list),
    '',
    'To call tools answer with ONLY this JSON and nothing else:',
    '{"tool_calls":[{"name":"tool_name","arguments":{}}]}',
    'Multiple calls: {"tool_calls":[{"name":"a","arguments":{}},{"name":"b","arguments":{}}]}',
    'If no tool is needed, answer normally as plain text.'
  ].join(NL);
}

export function composePrompt(body) {
  const parts = [];
  const sys = typeof body.system_message === 'string' ? body.system_message.trim() : '';
  if (sys) parts.push(sys);
  const listed = Array.isArray(body.tools) ? body.tools : null;
  if (listed && listed.length && sys.indexOf('tool_calls') < 0) parts.push(toolProtocol(listed));
  const list = (body && body.messages) || [];
  for (const m of list) {
    const t = textOf(m && m.content);
    if (t.trim()) parts.push(t);
  }
  return parts.join(NL + NL).trim();
}

function uiNote(obj) {
  if (typeof process === 'undefined' || !process.env || process.env.QWEN_UI_TRANSPORT !== '1') return;
  try { process.stdout.write('UISTAT ' + JSON.stringify(obj) + NL); } catch (e) { String(e); }
}

function nativeNote(txt) {
  if (typeof process === 'undefined' || !process.env || process.env.QWEN_UI_TRANSPORT !== '1') return;
  try { process.stdout.write('NATIVE ' + txt + NL); } catch (e) { String(e); }
}

function looksLikeToolJson(text) {
  if (typeof text !== 'string') return false;
  let t = text.trim();
  const fence = t.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) t = fence[1].trim();
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a >= 0 && b > a) t = t.slice(a, b + 1);
  try {
    const o = JSON.parse(t);
    if (!o) return false;
    return !!(o.tool_calls || o.function_call || o.tool_call || o.name || o.tool);
  } catch { return false; }
}

const installed = new WeakSet();

async function ensureInstalled(page) {
  if (installed.has(page)) return true;
  const r = page.evalJson(SCRIPT_INSTALL, { timeoutMs: 20000 });
  if (!r || !r.ok) return false;
  installed.add(page);
  return true;
}

function parseSse(raw) {
  const out = { content: '', calls: [], finish: [], usage: null, responseId: '', deltaKeys: [] };
  const lines = String(raw || '').split(NL);
  for (const line of lines) {
    const t = line.trim();
    if (t.indexOf('data:') !== 0) continue;
    const json = t.slice(5).trim();
    if (!json || json === '[DONE]') continue;
    let o = null;
    try { o = JSON.parse(json); } catch { continue; }
    if (!o) continue;
    if (o['response.created']) out.responseId = o['response.created'].response_id || out.responseId;
    if (o.usage) out.usage = o.usage;
    const ch = o.choices && o.choices[0];
    if (!ch) continue;
    if (ch.finish_reason) out.finish.push(String(ch.finish_reason));
    const d = ch.delta || ch.message || null;
    if (!d) continue;
    for (const k in d) { if (out.deltaKeys.indexOf(k) < 0) out.deltaKeys.push(k); }
    if (typeof d.content === 'string' && d.content) out.content += d.content;
    const tc = d.tool_calls || d.function_call || null;
    if (tc) {
      const list = Array.isArray(tc) ? tc : [tc];
      for (const item of list) {
        const i = (typeof item.index === 'number') ? item.index : 0;
        if (!out.calls[i]) out.calls[i] = { id: '', type: 'function', function: { name: '', arguments: '' } };
        if (item.id) out.calls[i].id = item.id;
        if (item.type) out.calls[i].type = item.type;
        const f = item.function || item;
        if (f && typeof f.name === 'string') out.calls[i].function.name += f.name;
        if (f && typeof f.arguments === 'string') out.calls[i].function.arguments += f.arguments;
      }
    }
  }
  out.calls = out.calls.filter(Boolean);
  return out;
}

// ── transport ────────────────────────────────────────────────────────────────

async function submitOnce(page, prompt, cfg) {
  return page.evalJson(withArgs(SCRIPT_SUBMIT, {
    prompt, replace: cfg.replace, sendTries: cfg.sendTries
  }), { timeoutMs: 25000 });
}

async function runRequest(rawPage, prompt, cfg) {
  const page = bindPage(rawPage);
  const t0 = Date.now();
  let submitted = await submitOnce(page, prompt, cfg);
  if (submitted && submitted.err === 'NO_STATE') {
    installed.delete(page);
    await ensureInstalled(page);
    submitted = await submitOnce(page, prompt, cfg);
  }
  if (!submitted || submitted.err) return { err: (submitted && submitted.err) || 'SUBMIT_FAILED', ms: Date.now() - t0 };

  const waitArgs = {
    pollMs: cfg.pollMs, quietMs: cfg.quietMs || (cfg.quiet * cfg.pollMs), minRun: cfg.minRun,
    native: !!cfg.native, armWait: cfg.armWait, maxMs: 0
  };

  let text = '';
  let settled = false;
  let nativeState = null;
  const deltas = [];
  let sent = '';
  let lastChange = Date.now();

  if (cfg.live && !cfg.native) {
    while (Date.now() - t0 < cfg.maxMs) {
      const snap = page.evalJson(SCRIPT_SNAP, { timeoutMs: 20000 });
      const now = Date.now();
      if (snap && typeof snap.text === 'string') {
        const next = snap.text;
        if (next !== text) {
          if (next.length > text.length && next.indexOf(text) === 0) {
            const d = next.slice(text.length);
            if (d) { deltas.push(d); if (typeof cfg.onChunk === 'function') cfg.onChunk(d); }
          }
          text = next;
          lastChange = now;
        }
        const quietFor = now - lastChange;
        if (text && quietFor >= cfg.quietMs && now - t0 >= cfg.minRun) { settled = true; break; }
      }
      await new Promise((r) => setTimeout(r, cfg.pollGapMs));
    }
    sent = deltas.join('');
    return { text, settled, deltas, streamed: cfg.onChunk ? sent : '', ms: Date.now() - t0 };
  }

  let remaining = cfg.maxMs;
  let last = null;
  while (remaining > 1500) {
    const slice = Math.min(remaining, 38000);
    waitArgs.maxMs = slice;
    const res = page.evalJson(withArgs(SCRIPT_WAIT, waitArgs), { timeoutMs: slice + 6000 });
    last = res || {};
    if (last && typeof last.text === 'string') text = last.text;
    if (last && (last.settled || last.done || last.no_request || last.stalled)) break;
    remaining = cfg.maxMs - (Date.now() - t0);
    if (!text) { settled = false; break; }
  }
  settled = !!(last && last.settled);
  if (cfg.native) nativeState = last;
  return { text, settled, native: nativeState, err: last && last.no_request ? 'NO_REQUEST_IN_WINDOW' : '', ms: Date.now() - t0 };
}

export async function nativeChat(rawPage, body, onChunk, opts) {
  const o = opts || {};
  const page = bindPage(rawPage);
  if (!(await ensureInstalled(page))) return { ok: false, error: 'MINIS_PAGE_UNAVAILABLE' };
  const cfg = {
    prompt: String(o.typed || 'ok'),
    replace: JSON.stringify(body),
    native: true,
    pollMs: Number(o.pollMs) || 400,
    quiet: Number(o.quiet) || 6,
    minRun: Number(o.minRun) || 0,
    armWait: Number(o.armWait) || 8000,
    maxMs: Number(o.maxMs) || 45000,
    sendTries: Number(o.sendTries) || 8
  };
  const run = await runRequest(page, cfg.prompt, cfg);
  if (run.err) { nativeNote('fail ' + run.err); return { ok: false, error: run.err }; }
  const read = page.evalJson(withArgs(SCRIPT_NATIVE_READ, { maxRaw: 2000000 }), { timeoutMs: 25000 }) || {};
  if (read.origKeys) nativeNote('orig_keys=' + read.origKeys + ' orig_len=' + read.origLen);
  if (!read.hits) { nativeNote('fail no_intercepted_request'); return { ok: false, error: 'NO_INTERCEPTED_REQUEST', meta: read }; }
  const punish = String(read.raw || '').indexOf('FAIL_SYS_USER_VALIDATE') >= 0
    || String(read.raw || '').indexOf('RGV587') >= 0
    || String(read.raw || '').indexOf('_____tmd_____') >= 0;
  if (punish) { nativeNote('fail waf_punish status=' + read.status); return { ok: false, error: 'WAF_PUNISH', status: read.status }; }
  if (read.status && read.status !== 200) { nativeNote('fail http_' + read.status); return { ok: false, error: 'HTTP_' + read.status, status: read.status, head: String(read.raw || '').slice(0, 300) }; }
  const parsed = parseSse(read.raw);
  if (!parsed.content && !parsed.calls.length) {
    nativeNote('fail empty_answer len=' + String(read.raw || '').length + ' head=' + String(read.raw || '').slice(0, 120));
    return { ok: false, error: 'EMPTY_NATIVE_ANSWER', head: String(read.raw || '').slice(0, 300) };
  }
  const hasCalls = parsed.calls.length > 0;
  const msg = hasCalls
    ? { role: 'assistant', content: JSON.stringify({ tool_calls: parsed.calls.map((c) => ({ name: c.function.name, arguments: c.function.arguments })) }), tool_calls: parsed.calls }
    : { role: 'assistant', content: parsed.content };
  nativeNote('ok transport=' + read.transport + ' status=' + read.status + ' calls=' + parsed.calls.length + ' keys=' + parsed.deltaKeys.join(','));
  return {
    ok: true,
    result: {
      success: true,
      isTask: false,
      hasStreamedChunks: false,
      viaNative: true,
      nativeMeta: { transport: read.transport, hits: read.hits, status: read.status, ms: run.ms, delta_keys: parsed.deltaKeys, finish_reasons: parsed.finish, raw_len: String(read.raw || '').length },
      data: {
        id: parsed.responseId || ('chatcmpl-' + Date.now()),
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: (body && body.model) || 'qwen',
        choices: [{ index: 0, message: msg, finish_reason: hasCalls ? 'tool_calls' : 'stop' }],
        usage: parsed.usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: String(parsed.content || '').length }
      }
    }
  };
}

export async function uiChat(page, prompt, onChunk, opts) {
  const o = opts || {};
  const cfg = {
    prompt: String(prompt || ''),
    native: false,
    pollMs: Number(o.pollMs) || 400,
    quiet: Number(o.quiet) || 6,
    minRun: Number(o.minRun) || 8000,
    maxMs: Number(o.maxMs) || 120000,
    sendTries: Number(o.sendTries) || 8,
    live: o.live === true,
    quietMs: Number(o.quietMs) || 1200,
    pollGapMs: Number(o.pollGapMs) || 250,
    onChunk
  };
  return runRequest(page, cfg.prompt, cfg);
}

export async function uiChatComplete(rawPage, body, onChunk, opts) {
  const prompt = composePrompt(body);
  if (!prompt) return { success: false, error: 'NO_PROMPT_IN_PAYLOAD' };
  const page = bindPage(rawPage);
  if (!(await ensureInstalled(page))) return { success: false, error: 'MINIS_PAGE_UNAVAILABLE' };

  const adapterPrompt = typeof body.system_message === 'string' && body.system_message.indexOf('tool_calls') >= 0;
  const wantsTools = (Array.isArray(body.tools) && body.tools.length > 0) || adapterPrompt;
  const forceNative = typeof process !== 'undefined' && !!process.env && process.env.QWEN_NATIVE_ALL === '1';
  let nativeError = '';

  if (wantsTools || forceNative) {
    const nat = await nativeChat(page, body, wantsTools ? null : onChunk, opts);
    if (nat && nat.ok) return nat.result;
    nativeError = (nat && nat.error) || 'NATIVE_FAIL';
  }

  const liveRequested = !!((opts && opts.live === true) || (typeof process !== 'undefined' && !!process.env && process.env.QWEN_LIVE === '1'));
  const sink = (wantsTools || !liveRequested) ? null : onChunk;
  const res = await uiChat(page, prompt, sink, Object.assign({}, opts, { live: !!sink }));
  if (!res || res.err) {
    const f = { success: false, error: (res && res.err) || 'UI_TRANSPORT_FAIL' };
    if (nativeError) f.native_error = nativeError;
    return f;
  }

  const text = String(res.text || '');
  const streamedOk = !!(res.deltas && res.deltas.length && res.deltas.join('') === text);
  const toolJson = wantsTools && looksLikeToolJson(text);
  uiNote({
    live: liveRequested, tool_json: toolJson, stream_ok: streamedOk,
    deltas: (res.deltas || []).length, delivered: streamedOk ? (res.deltas || []).join('').length : 0,
    text_len: text.length, settled: res.settled, ms: res.ms, native_error: nativeError || undefined
  });
  if (!text) {
    const f = { success: false, error: 'EMPTY_ANSWER' };
    if (nativeError) f.native_error = nativeError;
    return f;
  }
  return {
    success: true,
    isTask: false,
    hasStreamedChunks: toolJson ? true : streamedOk,
    isStreamingResult: toolJson ? true : streamedOk,
    viaUi: true,
    uiMeta: { ms: res.ms, settled: res.settled, deltas: (res.deltas || []).length, native_error: nativeError || undefined },
    data: {
      id: 'chatcmpl-' + Date.now(),
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: (body && body.model) || 'qwen',
      choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: text.length }
    }
  };
}
