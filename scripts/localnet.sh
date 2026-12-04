#!/bin/bash
# Local validator = devnet programs cloned (Token Metadata, Raydium CPMM devnet + its configs/fee account, Meteora DAMM v2).
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"
mkdir -p "${LEDGER_DIR:-/tmp/t13-ledger}" && cd "${LEDGER_DIR:-/tmp/t13-ledger}"
nohup solana-test-validator --reset --quiet --ledger ./ledger --url https://api.devnet.solana.com \
  --clone-upgradeable-program metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s \
  --clone-upgradeable-program DRaycpLY18LhpbydsBWbVJtxpNv9oXPgjRSfpF2bWpYb \
  --clone-upgradeable-program cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG \
   --clone 5MxLgy9oPdTC3YgkiePHqr3EoCRD9uLVYRQS2ANAs7wy --clone HTVWgp8CbUsRNmRE1p9RBYqopxe2qiyApSkiTFLrfxaW --clone A9qBhPy4k5UYW72hSgAkh1Epr2do69P54yzzcMV3yv6b --clone EsTevfacYXpuho5VBuzBjDZi8dtWidGnXoSYAr8krTvz --clone 5Gt9qrPJ6FVe9VHtwF2W2JrFR6p9jmx4DxBkgfPdaApk --clone G7YfJJp1TX1VtzN4V2yhPNSU23AKPSy1U2miRdwAByK5 --clone 8Pg5wr9H5i2GKbiH8315UiM1W9LJQT2tNiuqBeaoGKjz --clone 88hjD9xpbXJn54PGHc2Xzx5GmFSp3tLfs9GdtsTAp8Em --clone 7K5fZrc5LPZjDSvQZ1LmWJJoas86PX55YWBDuFqsP4qN --clone D54obxXaLWDSxVstfFYRHy2MHVQSvpr1H6nCP9D3fMDf --clone 3oE58BKVt8KuYkGxx8zBojugnymWmBiyafWgMrnb6eYy > validator.log 2>&1 &
echo $! > validator.pid
