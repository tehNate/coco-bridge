#!/usr/bin/env bash
# Local Solana validator E2E: deploy the program and run lock/unlock + replay.
# Requires the Solana CLI and cargo-build-sbf. No devnet funds needed.
# SPDX-License-Identifier: AGPL-3.0-or-later
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
KEYPAIR="${SOLANA_KEYPAIR:-$HOME/.config/solana/id.json}"
PROGRAM_KEYPAIR="${SOLANA_PROGRAM_KEYPAIR:-$ROOT/coco-bridge-solana/target/deploy/coco_bridge-keypair.json}"
SO="${SOLANA_SO:-$ROOT/coco-bridge-solana/target/deploy/coco_bridge.so}"
LEDGER="${SOLANA_LEDGER:-/tmp/coco-solana-ledger}"
RPC="http://127.0.0.1:8899"

for c in solana solana-keygen solana-test-validator node; do
  command -v "$c" >/dev/null 2>&1 || { echo "missing $c (install the Solana CLI)" >&2; exit 1; }
done

if [ ! -f "$KEYPAIR" ]; then
  echo "==> generating local deployer keypair"
  mkdir -p "$(dirname "$KEYPAIR")"
  solana-keygen new --no-bip39-passphrase -o "$KEYPAIR" >/dev/null
fi
if [ ! -f "$PROGRAM_KEYPAIR" ]; then
  echo "==> generating local program keypair"
  mkdir -p "$(dirname "$PROGRAM_KEYPAIR")"
  solana-keygen new --no-bip39-passphrase -o "$PROGRAM_KEYPAIR" >/dev/null
fi

PROGRAM_ID="$(SOLANA_PROGRAM_KEYPAIR="$PROGRAM_KEYPAIR" "$ROOT/scripts/sync-solana-program-id.sh")"
echo "program id: $PROGRAM_ID"

if [ "${SOLANA_SKIP_BUILD:-0}" != "1" ]; then
  echo "==> building program"
  if command -v cargo-build-sbf >/dev/null 2>&1; then
    ( cd "$ROOT/coco-bridge-solana" && cargo-build-sbf \
        --manifest-path programs/coco-bridge/Cargo.toml \
        --sbf-out-dir target/deploy )
  else
    ( cd "$ROOT/coco-bridge-solana" && cargo build-sbf \
        --manifest-path programs/coco-bridge/Cargo.toml \
        --sbf-out-dir target/deploy )
  fi
fi
[ -f "$SO" ] || { echo "missing program binary: $SO" >&2; exit 4; }

echo "==> starting local validator"
rm -rf "$LEDGER"
solana-test-validator --reset --ledger "$LEDGER" --quiet >/tmp/coco-solana-validator.log 2>&1 &
VALIDATOR_PID=$!
cleanup() {
  kill "$VALIDATOR_PID" 2>/dev/null || true
  wait "$VALIDATOR_PID" 2>/dev/null || true
}
trap cleanup EXIT
for i in $(seq 1 60); do
  if solana cluster-version --url "$RPC" >/dev/null 2>&1; then break; fi
  sleep 1
done
solana cluster-version --url "$RPC" >/dev/null 2>&1 || {
  echo "validator did not start; see /tmp/coco-solana-validator.log" >&2
  exit 1
}

echo "==> funding deployer"
solana airdrop 100 --url "$RPC" --keypair "$KEYPAIR" >/dev/null

echo "==> deploying program"
solana program deploy "$SO" \
  --program-id "$PROGRAM_KEYPAIR" \
  --url "$RPC" \
  --keypair "$KEYPAIR" >/dev/null

echo "==> running local E2E"
SOLANA_RPC="$RPC" SOLANA_PROGRAM_ID="$PROGRAM_ID" SOLANA_KEYPAIR="$KEYPAIR" \
  node "$ROOT/coco-bridge-solana/scripts/test-local-e2e.js"
