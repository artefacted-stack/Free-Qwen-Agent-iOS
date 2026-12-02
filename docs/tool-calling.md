# Tool calling

## Constraint

Qwen Chat's web API does not accept OpenAI tool schemas. Upstream disables them explicitly:

```js
const qwenTools = null; // Qwen Chat web API не умеет OpenAI tool schemas; эмулируем через JSON prompt
```

So tools travel as text, and the proxy parses the model's JSON answer back into `tool_calls`.

## Path

```
OpenAI request: {tools:[…], messages:[…]}
  │
  ├─ buildCombinedTools / toolsToPrompt / applyToolPrompt   (upstream)
  │     → system_message: "… TOOL CALLING ADAPTER ACTIVE …"
  │
  ├─ composePrompt(body)                                    (uiChat.mjs)
  │     → flattened prompt:
  │         system_message
  │         TOOLS AVAILABLE (call only if truly needed):
  │         [{"name":"get_weather","description":"…","parameters":{…}}]
  │         To call tools answer with ONLY this JSON and nothing else:
  │         {"tool_calls":[{"name":"tool_name","arguments":{}}]}
  │         <user turn>
  │
  ├─ transport: native attempt first, DOM fallback
  │
  └─ parseToolCallJson                                      (upstream routes.js)
        → strips ```json fences, repairs braces
        → choices[0].message.tool_calls = [{id:"call_<uuid24>",type:"function",function:{name,arguments}}]
        → finish_reason: "tool_calls", content: null
```

`composePrompt` appends the protocol only when the caller supplied `tools` and the `system_message`
does not already describe `tool_calls`; the upstream adapter prompt is never duplicated.

## Guards

| guard | effect |
|---|---|
| `looksLikeToolJson(text)` | detects fenced or bare `{"tool_calls":…}` / `function_call` / `name` / `tool` payloads |
| delta suppression | the moment a snapshot looks like tool JSON, forwarding to the OpenAI client stops, so raw JSON never appears in `delta.content` |
| `wantsTools` | when the request has `tools`, `onChunk` is `null` and the answer is delivered once, parsed |
| `streamFlag` | forced `true` for a tool answer so upstream does not append the JSON again as content |

## Observed device response

```json
{
  "id": "chatcmpl-1796189779487",
  "object": "chat.completion",
  "model": "qwen3.7-plus",
  "choices": [{
    "index": 0,
    "message": {
      "role": "assistant",
      "content": null,
      "tool_calls": [{
        "id": "call_02794346a7bd4e3594e4e20d",
        "type": "function",
        "function": { "name": "get_weather", "arguments": "{\"city\":\"Berlin\"}" }
      }]
    },
    "finish_reason": "tool_calls"
  }],
  "usage": { "prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 69 },
  "chatId": "0d8db392-daaa-4c99-b66b-f0ecf2087be6"
}
```

`total_tokens` equals the character length of the parsed answer — the proxy has no tokenizer.

## Limits

- A model that answers prose instead of the JSON contract yields a normal text reply; retry or
  tighten the system message.
- Tool JSON is recognised by shape, not by provider metadata, so a plain answer that happens to be a
  `tool_calls` object is parsed as a call.
- The conversation with Qwen is one-shot: the tool result has to be re-sent as a new request, which
  starts a fresh Qwen chat (see `README.md`, known limits).
