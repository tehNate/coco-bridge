# Avalanche C-Chain

## Architecture

- `CocoBridgeFactory` deploys one `CocoBridgeHost` per host. The factory fixes
  the platform taxes/expenses, platform admin, platform fee, max gas price, and
  the 5 EVM relayers with threshold 3.
- The host locks AVAX or an ERC-20; the CoCo relayer mints the wrapped asset.
- On withdrawal, the CoCo relayer proposes/approves on the host; the host
  releases the token and pays the host/platform fee split.
- The host is user-owned. `sweep` only moves surplus above locked principal and
  only to the host taxes address.

Artifacts: `coco-bridge-avalanche/build/CocoBridgeFactory.json`,
`CocoBridgeHost.json`. Sources: `coco-bridge-avalanche/contracts/`.

## Factory deployment (platform operator)

Config: `/etc/coco/bridge/avalanche-factory.env`.

| Variable | Meaning |
|---|---|
| `AVAX_NETWORK` | `fuji` or `mainnet` |
| `AVAX_RPC`, `AVAX_CHAIN_ID` | optional overrides |
| `AVAX_DEPLOYER_PRIVATE_KEY` | funded deployer key |
| `PLATFORM_TAXES`, `PLATFORM_EXPENSES` | platform fee recipients |
| `PLATFORM_ADMIN` | emergency pause admin (default deployer) |
| `PLATFORM_FEE_BPS` | >= 10, <= 25 |
| `MAX_GAS_PRICE` | wei |
| `RELAYER_ADDRESSES` | 5 EVM addresses, comma-separated |
| `RELAYER_THRESHOLD` | default 3 |
| `FACTORY_STATE_FILE` | output state path |

```bash
/opt/coco-bridge/scripts/deploy-factory.sh            # dry run
/opt/coco-bridge/scripts/deploy-factory.sh --confirm --approval "..."
```

The state file is read by the host setup.

## Host setup

Config: `/etc/coco/bridge/avalanche.env`. The CLI generates the owner/taxes/
expenses keys and stores them encrypted. The host starts paused and is activated
after assets are configured.

```bash
/opt/coco-bridge/scripts/setup-avalanche-host.sh
```

Individual CLI steps:

```bash
coco-bridge --dir /etc/coco/bridge/avalanche status
coco-bridge --dir /etc/coco/bridge/avalanche host create --name "My Bridge"
coco-bridge --dir /etc/coco/bridge/avalanche host deploy
coco-bridge --dir /etc/coco/bridge/avalanche host register
coco-bridge --dir /etc/coco/bridge/avalanche host configure
coco-bridge --dir /etc/coco/bridge/avalanche bridge deposit --asset AVAX --amount 20
coco-bridge --dir /etc/coco/bridge/avalanche bridge withdraw --asset AVAX --amount 15.5 --to 0x...
```

The CLI is direct-RPC; it does not use the website.

## Relayer

The factory's relayer set is fixed for launch. Only the platform relayer
operator holds `relayer-keys.json`; hosts receive the host fee without running
the platform relayer. Per-host relayer sets are a future runtime upgrade.

```bash
node /opt/coco-bridge/scripts/new-relayer-set.js \
  --out /etc/coco/bridge/avalanche/relayer-keys.json
# gas-wallet.json: {"address":"0x...","privateKey":"0x..."}
/opt/coco-bridge/scripts/run-relayer-avalanche.sh
```

The relayer checks the on-chain threshold, relayer membership, CoCo bridge
config, gas wallet, chain ID, and finality. It retries pending rows in SQLite.

## Mainnet checklist

1. Fund the deployer and gas tank; do not reuse the validator key.
2. Deploy the factory on Fuji; run the host E2E with capped amounts.
3. Approve and execute the spec 112 runtime upgrade (host bridge pallet).
4. Deploy the factory on C-Chain with the approved platform addresses.
5. Start the relayer; run a capped AVAX and USDC deposit/withdraw.
6. Raise caps only after solvency and gas checks pass.

## Tests

```bash
cd coco-bridge-avalanche
node test/host-contract.test.js   # factory + host economics/guards (Ganache)
```

The tested flow: 1 AVAX → 0.9975 minted, 0.5 AVAX → 0.49875 released, locked
0.4975, fees 0.00375. The CLI flow: 20 AVAX → 19.95 minted, 15.5 AVAX withdrawn.
The full relayer E2E needs a local CoCo dev chain; its fixtures are not included
in this scripts repository.
