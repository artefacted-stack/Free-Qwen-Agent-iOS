#!/bin/sh
set -u
REPO="${QWEN_REPO:-$HOME/FreeQwenApi}"
TUN="${QWEN_TUN:-https://tear-club-scene-latina.trycloudflare.com}"
DRY="${DRY:-0}"
EXPECT_UI="5e619acb68b30a77ee559aa4127886e6"
EXPECT_MINIS="161968e76de94e415b0ae1663153774a"
EXPECT_PATCH="3c9c44d643842fb363f7b8568f9f99dc"
PORT_="${PORT:-3264}"

echo "== repo=$REPO tunnel=$TUN dry=$DRY"
if [ ! -f "$REPO/src/api/chat.js" ]; then echo "FAIL_NO_CHATJS"; exit 1; fi
mkdir -p "$REPO/src/browser" /tmp

CF="--http1.1 -fsSL --retry 5 --retry-delay 2 --max-time 90"
if curl --help 2>&1 | grep -q retry-all-errors; then CF="$CF --retry-all-errors"; fi

fetch() {
  curl $CF "$1" -o "$2"
}

fetch "$TUN/uiChat.mjs" "$REPO/src/browser/uiChat.mjs" || { echo "FAIL_DL_UI"; exit 1; }
echo "uiChat_md5=$(md5sum "$REPO/src/browser/uiChat.mjs" | cut -d' ' -f1)"
echo "want_ui=$EXPECT_UI"
fetch "$TUN/minis.mjs" "$REPO/src/browser/minis.mjs" || { echo "FAIL_DL_MINIS"; exit 1; }
echo "minis_md5=$(md5sum "$REPO/src/browser/minis.mjs" | cut -d' ' -f1)"
echo "want_minis=$EXPECT_MINIS"

HAVE_PATCH=$(grep -c QWEN_UI_TRANSPORT "$REPO/src/api/chat.js")
echo "patch_present=$HAVE_PATCH"
node --check "$REPO/src/api/chat.js" && echo "CHATJS_SYNTAX_OK" || { echo "FAIL_CHATJS_SYNTAX"; exit 1; }
if [ "$HAVE_PATCH" = "0" ]; then
  fetch "$TUN/patch_ui.mjs" /tmp/patch_ui.mjs || echo "DL_PATCH_FAILED_USE_INLINE"
  P_MD5=$(md5sum /tmp/patch_ui.mjs 2>/dev/null | cut -d' ' -f1)
  if [ "$P_MD5" != "$EXPECT_PATCH" ]; then
    echo "patch_source=inline"
  cat > /tmp/patch_ui.mjs <<'PEOF'
import fs from 'node:fs';

const NL = String.fromCharCode(10);
const repo = process.argv[2] || process.env.QWEN_REPO || (process.env.HOME + '/FreeQwenApi');
const p = repo + '/src/api/chat.js';
const m = repo + '/src/browser/uiChat.mjs';
const bkp = p + '.uibak';

console.log('repo=' + repo);
if (!fs.existsSync(p)) { console.log('TARGET_MISSING ' + p); process.exit(1); }
const src = fs.readFileSync(p, 'utf8');
const anchor = 'async function executeApiRequest(page, apiUrl, payload, token, onChunk = null) {';
const hits = src.split(anchor).length - 1;
console.log('module_present=' + fs.existsSync(m));
console.log('anchor_hits=' + hits);
if (src.indexOf('QWEN_UI_TRANSPORT') >= 0) { console.log('ALREADY_APPLIED'); process.exit(0); }
if (hits !== 1) { console.log('NOT_APPLIED_BAD_ANCHOR'); process.exit(1); }
if (!fs.existsSync(bkp)) { fs.writeFileSync(bkp, src); console.log('backup=' + bkp); }
const block = [
  "    if (process.env.QWEN_UI_TRANSPORT === '1') {",
  '        try {',
  "            const mod = await import('../browser/uiChat.mjs');",
  '            const ui = await mod.uiChatComplete(page, payload, onChunk);',
  '            if (ui && ui.success) {',
  "                logInfo('UI transport answered through page context');",
  '                return ui;',
  '            }',
  "            logWarn('UI transport no answer: ' + ((ui && ui.error) || 'unknown'));",
  '        } catch (e) {',
  "            logWarn('UI transport unavailable: ' + ((e && e.message) || e));",
  '        }',
  '    }'
].join(NL);
const out = src.replace(anchor, anchor + NL + block);
fs.writeFileSync(p, out);
console.log('APPLIED bytes=' + out.length);

PEOF
  else
    echo "patch_source=download"
  fi
  node /tmp/patch_ui.mjs "$REPO" || { echo "FAIL_PATCH"; exit 1; }
  node --check "$REPO/src/api/chat.js" && echo "CHATJS_SYNTAX_OK_AFTER_PATCH" || { echo "FAIL_CHATJS_SYNTAX"; exit 1; }
  grep -n QWEN_UI_TRANSPORT "$REPO/src/api/chat.js" | head -3
else
  echo "patch_skip=already_applied"
fi

if [ "$DRY" = "1" ]; then echo "DRY_DONE"; exit 0; fi

if command -v pkill >/dev/null 2>&1; then
  pkill -f "node index.js" || echo "no_prev_process"
else
  for pr in $(ps ax 2>/dev/null | grep "index.js" | grep -v grep | grep -v polyfill | awk '{print $1}'); do
    echo "killing $pr"; kill "$pr" || true
  done
fi
sleep 2

cd "$REPO" || { echo "FAIL_CD"; exit 1; }
NATIVE="${NATIVE:-0}"
NAT_ENV=""
if [ "$NATIVE" = "1" ]; then NAT_ENV="QWEN_NATIVE_ALL=1"; fi
echo "native_all=$NATIVE"
env QWEN_UI_TRANSPORT=1 LOG_LEVEL=info SKIP_ACCOUNT_MENU=1 PAGE_POOL_SIZE=1 $NAT_ENV nohup node index.js > /tmp/qwen_ui.log 2>&1 &
echo "server_pid=$!"

i=0
code=000
while [ "$i" -lt 40 ]; do
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 6 "http://127.0.0.1:$PORT_/api/models" || echo 000)
  if [ "$code" = "200" ]; then break; fi
  i=$((i + 1))
  sleep 1
done
echo "models_http=$code tries=$i"

ALL_IPS=$(node -e 'const os=require("os");const l=[];for(const n of Object.values(os.networkInterfaces())){for(const i of n){if(i.family==="IPv4"&&!i.internal){l.push(i.address);}}};process.stdout.write(l.join(" "));')
IP=$(echo "$ALL_IPS" | awk '{print $1}')
if [ -z "$IP" ]; then IP=unknown; fi
echo "all_ips=$ALL_IPS"
echo "device_ip=$IP"
echo "BASE_URL=http://$IP:$PORT_/api/v1"

echo "== request"
curl -N -sS --max-time 180 -X POST "http://127.0.0.1:$PORT_/api/chat/completions" \
  -H 'Content-Type: application/json' \
  -d '{"model":"qwen3.7-plus","messages":[{"role":"user","content":"Ответь одним предложением: что такое risk control"}],"stream":true}' \
  -o /tmp/sse_ui.txt -w 'http=%{http_code} bytes=%{size_download} total=%{time_total}\n'
echo "== sse_head"
head -c 900 /tmp/sse_ui.txt
echo
node -e 'const fs=require("fs");const raw=fs.readFileSync("/tmp/sse_ui.txt","utf8");let s="";for(const line of raw.split(String.fromCharCode(10))){const t=line.trim();if(t.indexOf("data:")!==0)continue;const j=t.slice(5).trim();if(j==="[DONE]")continue;try{const o=JSON.parse(j);const c=o.choices&&o.choices[0]&&o.choices[0].delta;if(c&&c.content){s+=c.content;}}catch(e){}}const w=(x)=>process.stdout.write(x+String.fromCharCode(10));w("stream_len="+s.length);w("stream_head="+s.slice(0,200));w("stream_tail="+s.slice(-200));'

echo "== request2 (shared-thread probe)"
curl -N -sS --max-time 180 -X POST "http://127.0.0.1:$PORT_/api/chat/completions" \
  -H 'Content-Type: application/json' \
  -d '{"model":"qwen3.7-plus","messages":[{"role":"user","content":"Сколько моих вопросов было в этом чате до этого? Ответь одним числом."}],"stream":false}' \
  -o /tmp/json_ui.txt -w 'http=%{http_code} bytes=%{size_download} total=%{time_total}\n'
head -c 600 /tmp/json_ui.txt
echo

TOOLS_BODY='{"model":"qwen3.7-plus","stream":false,"tools":[{"type":"function","function":{"name":"get_weather","description":"Current weather for a city","parameters":{"type":"object","properties":{"city":{"type":"string"}},"required":["city"]}}}],"messages":[{"role":"user","content":"Какая сейчас погода в Берлине? Вызови инструмент get_weather."}]}'
echo "== request3 (tool calling)"
curl -sS --max-time 240 -X POST "http://127.0.0.1:$PORT_/api/chat/completions" \
  -H 'Content-Type: application/json' \
  -d "$TOOLS_BODY" -o /tmp/tool_ui.txt -w 'http=%{http_code} bytes=%{size_download} total=%{time_total}\n'
echo "tool_calls_hits=$(grep -c tool_calls /tmp/tool_ui.txt)"
head -c 800 /tmp/tool_ui.txt
echo

echo "== log_tail"
tail -n 14 /tmp/qwen_ui.log

echo "== transport_lines"
grep -E "NATIVE|UISTAT" /tmp/qwen_ui.log | tail -n 12
echo "transport_line_count=$(grep -cE "NATIVE|UISTAT" /tmp/qwen_ui.log 2>/dev/null || echo 0)"
echo "== done"
