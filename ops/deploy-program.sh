#!/bin/bash
# Deploy the Dripvault vault program to MAINNET and make it immutable (no upgrade authority).
# Usage: ops/deploy-program.sh            -> checks only (balance, build hash), sends nothing
#        ops/deploy-program.sh --send     -> deploys, then removes the upgrade authority forever
set -euo pipefail
cd "$(dirname "$0")/.."
RPC=${RPC:-https://solana-rpc.publicnode.com}
SO=program/target/deploy/dripvault.so
PID=$(solana-keygen pubkey keys/program-mainnet.json)
PAYER=keys/launcher.json
[ "$PID" = "6yKMBDeiF3u32pnnSGYBRtfPiHkr3afzTkYzZzAAYBqL" ] || { echo "program key mismatch"; exit 1; }
[ "$(solana-keygen pubkey $PAYER)" = "3drMGQPWCW4xbtEN5ASKwgURx4JyWtvYwJwPGU2ioyey" ] || { echo "launcher key mismatch"; exit 1; }
LEN=$(stat -c %s $SO)
echo "program  $PID"
echo "binary   $SO  $LEN bytes  sha256 $(sha256sum $SO | cut -c1-64)"
echo "payer    $(solana-keygen pubkey $PAYER)  balance $(solana -u $RPC balance $(solana-keygen pubkey $PAYER))"
echo "needs    ~0.076 SOL during deploy (0.0379 stays as program rent, the buffer part is refunded)"
if solana -u $RPC program show $PID >/dev/null 2>&1; then echo "program already deployed:"; solana -u $RPC program show $PID; exit 0; fi
[ "${1:-}" = "--send" ] || { echo "dry run: nothing sent. Re-run with --send"; exit 0; }
solana -u $RPC program deploy $SO --program-id keys/program-mainnet.json -k $PAYER --max-len $LEN --use-rpc --with-compute-unit-price 10000
solana -u $RPC program set-upgrade-authority $PID --final -k $PAYER
solana -u $RPC program show $PID
D=$(mktemp -d)
solana -u $RPC program dump $PID $D/onchain.so >/dev/null
echo "on-chain sha256 $(sha256sum $D/onchain.so | cut -c1-64)"
echo "local    sha256 $(sha256sum $SO | cut -c1-64)"
