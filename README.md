# THIRT13N — personal Solana token launcher

Launch SPL tokens with Metaplex metadata, manage every authority afterwards, and run Raydium CPMM liquidity — from your own wallet, with **no service fee**. Every transaction is simulated first and the exact SOL leaving your wallet is shown before the wallet opens; nothing is signed silently, no hidden transfers, no deposit address.

Stack: Next.js 15 (App Router) · @solana/web3.js · @solana/spl-token · Metaplex Token Metadata (umi) · Raydium SDK v2 (CPMM) · Solana wallet-adapter (Phantom, Solflare, Backpack + any Wallet-Standard wallet). UI: dark neo / glassmorphism with cyan–violet accents (CSS only, no animation libraries).

## Features

| Page | What it does |
|---|---|
| **Home** | Paste a Solana mint address to prefill Launch with its name, symbol, decimals, supply and original metadata URI (including the logo and custom JSON attributes). Also shows network stats and launch costs. |
| **Launch** | Create a token with uploaded IPFS metadata or an existing metadata URI. Optionally create a Meteora DAMM v2 token/SOL pool with a fixed swap fee and a withdrawable or permanently locked position. Review shows the simulated token cost, estimated pool cost and SOL deposit. Pool creation and locking share the second transaction. An optional dev buy uses a third signature from the connected wallet, with the SOL budget and minimum token output shown in review. Interrupted Meteora launches can be resumed on Launch. |
| **Manage** | Any token where your wallet is authority: mint more (to you or another wallet), burn, transfer/revoke mint authority, transfer/revoke freeze authority, freeze/thaw a holder, edit name/symbol/URI, transfer update authority, make metadata immutable |
| **Liquidity** | Meteora DAMM v2 discovers the connected wallet’s token/SOL positions from their NFTs. Select a mint to view unlocked and locked liquidity, add or withdraw liquidity, claim fees or create a pool. The Raydium CPMM tab retains its original tools: create token/SOL pool (pick fee tier), see LP positions (your share of SOL/token, pool share, price), add liquidity, remove 25/50/75 % or **Remove all**, **Burn LP** (lock forever), **Sell all** (whole wallet balance → SOL with slippage setting, quote + price impact shown). Resumes a failed launch-pool step when opened with prefilled query params. |
| **Portfolio** | Tokens you launched and pools whose LP you hold. Per token: name/symbol/logo, supply, decimals, initial liquidity, live price, market cap, 24h volume and % change (DexScreener on mainnet; on-chain reserves on devnet/local), current liquidity, LP status (active / withdrawn / burned). DexScreener chart embed on mainnet; on devnet/local a clear “chart available on mainnet” placeholder. Same add / remove / burn LP / Sell all actions as Liquidity, with the same review dialogs. |

Irreversible actions (revokes, immutable, burn, burn LP, sells with price impact > 15 %) require an explicit "I understand" checkbox in the signing dialog.

Not included on purpose: volume bots, multi-wallet trading, automatic selling.

## Real cost per action (mainnet, measured)

Measured on a validator running the exact devnet builds of the programs (same code as mainnet). Base fee = 0.000005 SOL per signature.

| Action | SOL | Breakdown |
|---|---|---|
| Create token (metadata, revokes included) | **0.01862648** | mint rent 0.00146160 · your token account 0.00203928 · metadata account rent 0.00511560 + Metaplex protocol fee 0.01 · 2 signatures 0.00001 |
| Create launch pool (Meteora DAMM v2) | **≈0.0247 SOL** + deposit | Pool and position account rent plus the network fee, measured in the local DAMM v2 test |
| Create Raydium CPMM pool (Liquidity page) | **0.19216172** + deposit | 0.15 Raydium create-pool fee (non-refundable, read live from the fee-tier config) + ≈0.0422 rent (pool, vaults, LP mint, observation, LP account) |
| Revoke / transfer an authority, update metadata, make immutable | 0.000005 | network fee |
| Mint more / burn / freeze / thaw | 0.000005 | + 0.00203928 if the recipient has no token account yet |
| Add / remove liquidity, burn LP, swap / sell all | 0.000005 | + pool swap fee (0.25 %–4 %) on swaps; temporary WSOL account rent is refunded in the same tx |

Add a priority fee when mainnet is congested (`NEXT_PUBLIC_PRIORITY_MICROLAMPORTS`). The signing dialog always shows the live simulated amount, so these figures self-update if rent changes (SIMD-0437 rent reduction).

**Why Raydium CPMM:** no OpenBook market needed (AMM v4 costs ≈0.30 SOL), LP is a plain SPL token you can burn.

## Run locally

```bash
npm install
cp .env.example .env.local        # defaults to devnet
npm run dev                       # http://localhost:3000
```

Get devnet SOL at https://faucet.solana.com (the RPC airdrop is closed on devnet).

### Tests

```bash
# Library end-to-end (every flow, real transactions). Needs a funded keypair (~4 SOL peak, most refunded).
RPC=https://api.devnet.solana.com KEYPAIR=/path/to/devnet-keypair.json npm run e2e

# Offline: local validator with the devnet programs cloned (Metaplex, Raydium CPMM devnet + fee configs)
bash scripts/localnet.sh          # needs Solana CLI (agave)
RPC=http://127.0.0.1:8899 KEYPAIR=... npm run e2e

# UI end-to-end with the dev burner wallet (localnet):
# .env.local: NEXT_PUBLIC_SOLANA_NETWORK=localnet, NEXT_PUBLIC_ENABLE_BURNER=1
npm run build && npm start &
node scripts/ui-e2e.mjs           # screenshots in test-results/screens
```

## Deploy on Vercel

1. vercel.com → **Add New… → Project** → import `thirteenhustler/Thirt13n` (framework auto-detected: Next.js; no build settings to change).
2. **Settings → Environment Variables**: set the variables from `.env.example` (at least `NEXT_PUBLIC_SOLANA_NETWORK`; `PINATA_JWT` for uploads; `NEXT_PUBLIC_RPC_URL` for a reliable RPC).
3. Deploy. `NEXT_PUBLIC_*` variables are baked at build time → **redeploy after changing them**.

Tip: keep a *Preview* deployment on devnet and the *Production* one on mainnet by giving the two environments different values.

## Switch to mainnet

```
NEXT_PUBLIC_SOLANA_NETWORK=mainnet-beta
NEXT_PUBLIC_RPC_URL=https://mainnet.helius-rpc.com/?api-key=YOUR_KEY   # Helius free tier recommended
NEXT_PUBLIC_PRIORITY_MICROLAMPORTS=100000                               # optional
PINATA_JWT=...
```

Raydium switches automatically to the mainnet CPMM program (`CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C`) and its mainnet fee tiers. The header badge turns amber "MAINNET". The burner test wallet is always disabled on mainnet. Do a small test launch first.

## Limits

- Token-2022 mints are listed read-only (creation uses the classic SPL Token program).
- "Sell all" routes through Raydium **CPMM** token/SOL pools only (not AMM v4, CLMM or pump.fun curves).
- LP positions are discovered for tokens held by the wallet + pools created from this browser.
- New CPMM pools open for trading ~1 s after creation.
- "Tokens launched" counter and launch list are stored in the browser (localStorage).
