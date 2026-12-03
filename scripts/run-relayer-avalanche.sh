#!/usr/bin/env bash
# Run the Avalanche host relayer from the platform relayer key set.
# SPDX-License-Identifier: AGPL-3.0-or-later
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${AVALANCHE_ENV_FILE:-/etc/coco/bridge/avalanche.env}"
if [ -f "$ENV_FILE" ]; then
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
fi

CONFIG_DIR="${COCO_BRIDGE_DIR:-/etc/coco/bridge/avalanche}"
RELAYER_KEYS_FILE="${RELAYER_KEYS_FILE:-/etc/coco/bridge/avalanche/relayer-keys.json}"
GAS_WALLET_FILE="${GAS_WALLET_FILE:-/etc/coco/bridge/avalanche/gas-wallet.json}"

ARGS=(
  --dir "$CONFIG_DIR"
  relayer start
  --relayer-dir "$ROOT/coco-bridge-avalanche"
  --relayer-keys "$RELAYER_KEYS_FILE"
  --confirmations "${AVAX_CONFIRMATIONS:-12}"
)
if [ -f "$GAS_WALLET_FILE" ]; then
  ARGS+=(--gas-wallet "$GAS_WALLET_FILE")
fi
if [ "${DRY_RUN:-0}" = "1" ]; then
  ARGS+=(--dry-run)
fi

exec node "$ROOT/coco-bridge-cli/bin/coco-bridge.js" "${ARGS[@]}" "$@"
