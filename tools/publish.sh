#!/bin/sh
set -u
# Publish the artifacts a device needs into a directory served over a tunnel.
#   sh tools/publish.sh /path/to/served/dir
# then point the device at  https://<tunnel>/install_ui.sh
ROOT=$(cd "$(dirname "$0")/.." && pwd)
DEST="${1:-}"
if [ -z "$DEST" ]; then echo "usage: sh tools/publish.sh <served-dir>"; exit 2; fi
mkdir -p "$DEST" || exit 1

cp "$ROOT/src/browser/uiChat.mjs" "$DEST/uiChat.mjs" || exit 1
cp "$ROOT/src/browser/minis.mjs"   "$DEST/minis.mjs" || exit 1
cp "$ROOT/tools/install_ui.sh"    "$DEST/install_ui.sh" || exit 1
cp "$ROOT/tools/patch_ui.mjs"     "$DEST/patch_ui.mjs" || exit 1

UI=$(md5sum "$DEST/uiChat.mjs" | cut -d' ' -f1)
MN=$(md5sum "$DEST/minis.mjs" | cut -d' ' -f1)
PT=$(md5sum "$DEST/patch_ui.mjs" | cut -d' ' -f1)
echo "published_to=$DEST"
echo "uiChat_md5=$UI"
echo "minis_md5=$MN"
echo "patch_md5=$PT"

PIN_UI=$(grep -o 'EXPECT_UI="[0-9a-f]*"' "$DEST/install_ui.sh" | tr -d '"' | cut -d= -f2)
PIN_PT=$(grep -o 'EXPECT_PATCH="[0-9a-f]*"' "$DEST/install_ui.sh" | tr -d '"' | cut -d= -f2)
if [ "$PIN_UI" != "$UI" ]; then echo "WARN_PIN_UI pinned=$PIN_UI served=$UI"; fi
if [ "$PIN_PT" != "$PT" ]; then echo "WARN_PIN_PATCH pinned=$PIN_PT served=$PT"; fi

TUN="${QWEN_TUN:-}"
if [ -n "$TUN" ]; then
  for f in uiChat.mjs minis.mjs install_ui.sh patch_ui.mjs; do
    i=0
    while [ "$i" -lt 5 ]; do
      if curl --http1.1 -fsSL --retry 3 --max-time 60 "$TUN/$f" -o /tmp/_pub.bin 2>/dev/null; then
        A=$(md5sum /tmp/_pub.bin | cut -d' ' -f1)
        B=$(md5sum "$DEST/$f" | cut -d' ' -f1)
        if [ "$A" = "$B" ]; then echo "tunnel_$f=MATCH $A"; else echo "tunnel_$f=DIFF served=$A local=$B"; fi
        break
      fi
      i=$((i + 1))
      sleep 1
    done
    if [ "$i" -ge 5 ]; then echo "tunnel_$f=FETCH_FAILED"; fi
  done
fi
