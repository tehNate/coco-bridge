#!/usr/bin/env bash
# Sync the Solana program's declare_id! and Anchor.toml to the program keypair.
# This is the manual equivalent of `anchor keys sync`. It modifies the working
# tree so the built .so matches the deployed program ID.
# SPDX-License-Identifier: AGPL-3.0-or-later
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROGRAM_KEYPAIR="${SOLANA_PROGRAM_KEYPAIR:-$ROOT/coco-bridge-solana/target/deploy/coco_bridge-keypair.json}"
LIB="$ROOT/coco-bridge-solana/programs/coco-bridge/src/lib.rs"
ANCHOR="$ROOT/coco-bridge-solana/Anchor.toml"

[ -f "$PROGRAM_KEYPAIR" ] || { echo "missing program keypair: $PROGRAM_KEYPAIR" >&2; exit 4; }
[ -f "$LIB" ] || { echo "missing program source: $LIB" >&2; exit 4; }
command -v solana >/dev/null 2>&1 || { echo "missing solana CLI" >&2; exit 1; }

PROGRAM_ID="$(solana address -k "$PROGRAM_KEYPAIR")"
grep -q 'declare_id!' "$LIB" || { echo "declare_id! not found in $LIB" >&2; exit 4; }

sed -i -E "s/declare_id!\(\"[^\"]*\"\)/declare_id!(\"$PROGRAM_ID\")/" "$LIB"
if [ -f "$ANCHOR" ]; then
  sed -i -E "s/(coco_bridge[[:space:]]*=[[:space:]]*)\"[^\"]*\"/\1\"$PROGRAM_ID\"/g" "$ANCHOR"
fi

echo "$PROGRAM_ID"
