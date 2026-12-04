# HANDOFF — THIRT13N launcher

_Last update: 2026-12-04, 07:30 Europe/Paris_

## State
- App complete: Launch (optional auto-pool in the same flow), Manage, Liquidity (Raydium CPMM), Portfolio, Home with live stats. Neo UI (dark, cyan/violet, glass). Builds clean (`npm run build`).
- Launch form: Liquidity section on by default (SOL amount, % or exact supply, live fee tier, optional burn LP). One review dialog with token + 0.15 SOL Raydium fee + rent + deposit, then 2 (or 3) signatures in sequence. If the pool tx fails, the mint is already on-chain and Liquidity opens prefilled (`/liquidity?mint=&sol=&tokens=&tier=`). Token + pool do not fit in a single transaction (size).
- **All flows tested end-to-end** on a local validator running the **devnet** programs cloned (Metaplex Token Metadata, Raydium CPMM devnet `DRaycpLY18LhpbydsBWbVJtxpNv9oXPgjRSfpF2bWpYb` + its 10 fee configs + fee account). Public devnet could not be used directly: the devnet RPC faucet is closed (410) and faucet.solana.com needs a GitHub login.
  - Library E2E (`scripts/e2e.ts`) → `test-results/e2e-127_0_0_1.json` (signatures, estimated vs actual debit, mints, pools).
  - UI E2E with burner wallet (`scripts/ui-e2e.mjs`) → `test-results/ui-e2e.json` + screenshots `test-results/screens/`.
  - Upload route tested against a fake Pinata server (multipart image + JSON pin OK). Real Pinata needs the JWT.
- Estimated cost shown in the signing dialog matched the actual on-chain debit to the lamport on every step.

## Haitam must provide
1. **Pinata JWT** (`PINATA_JWT`) for logo/metadata upload — otherwise paste a metadata URI.
2. **RPC URL** for mainnet (Helius free tier) — public RPC is rate-limited.
3. **Vercel**: import the repo, set env vars, deploy (see README).
4. Optional: devnet SOL on any wallet from faucet.solana.com to click through on public devnet.

## Not built (by design)
Copy-launch of existing tokens, volume bot, multi-wallet trading, automated selling, any service fee or hidden transfer.

## Next ideas
- Raydium Trade API routing for "Sell all" on mainnet (all pool types).
- Token-2022 creation option.
- Raydium LP lock program (keep fee rights) as an alternative to burning LP.
