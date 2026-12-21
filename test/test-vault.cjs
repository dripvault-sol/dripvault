// T-VAULT: real pump.fun launch on the local mainnet clone, creator-fee split into the vault PDA,
// redemptions, and attack attempts. Prints PASS_/FAIL_ lines; exits 1 on any FAIL.
const L = require("./lib.cjs");
const V = require("./vault.cjs");
const { PublicKey, SystemProgram, Keypair } = require("@solana/web3.js");
const spl = require("@solana/spl-token");
const fs = require("fs");

const PROGRAM = new PublicKey(process.env.PROGRAM || "ADEpduTzLUorapuKBmmTXt5hcV7PnGzFqmEux12MWDTQ");
let fails = 0;
const ok = (name, cond, extra = "") => { console.log((cond ? "PASS_" : "FAIL_") + name, extra); if (!cond) fails++; };
const expectFail = async (name, fn, want) => {
  try { await fn(); ok(name, false, "(succeeded but must fail)"); }
  catch (e) { const m = (e.message || "") + " " + (e.logs || []).join(" "); ok(name, !want || m.includes(want), want ? `(want ${want}) got: ${m.slice(0, 160)}` : ""); }
};
const supplyOf = async m => BigInt((await L.c.getTokenSupply(m)).value.amount);
const lam = async a => BigInt(await L.c.getBalance(a));

(async () => {
  const rentMin = BigInt(await L.c.getMinimumBalanceForRentExemption(0));
  const dev = Keypair.generate(), mint = Keypair.generate(), emergency = Keypair.generate(), audit = Keypair.generate();
  const [vault, bump] = V.vaultPda(PROGRAM, mint.publicKey);
  ok("VAULT_OFF_CURVE", !PublicKey.isOnCurve(vault.toBytes()), vault.toBase58());
  await L.fund(dev, 3);
  await L.createAndBuy({ creator: dev, mint, solIn: 0.01 });
  const m = mint.publicKey;
  const devTokens = await L.tokenBal(dev.publicKey, m);
  console.log("launched", m.toBase58(), "dev tokens", devTokens.toString() / 1e6, "vault", vault.toBase58());

  // 1) lock the creator-fee split: 60% vault, 25% dev treasury, 10% emergency, 5% audit
  const ix1 = await L.sdk.createFeeSharingConfig({ creator: dev.publicKey, mint: m, pool: null });
  const ix2 = await L.sdk.updateFeeShares({ authority: dev.publicKey, mint: m, currentShareholders: [dev.publicKey],
    newShareholders: [{ address: vault, shareBps: 6000 }, { address: dev.publicKey, shareBps: 2500 }, { address: emergency.publicKey, shareBps: 1000 }, { address: audit.publicKey, shareBps: 500 }] });
  await L.send([ix1, ix2], dev);
  const cfg = L.sdk.decodeSharingConfig(await L.c.getAccountInfo(L.P.feeSharingConfigPda(m)));
  ok("SPLIT_SET", cfg.shareholders.length === 4 && cfg.shareholders[0].address.equals(vault), cfg.shareholders.map(s => s.address.toBase58().slice(0, 6) + ":" + s.shareBps).join(" "));
  await expectFail("SPLIT_LOCKED", async () => {
    const ix3 = await L.sdk.updateFeeShares({ authority: dev.publicKey, mint: m, currentShareholders: cfg.shareholders.map(s => s.address), newShareholders: [{ address: dev.publicKey, shareBps: 10000 }] });
    await L.send([ix3], dev);
  });

  // 2) trading by others, then permissionless payout
  const traders = [];
  for (const amt of [3, 2, 4, 5]) { const k = Keypair.generate(); await L.fund(k, amt + 1); const b = await L.buy(k, m, amt); traders.push({ k, amount: b.amount }); }
  for (const t of traders.slice(0, 2)) { await L.sell(t.k, m, t.amount.divn(2)); t.amount = await L.tokenBal(t.k.publicKey, m); }
  const v0 = await lam(vault), d0 = await lam(dev.publicKey);
  const payer = Keypair.generate(); await L.fund(payer, 1);
  const r = await L.online.buildDistributeCreatorFeesInstructions(m, { payer: payer.publicKey });
  await L.send(r.instructions, payer);
  const v1 = await lam(vault), d1 = await lam(dev.publicKey), e1 = await lam(emergency.publicKey), a1 = await lam(audit.publicKey);
  const vaultGot = v1 - v0, devGot = d1 - d0;
  console.log("fees distributed: vault", Number(vaultGot) / 1e9, "dev", Number(devGot) / 1e9, "emergency", Number(e1) / 1e9, "audit", Number(a1) / 1e9);
  ok("FEES_REACH_VAULT", vaultGot > 0n);
  ok("SPLIT_RATIO_60_25", vaultGot > 0n && Math.abs(Number(vaultGot) / Number(devGot) - 2.4) < 0.05, (Number(vaultGot) / Number(devGot)).toFixed(3));
  ok("VAULT_IS_SYSTEM_ACCOUNT", (await L.c.getAccountInfo(vault)).owner.equals(SystemProgram.programId));

  // 3) a normal redemption pays exactly the formula
  const t0 = traders[2];
  const amt = t0.amount.divn(4);
  const s0 = await supplyOf(m), vb = await lam(vault), hb = await lam(t0.k.publicKey);
  const want = V.quote(vb, rentMin, amt, s0);
  const sig = await L.send([V.redeemIx({ programId: PROGRAM, mint: m, holder: t0.k.publicKey, amount: amt, minOut: want })], t0.k);
  const s1 = await supplyOf(m), va = await lam(vault), ha = await lam(t0.k.publicKey);
  ok("REDEEM_PAYS_FORMULA", vb - va === want && want > 0n, `paid ${Number(want) / 1e9} SOL for ${amt.toString() / 1e6} tokens`);
  ok("REDEEM_BURNS", s0 - s1 === BigInt(amt.toString()));
  ok("HOLDER_RECEIVES_SOL", ha - hb === want - 5000n, `net ${Number(ha - hb) / 1e9}`);
  ok("NAV_NOT_LOWER", va * s0 >= vb * s1, `${Number(vb) / Number(s0)} -> ${Number(va) / Number(s1)} lamports/raw`);
  const tx = await L.c.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  ok("EVIDENCE_LOG", (tx.meta.logMessages || []).some(l => l.startsWith("Program log: 0x")), (tx.meta.logMessages || []).find(l => l.startsWith("Program log: 0x")));
  console.log("redeem compute units", tx.meta.computeUnitsConsumed);

  // 4) attacks / wrong inputs: every one must fail and move nothing
  const atk = traders[3].k, atkAmt = traders[3].amount.divn(10);
  const victim = traders[2].k;
  const vSnap = await lam(vault);
  await expectFail("REJECT_SLIPPAGE", () => L.send([V.redeemIx({ programId: PROGRAM, mint: m, holder: atk.publicKey, amount: atkAmt, minOut: 10n ** 15n })], atk), "0x8");
  await expectFail("REJECT_ZERO", () => L.send([V.redeemIx({ programId: PROGRAM, mint: m, holder: atk.publicKey, amount: 0 })], atk), "0x6");
  await expectFail("REJECT_MORE_THAN_BALANCE", () => L.send([V.redeemIx({ programId: PROGRAM, mint: m, holder: atk.publicKey, amount: traders[3].amount.muln(2) })], atk));
  await expectFail("REJECT_OTHERS_TOKENS", () => L.send([V.redeemIx({ programId: PROGRAM, mint: m, holder: atk.publicKey, amount: atkAmt, holderTa: spl.getAssociatedTokenAddressSync(m, victim.publicKey, false, spl.TOKEN_2022_PROGRAM_ID) })], atk));
  await expectFail("REJECT_WRONG_BUMP", () => L.send([V.redeemIx({ programId: PROGRAM, mint: m, holder: atk.publicKey, amount: atkAmt, bump: (bump + 255) % 256 })], atk), "0x5");
  await expectFail("REJECT_WRONG_VAULT", () => L.send([V.redeemIx({ programId: PROGRAM, mint: m, holder: atk.publicKey, amount: atkAmt, vault: emergency.publicKey })], atk), "0x5");
  await expectFail("REJECT_FAKE_TOKEN_PROGRAM", () => L.send([V.redeemIx({ programId: PROGRAM, mint: m, holder: atk.publicKey, amount: atkAmt, tokenProgram: spl.TOKEN_PROGRAM_ID, holderTa: spl.getAssociatedTokenAddressSync(m, atk.publicKey, false, spl.TOKEN_2022_PROGRAM_ID) })], atk), "0x4");
  await expectFail("REJECT_RANDOM_PROGRAM_AS_TOKEN", () => L.send([V.redeemIx({ programId: PROGRAM, mint: m, holder: atk.publicKey, amount: atkAmt, tokenProgram: L.P.PUMP_PROGRAM_ID, holderTa: spl.getAssociatedTokenAddressSync(m, atk.publicKey, false, spl.TOKEN_2022_PROGRAM_ID) })], atk), "0x3");
  await expectFail("REJECT_FAKE_SYSTEM_PROGRAM", () => L.send([V.redeemIx({ programId: PROGRAM, mint: m, holder: atk.publicKey, amount: atkAmt, systemProgram: spl.TOKEN_2022_PROGRAM_ID })], atk), "0x9");
  {
    // unsigned holder: build ix for victim but sign with attacker as fee payer only
    const ix = V.redeemIx({ programId: PROGRAM, mint: m, holder: victim.publicKey, amount: 1000 });
    ix.keys[0].isSigner = false;
    await expectFail("REJECT_NO_SIGNATURE", () => L.send([ix], atk), "0x2");
  }
  {
    // fake mint: attacker makes his own Token-2022 mint with a tiny supply, tries to drain OUR vault with it
    const fake = Keypair.generate();
    const sp = fake.publicKey, T22 = spl.TOKEN_2022_PROGRAM_ID;
    const ata = spl.getAssociatedTokenAddressSync(sp, atk.publicKey, false, T22);
    const mlen = spl.getMintLen([]);
    await L.send([
      SystemProgram.createAccount({ fromPubkey: atk.publicKey, newAccountPubkey: sp, lamports: await L.c.getMinimumBalanceForRentExemption(mlen), space: mlen, programId: T22 }),
      spl.createInitializeMint2Instruction(sp, 6, atk.publicKey, null, T22),
      spl.createAssociatedTokenAccountInstruction(atk.publicKey, ata, atk.publicKey, sp, T22),
      spl.createMintToInstruction(sp, ata, atk.publicKey, 1000, [], T22),
    ], atk, [fake]);
    await expectFail("REJECT_FAKE_MINT_ON_OUR_VAULT", () => L.send([V.redeemIx({ programId: PROGRAM, mint: sp, holder: atk.publicKey, amount: 1000, vault, bump })], atk), "0x5");
    // its own vault is empty -> nothing to pay
    await expectFail("FAKE_MINT_OWN_VAULT_EMPTY", () => L.send([V.redeemIx({ programId: PROGRAM, mint: sp, holder: atk.publicKey, amount: 1000 })], atk), "0x7");
  }
  ok("ATTACKS_MOVED_NOTHING", (await lam(vault)) === vSnap);

  // 5) anyone can add to the vault (revenue / donation) and it raises value per token
  const sNow = await supplyOf(m), vNow = await lam(vault);
  const donor = Keypair.generate(); await L.fund(donor, 2);
  await L.send([SystemProgram.transfer({ fromPubkey: donor.publicKey, toPubkey: vault, lamports: 1e9 })], donor);
  ok("DEPOSIT_RAISES_NAV", (await lam(vault)) - vNow === 1000000000n);

  // 6) every holder redeems everything; vault never goes below rent, nobody can overdraw
  const holders = [dev, ...traders.map(t => t.k)];
  for (const h of holders) {
    const bal = await L.tokenBal(h.publicKey, m);
    if (bal.isZero()) continue;
    const sb = await supplyOf(m), vb2 = await lam(vault);
    await L.send([V.redeemIx({ programId: PROGRAM, mint: m, holder: h.publicKey, amount: bal })], h);
    const sa = await supplyOf(m), va2 = await lam(vault);
    if (!(va2 * sb >= vb2 * sa)) ok("NAV_NOT_LOWER_EACH", false, h.publicKey.toBase58());
  }
  const vEnd = await lam(vault);
  ok("VAULT_STAYS_RENT_EXEMPT", vEnd >= rentMin, `vault left ${Number(vEnd) / 1e9} SOL (the rest backs the ${(Number(await supplyOf(m)) / 1e6).toFixed(0)} tokens still in the bonding curve)`);

  fs.writeFileSync(__dirname + "/last-vault-test.json", JSON.stringify({ mint: m.toBase58(), vault: vault.toBase58(), fails }, null, 1));
  console.log(fails ? `RESULT: ${fails} FAIL` : "RESULT: ALL PASS");
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error("ERROR", e.message.slice(0, 500), (e.logs || []).slice(-12).join("\n")); process.exit(1); });
