#!/usr/bin/env bash
# Build, deploy, and initialize the Solana bridge program.
# Devnet/testnet only until the per-host config and devnet E2E pass.
# SPDX-License-Identifier: AGPL-3.0-or-later
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${SOLANA_ENV_FILE:-/etc/coco/bridge/solana.env}"
if [ -f "$ENV_FILE" ]; then
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
fi

CLUSTER="${SOLANA_CLUSTER:-devnet}"
RPC="${SOLANA_RPC:-https://api.devnet.solana.com}"
KEYPAIR="${SOLANA_KEYPAIR:-$HOME/.config/solana/id.json}"
PROGRAM_KEYPAIR="${SOLANA_PROGRAM_KEYPAIR:-$ROOT/coco-bridge-solana/target/deploy/coco_bridge-keypair.json}"
SO="${SOLANA_SO:-$ROOT/coco-bridge-solana/target/deploy/coco_bridge.so}"

case "$CLUSTER" in
  mainnet|mainnet-beta|https://api.mainnet*)
    [ "${SOLANA_MAINNET_CONFIRM:-}" = "I_UNDERSTAND" ] || {
      echo "REFUSING mainnet: the Solana program is not per-host and the devnet E2E is pending." >&2
      echo "Use devnet, or set SOLANA_MAINNET_CONFIRM=I_UNDERSTAND after a written approval." >&2
      exit 5
    }
    ;;
esac

for c in solana solana-keygen node; do command -v "$c" >/dev/null 2>&1 || { echo "missing $c" >&2; exit 1; }; done
[ -f "$KEYPAIR" ] || { echo "missing Solana keypair: $KEYPAIR" >&2; exit 4; }

if [ ! -f "$PROGRAM_KEYPAIR" ]; then
  echo "==> generating program keypair (back this up; it controls upgrades)"
  mkdir -p "$(dirname "$PROGRAM_KEYPAIR")"
  solana-keygen new --no-bip39-passphrase -o "$PROGRAM_KEYPAIR" >/dev/null
fi
PROGRAM_ID="$(SOLANA_PROGRAM_KEYPAIR="$PROGRAM_KEYPAIR" "$ROOT/scripts/sync-solana-program-id.sh")"
echo "program id: $PROGRAM_ID"
echo "cluster:    $CLUSTER"

if [ "${SOLANA_SKIP_BUILD:-0}" != "1" ]; then
  echo "==> building Solana program"
  if command -v cargo-build-sbf >/dev/null 2>&1; then
    ( cd "$ROOT/coco-bridge-solana" && cargo-build-sbf \
        --manifest-path programs/coco-bridge/Cargo.toml \
        --sbf-out-dir target/deploy )
  elif command -v cargo >/dev/null 2>&1; then
    ( cd "$ROOT/coco-bridge-solana" && cargo build-sbf \
        --manifest-path programs/coco-bridge/Cargo.toml \
        --sbf-out-dir target/deploy )
  else
    echo "missing cargo-build-sbf / Solana toolchain" >&2
    exit 1
  fi
fi
[ -f "$SO" ] || { echo "missing program binary: $SO" >&2; exit 4; }

echo "==> deploying"
solana program deploy "$SO" \
  --program-id "$PROGRAM_KEYPAIR" \
  --url "$CLUSTER" \
  --keypair "$KEYPAIR"

THRESHOLD="${SOLANA_THRESHOLD:-2}"
if [ -z "${SOLANA_RELAYER_KEYPAIRS:-}" ] && [ "$THRESHOLD" -gt 1 ]; then
  echo "warning: no SOLANA_RELAYER_KEYPAIRS; using threshold 1 (admin only)" >&2
  THRESHOLD=1
fi
INIT_ARGS=(
  --rpc "$RPC"
  --keypair "$KEYPAIR"
  --program-id "$PROGRAM_ID"
  --threshold "$THRESHOLD"
)
if [ -n "${SOLANA_RELAYER_KEYPAIRS:-}" ]; then
  IFS=',' read -ra _keys <<< "$SOLANA_RELAYER_KEYPAIRS"
  for k in "${_keys[@]}"; do [ -n "$k" ] && INIT_ARGS+=(--relayer-keypair "$k"); done
fi
if [ "${SOLANA_CREATE_TEST_MINT:-0}" = "1" ]; then
  INIT_ARGS+=(--create-test-mint --supply "${SOLANA_TEST_SUPPLY:-1000000}")
elif [ -n "${SOLANA_MINT:-}" ]; then
  INIT_ARGS+=(--mint "$SOLANA_MINT")
fi

echo "==> initializing config and vault"
node "$ROOT/scripts/init-solana.js" "${INIT_ARGS[@]}"

echo
echo "Program: $PROGRAM_ID"
echo "Back up $PROGRAM_KEYPAIR and the relayer keypairs."
echo "The Solana relayer is not enabled yet; run scripts/test-solana-local.sh"
echo "for the local lock/unlock E2E, and wait for the per-host config release."
