// Buyback & burn from operating surplus (never from the vault: the vault has no withdraw path).
// The operations wallet (launcher) buys on the market (bonding curve, or PumpSwap after graduation),
// burns every token it bought and writes a memo. Burning raises the vault value of every remaining token.
// Usage: NET=mainnet node ops/buyback-burn.cjs <SOL>          simulate
//        NET=mainnet node ops/buyback-burn.cjs <SOL> --send   send
//        NET=local   node ops/buyback-burn.cjs <SOL>          on the local chain (uses launch/launched-local.json)
const fs = require("fs");
const { Connection, PublicKey, Transaction, TransactionInstruction, ComputeBudgetProgram } = require("@solana/web3.js");
const { TOKEN_2022_PROGRAM_ID, NATIVE_MINT, getAssociatedTokenAddressSync, createBurnCheckedInstruction } = require("@solana/spl-token");
const BN = require("bn.js");
const P = require("@pump-fun/pump-sdk");
const S = require("@pump-fun/pump-sdk/swap");
const CFG = require("./config.cjs");

const NET = CFG.NET, SEND = NET === "local" || process.argv.includes("--send");
const SOL = Number(process.argv[2]);
if (!(SOL > 0 && SOL < 100)) { console.log("usage: buyback-burn.cjs <SOL> [--send]"); process.exit(1); }
const REC = JSON.parse(fs.readFileSync(`${CFG.ROOT}/launch/launched-${NET}.json`));
const MINT = new PublicKey(REC.mint);
const RPC = NET === "mainnet" ? CFG.MAINNET.RPC : "http://127.0.0.1:8999";
const c = new Connection(RPC, "confirmed");
const online = new P.OnlinePumpSdk(c), amm = new S.OnlinePumpAmmSdk(c);
const MEMO = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const W = NET === "mainnet" ? CFG.key("launcher") : (process.env.BUYER ? CFG.key(process.env.BUYER) : null);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => { console.log(...a); fs.appendFileSync(`${CFG.ROOT}/launch/buyback-${NET}.log`, new Date().toISOString() + " " + a.join(" ") + "\n"); };

async function sendTx(ixs, payer) {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10000 }), ...ixs);
  tx.feePayer = payer.publicKey; tx.recentBlockhash = (await c.getLatestBlockhash()).blockhash; tx.sign(payer);
  const sim = await c.simulateTransaction(tx);
  if (sim.value.err) { console.log((sim.value.logs || []).slice(-8).join("\n")); throw new Error("sim " + JSON.stringify(sim.value.err)); }
  if (!SEND) { log("simulated OK (not sent)"); return null; }
  const sig = await c.sendRawTransaction(tx.serialize());
  for (let i = 0; i < 90; i++) { const st = (await c.getSignatureStatuses([sig])).value[0]; if (st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized") { if (st.err) throw new Error("failed " + sig); return sig; } await sleep(700); }
  throw new Error("timeout " + sig);
}

(async () => {
  let w = W;
  if (!w) { const { Keypair } = require("@solana/web3.js"); w = Keypair.generate(); const s = await c.requestAirdrop(w.publicKey, (SOL + 0.05) * 1e9); for (let i = 0; i < 40 && !(await c.getBalance(w.publicKey)); i++) await sleep(500); }
  const ata = getAssociatedTokenAddressSync(MINT, w.publicKey, false, TOKEN_2022_PROGRAM_ID);
  const balTok = async () => { try { return new BN((await c.getTokenAccountBalance(ata)).value.amount); } catch { return new BN(0); } };
  const before = await balTok();
  const bc = await online.fetchBuyState(MINT, w.publicKey, TOKEN_2022_PROGRAM_ID).catch(() => null);
  const quote = new BN(Math.round(SOL * 1e9));
  let buyIxs;
  if (bc && !bc.bondingCurve.complete) {
    const global = await online.fetchGlobal(), feeConfig = await online.fetchFeeConfig();
    const amount = P.getBuyTokenAmountFromSolAmount({ global, feeConfig, mintSupply: bc.bondingCurve.tokenTotalSupply, bondingCurve: bc.bondingCurve, amount: quote, quoteMint: NATIVE_MINT });
    buyIxs = await P.PUMP_SDK.buyV2Instructions({ global, bondingCurveAccountInfo: bc.bondingCurveAccountInfo, bondingCurve: bc.bondingCurve, associatedUserAccountInfo: bc.associatedUserAccountInfo, mint: MINT, user: w.publicKey, amount, quoteAmount: quote, slippage: 2, tokenProgram: TOKEN_2022_PROGRAM_ID });
    log("buying on bonding curve:", SOL, "SOL ->", amount.toString() / 1e6, "tokens (expected)");
  } else {
    const st = await amm.swapSolanaState(P.canonicalPumpPoolPda(MINT), w.publicKey);
    buyIxs = await S.PUMP_AMM_SDK.buyQuoteInput(st, quote, 2);
    log("buying on PumpSwap:", SOL, "SOL");
  }
  const sig1 = await sendTx(buyIxs, w);
  if (!sig1) return;
  const got = (await balTok()).sub(before);
  const memo = new TransactionInstruction({ programId: MEMO, keys: [], data: Buffer.from(`${REC.symbol} buyback-burn ${got.toString()} raw, buy ${sig1}`) });
  const sig2 = await sendTx([createBurnCheckedInstruction(ata, MINT, w.publicKey, BigInt(got.toString()), 6, [], TOKEN_2022_PROGRAM_ID), memo], w);
  const supply = (await c.getTokenSupply(MINT)).value.uiAmountString;
  log("BUYBACK", sig1, "BURN", sig2, "burned", got.toString() / 1e6, "supply now", supply);
  fs.appendFileSync(`${CFG.ROOT}/launch/burns-${NET}.jsonl`, JSON.stringify({ t: new Date().toISOString(), sol: SOL, burnedRaw: got.toString(), buySig: sig1, burnSig: sig2, supply }) + "\n");
})().catch(e => { log("ERROR", e.message); process.exit(1); });
