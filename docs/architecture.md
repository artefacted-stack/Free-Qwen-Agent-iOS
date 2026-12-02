# Architecture

## Why this exists

`chat.qwen.ai` sits behind Aliyun Baxia. A scripted client that posts to
`POST /api/v2/chat/completions` with plain HTTP gets a risk-control page instead of an answer:

```
FAIL_SYS_USER_VALIDATE
RGV587_ERROR::SM
_____tmd_____/punish?x5secdata=…
```

The punish body is ~380 bytes, and the guarding cookies (`aliyungf_tc`, `acw_tc`) plus the
`bx-ua` / `bx-umidtoken` headers are produced by the SPA's own JavaScript
(`window.baxiaCommon.getUA()`, `window.__awsc_et__.getETToken()`). Nothing here re-implements that.

Upstream FreeQwenApi does not defeat the challenge either — it drives a real Chromium with a
persistent logged-in profile and issues the fetch **from inside the loaded SPA**, so the page
computes all signatures itself. This project implements the same idea on the device side, where a
MiniS WKWebView already holds a logged-in Qwen session.

## Layers

```
OpenAI client
  │  POST /api/chat/completions   (OpenAI schema)
  ▼
qwen-api-proxy  src/api/chat.js
  │  buildCombinedTools / toolsToPrompt / applyToolPrompt
  │  const qwenTools = null            ← Qwen Chat web API has no tool schema
  ▼
executeApiRequest(page, apiUrl, payload, token, onChunk)
  │  ┌─────────────────────────────────────────────────────────────┐
  │  │ patch: if (process.env.QWEN_UI_TRANSPORT === '1') {         │
  │  │   const mod = await import('../browser/uiChat.mjs');        │
  │  │   const ui  = await mod.uiChatComplete(page, payload, onChunk);
  │  │   if (ui && ui.success) return ui;                          │
  │  │ }                                                           │
  │  └─────────────────────────────────────────────────────────────┘
  ▼
src/browser/uiChat.mjs
  ├── composePrompt(body)        flatten system_message + messages, append tool protocol
  ├── nativeChat(...)            XHR/fetch body substitution inside the page
  └── uiChat(...)                textarea + real Send click + leaf-node scraping
  ▼
page.evaluateStream(driver, cfg, onChunk)   ← runs in the SPA context
  ▼
chat.qwen.ai SPA  →  signed request  →  model
```

The patch is idempotent: `tools/patch_ui.mjs` checks for the `QWEN_UI_TRANSPORT` marker, backs up
`chat.js` to `chat.js.uibak`, inserts the block after the `executeApiRequest` signature and refuses
to touch the file if the anchor is missing or appears more than once. Every mutation is followed by
`node --check`.

## Transport 1 — `ui` (DOM)

Used for plain chat and as the fallback for everything.

1. `textarea.value` is set through the native setter and an `input` event is dispatched, because
   React-style bindings ignore a plain assignment.
2. The real send button is clicked (`button[aria-label="Send"]`, fallback `.send-button`).
3. The answer is scraped from the **leaf** node only. Real Qwen class tree:

   ```
   custom-qwen-markdown
     └─ qwen-markdown qwen-markdown-loose
          └─ qwen-markdown-paragraph
               └─ qwen-markdown-text
                    └─ qwen-markdown-text-node      ← leaf, only this one is read
   ```

   Matching `[class*="markdown"]` without a leaf filter collects the same text five times.
4. Nodes that existed before the click are recorded as `known`. The driver adopts either a fresh
   node, an in-place growth of the last known leaf, or a replacement of that leaf with different
   text.
5. Every snapshot is reconciled against what was already emitted (`realign`): prefix growth is the
   fast path, and a snapshot that shares neither prefix nor suffix with what was sent is treated as a
   full replacement.

## Transport 2 — `native`

Used when the request carries `tools` or the adapter `system_message`, and with `QWEN_NATIVE_ALL=1`.

Before the click, `XMLHttpRequest.prototype.open/send` and `window.fetch` are hooked. The hook
matches URLs containing `/chat/completions`, records the SPA's **own** body (`orig`, `orig_keys`) for
diagnostics, then calls the original transport with only `body` replaced. Headers, cookies and every
signature the SPA computes stay untouched, and the response is read from the SPA's own SSE.

Status: interception is proven (the server receives our body), but Qwen answers
`{"success":false,…"code":"Bad_Request","details":"Invalid input…"}` (252 bytes), i.e. the payload
still lacks fields the SPA sends. `nativeChat` therefore returns a failure and `uiChatComplete`
falls back to the DOM transport. The `orig_keys` / `orig_head` telemetry captured on each attempt is
what the payload shape will be reconstructed from.

## Correctness contract

`hasStreamedChunks` is not cosmetic: upstream appends the full answer when it is `false`, so a wrong
`true` truncates the reply and a wrong `false` duplicates it. `uiChatComplete` therefore sets it only
when the forwarded deltas reconstruct the final text byte for byte (`buf === text`), and never for a
tool answer.

Consequence: DOM streaming is off by default. Qwen's SPA sometimes replaces the answer node and
rewrites the wording (`Риск-контроль (risk control)…` → `Risk control (контроль рисков)…`). Bytes of
the discarded node are already on the wire and cannot be retracted, which produced `168 + 217 = 385`
characters for a 217-character answer. See `docs/troubleshooting.md`, `tests/test_rewrite.mjs`.
`QWEN_LIVE=1` restores incremental deltas for callers that accept that risk.
