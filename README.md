# CoCo bridge toolkit

Direct-RPC, self-hosted bridges for **Avalanche C-Chain**, **TRON**, and
**Solana**. No `cocoio.cc` HTTP dependency. Hosts own their contract, keys, and
fee recipients; the platform relayer set (Avalanche) or the host's relayer set
(TRON/Solana) signs releases.

## Status

| Chain | Host contract | Local E2E | Live testnet | Relayer |
|---|---|---|---|---|
| Avalanche C-Chain | Factory + host tested | Ganache + CLI 20 AVAX → 19.95 / 15.5 withdraw | **Not funded yet** | Complete (platform 5-of-3) |
| TRON | `CoCoBridgeHost.sol` tested on Ganache | 2-of-3 approvals, fees, caps, replay | **Shasta not funded yet** | Shasta-first scaffold |
| Solana | Program builds and local E2E passes | lock 100, 2-of-2 unlock 50, replay rejected | **Devnet not funded; per-host config pending** | **Not enabled** |

**Do not enable a chain publicly until its own live E2E passes.** Avalanche is
first; TRON next; Solana after the per-host config/vault work.

## Fees and minimums

- Minimum bridge amount: **$100 equivalent**.
- Host fee: **0.20% per side** (20 bps), configurable up to 1.00%.
- Platform fee: **0.10% per side** (10 bps), never below 10 bps.
- Absolute floor: **0.05% per side**; total target **0.30% per side**.
- No fee burn, no COCO transfer tax, no proprietary market making.
- Fees are collected in the bridged token by the host contract; the CoCo-side
  host-asset path mints/burns the full amount and enforces pause/min/cap.

See [`docs/FEES.md`](docs/FEES.md).

## Install

Requirements: Linux, **Node 20+**, npm, curl, tar. Solana adds the Solana CLI +
`cargo-build-sbf`; TRON uses `tronweb` (installed by npm).

```bash
curl -fsSL https://raw.githubusercontent.com/tehNate/coco-bridge/main/install-bridge.sh \
  -o /tmp/install-bridge.sh
sudo bash /tmp/install-bridge.sh --chain all
```

The installer:

- copies the toolkit to `/opt/coco-bridge` (or `--prefix`),
- installs Node dependencies,
- creates `/etc/coco/bridge/{avalanche,tron,solana}.env` from the examples
  (mode 600; no keys are generated),
- installs `/usr/local/bin/coco-bridge` and `coco-relayer`,
- installs `coco-relayer@.service` but does **not** start it.

It never creates keys, deploys a contract, or submits a transaction.

## Avalanche quick start

### 1. Platform factory (once)

```bash
sudo cp config/avalanche-factory.env.example /etc/coco/bridge/avalanche-factory.env
sudo chmod 600 /etc/coco/bridge/avalanche-factory.env
sudoedit /etc/coco/bridge/avalanche-factory.env

# Dry run first. Fund the deployer on Fuji or C-Chain.
/opt/coco-bridge/scripts/deploy-factory.sh

# Confirm on Fuji/testnet:
/opt/coco-bridge/scripts/deploy-factory.sh \
  --confirm --approval "deploy bridge factory to Fuji"
```

The factory fixes the platform fee recipients, platform fee (>= 10 bps), max
gas price, and the 5 EVM relayers with threshold 3. The state is written to
`/etc/coco/bridge/avalanche/factory.json`.

### 2. Host

```bash
sudo cp config/avalanche.env.example /etc/coco/bridge/avalanche.env
sudo chmod 600 /etc/coco/bridge/avalanche.env
sudoedit /etc/coco/bridge/avalanche.env

/opt/coco-bridge/scripts/setup-avalanche-host.sh
```

This runs `coco-bridge init` (if needed), `host create`, `host deploy`,
`host register`, and `host configure`. It is safe to re-run; each step is
skipped once the config records it. Back up `keys.enc.json` and the seed phrase.

### 3. Relayer

The Avalanche factory uses a fixed **platform relayer set** for launch. Only
the platform relayer operator needs these files:

```bash
# Generate a fresh 5-of-3 set (never print/commit the file)
node /opt/coco-bridge/scripts/new-relayer-set.js \
  --out /etc/coco/bridge/avalanche/relayer-keys.json

# Gas wallet (a funded hot wallet; not the deployer)
# /etc/coco/bridge/avalanche/gas-wallet.json: {"address":"0x...","privateKey":"0x..."}

/opt/coco-bridge/scripts/run-relayer-avalanche.sh
# or: systemctl start coco-relayer@avalanche
```

The relayer watches the host contract and CoCo `WithdrawalInitiated` events.
It requires both AVAX and USDC asset IDs in the host config. A host operator
who does not hold the platform relayer keys still deploys/owns the contract and
receives the host fee; the platform relayer signs the flow.

## TRON quick start

Shasta first. The contract is tested on the EVM logic; the live TVM/TRC-20 E2E
is pending test TRX and test USDT.

```bash
sudo cp config/tron.env.example /etc/coco/bridge/tron.env
sudo chmod 600 /etc/coco/bridge/tron.env
sudoedit /etc/coco/bridge/tron.env

# Dry run
/opt/coco-bridge/scripts/deploy-tron.sh

# Confirm on Shasta
/opt/coco-bridge/scripts/deploy-tron.sh \
  --confirm --approval "deploy TRON host to Shasta"

/opt/coco-bridge/scripts/run-relayer-tron.sh
# or: systemctl start coco-relayer@tron
```

The host contract takes its own M-of-N relayer set and fee recipients. Platform
fee must be >= 10 bps. Do not switch `TRON_NETWORK=mainnet` until the Shasta E2E
passes with real TRX/USDT.

## Solana quick start

Devnet/local only. The program is still **global** (no per-host config, vault,
fees, or caps) and the devnet wallet is unfunded. The local E2E is green:

```bash
# No devnet funds needed: starts solana-test-validator, deploys, runs the E2E.
/opt/coco-bridge/scripts/test-solana-local.sh
```

Devnet deploy/init (needs SOL):

```bash
sudo cp config/solana.env.example /etc/coco/bridge/solana.env
sudo chmod 600 /etc/coco/bridge/solana.env
sudoedit /etc/coco/bridge/solana.env

/opt/coco-bridge/scripts/deploy-solana.sh
```

The relayer script intentionally exits with a status: per-host config, devnet
E2E, and the real relayer client are the remaining Solana gates. Do not point a
production host at it.

## Key storage

| File | Contents | Protection |
|---|---|---|
| `~/.coco-bridge/keys.enc.json` / host config dir | encrypted owner/tax/expense keys (scrypt + AES-256-GCM) | password from `COCO_BRIDGE_PASSWORD` or prompt |
| `/etc/coco/bridge/avalanche/relayer-keys.json` | 5 CoCo seeds + 5 EVM keys | mode 600, root-only, offline backup |
| `/etc/coco/bridge/avalanche/gas-wallet.json` | funded gas key | mode 600, root-only |
| `.../coco_bridge-keypair.json` (Solana) | program upgrade key | mode 600, offline backup |
| `/etc/coco/bridge/*.env` | RPC/address config; may include deployer keys | mode 600, root-only |

Never commit keys, `.env` files, seed phrases, or keystores. The installer never
creates them.

## Repository layout

```
coco-bridge-cli/          direct-RPC Avalanche host/bridge CLI
coco-bridge-avalanche/    factory + host contracts, relayer
coco-bridge-tron/         CoCoBridgeHost.sol, deploy script, relayer
coco-bridge-solana/       program source, local E2E, deploy helper
scripts/                  install/deploy/run wrappers
config/                   env examples (no real keys)
systemd/                  coco-relayer@.service
docs/                     Avalanche, TRON, Solana, fees, security
```

## Testing

```bash
npm install                 # includes dev deps (ganache, solc)
npm test                    # CLI smoke: help + encrypted init
node coco-bridge-avalanche/test/host-contract.test.js
node coco-bridge-tron/scripts/test-host-evm.js
scripts/test-solana-local.sh
```

- `host-contract.test.js` — factory + host economics/guards on Ganache.
- `test-host-evm.js` — TRON host contract on Ganache (2-of-3, fees, caps,
  replay, sweep, pause).
- `test-solana-local.sh` — local validator lock/unlock/replay E2E.
- The full Avalanche relayer E2E needs a local CoCo dev chain; its fixtures are
  not included in this scripts repository.

## License

AGPL-3.0 for the bridge toolkit. The node/runtime source is AGPL-3.0; the
validator deployment toolkit is GPL-3.0.
