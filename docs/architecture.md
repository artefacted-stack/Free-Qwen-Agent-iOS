# Architecture

## Why the page and not HTTP

A scripted POST to `/api/v2/chat/completions` is answered by Aliyun Baxia with
`FAIL_SYS_USER_VALIDATE` / `RGV587_ERROR::SM` / `_____tmd_____/punish`. The page signs its own
requests (`bx-ua`, `bx-umidtoken`, `aliyungf_tc`), so the proxy asks the page to do the work instead
of imitating it. Nothing here solves a challenge or reimplements a signature.

There is no headless browser in this project: the page is the **OpenMinis WKWebView**, the one the
user is signed into. That is also why the proxy is small — no Chromium, no stealth plugin, no CDP.

The process itself has **no runtime dependencies**: `node_modules` does not exist, `express` and
`multer` are replaced by `src/http/*`, HTTP client calls use the global `fetch`, and logging is
inline. Inside the OpenMinis sandbox the filesystem is emulated, so removing 247 packages also
removes 247 start-up file-system hits.

## Layers

```
OpenAI client
  │  POST /api/chat/completions   (OpenAI schema)
  ▼
index.js / src/api/routes.js                 HTTP routes, streaming, error mapping
  │  src/http/app.js — express-compatible router on node:http (zero deps)
  │  src/http/multipart.js — multipart → disk (zero deps)
  │  buildCombinedTools / toolsToPrompt / applyToolPrompt
  │  const qwenTools = null            ← Qwen Chat web API has no tool schema
  ▼
src/api/chat.js  executeApiRequest(page, apiUrl, payload, token, onChunk)
  │  ┌───────────────────────────────────────────────────────────────┐
  │  │ if (process.env.QWEN_UI_TRANSPORT === '1') {                  │
  │  │   const ui = await mod.uiChatComplete(page, payload, onChunk); │
  │  │   if (ui && ui.success) return ui;                            │
  │  │ }                                                             │
  │  └───────────────────────────────────────────────────────────────┘
  ▼
src/browser/uiChat.mjs          step scripts + reconciliation (no browser API)
  ▼
src/browser/minis.mjs           one `minis-browser-use` call per step
  ▼
OpenMinis app  →  WKWebView (signed-in chat.qwen.ai)  →  model
```

`src/browser/browser.js` is now a thin adapter: `initBrowser()` checks that `minis-browser-use`
answers, makes sure a chat page is open, and hands out a page object with
`goto / evaluate / close`. Anything the upstream code used to do with a puppeteer page keeps
working, but every call ends up as `execute_js` in the app.

## Step-per-call transport

The WKWebView keeps one JS context per tab, so state written by one `execute_js` call is there for
the next. The transport is built on that:

1. **install** (once per process) — hooks `XMLHttpRequest`/`fetch`, defines the answer-node
   helpers, keeps the native capture buffer on `window.__FQ`.
2. **submit** — records the leaf nodes that already exist, sets the textarea through the native
   value setter, dispatches `input`, clicks `button[aria-label="Send"]`.
3. **wait** — runs inside the page: polls the DOM, returns `{settled, text}` when the answer stops
   changing, bounded to 38 s per call and resumed if the answer is still coming.
4. **native read** — returns the SPA's own SSE (`raw`), its status, and `orig_keys`/`orig_len` of
   the request the SPA sent before substitution.

Answer scraping reads only the leaf node; the real Qwen tree is

```
custom-qwen-markdown
  └─ qwen-markdown qwen-markdown-loose
       └─ qwen-markdown-paragraph
            └─ qwen-markdown-text
                 └─ qwen-markdown-text-node      ← leaf, the only node read
```

Matching `[class*="markdown"]` without a leaf filter collects the same text five times.

Nodes that existed before the click are kept as `base`: if the SPA appends into the last known leaf,
the answer is `text.slice(base.length)` instead of the whole node.

## Correctness contract

`hasStreamedChunks` is not cosmetic: upstream appends the full answer when it is `false`, so a wrong
`true` truncates the reply and a wrong `false` duplicates it. It is set only when the forwarded
deltas reconstruct the final text byte for byte, and never for a tool answer.

Because the default path waits for the answer to settle and returns it once, a page that rewrites
its own answer cannot corrupt the result — the client receives the final text only. With
`QWEN_LIVE=1` deltas are forwarded as they appear, and a mid-answer rewrite can leave stale bytes on
the wire; that trade is opt-in and covered by `tests/test_minis_transport.mjs` (`rewrite` mode).

## Why slices, not one long call

`execute_js` is bounded at 45 s by the app (`callAsyncJavaScriptBounded`), and a script that pins the
page is cancelled and the tab reclaimed. All waiting therefore happens in slices of at most 38 s;
the state needed to resume lives on `window.__FQ`, so a continuation costs one more call instead of
losing the answer.
