#!/bin/bash
# Local test chain: real pump.fun programs + settings cloned from mainnet, mainnet feature set.
cd "$(dirname "$0")"
rm -rf ledger
DF=$(sed 's/^/--deactivate-feature /' test/inactive.txt | tr '\n' ' ')
exec solana-test-validator --ledger ledger --rpc-port 8999 --faucet-port 9909 --gossip-port 8990 --dynamic-port-range 10100-10200 --slots-per-epoch 64 \
  --url https://api.mainnet-beta.solana.com \
  --clone-upgradeable-program 6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P \
  --clone-upgradeable-program pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA \
  --clone-upgradeable-program pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ \
  $(cat test/clone-args.txt) $DF
