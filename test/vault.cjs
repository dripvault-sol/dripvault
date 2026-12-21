// Client helpers for the Dripvault vault program (used by tests, launch script and site logic).
const { PublicKey, TransactionInstruction, SystemProgram } = require("@solana/web3.js");
const { TOKEN_2022_PROGRAM_ID, getAssociatedTokenAddressSync } = require("@solana/spl-token");

function vaultPda(programId, mint) {
  return PublicKey.findProgramAddressSync([Buffer.from("vault"), mint.toBuffer()], programId);
}

// redeem(amount, minOut): burn `amount` raw tokens, receive pro-rata SOL.
function redeemIx({ programId, mint, holder, amount, minOut = 0n, holderTa, tokenProgram = TOKEN_2022_PROGRAM_ID, vault, bump, systemProgram = SystemProgram.programId }) {
  const [v, b] = vaultPda(programId, mint);
  vault = vault || v; bump = bump === undefined ? b : bump;
  holderTa = holderTa || getAssociatedTokenAddressSync(mint, holder, true, tokenProgram);
  const data = Buffer.alloc(18);
  data[0] = 0; data.writeBigUInt64LE(BigInt(amount.toString()), 1); data.writeBigUInt64LE(BigInt(minOut.toString()), 9); data[17] = bump;
  return new TransactionInstruction({ programId, data, keys: [
    { pubkey: holder, isSigner: true, isWritable: true },
    { pubkey: holderTa, isSigner: false, isWritable: true },
    { pubkey: mint, isSigner: false, isWritable: true },
    { pubkey: vault, isSigner: false, isWritable: true },
    { pubkey: tokenProgram, isSigner: false, isWritable: false },
    { pubkey: systemProgram, isSigner: false, isWritable: false },
  ] });
}

// Same formula as the program (BigInt).
function quote(vaultLamports, rentMin, amount, supply, feeBps = 100n) {
  [vaultLamports, rentMin, amount, supply] = [vaultLamports, rentMin, amount, supply].map(x => BigInt(x.toString()));
  if (supply === 0n || amount === 0n || amount > supply || vaultLamports <= rentMin) return 0n;
  const share = (vaultLamports - rentMin) * amount / supply;
  return share * (10000n - feeBps) / 10000n;
}

module.exports = { vaultPda, redeemIx, quote };
