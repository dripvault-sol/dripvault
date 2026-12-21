// Shared helpers for Block Floor (pump.fun) local tests and engine.
const { Connection, Keypair, PublicKey, Transaction, ComputeBudgetProgram, LAMPORTS_PER_SOL, SystemProgram } = require("@solana/web3.js");
const { TOKEN_2022_PROGRAM_ID, NATIVE_MINT, getAssociatedTokenAddressSync, createBurnCheckedInstruction } = require("@solana/spl-token");
const BN = require("bn.js");
const P = require("@pump-fun/pump-sdk");

const RPC = process.env.RPC || "http://127.0.0.1:8999";
const c = new Connection(RPC, "confirmed");
const online = new P.OnlinePumpSdk(c);
const sdk = P.PUMP_SDK;
const sol = n => new BN(Math.round(n * LAMPORTS_PER_SOL));
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function confirm(sig) {
  for (let i = 0; i < 120; i++) {
    const st = (await c.getSignatureStatuses([sig])).value[0];
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) { if (st.err) throw new Error("tx " + JSON.stringify(st.err)); return; }
    await sleep(500);
  }
  throw new Error("confirm timeout " + sig);
}

async function send(ixs, payer, extra = [], cu = 600000) {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: cu }), ...ixs);
  tx.feePayer = payer.publicKey;
  tx.recentBlockhash = (await c.getLatestBlockhash()).blockhash;
  tx.sign(payer, ...extra);
  const sim = await c.simulateTransaction(tx);
  if (sim.value.err) { const keys = tx.compileMessage().accountKeys.map(k => k.toBase58()); const e = new Error("sim " + JSON.stringify(sim.value.err) + " keys " + keys.join(",")); e.logs = sim.value.logs; throw e; }
  const sig = await c.sendRawTransaction(tx.serialize());
  await confirm(sig);
  return sig;
}

async function fund(kp, n) {
  const s = await c.requestAirdrop(kp.publicKey, n * LAMPORTS_PER_SOL);
  await confirm(s);
}

async function createAndBuy({ creator, mint, name = "Test", symbol = "TST", uri = "https://example.invalid/x.json", solIn }) {
  const global = await online.fetchGlobal();
  const feeConfig = await online.fetchFeeConfig();
  const quoteAmount = sol(solIn);
  const amount = P.getBuyTokenAmountFromSolAmount({ global, feeConfig, mintSupply: null, bondingCurve: null, amount: quoteAmount, quoteMint: NATIVE_MINT });
  const ixs = await sdk.createV2AndBuyV2Instructions({ global, mint: mint.publicKey, name, symbol, uri, creator: creator.publicKey, user: creator.publicKey, amount, quoteAmount, mayhemMode: false });
  // Legacy tx limit: send create (+ATA) and the first buy as two back-to-back txs on the local chain.
  // (On mainnet the pump.fun UI sends them atomically in one v0 transaction.)
  const bi = ixs.findIndex(ix => ix.programId.equals(P.PUMP_PROGRAM_ID) && ix !== ixs[0]);
  // LOCAL ONLY: mainnet rent is lower than this test chain's genesis rent; top up accounts pump.fun creates.
  const pre = process.env.LOCAL_RENT_TOPUP === "0" ? [] : [mint.publicKey, P.bondingCurvePda(mint.publicKey)].map(a => SystemProgram.transfer({ fromPubkey: creator.publicKey, toPubkey: a, lamports: 20_000_000 }));
  const sig1 = await send([...pre, ...ixs.slice(0, bi)], creator, [mint]);
  const sig = await send(ixs.slice(bi), creator);
  return { sig, sig1, expectedTokens: amount };
}

async function buy(user, mint, solIn) {
  const global = await online.fetchGlobal();
  const feeConfig = await online.fetchFeeConfig();
  const st = await online.fetchBuyState(mint, user.publicKey, TOKEN_2022_PROGRAM_ID);
  const quoteAmount = sol(solIn);
  const amount = P.getBuyTokenAmountFromSolAmount({ global, feeConfig, mintSupply: st.bondingCurve.tokenTotalSupply, bondingCurve: st.bondingCurve, amount: quoteAmount, quoteMint: NATIVE_MINT });
  const ixs = await sdk.buyV2Instructions({ global, bondingCurveAccountInfo: st.bondingCurveAccountInfo, bondingCurve: st.bondingCurve, associatedUserAccountInfo: st.associatedUserAccountInfo, mint, user: user.publicKey, amount, quoteAmount, slippage: 1, tokenProgram: TOKEN_2022_PROGRAM_ID });
  return { sig: await send(ixs, user), amount };
}

async function tokenBal(owner, mint) {
  const ata = getAssociatedTokenAddressSync(mint, owner, true, TOKEN_2022_PROGRAM_ID);
  try { return new BN((await c.getTokenAccountBalance(ata)).value.amount); } catch { return new BN(0); }
}

async function sell(user, mint, amount) {
  const global = await online.fetchGlobal();
  const feeConfig = await online.fetchFeeConfig();
  const st = await online.fetchSellState(mint, user.publicKey, TOKEN_2022_PROGRAM_ID);
  const quoteAmount = P.getSellSolAmountFromTokenAmount({ global, feeConfig, mintSupply: st.bondingCurve.tokenTotalSupply, bondingCurve: st.bondingCurve, amount });
  const ixs = await sdk.sellV2Instructions({ global, bondingCurveAccountInfo: st.bondingCurveAccountInfo, bondingCurve: st.bondingCurve, mint, user: user.publicKey, amount, quoteAmount, slippage: 1, tokenProgram: TOKEN_2022_PROGRAM_ID });
  return { sig: await send(ixs, user), quoteAmount };
}

async function curve(mint) {
  const info = await c.getAccountInfo(P.bondingCurvePda(mint));
  return sdk.decodeBondingCurve(info);
}

// Floor (pre-graduation): price the curve would sit at if every circulating token were sold back.
// Circulating = tokens sold by curve - tokens burned. On a constant-product virtual curve the state is a
// function of tokens outstanding only, so the floor is the spot price at that state.
function floorFromCurve(bc, burnedRaw, global) {
  const vT0 = new BN(global.initialVirtualTokenReserves.toString());
  const vS0 = new BN(global.initialVirtualSolReserves.toString());
  const k = vT0.mul(vS0);
  // tokens still outside the curve that could come back = sold - burned; the burned ones never return.
  // State after everyone sells: virtual token reserves = vT0 - burned (burned stay "sold" forever).
  // But SOL in the curve after full sell-back is NOT given by k alone: fees and burns change it. Use the real
  // invariant: current vS*vT = k' (k' >= k, fees excluded since pump.fun takes fees outside reserves).
  const kNow = new BN(bc.virtualQuoteReserves.toString()).mul(new BN(bc.virtualTokenReserves.toString()));
  const vTfloor = vT0.sub(burnedRaw);
  const vSfloor = kNow.div(vTfloor);
  return { vTfloor, vSfloor, lamportsPerToken: Number(vSfloor.toString()) / Number(vTfloor.toString()), kGrowth: Number(kNow.toString()) / Number(k.toString()) };
}

module.exports = { confirm, c, online, sdk, P, BN, sol, sleep, send, fund, createAndBuy, buy, sell, tokenBal, curve, floorFromCurve, Keypair, PublicKey, TOKEN_2022_PROGRAM_ID, NATIVE_MINT, getAssociatedTokenAddressSync, createBurnCheckedInstruction, LAMPORTS_PER_SOL, SystemProgram };
