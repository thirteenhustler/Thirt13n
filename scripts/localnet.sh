#!/bin/bash
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"
if [ "${1:-}" = damm ] || [ "${1:-}" = damm-test ]; then
  set -eu
  mode=$1
  port=${LOCALNET_PORT:-8899}
  command -v solana-test-validator >/dev/null || { echo "solana-test-validator introuvable dans le PATH." >&2; exit 127; }
  ledger=${LEDGER_DIR:-"${TMPDIR:-/tmp}/t13-damm-ledger"}
  if [ "$mode" = damm-test ]; then
    cd "$(dirname "$0")/.."
    run_dir=$(mktemp -d "${TMPDIR:-/tmp}/t13-damm-e2e.XXXXXXXX")
    ledger="$run_dir/ledger"
  fi
  set -- solana-test-validator --log --bind-address 127.0.0.1 --ledger "$ledger" \
    --rpc-port "$port" --gossip-port "$((port + 2))" --faucet-port "$((port + 1001))" \
    --url "${CLONE_RPC:-https://api.mainnet-beta.solana.com}" \
    --clone-upgradeable-program cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG \
    --clone-upgradeable-program metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
  if [ "$mode" = damm ]; then exec "$@"; fi
  export LOCALNET_PORT="$port"
  case "${OSTYPE:-}" in
    msys*|cygwin*) LEDGER_DIR="$(cd "$run_dir" && pwd -W)/ledger" ;;
    *) LEDGER_DIR=$ledger ;;
  esac
  export LEDGER_DIR
  "$@" > "$run_dir/validator.log" 2>&1 &
  validator_pid=$!
  trap 'kill "$validator_pid" 2>/dev/null || true; wait "$validator_pid" 2>/dev/null || true' EXIT
  trap 'exit 1' INT TERM
  echo "Journal du validateur : $run_dir/validator.log"
  node --import tsx scripts/damm-localnet.ts --attendre
  exit
fi
# Local validator = devnet programs cloned (Token Metadata, Raydium CPMM devnet + its configs/fee account).
mkdir -p "${LEDGER_DIR:-/tmp/t13-ledger}" && cd "${LEDGER_DIR:-/tmp/t13-ledger}"
nohup solana-test-validator --reset --quiet --ledger ./ledger --url https://api.devnet.solana.com \
  --clone-upgradeable-program metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s \
  --clone-upgradeable-program DRaycpLY18LhpbydsBWbVJtxpNv9oXPgjRSfpF2bWpYb \
   --clone 5MxLgy9oPdTC3YgkiePHqr3EoCRD9uLVYRQS2ANAs7wy --clone HTVWgp8CbUsRNmRE1p9RBYqopxe2qiyApSkiTFLrfxaW --clone A9qBhPy4k5UYW72hSgAkh1Epr2do69P54yzzcMV3yv6b --clone EsTevfacYXpuho5VBuzBjDZi8dtWidGnXoSYAr8krTvz --clone 5Gt9qrPJ6FVe9VHtwF2W2JrFR6p9jmx4DxBkgfPdaApk --clone G7YfJJp1TX1VtzN4V2yhPNSU23AKPSy1U2miRdwAByK5 --clone 8Pg5wr9H5i2GKbiH8315UiM1W9LJQT2tNiuqBeaoGKjz --clone 88hjD9xpbXJn54PGHc2Xzx5GmFSp3tLfs9GdtsTAp8Em --clone 7K5fZrc5LPZjDSvQZ1LmWJJoas86PX55YWBDuFqsP4qN --clone D54obxXaLWDSxVstfFYRHy2MHVQSvpr1H6nCP9D3fMDf --clone 3oE58BKVt8KuYkGxx8zBojugnymWmBiyafWgMrnb6eYy > validator.log 2>&1 &
echo $! > validator.pid
