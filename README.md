# Free-Qwen-Agent-iOS

OpenAI-compatible Qwen chat and **tool calling**, served from inside a real logged-in
`chat.qwen.ai` page — no WAF defeat, no challenge solving.

```sh
git clone https://github.com/artefacted-stack/Free-Qwen-Agent-iOS.git
cd Free-Qwen-Agent-iOS
npm install
npm start
```

First run asks you to sign in to Qwen once (`npm run login` also works on its own); after that the
session is reused and `npm start` goes straight to the panel.

```
  Q W E N   A G E N T   P R O X Y
  OpenAI-compatible Qwen chat + tools, served from a real page

┌─ preflight ──────────────────────────────────────────────────────────────┐
│ bind          0.0.0.0:3264                                               │
│ transport     page context (ui, native fallback)                         │
│ engine        puppeteer + stealth                                        │
│ accounts      1 active / 1 total                                         │
│ node          22.23.2                                                    │
└──────────────────────────────────────────────────────────────────────────┘

┌─ ready ──────────────────────────────────────────────────────────────────┐
│ local         http://127.0.0.1:3264                                      │
│ lan           http://192.168.1.20:3264                                   │
│ openai base   http://192.168.1.20:3264/api/v1                            │
│ models        GET /api/models                                            │
│ chat          POST /api/chat/completions                                 │
└──────────────────────────────────────────────────────────────────────────┘
```

Point any OpenAI client at it:

```python
from openai import OpenAI
client = OpenAI(base_url="http://<host>:3264/api/v1", api_key="anything")
print(client.chat.completions.create(
    model="qwen3.7-plus",
    messages=[{"role": "user", "content": "привет"}],
).choices[0].message.content)
```

## Why a browser at all

A scripted POST to `/api/v2/chat/completions` is answered by Aliyun Baxia with
`FAIL_SYS_USER_VALIDATE` / `RGV587_ERROR::SM` / `_____tmd_____/punish`. The page signs its own
requests (`bx-ua`, `bx-umidtoken`, `aliyungf_tc`), so the proxy asks the page instead of imitating it:

- **page transport (default)** — type into the composer, click Send, read the answer node, or hook
  `XMLHttpRequest`/`fetch` and let the SPA send the request itself with only the body replaced.
- **direct HTTP** — the old behaviour, kept as a fallback and available with `--no-transport`.

Tools work through a strict JSON contract in the prompt, parsed back into OpenAI `tool_calls`.
Details: [`docs/architecture.md`](docs/architecture.md), [`docs/tool-calling.md`](docs/tool-calling.md).

## Commands

| command | what it does |
|---|---|
| `npm start` | boot the proxy (login prompt if no account yet) |
| `npm start -- --login` | force the login flow, then boot |
| `npm start -- --port 3265` | another port (`-p`) |
| `npm start -- --cdp http://127.0.0.1:9222` | attach to your own Chrome instead of launching one |
| `npm start -- --visible` | watch the browser |
| `npm start -- --native` | body substitution for every request, not only tool requests |
| `npm start -- --no-transport` | pure HTTP API, no page context |
| `npm run login` / `npm run auth` | account management |
| `npm run smoke` | hit the running proxy with a few requests |
| `npm run models:sync` | refresh `src/AvailableModels.txt` |
| `npm test` | DOM fixtures, no network, no account |
| `npm run ui:publish -- /srv/dir` | publish `uiChat.mjs` + installer to a served directory |

## HTTP API

| route | |
|---|---|
| `POST /api/chat/completions` · `POST /api/v1/chat/completions` | OpenAI chat completions, `stream` supported |
| `GET /api/models` | model list |
| `GET /api/status` | account/session status |
| `GET /` · `GET /dashboard` | small status dashboard |
| `POST /api/chats` | create a Qwen chat explicitly |

`model` may be any name from `GET /api/models`; the reply reports the name back. No API key is
required — put anything in `Authorization`.

## Configuration

Everything is read from the environment (`.env` is not auto-loaded, see `.env.example`):

| var | default | |
|---|---|---|
| `PORT` / `HOST` | `3264` / `0.0.0.0` | listen address |
| `QWEN_UI_TRANSPORT` | `1` from the CLI | page transport; `0` = direct HTTP |
| `QWEN_NATIVE_ALL` | — | body substitution for every request |
| `QWEN_LIVE` | — | forward DOM deltas to the client (see limits) |
| `QWEN_CDP_URL` | — | attach to a running Chrome |
| `QWEN_VISIBLE` | — | non-headless run |
| `CHROME_PATH` | bundled Chromium | explicit browser binary |
| `SESSION_DIR` / `LOGS_DIR` / `UPLOADS_DIR` | `session` / `logs` / `uploads` | runtime data |
| `PAGE_POOL_SIZE` | `1` from the CLI | parallel SPA pages |
| `LOG_LEVEL` | `info` | `debug` shows each step |

Runtime data (`session/`, `logs/`, `uploads/`) is generated on first run and git-ignored.

## Layout

```
bin/cli.mjs              banner, preflight, login, ready panel
index.js                 express app, account menu, shutdown
src/api/                 chat, routes, history, upload, models, tokens
src/browser/             puppeteer + stealth, auth, session
src/browser/uiChat.mjs   page transport: DOM scraping + native body substitution
src/dashboard/           status page
scripts/                 auth, addAccount, models:sync, smoke
tests/                   deterministic DOM fixtures + mock SPA
tools/                   patch_ui.mjs, install_ui.sh, publish.sh
docs/                    architecture, tool calling, troubleshooting
```

## Tool call

```json
{"choices":[{"index":0,"message":{"role":"assistant","content":null,
 "tool_calls":[{"id":"call_02794346a7bd4e3594e4e20d","type":"function",
 "function":{"name":"get_weather","arguments":"{\"city\":\"Berlin\"}"}}]},
 "finish_reason":"tool_calls"}]}
```

Raw tool JSON never leaks into `delta.content`, and a partial stream can never truncate the answer:
`hasStreamedChunks` is only set when the forwarded deltas reconstruct the final text exactly.

## Known limits

- **DOM streaming is off by default.** Qwen's SPA can replace the answer node and rewrite the
  wording; bytes of the discarded node are already sent and cannot be retracted, which produced
  `168 + 217 = 385` characters for a 217-character answer. Default emits one full chunk; `QWEN_LIVE=1`
  restores deltas and that risk.
- **Native body substitution is intercepted but rejected** by Qwen (`Bad_Request / Invalid input`,
  252 bytes) — the payload still lacks fields the SPA sends. `UISTAT`/`NATIVE` telemetry carries
  `orig_keys` / `orig_head` for reconstructing it; until then the DOM transport answers.
- **`model` is reported, not enforced** in the page transport: the SPA keeps its current model.
- **No conversation continuity.** Each request opens a fresh Qwen chat; a follow-up probe
  ("how many questions so far?") answers `1`.
- **No retry/backoff** on `429` / `RGV587`; the failure surfaces as a transport error.

Logs, error codes and symptom→cause tables: [`docs/troubleshooting.md`](docs/troubleshooting.md).

## Base

Fork of the `qwen-api-proxy` used by [FreeQwenApi](https://github.com/artefacted-stack/FreeQwenApi).
MIT-style credit to the original authors of the proxy skeleton; the page transport, tool protocol
guards and tests in `src/browser/uiChat.mjs`, `tests/`, `docs/`, `tools/` are this project's.
