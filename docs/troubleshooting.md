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

## `NSURLErrorDomain error -999` on login

`-999` is `NSURLErrorCancelled`: WKWebView dropped the load, usually because the tab pool was
empty and the app had no WebView to navigate. Since 0.6.1 the proxy creates the tab first
(`new_tab`, foreground) and retries navigation twice, so a cold app recovers on its own.

If it still fails:

1. Open the in-app browser manually, then rerun `npm run login`.
2. Check `minis-browser-use list_tabs` — an empty list means the app is not exposing a tab yet.
3. Login waits 5 minutes for the token; a wrong tab (not `chat.qwen.ai`) is reported as
   `поле ввода не найдено`.
