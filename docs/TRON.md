# TRON

## Architecture

`CoCoBridgeHost.sol` is a TVM/TRC-20 host bridge:

- Users `lockTokens(token, amount, cocoAddress)`; the contract transfers the
  token, splits the host/platform fee, and emits `Locked` with the net amount.
- Relayers `proposeWithdrawal(id, token, user, amount)` and
  `approveWithdrawal(id)`. The threshold-th approval releases the net amount
  and marks the withdrawal processed.
- On-chain 2-of-N (or M-of-N) approvals, replay protection, min/per-tx/daily
  caps, fee split, sweep-only-surplus, owner pause, platform-admin pause.

Artifact: `coco-bridge-tron/build/contracts/CoCoBridgeHost.json`.
Source: `coco-bridge-tron/contracts/CoCoBridgeHost.sol`.

## Shasta deployment

Config: `/etc/coco/bridge/tron.env` (mode 600, no real keys in git).

| Variable | Meaning |
|---|---|
| `TRON_NETWORK` | `shasta` or `mainnet` |
| `TRON_FULL_HOST` | TronGrid/Shasta endpoint |
| `TRON_DEPLOYER_PRIVATE_KEY` | funded deployer key |
| `TRON_HOST_TAXES`, `TRON_HOST_EXPENSES` | host fee recipients |
| `TRON_PLATFORM_TAXES`, `TRON_PLATFORM_EXPENSES` | platform fee recipients |
| `TRON_PLATFORM_ADMIN` | emergency pause admin |
| `TRON_HOST_FEE_BPS` | default 20; max 100 |
| `TRON_PLATFORM_FEE_BPS` | default 10; must be >= 10 |
| `TRON_RELAYERS` | comma-separated TRON addresses |
| `TRON_RELAYER_THRESHOLD` | default 3 |

```bash
/opt/coco-bridge/scripts/deploy-tron.sh            # dry run
/opt/coco-bridge/scripts/deploy-tron.sh --confirm --approval "..."
```

The deploy script prints the contract address and writes `host-shasta.json` (or
`TRON_STATE_FILE`).

Configure assets after deployment (owner calls):

```solidity
setAssetConfig(token, true, minAmount, perTxCap, dailyCap)
unpause()
```

Use test USDT on Shasta; the mainnet USDT address is the TronGrid default in the
example, but do not use it until mainnet is approved.

## Relayer

Config additions:

| Variable | Meaning |
|---|---|
| `TRON_BRIDGE_CONTRACT` | deployed host address |
| `TRON_USDT_ADDRESS` | TRC-20 token to watch |
| `TRON_PRIVATE_KEYS` | comma-separated relayer keys |
| `COCO_WS`, `COCO_SEEDS` | CoCo RPC and relayer seeds |
| `COCO_BRIDGE_ASSET_ID` | CoCo asset id for the TRC-20 |
| `TRON_CONFIRMATIONS` | default 19 |
| `STATE_FILE` | relayer state path |
| `DRY_RUN=1` | log without submitting |

```bash
/opt/coco-bridge/scripts/run-relayer-tron.sh
```

The relayer is Shasta-first. The contract logic passed the Ganache E2E (2-of-3,
fee split, min/caps, replay, sweep, pause). The live TVM/TRC-20 path is **not
yet proven**; do not use mainnet until a Shasta lock → mint → burn → release
E2E passes with real test TRX and test USDT.

## Tests

```bash
cd coco-bridge-tron
node scripts/test-host-evm.js   # Ganache EVM-logic E2E
```

## Mainnet gate

1. Fund a Shasta deployer with test TRX and test USDT.
2. Deploy, configure, and run the full relayer E2E.
3. Review TVM gas/energy behavior and the TRC-20 transfer semantics.
4. Deploy to mainnet only with written approval and a capped first deposit.
