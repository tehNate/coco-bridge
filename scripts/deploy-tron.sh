#!/usr/bin/env bash
# Deploy the TRON host contract (Shasta first).
# SPDX-License-Identifier: AGPL-3.0-or-later
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${TRON_ENV_FILE:-/etc/coco/bridge/tron.env}"
[ -f "$ENV_FILE" ] || { echo "missing $ENV_FILE; copy config/tron.env.example and edit it" >&2; exit 4; }
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a
exec node "$ROOT/coco-bridge-tron/scripts/deploy-host.js" "$@"
