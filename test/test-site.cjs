// T-SITE: the real website in headless Chromium against the local chain.
// A buyer gets tokens, the page shows live numbers, a test wallet (signing in Node) clicks "Burn and redeem",
// and the SOL received must equal the program formula.
const L = require("./lib.cjs");
const V = require("./vault.cjs");
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const { PublicKey, Keypair, Transaction } = require("@solana/web3.js");
const fs = require("fs"), path = require("path"), http = require("http");

const SITE = require("path").resolve(__dirname, "../site");
const REC = require("../launch/launched-local.json");
let fails = 0;
const ok = (n, c, x = "") => { console.log((c ? "PASS_" : "FAIL_") + n, x); if (!c) fails++; };

(async () => {
  const m = new PublicKey(REC.mint);
  // fees into the vault so there is something to redeem
  const buyer = Keypair.generate(); await L.fund(buyer, 6);
  const b = await L.buy(buyer, m, 4);
  const payer = Keypair.generate(); await L.fund(payer, 1);
  await L.send((await L.online.buildDistributeCreatorFeesInstructions(m, { payer: payer.publicKey })).instructions, payer);

  // serve the site with a local config
  const cfg = `window.DRIPVAULT = ${JSON.stringify({ NAME: "Dripvault", SYMBOL: "DRPV", MINT: REC.mint, PROGRAM: REC.program, PROGRAM_SHA256: "local", VAULT: REC.vault, DEV: REC.dev, EMERGENCY: REC.emergency, AUDIT: REC.audit, OPS: REC.launcher, RPC: "http://127.0.0.1:8999", X: "", GITHUB: "" })};`;
  const srv = http.createServer((req, res) => {
    const u = req.url.split("?")[0];
    if (u === "/config.js") { res.setHeader("content-type", "text/javascript"); return res.end(cfg); }
    const f = path.join(SITE, u === "/" ? "index.html" : u);
    if (!f.startsWith(SITE) || !fs.existsSync(f)) { res.statusCode = 404; return res.end(); }
    res.setHeader("content-type", f.endsWith(".mjs") || f.endsWith(".js") ? "text/javascript" : f.endsWith(".css") ? "text/css" : f.endsWith(".png") ? "image/png" : "text/html");
    res.end(fs.readFileSync(f));
  }).listen(8765);

  const br = await chromium.launch();
  const page = await br.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", msg => { if (msg.type() === "error" && !/lite-api|ERR_|Failed to load resource/.test(msg.text())) errors.push(msg.text()); });
  // test wallet: page hands the tx to Node, Node signs with the buyer key and sends
  await page.exposeFunction("__signAndSend", async b64 => {
    const tx = Transaction.from(Buffer.from(b64, "base64"));
    tx.partialSign(buyer);
    const sig = await L.c.sendRawTransaction(tx.serialize());
    await L.confirm(sig);
    return sig;
  });
  await page.addInitScript(pk => {
    window.phantom = { solana: {
      publicKey: { toString: () => pk },
      connect: async () => ({ publicKey: { toString: () => pk } }),
      signAndSendTransaction: async tx => ({ signature: await window.__signAndSend(btoa(String.fromCharCode(...tx.serialize({ requireAllSignatures: false })))) }),
    } };
  }, buyer.publicKey.toBase58());

  await page.goto("http://127.0.0.1:8765/", { waitUntil: "networkidle" });
  await page.waitForFunction(() => document.getElementById("sVault").textContent.includes("SOL"), null, { timeout: 20000 });
  const vaultTxt = await page.textContent("#sVault"), supplyTxt = await page.textContent("#sSupply");
  ok("SITE_SHOWS_VAULT", /SOL/.test(vaultTxt), vaultTxt);
  ok("SITE_SHOWS_SUPPLY", /\d/.test(supplyTxt), supplyTxt);
  ok("SITE_SHOWS_CA", (await page.textContent("#ca")) === REC.mint);
  await page.screenshot({ path: __dirname + "/site-desktop.png", fullPage: true });

  await page.click("#connect");
  await page.waitForFunction(() => !document.getElementById("rForm").hidden);
  await page.waitForFunction(() => /\d/.test(document.getElementById("rBal").textContent));
  await page.click("#rMax");
  const shownOut = await page.textContent("#rOut");
  const rentMin = await L.c.getMinimumBalanceForRentExemption(0);
  const vb = BigInt(await L.c.getBalance(new PublicKey(REC.vault))), sb = BigInt((await L.c.getTokenSupply(m)).value.amount);
  const want = V.quote(vb, rentMin, b.amount, sb);
  ok("SITE_QUOTE_MATCHES", Math.abs(parseFloat(shownOut.replace(/,/g, "")) - Number(want) / 1e9) < 1e-9, `${shownOut} vs ${Number(want) / 1e9}`);
  const before = BigInt(await L.c.getBalance(buyer.publicKey));
  await page.click("#rGo");
  await page.waitForFunction(() => /Sent|Not redeemed/.test(document.getElementById("rMsg").textContent), null, { timeout: 30000 });
  const msg = await page.textContent("#rMsg");
  ok("SITE_REDEEM_SENT", msg.startsWith("Sent"), msg);
  const after = BigInt(await L.c.getBalance(buyer.publicKey));
  const tokensLeft = await L.tokenBal(buyer.publicKey, m);
  ok("SITE_REDEEM_PAID", after - before > want - 100000n && tokensLeft.isZero(), `received ${Number(after - before) / 1e9} SOL (formula ${Number(want) / 1e9} minus tx fee)`);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: __dirname + "/site-mobile.png", fullPage: false });
  ok("NO_PAGE_ERRORS", errors.length === 0, errors.join(" | ").slice(0, 300));
  await br.close(); srv.close();
  console.log(fails ? `RESULT: ${fails} FAIL` : "RESULT: ALL PASS");
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error("ERROR", e.message.slice(0, 600)); process.exit(1); });
