#!/usr/bin/env sh
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/extension"
OUT="$ROOT/extension-firefox"

rm -rf "$OUT"
mkdir -p "$OUT"
cp -R "$SRC"/. "$OUT"/
mv "$OUT/manifest.firefox.json" "$OUT/manifest.json"
rm -f "$OUT/manifest.firefox.json"
echo "Firefox extension built at: $OUT"
echo "Load it in Firefox via about:debugging -> This Firefox -> Load Temporary Add-on -> $OUT/manifest.json"