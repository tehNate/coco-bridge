#!/usr/bin/env bash
# Install the CoCo bridge toolkit (CLI + chain wrappers + systemd template).
# Does not create keys, does not deploy contracts, and does not start a relayer.
# SPDX-License-Identifier: AGPL-3.0-or-later
set -euo pipefail

CHAIN="all"
PREFIX=""
CONFIG_DIR=""
BIN_DIR=""
NO_SYSTEMD=0
DRY=0
REPO_DIR=""
REPO_REF="main"

usage() {
  cat <<USAGE
usage: $0 [options]
  --chain avalanche|tron|solana|all   default all (install is shared)
  --prefix DIR                        default /opt/coco-bridge (root) or ~/.coco-bridge
  --config-dir DIR                    default /etc/coco/bridge (root) or ~/.coco-bridge/etc
  --bin-dir DIR                       default /usr/local/bin (root) or ~/.local/bin
  --repo-dir DIR                      use a local checkout instead of downloading
  --repo-ref REF                      GitHub ref to download (default main)
  --no-systemd                        do not install the relayer unit
  --dry-run                           print actions only
  -h, --help
USAGE
}
while [ $# -gt 0 ]; do
  case "$1" in
    --chain) CHAIN="$2"; shift 2 ;;
    --prefix) PREFIX="$2"; shift 2 ;;
    --config-dir) CONFIG_DIR="$2"; shift 2 ;;
    --bin-dir) BIN_DIR="$2"; shift 2 ;;
    --repo-dir) REPO_DIR="$2"; shift 2 ;;
    --repo-ref) REPO_REF="$2"; shift 2 ;;
    --no-systemd) NO_SYSTEMD=1; shift ;;
    --dry-run) DRY=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown arg: $1" >&2; usage; exit 2 ;;
  esac
done

case "$CHAIN" in avalanche|tron|solana|all) ;; *) echo "--chain must be avalanche, tron, solana, or all" >&2; exit 2 ;; esac
[ "$(id -u)" = "0" ] || [ "$DRY" = "1" ] || {
  echo "run as root, or use --dry-run. A non-root install is possible with --prefix but the systemd unit is skipped." >&2
  exit 1
}

if [ -z "$PREFIX" ]; then
  if [ "$(id -u)" = "0" ]; then PREFIX="/opt/coco-bridge"; else PREFIX="$HOME/.coco-bridge"; fi
fi
if [ -z "$CONFIG_DIR" ]; then
  if [ "$(id -u)" = "0" ]; then CONFIG_DIR="/etc/coco/bridge"; else CONFIG_DIR="$HOME/.coco-bridge/etc"; fi
fi
if [ -z "$BIN_DIR" ]; then
  if [ "$(id -u)" = "0" ]; then BIN_DIR="/usr/local/bin"; else BIN_DIR="$HOME/.local/bin"; fi
fi

for c in node npm tar; do command -v "$c" >/dev/null 2>&1 || { echo "missing $c; install Node 20+ and npm first" >&2; exit 1; }; done
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 20 ] || { echo "Node 20+ required; found $(node -v)" >&2; exit 1; }
if [ -z "$REPO_DIR" ]; then
  command -v curl >/dev/null 2>&1 || { echo "missing curl" >&2; exit 1; }
fi

TMP=""
cleanup() { [ -n "$TMP" ] && rm -rf "$TMP"; }
trap cleanup EXIT

if [ -z "$REPO_DIR" ]; then
  TMP="$(mktemp -d "${TMPDIR:-/tmp}/coco-bridge-install.XXXXXX")"
  echo "==> downloading coco-bridge ($REPO_REF)"
  curl -fL --retry 3 --connect-timeout 15 -o "$TMP/src.tar.gz" \
    "https://github.com/tehNate/coco-bridge/archive/refs/heads/${REPO_REF}.tar.gz"
  tar xzf "$TMP/src.tar.gz" -C "$TMP"
  REPO_DIR="$(find "$TMP" -mindepth 1 -maxdepth 1 -type d -name 'coco-bridge-*' | head -1)"
fi
[ -n "$REPO_DIR" ] && [ -f "$REPO_DIR/package.json" ] || { echo "coco-bridge source not found" >&2; exit 4; }

echo "==> install prefix: $PREFIX"
echo "==> config dir:     $CONFIG_DIR"
echo "==> chains:         $CHAIN"
if [ "$DRY" = "1" ]; then
  echo "==> dry run: would copy $REPO_DIR to $PREFIX"
  echo "==> dry run: npm install --omit=dev in $PREFIX"
  echo "==> dry run: install config examples in $CONFIG_DIR"
  echo "==> dry run: wrapper in $BIN_DIR/coco-bridge and $BIN_DIR/coco-relayer"
  [ "$NO_SYSTEMD" = "0" ] && echo "==> dry run: install systemd/coco-relayer@.service"
  exit 0
fi

mkdir -p "$PREFIX"
tar -C "$REPO_DIR" \
  --exclude=.git --exclude=node_modules --exclude='.env' --exclude='*.env' \
  -cf - . | tar -C "$PREFIX" -xf -

echo "==> installing Node dependencies"
( cd "$PREFIX" && npm install --omit=dev --no-audit --no-fund )

mkdir -p "$CONFIG_DIR"
for f in "$PREFIX"/config/*.env.example; do
  dest="$CONFIG_DIR/$(basename "${f%.example}")"
  if [ ! -f "$dest" ]; then cp "$f" "$dest"; echo "created $dest"; else echo "kept $dest"; fi
  chmod 600 "$dest"
done

mkdir -p "$BIN_DIR"
cat > "$BIN_DIR/coco-bridge" <<EOF
#!/usr/bin/env bash
exec node "$PREFIX/coco-bridge-cli/bin/coco-bridge.js" "\$@"
EOF
chmod 0755 "$BIN_DIR/coco-bridge"
cat > "$BIN_DIR/coco-relayer" <<EOF
#!/usr/bin/env bash
exec "$PREFIX/scripts/run-relayer.sh" "\$@"
EOF
chmod 0755 "$BIN_DIR/coco-relayer"
echo "installed $BIN_DIR/coco-bridge and $BIN_DIR/coco-relayer"

if [ "$NO_SYSTEMD" = "0" ] && [ "$(id -u)" = "0" ] && command -v systemctl >/dev/null 2>&1; then
  if [ "$CONFIG_DIR" != "/etc/coco/bridge" ]; then
    echo "skipping systemd: custom --config-dir (unit expects /etc/coco/bridge)" >&2
  else
    sed "s|/usr/local/bin|$BIN_DIR|g" "$PREFIX/systemd/coco-relayer@.service" \
      > /etc/systemd/system/coco-relayer@.service
    chmod 0644 /etc/systemd/system/coco-relayer@.service
    systemctl daemon-reload
    echo "installed systemd/coco-relayer@.service"
  fi
fi

cat <<EOF

Installed. No keys were created and no relayer was started.

Next:
  Avalanche host:
    coco-bridge --dir $CONFIG_DIR/avalanche init --factory <factory> ...
    $PREFIX/scripts/setup-avalanche-host.sh
    $PREFIX/scripts/run-relayer-avalanche.sh

  TRON:
    edit $CONFIG_DIR/tron.env
    $PREFIX/scripts/deploy-tron.sh
    $PREFIX/scripts/run-relayer-tron.sh

  Solana (devnet/test only until per-host config is complete):
    edit $CONFIG_DIR/solana.env
    $PREFIX/scripts/deploy-solana.sh
    $PREFIX/scripts/test-solana-local.sh

Docs: $PREFIX/docs/
EOF
