async function uiChatDriver(data) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const hasPush = typeof __push === 'function';
  const push = (t) => { if (hasPush) { __push(t); } };

  const pickLeaf = () => {
    const all = document.querySelectorAll('[class*="markdown"]');
    let leaf = null;
    for (let i = 0; i < all.length; i++) {
      const el = all[i];
      if (el.querySelector('[class*="markdown"]')) continue;
      leaf = el;
    }
    return { leaf: leaf, total: all.length };
  };

  const area = document.querySelector('textarea');
  if (!area) return { err: 'NO_TEXTAREA' };

  const setValue = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
  area.focus();
  setValue.call(area, data.prompt);
  area.dispatchEvent(new Event('input', { bubbles: true }));

  let btn = null;
  for (let k = 0; k < data.sendTries && !btn; k++) {
    btn = document.querySelector('button[aria-label="Send"]');
    if (!btn) {
      const alt = document.querySelectorAll('.send-button');
      if (alt.length) btn = alt[0];
    }
    if (!btn) await wait(400);
  }
  if (!btn) return { err: 'NO_SEND_BUTTON' };

  const before = document.querySelectorAll('[class*="markdown"]');
  const known = [];
  for (let i = 0; i < before.length; i++) known.push(before[i]);
  const isKnown = (el) => {
    for (let i = 0; i < known.length; i++) { if (known[i] === el) return true; }
    return false;
  };
  let lastLeafBefore = null;
  for (let i = 0; i < known.length; i++) {
    if (!known[i].querySelector('[class*="markdown"]')) lastLeafBefore = known[i];
  }
  const base = lastLeafBefore ? String(lastLeafBefore.textContent || '') : '';

  const t0 = Date.now();
  btn.click();

  let answerNode = null;
  let sent = '';
  let lastSnap = '';
  let first = 0;
  let same = 0;
  let emitted = 0;
  let rerender = 0;
  let nodes = before.length;

  const quietEnough = () => emitted > 0 && same >= data.quiet && (Date.now() - t0) > data.minRun;

  const realign = (next) => {
    if (next.startsWith(sent)) {
      const d1 = next.slice(sent.length);
      sent = next;
      return d1;
    }
    const head = sent.slice(0, 32);
    const off = head ? next.indexOf(head) : -1;
    if (off >= 0) {
      const keep = next.slice(0, off + sent.length);
      if (keep.length > sent.length) sent = keep;
      return next.slice(sent.length);
    }
    const tail = sent.slice(-32);
    const at = tail ? next.indexOf(tail) : -1;
    if (at >= 0) {
      const keep = next.slice(0, at + tail.length);
      if (keep.length > sent.length) sent = keep;
      return next.slice(sent.length);
    }
    const norm = next.replace(/^[^\p{L}\p{N}]+/u, '');
    const probe = norm.slice(0, 32);
    if (probe && sent.includes(probe)) return '';
    sent = '';
    return next;
  };

  while (Date.now() < t0 + data.maxMs) {
    await wait(data.pollMs);
    const now = pickLeaf();
    nodes = now.total;
    const leaf = now.leaf;
    const snap = leaf ? String(leaf.textContent || '') : '';

    if (answerNode === null) {
      const fresh = !!leaf && !isKnown(leaf);
      const inplace = !!leaf && leaf === lastLeafBefore && snap.startsWith(base) && snap.length > base.length;
      const replaced = !!leaf && leaf === lastLeafBefore && snap !== base && !snap.startsWith(base) && snap.length > 0;
      if (!fresh && !inplace && !replaced) { same += 1; continue; }
      answerNode = leaf;
      sent = inplace ? base : '';
      lastSnap = snap;
      first = Date.now();
      if (snap.length > sent.length) {
        const d = snap.slice(sent.length);
        sent += d;
        emitted += d.length;
        push(d);
      }
      same = 0;
      continue;
    }

    if (leaf !== answerNode) {
      if (!leaf || isKnown(leaf)) { same += 1; if (quietEnough()) break; continue; }
      rerender += 1;
      answerNode = leaf;
      lastSnap = snap;
      const d2 = realign(snap);
      if (d2) { emitted += d2.length; push(d2); }
      same = 0;
      continue;
    }

    if (snap === lastSnap) { same += 1; if (quietEnough()) break; continue; }
    const delta = realign(snap);
    if (delta) {
      emitted += delta.length;
      push(delta);
      same = 0;
    } else {
      same += 1;
      if (quietEnough()) break;
    }
    lastSnap = snap;
  }

  let bestFinal = sent;
  let lastFresh = null;
  const leaves = document.querySelectorAll('[class*="markdown"]');
  for (let i = 0; i < leaves.length; i++) {
    const el = leaves[i];
    if (el.querySelector('[class*="markdown"]')) continue;
    if (isKnown(el)) continue;
    lastFresh = el;
  }
  if (lastFresh) {
    const t = String(lastFresh.textContent || '');
    if (t && t.length >= bestFinal.length) bestFinal = t;
  }

  const dump = [];
  const all = document.querySelectorAll('[class*="markdown"]');
  for (let i = (all.length > 6 ? all.length - 6 : 0); i < all.length; i++) {
    const el = all[i];
    const txt = String(el.textContent || '');
    dump.push({
      cls: String(el.className).slice(0, 60),
      leaf: !el.querySelector('[class*="markdown"]'),
      known: isKnown(el),
      len: txt.length,
      head: txt.slice(0, 40)
    });
  }

  return {
    chars: emitted,
    ms_first: (first || Date.now()) - t0,
    ms_total: Date.now() - t0,
    nodes: nodes,
    streamed: hasPush,
    known: known.length,
    base: base.length,
    final: bestFinal,
    snap: lastSnap,
    rerender: rerender,
    dump: dump
  };
}

async function nativeDriver(cfg) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const hasPush = typeof __push === 'function';

  const state = {
    armed: true, replaceBody: cfg.replaceBody, hits: 0, transport: null,
    url: null, status: 0, raw: '', done: false, err: null
  };
  window.__nc = state;

  if (!window.__ncPatched) {
    const XO = XMLHttpRequest.prototype.open;
    const XS = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function () {
      try { this.__ncUrl = String(arguments[1]); } catch (e) { void e; }
      return XO.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function (b) {
      const s = this;
      const st = window.__nc;
      if (st && st.armed && s.__ncUrl && s.__ncUrl.indexOf('/chat/completions') >= 0) {
        st.armed = false;
        st.hits += 1;
        st.url = s.__ncUrl;
        st.transport = 'xhr';
        st.orig = '';
        st.origKeys = '';
        try {
          const ob = (typeof b === 'string') ? b : '';
          st.orig = ob.slice(0, 700);
          if (ob) { const pb = JSON.parse(ob); st.origKeys = Object.keys(pb).join(','); }
        } catch (e) { st.origKeys = 'unparsed'; }
        s.addEventListener('readystatechange', function () {
          try {
            if (s.readyState === 3 || s.readyState === 4) {
              const t = (s.responseType === '' || s.responseType === 'text') ? String(s.responseText || '') : '';
              if (t.length > st.raw.length) { st.raw = t; }
            }
            if (s.readyState === 4) { st.status = s.status; st.done = true; }
          } catch (e) { st.err = String((e && e.message) || e); }
        });
        return XS.call(s, st.replaceBody);
      }
      return XS.apply(s, arguments);
    };
    const OF = window.fetch;
    if (typeof OF === 'function') {
      window.fetch = function (u, init) {
        const url = (typeof u === 'string') ? u : ((u && u.url) || '');
        const st = window.__nc;
        if (st && st.armed && url.indexOf('/chat/completions') >= 0) {
          st.armed = false;
          st.hits += 1;
          st.url = url;
          st.transport = 'fetch';
          st.orig = '';
          st.origKeys = '';
          try {
            const ob = (init && typeof init.body === 'string') ? init.body : '';
            st.orig = ob.slice(0, 700);
            if (ob) { const pb = JSON.parse(ob); st.origKeys = Object.keys(pb).join(','); }
          } catch (e) { st.origKeys = 'unparsed'; }
          const ni = Object.assign ? Object.assign({}, init || {}) : {};
          ni.body = st.replaceBody;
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
    window.__ncPatched = 1;
  }
  const area = document.querySelector('textarea');
  if (!area) return { err: 'NO_TEXTAREA' };
  const setValue = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
  area.focus();
  setValue.call(area, cfg.typed);
  area.dispatchEvent(new Event('input', { bubbles: true }));

  let btn = null;
  for (let k = 0; k < cfg.sendTries && !btn; k++) {
    btn = document.querySelector('button[aria-label="Send"]');
    if (!btn) {
      const alt = document.querySelectorAll('.send-button');
      if (alt.length) btn = alt[0];
    }
    if (!btn) await wait(400);
  }
  if (!btn) return { err: 'NO_SEND_BUTTON' };

  const t0 = Date.now();
  btn.click();

  let lastLen = 0;
  let content = '';
  let pushed = 0;
  let usage = null;
  let responseId = null;
  let suppress = false;
  const calls = [];
  const finishReasons = [];
  const deltaKeys = [];

  const consume = () => {
    const raw = state.raw;
    if (raw.length <= lastLen) return;
    const part = raw.slice(lastLen);
    lastLen = raw.length;
    const lines = part.split(String.fromCharCode(10));
    for (const line of lines) {
      const t = line.trim();
      if (t.indexOf('data:') !== 0) continue;
      const json = t.slice(5).trim();
      if (!json || json === '[DONE]') continue;
      let o = null;
      try { o = JSON.parse(json); } catch (e) { continue; }
      if (!o) continue;
      if (o['response.created']) responseId = o['response.created'].response_id || responseId;
      if (o.usage) usage = o.usage;
      const ch = o.choices && o.choices[0];
      if (!ch) continue;
      if (ch.finish_reason) finishReasons.push(String(ch.finish_reason));
      const d = ch.delta || ch.message || null;
      if (!d) continue;
      for (const key in d) { if (deltaKeys.indexOf(key) < 0) deltaKeys.push(key); }
      if (typeof d.content === 'string' && d.content) {
        content += d.content;
        if (!suppress && hasPush) { __push(d.content); pushed += d.content.length; }
      }
      const tc = d.tool_calls || d.function_call || null;
      if (tc) {
        suppress = true;
        const list = Array.isArray(tc) ? tc : [tc];
        for (const item of list) {
          const i = (typeof item.index === 'number') ? item.index : 0;
          if (!calls[i]) calls[i] = { id: '', type: 'function', function: { name: '', arguments: '' } };
          if (item.id) calls[i].id = item.id;
          if (item.type) calls[i].type = item.type;
          const f = item.function || item;
          if (f && typeof f.name === 'string') calls[i].function.name += f.name;
          if (f && typeof f.arguments === 'string') calls[i].function.arguments += f.arguments;
        }
      }
    }
  };

  while (Date.now() < t0 + cfg.maxMs) {
    await wait(cfg.pollMs);
    consume();
    if (state.done) { consume(); if (lastLen >= state.raw.length) break; }
    if (!state.hits && (Date.now() - t0) > cfg.armWait) {
      return { err: 'NO_REQUEST_IN_WINDOW', hits: 0, armed: true, ms: Date.now() - t0 };
    }
  }
  consume();

  const raw = state.raw;
  const punish = raw.indexOf('FAIL_SYS_USER_VALIDATE') >= 0 || raw.indexOf('RGV587') >= 0 || raw.indexOf('_____tmd_____') >= 0;

  return {
    hits: state.hits,
    transport: state.transport,
    status: state.status,
    err: state.err,
    ms: Date.now() - t0,
    punish: punish,
    content: content,
    pushed: pushed,
    tool_calls: calls.filter(Boolean),
    usage: usage,
    response_id: responseId,
    finish_reasons: finishReasons,
    delta_keys: deltaKeys,
    orig: String(state.orig || ''),
    orig_keys: String(state.origKeys || ''),
    raw_len: raw.length,
    raw_head: raw.slice(0, 300),
    raw_tail: raw.slice(-300)
  };
}

function nativeNote(txt) {
  if (typeof process === 'undefined' || !process.env || process.env.QWEN_UI_TRANSPORT !== '1') return;
  try { process.stdout.write('NATIVE ' + txt + String.fromCharCode(10)); } catch (e) { String(e); }
}

export async function nativeChat(page, body, onChunk, opts) {
  const o = opts || {};
  const cfg = {
    typed: String(o.typed || 'ok'),
    replaceBody: JSON.stringify(body),
    pollMs: Number(o.pollMs) || 500,
    maxMs: Number(o.maxMs) || 45000,
    armWait: Number(o.armWait) || 8000,
    sendTries: Number(o.sendTries) || 8
  };
  let res = null;
  if (typeof page.evaluateStream === 'function') {
    res = await page.evaluateStream(nativeDriver, cfg, (t) => {
      if (typeof onChunk === 'function') { try { onChunk(String(t)); } catch (e) { String(e); } }
    });
  } else {
    res = await page.evaluate(nativeDriver, cfg);
  }
  if (!res) { nativeNote('fail no_result'); return { ok: false, error: 'NATIVE_NO_RESULT' }; }
  if (res.err) { nativeNote('fail ' + res.err); return { ok: false, error: res.err }; }
  if (!res.hits) { nativeNote('fail no_intercepted_request'); return { ok: false, error: 'NO_INTERCEPTED_REQUEST', meta: res }; }
  if (res.punish) { nativeNote('fail waf_punish status=' + res.status); return { ok: false, error: 'WAF_PUNISH', status: res.status, head: res.raw_head }; }
  if (res.orig_keys) { nativeNote('orig_keys=' + res.orig_keys + ' orig_len=' + String(res.orig || '').length + ' orig_head=' + String(res.orig || '').slice(0, 220)); }
  if (res.status && res.status !== 200) { nativeNote('fail http_' + res.status); return { ok: false, error: 'HTTP_' + res.status, status: res.status, head: res.raw_head, orig_head: res.orig, orig_keys: res.orig_keys }; }
  const calls = res.tool_calls || [];
  if (!res.content && !calls.length) { nativeNote('fail empty_answer len=' + res.raw_len + ' head=' + String(res.raw_head).slice(0, 120)); return { ok: false, error: 'EMPTY_NATIVE_ANSWER', head: res.raw_head, orig_head: res.orig, orig_keys: res.orig_keys }; }
  const hasCalls = calls.length > 0;
  const msg = hasCalls
    ? {
      role: 'assistant',
      content: JSON.stringify({ tool_calls: calls.map((c) => ({ name: c.function.name, arguments: c.function.arguments })) }),
      tool_calls: calls
    }
    : { role: 'assistant', content: res.content };
  nativeNote('ok transport=' + res.transport + ' status=' + res.status + ' ms=' + res.ms + ' calls=' + calls.length + ' keys=' + (res.delta_keys || []).join(','));
  return {
    ok: true,
    result: {
      success: true,
      isTask: false,
      hasStreamedChunks: !hasCalls && res.pushed > 0,
      viaNative: true,
      nativeMeta: {
        transport: res.transport,
        hits: res.hits,
        status: res.status,
        ms: res.ms,
        delta_keys: res.delta_keys,
        finish_reasons: res.finish_reasons,
        raw_len: res.raw_len
      },
      data: {
        id: res.response_id || ('chatcmpl-' + Date.now()),
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: body.model || 'qwen-native',
        choices: [{ index: 0, message: msg, finish_reason: hasCalls ? 'tool_calls' : 'stop' }],
        usage: res.usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: String(res.content || '').length }
      }
    }
  };
}

export async function uiChat(page, prompt, onChunk, opts) {
  const o = opts || {};
  const cfg = {
    prompt: String(prompt || ''),
    pollMs: Number(o.pollMs) || 600,
    maxMs: Number(o.maxMs) || 120000,
    quiet: Number(o.quiet) || 6,
    sendTries: Number(o.sendTries) || 8,
    minRun: Number(o.minRun) || 8000
  };
  if (typeof page.evaluateStream === 'function') {
    return await page.evaluateStream(uiChatDriver, cfg, (t) => {
      if (typeof onChunk === 'function') { try { onChunk(String(t)); } catch (e) { String(e); } }
    });
  }
  return await page.evaluate(uiChatDriver, cfg);
}

function textOf(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const parts = [];
    for (const q of value) { if (q && typeof q.text === 'string') parts.push(q.text); }
    return parts.join(String.fromCharCode(10));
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
  const nl = String.fromCharCode(10);
  return [
    'TOOLS AVAILABLE (call only if truly needed):',
    JSON.stringify(list),
    '',
    'To call tools answer with ONLY this JSON and nothing else:',
    '{"tool_calls":[{"name":"tool_name","arguments":{}}]}',
    'Multiple calls: {"tool_calls":[{"name":"a","arguments":{}},{"name":"b","arguments":{}}]}',
    'If no tool is needed, answer normally as plain text.'
  ].join(nl);
}

export function composePrompt(body) {
  const nl = String.fromCharCode(10) + String.fromCharCode(10);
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
  return parts.join(nl).trim();
}

function uiNote(obj) {
  if (typeof process === 'undefined' || !process.env || process.env.QWEN_UI_TRANSPORT !== '1') return;
  try { process.stdout.write('UISTAT ' + JSON.stringify(obj) + String.fromCharCode(10)); } catch (e) { String(e); }
}

function looksLikeToolJson(text) {
  if (typeof text !== 'string') return false;
  let t = text.trim();
  const fence = t.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) t = fence[1].trim();
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a > 0 || (a >= 0 && b > a)) t = t.slice(a, b + 1);
  try {
    const o = JSON.parse(t);
    if (!o) return false;
    return !!(o.tool_calls || o.function_call || o.tool_call || o.name || o.tool);
  } catch (e) { return false; }
}

export async function uiChatComplete(page, body, onChunk, opts) {
  const prompt = composePrompt(body);
  if (!prompt) return { success: false, error: 'NO_PROMPT_IN_PAYLOAD' };
  const adapterPrompt = typeof body.system_message === 'string' && body.system_message.indexOf('tool_calls') >= 0;
  const wantsTools = (Array.isArray(body.tools) && body.tools.length > 0) || adapterPrompt;
  const forceNative = (typeof process !== 'undefined') && !!process.env && process.env.QWEN_NATIVE_ALL === '1';
  let nativeError = '';
  if (wantsTools || forceNative) {
    const nat = await nativeChat(page, body, wantsTools ? null : onChunk, opts);
    if (nat && nat.ok) return nat.result;
    nativeError = (nat && nat.error) || 'NATIVE_FAIL';
  }
  const liveRequested = !!((opts && opts.live === true) || (typeof process !== 'undefined' && !!process.env && process.env.QWEN_LIVE === '1'));
  const sink = (wantsTools || !liveRequested) ? null : onChunk;
  let buf = '';
  const res = await uiChat(page, prompt, (t) => {
    if (typeof sink !== 'function') return;
    buf += String(t);
    try { sink(String(t)); } catch (e) { String(e); }
  }, opts);
  if (!res || res.err) { const f = { success: false, error: (res && res.err) || 'UI_TRANSPORT_FAIL' }; if (nativeError) f.native_error = nativeError; return f; }
  const merged = buf || String(res.final || '');
  const snapText = String(res.snap || '');
  const text = snapText.length > merged.length ? snapText : merged;
  const streamedOk = buf.length > 0 && buf === text;
  const toolJson = wantsTools && looksLikeToolJson(text);
  const streamFlag = toolJson ? true : streamedOk;
  uiNote({ live: liveRequested, tool_json: toolJson, stream_ok: streamedOk, buf_len: buf.length, base: res.base, known: res.known, nodes: res.nodes, rerender: res.rerender, pushed: buf.length, final_len: String(res.final || '').length, snap_len: String(res.snap || '').length, text_len: text.length, ms_first: res.ms_first, ms_total: res.ms_total, dump: res.dump });
  if (!text) { const f = { success: false, error: 'EMPTY_ANSWER' }; if (nativeError) f.native_error = nativeError; return f; }
  return {
    success: true,
    isTask: false,
    hasStreamedChunks: streamFlag,
    isStreamingResult: streamFlag,
    viaUi: true,
    uiMeta: {
      ms_first: res.ms_first,
      ms_total: res.ms_total,
      nodes: res.nodes,
      rerender: res.rerender,
      streamed: res.streamed,
      native_error: nativeError || undefined,
      dump: res.rerender > 0 ? res.dump : undefined
    },
    data: {
      id: 'chatcmpl-' + Date.now(),
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: (body && body.model) || 'qwen-ui',
      choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: text.length }
    }
  };
}
