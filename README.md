# Dripvault ($DRPV)

Every trade drips into the vault. Every holder can draw their share.

$DRPV is a fixed-supply (1,000,000,000) Solana token launched on pump.fun. Mint and freeze authority are revoked by pump.fun.
60% of its pump.fun creator fees go to an on-chain SOL vault. The only way SOL leaves the vault is a holder burning tokens and
receiving their pro-rata share.

## Creator-fee split (locked at launch)

| Share | Recipient | Purpose |
|---|---|---|
| 60% | Vault PDA `["vault", mint]` of the vault program | redemption reserve, no withdraw |
| 25% | Development treasury | building the project |
| 10% | Emergency wallet | operating reserve |
| 5% | Audit wallet | external audit of the program |

pump.fun lets the creator set this split only once. After launch the creator wallet cannot change it.

## The vault program (`program/`)

- One instruction, `redeem(amount, min_out)`. It burns `amount` tokens from the signer and pays
  `floor((vault − rent_min) × amount / supply) × 99%` in the same transaction.
- The 1% stays in the vault, so a redemption never lowers the vault value of the remaining tokens.
- No admin, no state account, no withdraw instruction. The program is deployed with its **upgrade authority removed**.
- It works for any SPL / Token-2022 mint. Each mint has its own vault address.
- Every redemption logs `amount, paid, supply_before, vault_before, rent_min` on-chain.

### Verify the deployed program

```bash
cd program && cargo-build-sbf            # platform-tools v1.57, pinocchio 0.12
sha256sum target/deploy/dripvault.so
solana program dump <PROGRAM_ID> onchain.so && sha256sum onchain.so   # must match
solana program show <PROGRAM_ID>          # Authority: none
```

### Tests (`test/`)

The tests run on a local validator that clones the real pump.fun, PumpSwap and fee programs from mainnet (`start-validator.sh`):

- `test-vault.cjs`: launch, fee split into the vault, formula-exact redemption, 12 attack cases (wrong vault, fake mint,
  fake token or system program, missing signature, someone else's tokens, slippage…), donations, full redemption by every holder.
- `test-grad.cjs`: graduation to PumpSwap. Fees still reach the vault and redemption still works.
- `test-site.cjs`: the website in headless Chromium, redeeming through a wallet.

## Risks

Not a peg and not a guarantee: the market price can be far above the vault value per token. The vault value is
in SOL. Every token shares the vault, including tokens still in the bonding curve or pool. The program has not yet
been externally audited.
