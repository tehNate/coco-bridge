#!/usr/bin/env bash
# Prepare an Avalanche host: init (if needed), create, deploy, register,
# configure. Safe to re-run; each step is skipped once the config records it.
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
FACTORY_STATE="${FACTORY_STATE_FILE:-$CONFIG_DIR/factory.json}"
CLI="$ROOT/coco-bridge-cli/bin/coco-bridge.js"
NODE="${NODE:-node}"

[ -f "$FACTORY_STATE" ] || {
  echo "missing factory state: $FACTORY_STATE" >&2
  echo "Run scripts/deploy-factory.sh first, or set FACTORY_STATE_FILE." >&2
  exit 4
}
[ -f "$CONFIG_DIR/config.json" ] || {
  echo "==> initializing host config in $CONFIG_DIR"
  FACTORY="$(node -p "require(process.argv[1]).factory" "$FACTORY_STATE")"
  PLATFORM_TAXES="$(node -p "require(process.argv[1]).platformTaxes" "$FACTORY_STATE")"
  PLATFORM_EXPENSES="$(node -p "require(process.argv[1]).platformExpenses" "$FACTORY_STATE")"
  PLATFORM_ADMIN="$(node -p "require(process.argv[1]).platformAdmin" "$FACTORY_STATE")"
  RELAYERS="$(node -p "require(process.argv[1]).relayers.join(',')" "$FACTORY_STATE")"
  THRESHOLD="$(node -p "require(process.argv[1]).threshold" "$FACTORY_STATE")"
  "$NODE" "$CLI" --dir "$CONFIG_DIR" init \
    --factory "$FACTORY" \
    --platform-taxes "$PLATFORM_TAXES" \
    --platform-expenses "$PLATFORM_EXPENSES" \
    --platform-admin "$PLATFORM_ADMIN" \
    --relayers "$RELAYERS" \
    --threshold "$THRESHOLD" \
    --evm-rpc "${AVAX_RPC:-https://api.avax.network/ext/bc/C/rpc}" \
    --evm-chain-id "${AVAX_CHAIN_ID:-43114}" \
    --coco-rpc "${COCO_WS:-ws://127.0.0.1:9944}" \
    --name "${HOST_NAME:-My CoCo Bridge}" \
    --fee-bps "${HOST_FEE_BPS:-20}" \
    --min-avax "${MIN_AVAX:-15500000000000000000}" \
    --cap-avax "${CAP_AVAX:-100000000000000000000}" \
    --min-usdc "${MIN_USDC:-100000000}" \
    --cap-usdc "${CAP_USDC:-1000000000}"
}

host_id() { node -p "try{require(process.argv[1]).host.hostId ?? ''}catch(e){''}" "$CONFIG_DIR/config.json"; }
bridge()  { node -p "try{require(process.argv[1]).host.bridge ?? ''}catch(e){''}" "$CONFIG_DIR/config.json"; }
active()  { node -p "try{require(process.argv[1]).host.active ? '1' : ''}catch(e){''}" "$CONFIG_DIR/config.json"; }

"$NODE" "$CLI" --dir "$CONFIG_DIR" status

if [ -z "$(host_id)" ]; then
  echo "==> creating CoCo host"
  "$NODE" "$CLI" --dir "$CONFIG_DIR" host create --name "${HOST_NAME:-My CoCo Bridge}"
else
  echo "==> CoCo host already exists: $(host_id)"
fi

if [ -z "$(bridge)" ]; then
  echo "==> deploying Avalanche host contract"
  "$NODE" "$CLI" --dir "$CONFIG_DIR" host deploy
else
  echo "==> Avalanche host already deployed: $(bridge)"
fi

echo "==> registering host assets on CoCo (safe to re-run)"
"$NODE" "$CLI" --dir "$CONFIG_DIR" host register

if [ -z "$(active)" ]; then
  echo "==> configuring Avalanche host and activating assets"
  "$NODE" "$CLI" --dir "$CONFIG_DIR" host configure
else
  echo "==> host is already active"
fi

echo
echo "Host ready. Back up $CONFIG_DIR/keys.enc.json and the seed phrase."
echo "The platform relayer must be running to mint/release:"
echo "  $ROOT/scripts/run-relayer-avalanche.sh"
