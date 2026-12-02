# OpenMinis integration

The proxy has no browser of its own. Every page operation is one
`minis-browser-use` call into the OpenMinis app, so Qwen sees the WKWebView the user is already
signed into — the session that passes risk control.

## Requirements

- OpenMinis **1.14 or newer** (the dead-tab-pool fix from
  [issue #245](https://github.com/OpenMinis/OpenMinis/issues/245) shipped there).
- A browser tab open in the app. The proxy opens `https://chat.qwen.ai/` if no chat page is found.
- `minis-browser-use` on `PATH` inside the shell; override with `MINIS_BROWSER_CLI=/path/to/binary`.

## The CLI surface we rely on

```sh
minis-browser-use --json '{"action":"execute_js","script":"return document.title"}'
minis-browser-use navigate --url https://chat.qwen.ai/
minis-browser-use list_tabs
minis-browser-use get_page_info
```

Answer envelope:

```json
{"ok":true,"tool":"minis-browser-use","action":"execute_js","data":{"text":"…","page_url":"…"},"timestamp":"…"}
{"ok":false,"tool":"minis-browser-use","action":"execute_js","error":{"code":"INTERNAL_ERROR","message":"…"}}
```

`-q` prints only `data`. A failed action exits non-zero **and** emits the error envelope, so the
client parses stdout first and only then looks at the exit code.

## execute_js semantics

`execute_js` runs through `callAsyncJavaScript`, which means:

- the script body is an async function: top-level `await` and `return` work;
- a returned promise is awaited before the value is delivered;
- the value is normalized and stringified, so return a **string** (`JSON.stringify(...)`) — the
  same rule the app itself follows for its own in-tree scripts;
- the call is bounded at **45 s**; a script that pins the JS thread or awaits a never-settling
  promise is cancelled and the tab is reclaimed.

That 45 s bound is the reason the transport does not run one long loop: it subdivides the wait into
slices of at most 38 s and resumes, keeping every in-flight state on `window.__FQ`.

## What lives in the page

`src/browser/uiChat.mjs` installs a single object on `window.__FQ` (hooks for
`XMLHttpRequest`/`fetch`, the answer-node helpers, the native capture buffer). The WKWebView keeps
one JS context for the lifetime of the tab, so state written by one `execute_js` call is visible to
the next one — that is what makes the step-per-call design possible.

Steps per request:

| # | script | what it does |
|---|---|---|
| 1 | install (once per process) | hooks XHR/fetch, defines `leaves()` / `text()` / `answer()` |
| 2 | submit | sets the textarea through the native setter, dispatches `input`, clicks Send |
| 3 | wait | polls the DOM from inside the page until the answer stops changing, returns the final text |
| 4 | native read | returns the captured SPA SSE, `orig_keys`, status |

Two `execute_js` calls in the normal case (submit + wait), three for tool requests.

## Speed notes

- The default path is **one** wait call that ends when the text is stable: no per-poll process
  spawn, no polling traffic between shell and app.
- `QWEN_LIVE=1` switches to repeated snapshot calls (~250 ms apart) so deltas reach the client as
  they appear. That costs one CLI call per poll and re-opens the rewrite hazard below.
- Each call is `spawn` + IPC to the app; there is no batch endpoint, so fewer calls is the only
  real lever.

## Failure modes worth knowing

| symptom | cause | action |
|---|---|---|
| `CLI_MISSING` | `minis-browser-use` not on `PATH` | mount the app shell, or set `MINIS_BROWSER_CLI` |
| `CLI_TIMEOUT` | the app never answered (wedged tab) | the client retries once; the app reclaims the tab |
| `JavaScript timed out after 45s` | a script pinned the page | the wait is sliced; if it persists the page is stuck |
| `NO_REQUEST_IN_WINDOW` | the SPA never issued `/chat/completions` after the click | the send handler did not run — check the composer |
| `WAF_PUNISH` | the tab's session is no longer trusted | reload the tab and pass the challenge by hand |

## Mock

`mock/minis-browser-use` implements the same CLI contract against `mock/daemon.mjs`, a long-lived
JS context with a small DOM, timers, `localStorage`, a fake `XMLHttpRequest` that streams SSE and a
fake `fetch`. Modes: `grow`, `newnode`, `rewrite`, `tooljson`, `native`, `native_tools`, `slow`;
`MOCK_HANG_MS` reproduces a wedged tab. `npm test` runs the whole proxy against it — no app, no
account, no network.
