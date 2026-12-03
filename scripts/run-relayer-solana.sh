#!/usr/bin/env bash
# Solana relayer status. The relayer client is intentionally not enabled in
# this release: the program is still global (no per-host config/vault), and the
# devnet E2E has not passed.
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

cat <<EOF
Solana relayer is NOT enabled in this release.

Why:
  - The program is still global; per-host config, vault, fees, and caps are pending.
  - No live devnet E2E has passed because the devnet wallet has no SOL.
  - Starting a relayer before those gates would risk unbacked releases.

What works today:
  $ROOT/scripts/test-solana-local.sh
    local validator, program deploy, initialize, lock, 2-of-2 unlock, replay rejection

After the per-host program and devnet E2E are green, this script will be
replaced with the real relayer. Do not point a production host at it yet.
EOF
exit 2
