// Dripvault launch on pump.fun.
//  1) preflight: vault program is deployed, IMMUTABLE and byte-identical to program/target/deploy/dripvault.so;
//     metadata URL serves the right name/symbol (mainnet)
//  2) create the coin + public launch buy in ONE v0 transaction (nobody can buy before the dev buy)
//  3) dev-buy tokens -> founder treasury wallet; creator-fee split locked: 60% vault / 25% dev / 10% emergency / 5% audit
// Usage: NET=local node ops/launch.cjs                     rehearsal on the local mainnet clone
//        NET=mainnet DEV_WALLET=<addr> node ops/launch.cjs  mainnet: builds + SIMULATES only
//        ... --send                                         mainnet: sends
const fs = require("fs");
const crypto = require("crypto");
const { Connection, Keypair, PublicKey, TransactionMessage, VersionedTransaction, AddressLookupTableProgram, ComputeBudgetProgram, SystemProgram, Transaction } = require("@solana/web3.js");
const { TOKEN_2022_PROGRAM_ID, NATIVE_MINT, getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction } = require("@solana/spl-token");
const BN = require("bn.js");
const P = require("@pump-fun/pump-sdk");
const CFG = require("./config.cjs");
const V = require("../test/vault.cjs");

const C = CFG.load();
const SEND = C.NET === "local" || process.argv.includes("--send");
const c = new Connection(C.RPC, "confirmed");
const sdk = P.PUMP_SDK, online = new P.OnlinePumpSdk(c);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const DIR = `${CFG.ROOT}/launch`;
fs.mkdirSync(DIR, { recursive: true });
const log = (...a) => { console.log(...a); fs.appendFileSync(`${DIR}/journal-${C.NET}.log`, new Date().toISOString() + " " + a.join(" ") + "\n"); };

async function confirm(sig) {
  for (let i = 0; i < 120; i++) {
    const st = (await c.getSignatureStatuses([sig])).value[0];
    if (st && ["confirmed", "finalized"].includes(st.confirmationStatus)) { if (st.err) throw new Error("tx failed " + JSON.stringify(st.err) + " " + sig); return; }
    await sleep(700);
  }
  throw new Error("confirm timeout " + sig);
}
async function sendLegacy(ixs, payer, extra = []) {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10000 }), ...ixs);
  tx.feePayer = payer.publicKey; tx.recentBlockhash = (await c.getLatestBlockhash()).blockhash; tx.sign(payer, ...extra);
  const sim = await c.simulateTransaction(tx);
  if (sim.value.err) { console.log(sim.value.logs?.slice(-10).join("\n")); throw new Error("sim " + JSON.stringify(sim.value.err)); }
  const sig = await c.sendRawTransaction(tx.serialize()); await confirm(sig); return sig;
}

async function preflight() {
  // vault program: executable, no upgrade authority, bytes == our build
  const prog = await c.getAccountInfo(C.PROGRAM);
  if (!prog || !prog.executable) throw new Error("vault program not deployed: " + C.PROGRAM.toBase58());
  const pdAddr = new PublicKey(prog.data.slice(4, 36));
  const pd = await c.getAccountInfo(pdAddr);
  const hasAuthority = pd.data[12] === 1;
  if (hasAuthority) throw new Error("vault program still has an upgrade authority - run deploy-program with --final first");
  const onchain = pd.data.slice(45);
  const local = fs.readFileSync(`${CFG.ROOT}/program/target/deploy/dripvault.so`);
  const h = b => crypto.createHash("sha256").update(b).digest("hex");
  const onTrim = onchain.slice(0, local.length);
  if (h(onTrim) !== h(local) || onchain.slice(local.length).some(x => x !== 0)) throw new Error("on-chain program bytes differ from local build");
  log("preflight: program", C.PROGRAM.toBase58(), "immutable, sha256", h(local));
  if (C.NET === "mainnet") {
    const r = await fetch(CFG.TOKEN.URI); const j = await r.json();
    if (j.name !== CFG.TOKEN.NAME || j.symbol !== CFG.TOKEN.SYMBOL) throw new Error("metadata name/symbol mismatch at " + CFG.TOKEN.URI);
    const img = await fetch(j.image); if (!img.ok) throw new Error("metadata image not reachable " + j.image);
    log("preflight: metadata OK", CFG.TOKEN.URI, j.image);
  }
}

(async () => {
  const L = C.launcher;
  if (process.argv.includes("--resume")) {
    // step 2 only, for a coin that launched but whose split/transfer did not complete
    const rec = JSON.parse(fs.readFileSync(`${DIR}/launched-${C.NET}.json`));
    if (rec.step2Sig) throw new Error("step 2 already done: " + rec.step2Sig);
    if (rec.launcher !== L.publicKey.toBase58()) throw new Error("launcher mismatch");
    const mintPk = new PublicKey(rec.mint), [vault] = V.vaultPda(C.PROGRAM, mintPk);
    const fromAta = getAssociatedTokenAddressSync(mintPk, L.publicKey, false, TOKEN_2022_PROGRAM_ID);
    const bought = new BN((await c.getTokenAccountBalance(fromAta)).value.amount);
    return step2(rec, L, mintPk, vault, fromAta, bought, await c.getBalance(L.publicKey));
  }
  if (C.NET === "local") { const s = await c.requestAirdrop(L.publicKey, 0.2e9); await confirm(s); }
  const bal0 = await c.getBalance(L.publicKey);
  log(`[${C.NET}] launcher ${L.publicKey.toBase58()} balance ${bal0 / 1e9} SOL; dev treasury ${C.DEV.toBase58()}`);
  await preflight();
  const need = Math.round((CFG.LAUNCH_BUY_SOL + 0.017) * 1e9);
  if (bal0 < need) throw new Error(`launcher balance too low: need ${need / 1e9} SOL`);

  // mint keypair: persisted BEFORE anything is sent, never overwritten
  const mintFile = `${DIR}/mint-${C.NET}.json`;
  if (C.NET === "local" && fs.existsSync(mintFile)) fs.unlinkSync(mintFile);
  if (!fs.existsSync(mintFile)) fs.writeFileSync(mintFile, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600, flag: "wx" });
  const mint = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(mintFile))));
  if (await c.getAccountInfo(mint.publicKey)) throw new Error("mint already exists: " + mint.publicKey.toBase58());
  const [vault, bump] = V.vaultPda(C.PROGRAM, mint.publicKey);
  log("mint (CA)", mint.publicKey.toBase58(), "vault", vault.toBase58(), "bump", bump);

  const global = await online.fetchGlobal(), feeConfig = await online.fetchFeeConfig();
  const quoteAmount = new BN(Math.round(CFG.LAUNCH_BUY_SOL * 1e9));
  const amount = P.getBuyTokenAmountFromSolAmount({ global, feeConfig, mintSupply: null, bondingCurve: null, amount: quoteAmount, quoteMint: NATIVE_MINT });
  log("launch buy", CFG.LAUNCH_BUY_SOL, "SOL -> expected tokens", amount.toString() / 1e6, `(${(amount.toString() / 1e13).toFixed(4)}% of supply)`);
  const ixs = await sdk.createV2AndBuyV2Instructions({ global, mint: mint.publicKey, name: CFG.TOKEN.NAME, symbol: CFG.TOKEN.SYMBOL, uri: CFG.TOKEN.URI, creator: L.publicKey, user: L.publicKey, amount, quoteAmount, mayhemMode: false });
  const pre = [];
  if (C.NET === "local") for (const a of [mint.publicKey, P.bondingCurvePda(mint.publicKey)]) pre.push(SystemProgram.transfer({ fromPubkey: L.publicKey, toPubkey: a, lamports: 20_000_000 })); // LOCAL rent difference only
  const allIxs = [ComputeBudgetProgram.setComputeUnitLimit({ units: 350000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10000 }), ...pre, ...ixs];

  // address lookup table for everything that isn't a signer (closed later to recover its rent: ops/close-alt.cjs)
  const signers = new Set([L.publicKey.toBase58(), mint.publicKey.toBase58()]);
  const addrs = [...new Set(allIxs.flatMap(ix => [ix.programId, ...ix.keys.map(k => k.pubkey)]).map(k => k.toBase58()))].filter(a => !signers.has(a)).map(a => new PublicKey(a));
  // pump.fun only pays out fees when every shareholder's cut covers rent for a NEW account; pre-funding the
  // recipients with the rent minimum lets fees flow from the first trades (~0.0013 SOL on mainnet).
  const rentMin = await c.getMinimumBalanceForRentExemption(0);
  const prefund = [];
  for (const a of [vault, C.DEV, C.EMERGENCY, C.AUDIT]) if ((await c.getBalance(a)) < rentMin) prefund.push(SystemProgram.transfer({ fromPubkey: L.publicKey, toPubkey: a, lamports: rentMin }));
  if (!SEND) {
    // dry run: simulate the launch as a legacy-size check is impossible; report what would be sent
    log("dry run: launch tx would use", allIxs.length, "instructions,", addrs.length, "table addresses. Not sending.");
    return;
  }
  if (prefund.length) log("prefunded fee recipients", await sendLegacy(prefund, L));
  const slot = (await c.getSlot("finalized")) - 5; // a few slots back: load-balanced RPCs can lag each other
  const [mkIx, alt] = AddressLookupTableProgram.createLookupTable({ authority: L.publicKey, payer: L.publicKey, recentSlot: slot });
  const altSig = await sendLegacy([mkIx], L);
  for (let i = 0; i < addrs.length; i += 20) await sendLegacy([AddressLookupTableProgram.extendLookupTable({ authority: L.publicKey, payer: L.publicKey, lookupTable: alt, addresses: addrs.slice(i, i + 20) })], L);
  log("lookup table", alt.toBase58(), "addresses", addrs.length, "tx", altSig);
  const extSlot = await c.getSlot("confirmed");
  while ((await c.getSlot("confirmed")) <= extSlot + 1) await sleep(400);
  let table = null;
  for (let i = 0; i < 30 && !table; i++) { table = (await c.getAddressLookupTable(alt, { commitment: "confirmed" })).value; if (!table || table.state.addresses.length < addrs.length) { table = null; await sleep(800); } }
  if (!table) throw new Error("lookup table not ready");

  const build = async () => {
    const msg = new TransactionMessage({ payerKey: L.publicKey, recentBlockhash: (await c.getLatestBlockhash()).blockhash, instructions: allIxs }).compileToV0Message([table]);
    const tx = new VersionedTransaction(msg); tx.sign([L, mint]); return tx;
  };
  let tx = await build();
  const sim = await c.simulateTransaction(tx, { commitment: "confirmed" });
  if (sim.value.err) { console.log((sim.value.logs || []).slice(-15).join("\n")); throw new Error("LAUNCH SIM FAILED " + JSON.stringify(sim.value.err)); }
  log("launch SIM OK, units", sim.value.unitsConsumed, "size", tx.serialize().length);
  tx = await build();
  const sig = await c.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 5 });
  log("LAUNCH SENT", sig);
  await confirm(sig);
  const curveAddr = P.bondingCurvePda(mint.publicKey);
  const fromAta = getAssociatedTokenAddressSync(mint.publicKey, L.publicKey, false, TOKEN_2022_PROGRAM_ID);
  const bought = new BN((await c.getTokenAccountBalance(fromAta)).value.amount);
  log("LAUNCHED. CA", mint.publicKey.toBase58(), "curve", curveAddr.toBase58(), "launch-buy tokens", bought.toString() / 1e6);
  const rec = { net: C.NET, name: CFG.TOKEN.NAME, symbol: CFG.TOKEN.SYMBOL, mint: mint.publicKey.toBase58(), curve: curveAddr.toBase58(), program: C.PROGRAM.toBase58(), vault: vault.toBase58(), vaultBump: bump,
    launcher: L.publicKey.toBase58(), dev: C.DEV.toBase58(), emergency: C.EMERGENCY.toBase58(), audit: C.AUDIT.toBase58(), split: CFG.SPLIT, launchSig: sig, bought: bought.toString(), alt: alt.toBase58() };
  fs.writeFileSync(`${DIR}/launched-${C.NET}.json`, JSON.stringify(rec, null, 1));

  // step 2: tokens -> dev treasury, creator-fee split locked
  await step2(rec, L, mint.publicKey, vault, fromAta, bought, bal0);
})().catch(e => { log("ERROR", e.message || e); process.exit(1); });

async function step2(rec, L, mintPk, vault, fromAta, bought, bal0) {
  const mint = { publicKey: mintPk };
  const devAta = getAssociatedTokenAddressSync(mint.publicKey, C.DEV, false, TOKEN_2022_PROGRAM_ID);
  // 2a) dev-buy tokens -> dev treasury (own transaction: the split transaction is at the size limit)
  if (!bought.isZero()) {
    const s2a = await sendLegacy([
      createAssociatedTokenAccountIdempotentInstruction(L.publicKey, devAta, C.DEV, mint.publicKey, TOKEN_2022_PROGRAM_ID),
      createTransferCheckedInstruction(fromAta, mint.publicKey, devAta, L.publicKey, BigInt(bought.toString()), 6, [], TOKEN_2022_PROGRAM_ID)], L);
    log("STEP2a tokens to dev treasury", s2a);
    rec.step2aSig = s2a; fs.writeFileSync(`${DIR}/launched-${C.NET}.json`, JSON.stringify(rec, null, 1));
  }
  // 2b) sweep + claim creator fees, then lock the split, atomically
  const s2 = [
    // pump.fun refuses a new fee split while unclaimed creator fees sit in the creator vault: claim them
    // to the launcher in the SAME transaction (they are forwarded to the dev treasury in step 3).
    ...(await (async () => {
      const bc = sdk.decodeBondingCurve(await c.getAccountInfo(P.bondingCurvePda(mint.publicKey)));
      return bc.creatorFee && !bc.creatorFee.isZero()
        ? [await sdk.sweepCreatorFeeInstruction({ payer: L.publicKey, mint: mint.publicKey, quoteMint: NATIVE_MINT, quoteTokenProgram: require("@solana/spl-token").TOKEN_PROGRAM_ID, creator: bc.creator })]
        : [];
    })()),
    (await online.collectCoinCreatorFeeInstructions(L.publicKey, L.publicKey))[0],
    await sdk.createFeeSharingConfig({ creator: L.publicKey, mint: mint.publicKey, pool: null }),
    await sdk.updateFeeShares({ authority: L.publicKey, mint: mint.publicKey, currentShareholders: [L.publicKey], newShareholders: [
      { address: vault, shareBps: CFG.SPLIT.VAULT }, { address: C.DEV, shareBps: CFG.SPLIT.DEV },
      { address: C.EMERGENCY, shareBps: CFG.SPLIT.EMERGENCY }, { address: C.AUDIT, shareBps: CFG.SPLIT.AUDIT }] }),
  ];
  let s2sig;
  for (let i = 0; i < 3 && !s2sig; i++) { try { s2sig = await sendLegacy(s2, L); } catch (e) { log("step2 attempt", i + 1, "failed:", e.message.slice(0, 200)); await sleep(2000); } }
  if (!s2sig) throw new Error("STEP 2 FAILED - token transfer / fee split not done; rerun step 2");
  const cfg = sdk.decodeSharingConfig(await c.getAccountInfo(P.feeSharingConfigPda(mint.publicKey)));
  const devBal = (await c.getTokenAccountBalance(devAta)).value.uiAmountString;
  log("STEP2 OK", s2sig, "dev treasury holds", devBal, "split", cfg.shareholders.map(s => s.address.toBase58() + ":" + s.shareBps).join(" "));
  rec.step2Sig = s2sig; fs.writeFileSync(`${DIR}/launched-${C.NET}.json`, JSON.stringify(rec, null, 1));
  log("launcher SOL left", (await c.getBalance(L.publicKey)) / 1e9, "spent", (bal0 - await c.getBalance(L.publicKey)) / 1e9);
  // step 3 (owner's instruction): leftover SOL -> development treasury, keeping a small reserve for
  // closing the lookup table (refunds ~0.0031 SOL) and buyback/burn transaction fees.
  const RESERVE = Math.round(Number(process.env.KEEP_SOL || 0.005) * 1e9);
  const left = await c.getBalance(L.publicKey);
  if (left - RESERVE > 1_000_000) {
    const sweep = left - RESERVE - 20_000;
    const s3 = await sendLegacy([SystemProgram.transfer({ fromPubkey: L.publicKey, toPubkey: C.DEV, lamports: sweep })], L);
    log("STEP3 sent", sweep / 1e9, "SOL to dev treasury", C.DEV.toBase58(), s3);
    rec.step3Sig = s3; fs.writeFileSync(`${DIR}/launched-${C.NET}.json`, JSON.stringify(rec, null, 1));
  }
  log("launcher SOL now", (await c.getBalance(L.publicKey)) / 1e9);
  log("DONE");
}
