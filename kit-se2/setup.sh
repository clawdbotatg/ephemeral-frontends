#!/bin/bash
# Make .se2: a stock Scaffold-ETH 2 app with our few files on top. Once, about 5 minutes, 2.3 GB.
#   kit-se2/setup.sh            → .se2
#   kit-se2/setup.sh /some/dir  → there instead
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-$HERE/.se2}"
[ -e "$OUT/node_modules/.bin/next" ] && { echo "$OUT is already set up."; exit 0; }
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
npx --yes create-eth@latest -s foundry --skip-install se2
cd se2/packages/nextjs
rm -rf app/debug app/blockexplorer
# on its own, outside the monorepo: plain npm, no workspace
npm install --no-audit --no-fund --legacy-peer-deps
npm install --no-audit --no-fund --legacy-peer-deps --no-save poseidon-lite@0.3.0
mkdir -p "$OUT"
cp -R . "$OUT/"
cp -R "$HERE/kit-se2/services" "$HERE/kit-se2/components" "$HERE/kit-se2/utils" "$HERE/kit-se2/scaffold.config.ts" "$HERE/kit-se2/next.config.ts" "$OUT/"
echo "Made $OUT"
