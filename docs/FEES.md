# Fees and minimums

## Per side

| Component | Default | Cap | Notes |
|---|---:|---:|---|
| Host fee | 0.20% (20 bps) | 1.00% (100 bps) | Goes to the host taxes/expenses addresses. |
| Platform fee | 0.10% (10 bps) | 0.25% (25 bps) | Never below 10 bps. Not reduced. |
| Total target | 0.30% (30 bps) | — | Per side, deposit or withdrawal. |
| Absolute floor | 0.05% (5 bps) | — | Per side. |

Fees are collected in the bridged token by the host contract. The Avalanche
factory fixes the platform fee for every host it deploys. The TRON host
constructor takes the platform fee and rejects values below the script's
10 bps floor. The CoCo-side host-asset path mints/burns the full amount and
enforces pause/min/cap; the host contract is the source of the fee split.

## Minimum

- Minimum bridge amount: **$100 equivalent**.
- The example AVAX minimum is conservative; set `MIN_AVAX` to at least the
  current $100 equivalent. USDC minimum is `100000000` (100 USDC, 6 decimals).
- Per-transaction caps and daily caps are enforced on the host contract and the
  CoCo side (per-transaction cap) before a burn.

## Why this is not a loss

- The fee is taken from the bridged amount before release/mint, not from the
  host's principal.
- The host contract's `sweep` can only move **surplus above locked principal**,
  and only to the host taxes address.
- The relayer gas wallet is separate from the bridge principal and must be
  funded; a $100 minimum keeps the fee above typical gas on the supported
  chains.
- No bridge seed liquidity is required for lock-and-mint: users deposit, and the
  wrapped supply is backed by the locked principal. Optional DEX inventory is
  separate market-making capital, not bridge backing.

## Example (USDC, 100)

| Step | Gross | Host 0.20% | Platform 0.10% | Net |
|---|---:|---:|---:|---:|
| Deposit | 100.00 | 0.20 | 0.10 | 99.70 |
| Withdraw | 100.00 | 0.20 | 0.10 | 99.70 |

The exact split is enforced by the host contract and emitted in `FeesAccrued`.
