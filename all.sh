#!/bin/bash
# Every task at every level for one model, easy tasks first. One at a time (a local model has one slot).
#   ./all.sh qwen4            ./all.sh qwen4 "kit,facts"   (one level only)
#   ./all.sh gold             grade every reference answer (do this after changing the kit, the host or a check)
cd "$(dirname "$0")"
M=${1:?model name from models.json}
TASKS="send-eth wrap-eth aave-usdc stake-eth morpho-vaults earn-usdc borrow-usdc ens-register"
if [ "$M" = gold ]; then
  for T in $TASKS; do node run.mjs "$T" --app "gold/$T.tsx" --as gold --with kit,facts | grep -v "^  PASS"; done
  exit
fi
npm run -s skills
LEVELS=${2:-"kit,facts,skills kit,facts kit,skills kit skills -"}
for L in $LEVELS; do
  for T in $TASKS; do
    if [ "$L" = "-" ]; then node run.mjs "$T" --model "$M"; else node run.mjs "$T" --model "$M" --with "$L"; fi
  done
done
node report.mjs
