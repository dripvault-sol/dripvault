// T-GRAD: after graduation to PumpSwap, creator fees still reach the vault and redemption still works.
const L = require("./lib.cjs");
const V = require("./vault.cjs");
const S = require("@pump-fun/pump-sdk/swap");
const { PublicKey, Keypair } = require("@solana/web3.js");
const amm = new S.OnlinePumpAmmSdk(L.c);
const PROGRAM = new PublicKey(process.env.PROGRAM || "ADEpduTzLUorapuKBmmTXt5hcV7PnGzFqmEux12MWDTQ");
let fails = 0;
const ok = (n, c, x = "") => { console.log((c ? "PASS_" : "FAIL_") + n, x); if (!c) fails++; };
const lam = async a => BigInt(await L.c.getBalance(a));

(async () => {
  const dev = Keypair.generate(), mint = Keypair.generate(), whale = Keypair.generate(), payer = Keypair.generate();
  await L.fund(dev, 2); await L.fund(payer, 2);
  for (let i = 0; i < 3; i++) await L.fund(whale, 50);
  await L.createAndBuy({ creator: dev, mint, solIn: 0.01 });
  const m = mint.publicKey;
  const [vault] = V.vaultPda(PROGRAM, m);
  await L.send([await L.sdk.createFeeSharingConfig({ creator: dev.publicKey, mint: m, pool: null }),
    await L.sdk.updateFeeShares({ authority: dev.publicKey, mint: m, currentShareholders: [dev.publicKey], newShareholders: [{ address: vault, shareBps: 6000 }, { address: dev.publicKey, shareBps: 4000 }] })], dev);

  // buy out the curve
  let bc = await L.curve(m), n = 0;
  while (!bc.complete && n < 20) {
    try { await L.buy(whale, m, 20); } catch (e) {
      const g = await L.online.fetchGlobal(), fc = await L.online.fetchFeeConfig(), st = await L.online.fetchBuyState(m, whale.publicKey, L.TOKEN_2022_PROGRAM_ID);
      const amount = st.bondingCurve.realTokenReserves;
      const quoteAmount = L.P.getBuySolAmountFromTokenAmount({ global: g, feeConfig: fc, mintSupply: st.bondingCurve.tokenTotalSupply, bondingCurve: st.bondingCurve, amount });
      await L.send(await L.sdk.buyV2Instructions({ global: g, bondingCurveAccountInfo: st.bondingCurveAccountInfo, bondingCurve: st.bondingCurve, associatedUserAccountInfo: st.associatedUserAccountInfo, mint: m, user: whale.publicKey, amount, quoteAmount, slippage: 2, tokenProgram: L.TOKEN_2022_PROGRAM_ID }), whale);
    }
    bc = await L.curve(m); n++;
  }
  ok("CURVE_COMPLETE", bc.complete);
  // pre-graduation fees out first
  await L.send((await L.online.buildDistributeCreatorFeesInstructions(m, { payer: payer.publicKey })).instructions, payer);
  const vPre = await lam(vault);
  console.log("vault after curve fees", Number(vPre) / 1e9, "SOL");

  const global = await L.online.fetchGlobal();
  await L.send([await L.sdk.migrateInstruction({ withdrawAuthority: global.withdrawAuthority, mint: m, user: whale.publicKey, tokenProgram: L.TOKEN_2022_PROGRAM_ID })], whale, [], 800000);
  const pool = L.P.canonicalPumpPoolPda(m);
  ok("MIGRATED", !!(await L.c.getAccountInfo(pool)), pool.toBase58());

  // trade on PumpSwap
  const tr = Keypair.generate(); await L.fund(tr, 30);
  for (let i = 0; i < 3; i++) {
    const st = await amm.swapSolanaState(pool, tr.publicKey);
    await L.send(await S.PUMP_AMM_SDK.buyQuoteInput(st, L.sol(5), 2), tr);
    const bal = await L.tokenBal(tr.publicKey, m);
    const st2 = await amm.swapSolanaState(pool, tr.publicKey);
    await L.send(await S.PUMP_AMM_SDK.sellBaseInput(st2, bal.divn(2), 2), tr);
  }
  const v0 = await lam(vault), d0 = await lam(dev.publicKey);
  await L.send((await L.online.buildDistributeCreatorFeesInstructions(m, { payer: payer.publicKey })).instructions, payer, [], 800000);
  const v1 = await lam(vault), d1 = await lam(dev.publicKey);
  ok("POSTGRAD_FEES_REACH_VAULT", v1 > v0, `vault +${Number(v1 - v0) / 1e9} SOL, dev +${Number(d1 - d0) / 1e9} SOL from ~30 SOL PumpSwap volume`);
  ok("POSTGRAD_SPLIT_60_40", v1 > v0 && Math.abs(Number(v1 - v0) / Number(d1 - d0) - 1.5) < 0.05);

  // redeem after graduation
  const bal = await L.tokenBal(tr.publicKey, m);
  const rentMin = await L.c.getMinimumBalanceForRentExemption(0);
  const s0 = BigInt((await L.c.getTokenSupply(m)).value.amount);
  const want = V.quote(v1, rentMin, bal, s0);
  await L.send([V.redeemIx({ programId: PROGRAM, mint: m, holder: tr.publicKey, amount: bal, minOut: want })], tr);
  ok("POSTGRAD_REDEEM", v1 - (await lam(vault)) === want, `paid ${Number(want) / 1e9} SOL`);
  console.log(fails ? `RESULT: ${fails} FAIL` : "RESULT: ALL PASS");
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error("ERROR", e.message.slice(0, 500), (e.logs || []).slice(-12).join("\n")); process.exit(1); });
