#!/usr/bin/env bash
# Dispatch to the chain-specific relayer.
# SPDX-License-Identifier: AGPL-3.0-or-later
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CHAIN=""
ARGS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --chain) CHAIN="$2"; shift 2 ;;
    *) ARGS+=("$1"); shift ;;
  esac
done
case "$CHAIN" in
  avalanche|tron|solana) ;;
  *) echo "usage: $0 --chain avalanche|tron|solana [args]" >&2; exit 2 ;;
esac
exec "$ROOT/scripts/run-relayer-$CHAIN.sh" "${ARGS[@]}"
