# CoCo Bridge CLI

Direct-RPC bridge host and bridge operations. No website or custody server is
required.

## Install

```bash
cd coco-bridge-cli
npm install
npm link          # optional, installs the `coco-bridge` command
```

Requirements: Node 20+.

## Quick start

```bash
# Generate encrypted keys and config
coco-bridge init \
  --coco-rpc ws://127.0.0.1:9944 \
  --evm-rpc https://api.avax.network/ext/bc/C/rpc \
  --factory 0x... \
  --platform-taxes 0x... \
  --platform-expenses 0x... \
  --relayers 0x...,0x...,0x... \
  --threshold 3

# Check addresses and chain state
coco-bridge status

# Create the CoCo host (signed by the CoCo owner key)
coco-bridge host create --name "My Bridge"

# Deploy the Avalanche host through the factory
coco-bridge host deploy

# Register AVAX + USDC on CoCo
coco-bridge host register

# Configure the Avalanche contract and activate the CoCo assets
coco-bridge host configure

# Deposit AVAX from Avalanche to CoCo
coco-bridge bridge deposit --asset AVAX --amount 20

# Withdraw wrapped AVAX from CoCo to Avalanche
coco-bridge bridge withdraw --asset AVAX --amount 15.5 --to 0x...
```

## Key storage

- `~/.coco-bridge/config.json` — public config, addresses, host IDs.
- `~/.coco-bridge/keys.enc.json` — encrypted seed/private keys.
- Encryption: scrypt + AES-256-GCM.
- Password: `COCO_BRIDGE_PASSWORD` or interactive prompt.
- Never commit `keys.enc.json` or put it in a web root.

## Relayer

Print the environment for the existing Avalanche relayer:

```bash
coco-bridge relayer env \
  --relayer-keys /etc/coco/avalanche/relayer-keys.json \
  --gas-wallet /etc/coco/avalanche/gas-tank.json
```

Start it directly:

```bash
coco-bridge relayer start \
  --relayer-dir ../coco-bridge-avalanche \
  --relayer-keys /etc/coco/avalanche/relayer-keys.json \
  --gas-wallet /etc/coco/avalanche/gas-tank.json
```

The relayer watches the host contract and CoCo `WithdrawalInitiated` events.
It is independent of `cocoio.cc`.

## Notes

- The CLI is Avalanche-first. TRON and Solana commands will be added with their
  host models.
- The host contract starts paused. `host configure` sets asset configs,
  unpauses the contract, activates CoCo assets, and unpauses the CoCo host.
- The platform relayer set is fixed in the factory. Hosts can later bring their
  own relayers when the runtime supports per-host relayer sets.
- No seed is sent to a server. All signing happens locally.
