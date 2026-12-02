# Troubleshooting

Everything useful is printed by the server when `QWEN_UI_TRANSPORT=1`: `UISTAT {…}` for the page
transport and `NATIVE …` for the interception path.

```sh
grep -E "NATIVE|UISTAT" /tmp/qwen.log | tail -n 12
```

## `UISTAT` fields

| field | meaning |
|---|---|
| `live` | deltas were forwarded to the client (`QWEN_LIVE=1`) |
| `tool_json` | the answer was recognised as a tool call, `content` is suppressed |
| `stream_ok` | forwarded deltas reconstruct the final text exactly |
| `deltas` / `delivered` | number of forwarded chunks and their total length |
| `text_len` | length of the delivered answer |
| `settled` | the page reported the answer as stable before the deadline |
| `ms` | wall time of the whole page exchange |
| `native_error` | why the native attempt fell back to the DOM path |

## Error codes

| code | cause | fix |
|---|---|---|
| `CLI_MISSING` | `minis-browser-use` not found | open the app shell, or set `MINIS_BROWSER_CLI` |
| `CLI_TIMEOUT` | the app did not answer in `MINIS_CALL_TIMEOUT` | the tab is wedged (GH#245); the client retries once |
| `CLI_BAD_JSON` | stdout was not an envelope | check the binary on `PATH` is the real one |
| `CLI_ERROR_*` | the app returned `ok:false` | read `.error.message` |
| `NO_PROMPT_IN_PAYLOAD` | nothing left after flattening the messages | send `messages[].content` |
| `NO_TEXTAREA` | the tab is not on a chat view | the proxy navigates on boot; check the tab |
| `NO_SEND_BUTTON` | the composer never became sendable | the page is still loading or the session expired |
| `NO_REQUEST_IN_WINDOW` | no `/chat/completions` request after the click | the send handler did not run — retry |
| `EMPTY_ANSWER` | the page settled with no text | inspect `settled` / `ms` |
| `WAF_PUNISH` | raw response contains `FAIL_SYS_USER_VALIDATE` / `RGV587` / `_____tmd_____` | reload the tab and pass the challenge by hand |
| `HTTP_<status>` | non-200 from the SPA transport | inspect the captured head |
| `EMPTY_NATIVE_ANSWER` | 200 but no content and no tool calls | usually `Bad_Request`, see `orig_keys` |
| `MINIS_PAGE_UNAVAILABLE` | the install script could not run | the tab was closed mid-request |

## Symptom → cause

**A stub answer, then the real one (duplicated text).** The page rewrote the answer node and the
client already received the stale head. Only possible with `QWEN_LIVE=1`; unset it. Covered by the
`rewrite` case in `tests/test_minis_transport.mjs`.

**Tool JSON appearing in `delta.content`.** The answer shape was not recognised as a tool call. Check
`tool_json` in `UISTAT` and the raw answer — the model may have wrapped the JSON in prose.

**`JavaScript timed out after 45s`.** A script pinned the page's JS thread. The wait is sliced to
38 s, so this means the page itself is stuck: reload the tab (the app reclaims it).

**`list_tabs` returns `No tabs open.`** while the app is running — the tab pool died. Update the app
to 1.14+, where the pool rebuild is fixed; the proxy retries the call once.

**First request after boot is slow.** It installs the hooks and, if the tab is not on
`chat.qwen.ai`, navigates there and waits for the composer. Later requests skip both.

**`model` is reported but not enforced.** The page transport cannot switch the SPA's model; the reply
carries the requested name, the answer comes from whatever the tab uses.

**No conversation continuity.** Every OpenAI request opens a fresh chat on the Qwen side; a follow-up
probe ("how many questions so far?") answers `1`.

## `list_tabs` looks empty / `0 tab(s)`

OpenMinis answers `list_tabs` with **text**, not JSON:

```
Open tabs:
  Tab 0: Qwen — https://chat.qwen.ai/ *      (* = the selected tab)
```

Older builds of this proxy parsed that as a JSON array, so every pool looked empty and login waited
forever. Since 0.7.0 the text format is parsed directly (`minis.parseTabs`), `(blank)` is mapped to
`about:blank`, and the `[agent …]` tag is stripped. If you want to see the raw reply:

```sh
MINIS_DEBUG=1 npm start
```

Two more app-side rules matter:

- Each **chat** has its own tab pool. A tab opened from another chat (or from the standalone
  browser sheet) is not visible to the shell of this chat — open the browser in the chat where the
  terminal runs.
- `Tab 0 … *` marks the selected tab. The proxy pins that id (`tab_id`) for every later call, so a
  request cannot drift onto another tab.

## The tab is created but you cannot see it

`minis-browser-use` can create tabs, but it cannot open the app UI: the browser is `BrowserSheetView`,
a SwiftUI sheet owned by the chat, and there is no action or `minis://` URL to present it. So the tab
exists in the pool and stays invisible until **you** open the browser.

- Tap the browser button in the chat where the terminal runs — the `chat.qwen.ai` tab is already
  there, sign in.
- Or ask the chat agent to `navigate` to `https://chat.qwen.ai`: the `browser_use` tool drives the
  same pool, and the sheet shows up when the agent acts.
- Each chat has its own pool. A shell without a chat (standalone terminal) has none — `list_tabs`
  answers `No tabs open.` no matter what the app shows elsewhere. Run the proxy from a chat.

The login loop reports what it sees, so silence is not ambiguous:

```
OpenMinis: вкладка грузится: chat.qwen.ai/ [interactive]
OpenMinis: вкладка на странице входа Qwen — нужен логин (chat.qwen.ai/auth?action=signin)
OpenMinis: токен получен (localStorage.token)
```

## `Не удалось создать чат: TypeError: Load failed`

That is WebKit, not the network: a fetch issued while the tab is still navigating gets cancelled and
the page sees `Load failed`. Since 0.7.5 the proxy waits for a loaded document (`waitForPageReady`)
and retries the call once inside the page. If it persists, the tab is on the wrong origin — check
`list_tabs` and make sure the page is `https://chat.qwen.ai/`, not `about:blank`.

## A chat request fails with `нет открытых вкладок`

The app releases tabs when the process that used them exits, so a server started in a new process can
find an empty pool. Since 0.7.4 the request itself heals that: the pinned tab is validated, and a
stale one (`-999`, `no tabs`, `closed`) is replaced by a single fresh tab before the call is retried —
the request does not fail.

`MINIS_AUTO_TAB=0` turns the healing off; then a missing tab is an error by design.

## Login waits and finds nothing

By default the proxy opens the tab itself (`new_tab` with the URL). If the console keeps printing
«жду вход в Qwen…», the tab exists but no session appeared in it, or the app refused to open it.

1. Look at the log: `MINIS_DEBUG=1 npm run login` prints the raw `new_tab` / `list_tabs` replies.
   `Maximum of N tabs reached` means the app is at its tab limit — close a tab and retry.
2. Check what the app reports: `minis-browser-use --json '{"action":"list_tabs"}'` — the URL has to
   contain `chat.qwen.ai`, otherwise it is skipped on purpose. With `MINIS_AUTO_TAB=0` you have to
   open that tab yourself.
3. Check the session is there: `minis-browser-use --json '{"action":"execute_js","script":"return localStorage.getItem(\"token\");"}'`.
4. `NSURLErrorDomain error -999` in the log means the app had no WebView to load into. The proxy
   no longer navigates, so it cannot trigger that itself; if you see it, it came from the app side.
