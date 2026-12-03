#!/usr/bin/env bash
set -euo pipefail

CLUSTER="${1:-devnet}"

echo "=== Deploying CoCo Bridge to $CLUSTER ==="

anchor build

anchor deploy --provider.cluster "$CLUSTER"

PROGRAM_ID=$(solana address -k target/deploy/coco_bridge-keypair.json 2>/dev/null || echo "unknown")
echo "Program ID: $PROGRAM_ID"

echo ""
echo "Next steps:"
echo "  1. Initialize config: anchor run init-config --provider.cluster $CLUSTER"
echo "  2. Initialize vault:  anchor run init-vault --provider.cluster $CLUSTER"
echo ""
echo "=== Deploy complete ==="
