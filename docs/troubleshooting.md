# Troubleshooting

Everything needed to diagnose a run is printed by the server itself when `QWEN_UI_TRANSPORT=1`:
`UISTAT {…}` for the DOM transport and `NATIVE …` for the interception path, both to stdout
(`/tmp/qwen_ui.log` in the install script).

```sh
grep -E "NATIVE|UISTAT" /tmp/qwen_ui.log | tail -n 12
```

## `UISTAT` fields

| field | meaning |
|---|---|
| `live` | deltas were forwarded to the client (`QWEN_LIVE=1`) |
| `tool_json` | the final text was parsed as a tool call, so `content` is suppressed |
| `stream_ok` | forwarded deltas reconstruct the final text exactly (`buf === text`) |
| `buf_len` | characters forwarded |
| `base` | length of the last answer leaf that existed before the click |
| `known` | markdown nodes recorded before the click |
| `nodes` | markdown nodes after the run |
| `rerender` | times the driver switched to a different answer leaf |
| `final_len` / `snap_len` / `text_len` | driver accumulator / last snapshot / delivered text |
| `dump` | last 6 markdown nodes (`cls`, `leaf`, `known`, `len`, `head`), present when `rerender > 0` |

## Error codes

| code | cause | fix |
|---|---|---|
| `NO_PROMPT_IN_PAYLOAD` | request had no text after flattening | send `messages[].content` |
| `NO_TEXTAREA` | page is not on a chat view | check the SPA actually loaded |
| `NO_SEND_BUTTON` | send button not found or still disabled | wait for the composer, retry |
| `NO_REQUEST_IN_WINDOW` | native hook armed but the SPA issued no `/chat/completions` request within `armWait` | raise `armWait`, or the click did not reach the send handler |
| `WAF_PUNISH` | raw response contains `FAIL_SYS_USER_VALIDATE` / `RGV587` / `_____tmd_____` | session is no longer trusted — re-open the SPA and solve it by hand |
| `HTTP_<status>` | non-200 from the SPA transport | inspect `head` |
| `EMPTY_NATIVE_ANSWER` | 200 but no `content` and no `tool_calls` | inspect `head`, usually `Bad_Request` |
| `EMPTY_ANSWER` | the DOM transport finished with empty text | check `dump` |
| `UI_TRANSPORT_FAIL` | driver returned nothing | inspect the log for a page-level exception |

## Symptom → cause

**Duplicated or prefixed answer (`stream_len` larger than the real answer).**
Two answer nodes existed and only the newer one is the answer. Qwen rewrote the wording, and the
head of the discarded node had already been forwarded. Diagnosed by `dump` showing two
`qwen-markdown-text-node` leaves (e.g. 178 and 217 chars) with `rerender:1`.
Reproduced deterministically by `tests/test_rewrite.mjs`: `live=true` → 385 chars, `live=false` →
217 chars, exact. Default is `live=false`; do not set `QWEN_LIVE=1` on a device where answers get
re-rendered.

**Answer truncated at some point, `stream_ok:false`, `buf_len` smaller than `final_len`.**
The push channel dropped deltas. With `buf !== text`, `hasStreamedChunks` is `false` and upstream
sends the full text as one chunk — that path is the safe one.

**Tool JSON in `delta.content`.**
`looksLikeToolJson` did not match the answer shape, so it was treated as prose. Check the raw answer
(`text`) — the model may have wrapped it in extra text.

**`TypeError: Load failed` on `chats/new`, `transport_line_count=0`, total ~2.8 s.**
WebView lost network mid-request (interfaces changed, e.g. `10.189.104.215 / 172.16.0.2` instead of
`198.18.0.1`). Not WAF: rerun once connectivity is back.

**`idle_60000ms` in the client.**
Watchdog fired while the driver was silent. The driver reports `NO_REQUEST_IN_WINDOW` itself after
`armWait` (8 s), so a driver-level idle means the page stalled — reload the SPA.

## Checking a publish

Artifact hashes are pinned in `tools/install_ui.sh` (`EXPECT_UI`) and printed at install time:

```
uiChat_md5=<served>  want_ui=<pinned>
```

If they differ, the tunnel is serving a stale copy. Always compare the served file with the local
one before blaming the code:

```sh
md5sum src/browser/uiChat.mjs
curl --http1.1 -fsSL "$TUN/uiChat.mjs" -o /tmp/ui.mjs && md5sum /tmp/ui.mjs
```

Through a Cloudflare quick tunnel use `--http1.1`: HTTP/2 over the tunnel fragments and produces
spurious `TLS connect error unexpected eof`.
