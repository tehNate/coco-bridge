#!/usr/bin/env bash
# Deploy the Avalanche host factory (platform operator step).
# SPDX-License-Identifier: AGPL-3.0-or-later
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${AVAX_FACTORY_ENV:-/etc/coco/bridge/avalanche-factory.env}"
if [ -f "$ENV_FILE" ]; then
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
fi
exec node "$ROOT/scripts/deploy-factory.js" "$@"
