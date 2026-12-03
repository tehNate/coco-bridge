# Solana

## Status

**Local/test only.** The program builds and the local-validator E2E passes:
initialize, add relayer, threshold 2, lock 100, 2-of-2 unlock 50, replay
rejected. The program is still **global** — no per-host config, vault, fees, or
caps — and the devnet wallet is unfunded. The relayer is deliberately not
enabled.

## Program

Source: `coco-bridge-solana/programs/coco-bridge/`.
IDL reference: `coco-bridge-solana/target/idl/coco_bridge.json` (may be stale;
the local E2E uses manual instruction encoding).

Instructions:

- `initialize` — create config, admin becomes the first relayer.
- `add_relayer` / `remove_relayer` — admin.
- `set_threshold` / `set_paused` — admin.
- `lock_tokens(amount, coco_address)` — user transfers SPL tokens to the vault,
  emits `TokensLocked`.
- `unlock_tokens(withdrawal_id, amount)` — M-of-N relayer signers, replay PDA,
  transfers from the vault to the destination ATA, emits `TokensUnlocked`.

## Local E2E

```bash
/opt/coco-bridge/scripts/test-solana-local.sh
```

This starts `solana-test-validator`, deploys the program with a local program
keypair, funds the deployer, and runs
`coco-bridge-solana/scripts/test-local-e2e.js`. No devnet SOL is required.

## Devnet deploy/init

Config: `/etc/coco/bridge/solana.env`.

| Variable | Meaning |
|---|---|
| `SOLANA_CLUSTER` | `devnet` (mainnet is refused unless explicitly confirmed) |
| `SOLANA_RPC` | RPC endpoint |
| `SOLANA_KEYPAIR` | funded deployer keypair |
| `SOLANA_PROGRAM_KEYPAIR` | program upgrade keypair (back it up) |
| `SOLANA_SO` | program `.so` path |
| `SOLANA_MINT` | existing SPL mint, or `SOLANA_CREATE_TEST_MINT=1` |
| `SOLANA_RELAYER_KEYPAIRS` | comma-separated relayer keypair files |
| `SOLANA_THRESHOLD` | default 2 (1 if no extra relayers) |

```bash
/opt/coco-bridge/scripts/deploy-solana.sh
```

The script builds with `cargo-build-sbf`, deploys, initializes the config, adds
relayers, sets the threshold, and creates the vault ATA (and an optional test
mint).

Before building, it runs `scripts/sync-solana-program-id.sh`, which updates
`declare_id!` and `Anchor.toml` to the program keypair. This is the manual
equivalent of `anchor keys sync`. It modifies the working tree; commit the new
program ID if this is your permanent deployment.

## Remaining Solana work

1. Per-host `HostConfig` / `HostVault` (host id, fee recipients, fee bps,
   min/per-tx caps, pause) instead of one global config/vault.
2. Fee split compatible with the $100 minimum and 0.30% target.
3. Real relayer client: watch CoCo `WithdrawalInitiated` for Solana
   destinations, build `unlock_tokens` with M-of-N signers, and propose
   `TokensLocked` deposits on CoCo.
4. Regenerate the IDL with Anchor 0.29.0 or keep the manual encoder current.
5. Fund a devnet wallet with SOL, deploy, and run a capped USDC E2E.
6. Independent review before mainnet.

Do not enable `coco-relayer@solana` until these gates pass.
