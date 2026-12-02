# Free-Qwen-Agent-iOS

OpenAI-compatible Qwen chat and **tool calling**, driven inside the OpenMinis WKWebView.

No puppeteer, no Chromium, no CDP, no challenge solving. The proxy asks the browser the user is
already signed into to send the request, so Aliyun Baxia never sees a scripted client.

**Zero runtime dependencies** — no `node_modules`, no `npm install`. Node built-ins only, so the
whole thing starts instantly inside the OpenMinis app sandbox on an iPhone.

```sh
git clone https://github.com/artefacted-stack/Free-Qwen-Agent-iOS.git
cd Free-Qwen-Agent-iOS
npm start
```

Needs OpenMinis **1.14+**. The proxy opens **one** tab for you and reads the session from it:

1. `npm run login` (or `npm start`) — the proxy adds a tab with `https://chat.qwen.ai` to **this
   chat's** tab pool (`MINIS_AUTO_TAB=0` to keep it hands-off and use your own tab instead).
2. The shell cannot raise the app UI — `BrowserSheetView` is a SwiftUI sheet and no
   `minis-browser-use` action or `minis://` link opens it. Open the browser with the button in this
   chat: the tab is already there. Sign in, and the console (waiting up to 10 minutes) picks the
   token up by itself.
3. The token is taken from `localStorage.token`, from any JWT-shaped value in local storage, or from
   a `token` cookie — whichever the current Qwen build uses. Nothing to paste, nothing to restart.

It only ever creates **one** tab, and it is idempotent: while that tab is alive it is reused, and if
the app released it (tabs die when the process that used them exits) it is re-created at most once
every 30 s — including lazily, in the middle of a chat request, so a request never fails just because
the tab vanished. No reloads, no navigation of tabs the proxy did not open.

```
  Q W E N   A G E N T   P R O X Y
  OpenAI-compatible Qwen chat + tools, served from the OpenMinis WKWebView

┌─ preflight ────────────────────────────────────────────────────────────────┐
│ bind         0.0.0.0:3264                                                  │
│ transport    OpenMinis page (execute_js)                                   │
│ browser      minis-browser-use · 1 tab(s)                                  │
│ accounts     1 active / 1 total                                            │
│ node         22.23.2                                                       │
└────────────────────────────────────────────────────────────────────────────┘

┌─ ready ────────────────────────────────────────────────────────────────────┐
│ BASE URL     http://127.0.0.1:3264/api/v1                                  │
│ LAN          http://192.168.1.20:3264/api/v1                               │
│ api key      любой (Bearer anything)                                       │
│ model        любой из списка ниже                                          │
│ models       GET http://127.0.0.1:3264/api/v1/models                       │
│ chat         POST http://127.0.0.1:3264/api/v1/chat/completions            │
│ dashboard    http://127.0.0.1:3264/                                        │
└────────────────────────────────────────────────────────────────────────────┘

  что вписать в клиент
    base_url  http://127.0.0.1:3264/api/v1
    api_key   anything
    model     qwen3.7-max   (GET /api/models — полный список)
    с других устройств  http://192.168.1.20:3264/api/v1
```

Point any OpenAI client at it:

```python
from openai import OpenAI
client = OpenAI(base_url="http://127.0.0.1:3264/api/v1", api_key="anything")
print(client.chat.completions.create(
    model="qwen3.7-plus",
    messages=[{"role": "user", "content": "привет"}],
).choices[0].message.content)
```

## How the page is driven

One `minis-browser-use` call per step, state kept in the page:

| step | call | effect |
|---|---|---|
| install | `execute_js` (once) | hooks `XMLHttpRequest`/`fetch`, prepares the answer helpers |
| submit | `execute_js` | sets the textarea, dispatches `input`, clicks the real Send button |
| wait | `execute_js` | polls the DOM inside the page until the answer settles (≤38 s per call, resumed) |
| native read | `execute_js` | returns the SPA's own SSE plus `orig_keys` of the request it sent |

The default is **two calls per request** and no polling traffic. `QWEN_LIVE=1` switches to snapshot
polling if you want deltas as they appear.

Details: [`docs/openminis.md`](docs/openminis.md) · [`docs/architecture.md`](docs/architecture.md).

## Commands

| command | what it does |
|---|---|
| `npm start` | menu: `0` старт прокси (Enter = 0), `1` вход, `2` перелогин, `3` удалить, `4` список, `5` выход |
| `npm start -- --login` | force the login flow, then boot |
| `npm start -- --port 3265` | another port (`-p`) |
| `npm start -- --tab 0` | pin an OpenMinis browser tab |
| `npm start -- --native` | body substitution for every request, not only tool requests |
| `npm start -- --no-transport` | pure HTTP API, no page context |
| `npm run login` / `npm run auth` | account management |
| `npm run smoke` | hit the running proxy with a few requests |
| `npm run models:sync` | refresh `src/AvailableModels.txt` |
| `npm test` | whole proxy against the mock WKWebView — no app, no account, no network |
| `npm run mock` | run the mock daemon by hand |

## HTTP API

| route | |
|---|---|
| `POST /api/chat/completions` · `POST /api/v1/chat/completions` | OpenAI chat completions, `stream` supported |
| `GET /api/models` | model list |
| `GET /api/status` | account/session status |
| `GET /` · `GET /dashboard` | small status dashboard |
| `POST /api/chats` | create a Qwen chat explicitly |

No API key is required — put anything in `Authorization`.

## Configuration

| var | default | |
|---|---|---|
| `PORT` / `HOST` | `3264` / `0.0.0.0` | listen address |
| `MINIS_BROWSER_CLI` | `minis-browser-use` | path to the app CLI |
| `MINIS_CALL_TIMEOUT` | `50000` | per-call bound in ms |
| `MINIS_TAB_ID` | active tab | pin a tab |
| `MINIS_CALL_TIMEOUT` | `50000` | per-call bound |
| `MINIS_DEBUG` | — | dump raw `list_tabs` / `new_tab` / CLI errors to stderr |
| `MINIS_AUTO_TAB` | `1` | open the Qwen tab automatically; `0` = use the user's tab only |
| `PAGE_POOL_SIZE` | `2` | chat tabs kept warm (memory) |
| `BODY_LIMIT` | `8mb` | JSON body cap |
| `LOG_TO_FILE` | off | write `logs/*.log` (slow on the sandbox FS) |
| `STREAMING_CHUNK_DELAY` | `0` | pause between SSE chunks, ms |
| `QWEN_UI_TRANSPORT` | `1` from the CLI | page transport; unset for direct HTTP |
| `QWEN_NATIVE_ALL` | — | body substitution for every request |
| `QWEN_LIVE` | — | forward DOM deltas (see limits) |
| `SESSION_DIR` / `LOGS_DIR` / `UPLOADS_DIR` | `session` / `logs` / `uploads` | runtime data |
| `LOG_LEVEL` | `info` | `debug` shows each step |

## Layout

```
bin/cli.mjs              banner, preflight against OpenMinis, login, ready panel
index.js                 HTTP server wiring, account menu, shutdown
src/http/app.js          express-compatible router on node:http (no deps)
src/http/multipart.js    multipart upload to disk (replaces multer)
src/api/                 chat, routes, history, upload, models, tokens
src/browser/minis.mjs    the only place that talks to minis-browser-use
src/browser/uiChat.mjs   step scripts, reconciliation, tool contract
src/browser/browser.js   page adapter (goto/evaluate) over the app browser
src/browser/auth.js      session check against the app tab
mock/                    mock CLI + daemon (fake WKWebView, real CLI contract)
tests/                   contract, transport, tool protocol, full server e2e
docs/                    architecture, openminis, tool calling, troubleshooting
```

## On an iPhone

The proxy runs inside the OpenMinis sandbox, where Node talks to an emulated filesystem: every
package that has to be resolved is a real file-system hit, and every log flush costs latency. The
build is tuned for that:

| what | before | now |
|---|---|---|
| runtime packages | 247 (puppeteer, openai, axios, ali-oss, winston, morgan…) | **0** |
| `node_modules` | 60 MB | **absent** |
| install step | `npm install` (~20 s, 4.8 MB) | none |
| boot to `GET /api/models` 200 | 341–395 ms | 290–340 ms (desktop SSD; on the phone every removed package is an emulated-FS hit, not a cached read) |
| SSE chunks | 16 chars, 20 ms apart | 64 chars, no artificial pause |
| chat tabs | 3 | 2 |
| logs | winston × 4 files always | stdout only unless `LOG_TO_FILE=1` |

HTTP is `node:http` plus a small express-compatible router, uploads are parsed in
`src/http/multipart.js`. Both are covered by `tests/test_http_shim.mjs`, so the route code kept
working unchanged.

## Tool call

```json
{"choices":[{"index":0,"message":{"role":"assistant","content":null,
 "tool_calls":[{"id":"call_02794346a7bd4e3594e4e20d","type":"function",
 "function":{"name":"get_weather","arguments":"{\"city\":\"Berlin\"}"}}]},
 "finish_reason":"tool_calls"}]}
```

Tools are flattened into a strict JSON contract in the prompt and parsed back by the upstream
`parseToolCallJson`. Raw tool JSON never reaches `delta.content`, and a partial stream can never
truncate the answer: `hasStreamedChunks` is set only when the forwarded deltas reconstruct the final
text exactly.

## Tests

```sh
npm test
```

```
tests/test_http_shim.mjs        router: params, query, JSON, 400/404/500, SSE, multipart
tests/test_login_flow.mjs       cold start: no tab, -999 on every action, login recovers
tests/test_cli_contract.mjs     envelope, -q, error envelope, wedged call bounded
tests/test_tools.mjs            composePrompt, tool protocol, no duplication
tests/test_minis_transport.mjs  grow / newnode / rewrite / live / tooljson / native
tests/test_server_e2e.mjs       real server + mock CLI: HTTP 200, exact text, exact stream
```

## Transport quirk: the app stamps `tab_id`

Every tab-contextual result gets `  tab_id: <N>` appended to its text
(`BrowserTabPool.stampTabId`). Left in place it corrupts JSON replies and credentials —
`Authorization: Bearer eyJ…  tab_id: 0` is rejected by `fetch` before it leaves the phone. The
footer is stripped at the transport boundary (`stripTabFooter` in `src/browser/minis.mjs`), and every
token is normalised by `cleanToken` in `src/utils/token.js` before it is stored or used. The mock
appends the footer on purpose so the parsers cannot regress.

## `TypeError: Load failed`

WebKit cancels a `fetch` that starts while its tab is still navigating, and the page reports it as
`TypeError: Load failed`. Two guards:

- the pinned tab must have a loaded Qwen document before any call is made (`waitForPageReady`), so a
  freshly created tab is not raced;
- `POST /chats/new` and `POST /chat/completions` retry once inside the page when the failure looks
  like a cancelled request (`Load failed`, `Failed to fetch`, `NetworkError`).

`tests/test_load_failed.mjs` reproduces it: the mock throws `Load failed` once per endpoint and the
chat completion still returns 200 with the exact answer.

## Known limits

- **`QWEN_LIVE=1` can duplicate text.** If the SPA rewrites its answer mid-stream, bytes already sent
  cannot be retracted (the historic `168 + 217 = 385` case). Default waits for the settled answer and
  sends one chunk; the `rewrite` test pins that.
- **Native body substitution is intercepted but rejected** by Qwen (`Bad_Request / Invalid input`).
  `orig_keys` / `orig_len` from `NATIVE` telemetry is what the payload shape will be rebuilt from;
  until then the DOM path answers.
- **`model` is reported, not enforced** — the tab keeps its own model.
- **No conversation continuity.** Each request opens a fresh Qwen chat; a follow-up probe
  ("how many questions so far?") answers `1`.
- **No retry/backoff** on `429` / `RGV587`; the failure surfaces as a transport error.

Logs and error codes: [`docs/troubleshooting.md`](docs/troubleshooting.md).

## Base

Fork of the `qwen-api-proxy` used by [FreeQwenApi](https://github.com/artefacted-stack/FreeQwenApi),
rewired from puppeteer to OpenMinis. Credit to the original proxy skeleton; the OpenMinis bridge,
page transport, tool guards, mock and tests are this project's.
