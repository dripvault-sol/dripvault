// Dripvault site: live vault numbers + wallet redemption. Reads Solana directly; no backend.
import { Connection, PublicKey, Transaction, TransactionInstruction, SystemProgram, ComputeBudgetProgram } from "./web3.min.mjs";

const C = window.DRIPVAULT;
const $ = id => document.getElementById(id);
const conn = new Connection(C.RPC, "confirmed");
const TOKEN_2022 = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const SOL_MINT = "So11111111111111111111111111111111111111112";
const FEE_BPS = 100n;
const live = !!C.MINT;
const fmt = (n, d = 2) => Number(n).toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: Math.min(d, 2) > 0 && n < 1000 ? Math.min(d, 2) : 0 });
const sol = lamports => Number(lamports) / 1e9;
const short = a => a ? a.slice(0, 4) + "…" + a.slice(-4) : "";
const solscan = a => `https://solscan.io/account/${a}`;

let state = { vault: 0n, rentMin: 0n, supply: 0n, solUsd: 0, priceUsd: 0 };

function addrRows() {
  const rows = [
    ["Token (CA)", C.MINT, "1,000,000,000 fixed, mint/freeze revoked"],
    ["Vault program", C.PROGRAM, "immutable, no admin"],
    ["Vault (60%)", C.VAULT, "only exit: redemption"],
    ["Development (25%)", C.DEV, "founder treasury + launch buy"],
    ["Emergency (10%)", C.EMERGENCY, "operating reserve"],
    ["Audit fund (5%)", C.AUDIT, "external audit"],
    ["Operations", C.OPS, "launch, buyback & burn"],
  ];
  $("addrRows").innerHTML = rows.map(([k, a, d]) => `<tr><td>${k}</td><td>${a ? `<a href="${solscan(a)}" target="_blank" rel="noopener">${a}</a>` : "<span class='note'>set at launch</span>"}</td><td class="note" data-bal="${a || ""}">${d}</td></tr>`).join("");
  $("sha").textContent = C.PROGRAM_SHA256;
  if (C.GITHUB) $("ghLink").innerHTML = ` on <a href="${C.GITHUB}" target="_blank" rel="noopener">GitHub</a>`;
  if (C.X) $("xLink").innerHTML = `<a href="${C.X}" target="_blank" rel="noopener">X / Twitter</a>`;
}

function setupHero() {
  if (!live) return;
  $("ca").textContent = C.MINT;
  $("copyCa").hidden = false;
  $("copyCa").onclick = async () => { await navigator.clipboard.writeText(C.MINT); $("copyCa").textContent = "Copied"; setTimeout(() => $("copyCa").textContent = "Copy", 1500); };
  $("buyPump").href = `https://pump.fun/coin/${C.MINT}`; $("buyPump").hidden = false;
  $("buyJup").href = `https://jup.ag/tokens/${C.MINT}`; $("buyJup").hidden = false;
}

async function prices() {
  try {
    const ids = [SOL_MINT, C.MINT].filter(Boolean).join(",");
    const j = await (await fetch(`https://lite-api.jup.ag/price/v3?ids=${ids}`)).json();
    state.solUsd = j[SOL_MINT]?.usdPrice || 0;
    state.priceUsd = (C.MINT && j[C.MINT]?.usdPrice) || 0;
  } catch { /* prices are optional */ }
}

async function refresh() {
  if (!live) { $("updated").textContent = "Live numbers appear here at launch."; return; }
  try {
    const [vb, rent, sup] = await Promise.all([conn.getBalance(new PublicKey(C.VAULT)), conn.getMinimumBalanceForRentExemption(0), conn.getTokenSupply(new PublicKey(C.MINT))]);
    await prices();
    state.vault = BigInt(vb); state.rentMin = BigInt(rent); state.supply = BigInt(sup.value.amount);
    const avail = state.vault > state.rentMin ? state.vault - state.rentMin : 0n;
    const supplyUi = Number(state.supply) / 1e6;
    $("sVault").textContent = fmt(sol(avail), 4) + " SOL";
    $("sVaultUsd").textContent = state.solUsd ? "≈ $" + fmt(sol(avail) * state.solUsd) : "";
    $("sSupply").textContent = fmt(supplyUi, 0);
    $("sBurned").textContent = fmt(1e9 - supplyUi, 0) + " burned";
    const navPerM = sol(avail) / supplyUi * 1e6; // SOL per 1,000,000 tokens
    $("sNav").textContent = fmt(navPerM, 6) + " SOL";
    $("sNavUsd").textContent = state.solUsd ? "≈ $" + fmt(navPerM * state.solUsd, 4) : "";
    if (state.priceUsd) {
      $("sPrice").textContent = "$" + fmt(state.priceUsd * 1e6, 2);
      const navUsd = navPerM * state.solUsd;
      $("sRatio").textContent = navUsd ? `vault covers ${fmt(navUsd / (state.priceUsd * 1e6) * 100, 2)}% of price` : "";
    }
    $("updated").textContent = "Read live from Solana at " + new Date().toLocaleTimeString() + ". Nothing on this page is a promise of price.";
    // wallet balances in the address table
    for (const td of document.querySelectorAll("[data-bal]")) {
      const a = td.dataset.bal; if (!a || a === C.MINT || a === C.PROGRAM) continue;
      conn.getBalance(new PublicKey(a)).then(b => { td.textContent = fmt(sol(b), 4) + " SOL"; }).catch(() => {});
    }
    updateQuote();
  } catch (e) { $("updated").textContent = "Could not reach Solana RPC, retrying…"; }
}

// ---------- redemption ----------
let wallet = null, holderBal = 0n;
const provider = () => window.phantom?.solana || window.solflare || window.backpack || window.solana;
function ata(owner) { return PublicKey.findProgramAddressSync([owner.toBuffer(), TOKEN_2022.toBuffer(), new PublicKey(C.MINT).toBuffer()], ATA_PROGRAM)[0]; }
function parseRaw(s) {
  s = (s || "").trim(); if (!/^\d*\.?\d*$/.test(s) || s === "" || s === ".") return 0n;
  const [i, f = ""] = s.split("."); return BigInt(i || "0") * 1000000n + BigInt((f + "000000").slice(0, 6));
}
function quote(amount) {
  const { vault, rentMin, supply } = state;
  if (supply === 0n || amount === 0n || amount > supply || vault <= rentMin) return 0n;
  return (vault - rentMin) * amount / supply * (10000n - FEE_BPS) / 10000n;
}
function updateQuote() {
  if (!wallet) return;
  const amt = parseRaw($("rAmt").value);
  const out = quote(amt);
  $("rOut").textContent = fmt(sol(out), 9);
  const mkt = state.priceUsd && state.solUsd ? Number(amt) / 1e6 * state.priceUsd / state.solUsd : 0;
  $("rCmp").textContent = mkt ? `(market value ≈ ${fmt(mkt, 6)} SOL before fees)` : "";
  $("rGo").disabled = !(amt > 0n && amt <= holderBal && out > 0n);
}
async function loadHolder() {
  try { holderBal = BigInt((await conn.getTokenAccountBalance(ata(wallet))).value.amount); } catch { holderBal = 0n; }
  $("rBal").textContent = fmt(Number(holderBal) / 1e6, 6);
}
async function connect() {
  const p = provider();
  if (!p) { $("connect").textContent = "No Solana wallet found: install Phantom or Solflare"; return; }
  const r = await p.connect();
  wallet = new PublicKey((r?.publicKey || p.publicKey).toString());
  $("connect").hidden = true; $("rForm").hidden = false;
  $("rWallet").textContent = "Connected " + short(wallet.toBase58());
  await loadHolder(); updateQuote();
}
async function redeem() {
  const amount = parseRaw($("rAmt").value);
  const out = quote(amount);
  if (!(amount > 0n && out > 0n)) return;
  const mint = new PublicKey(C.MINT), program = new PublicKey(C.PROGRAM);
  const [vault, bump] = PublicKey.findProgramAddressSync([new TextEncoder().encode("vault"), mint.toBuffer()], program);
  if (vault.toBase58() !== C.VAULT) { $("rMsg").textContent = "Vault address mismatch: refusing to send."; return; }
  const data = new Uint8Array(18); const dv = new DataView(data.buffer);
  data[0] = 0; dv.setBigUint64(1, amount, true); dv.setBigUint64(9, out * 999n / 1000n, true); data[17] = bump;
  const ix = new TransactionInstruction({ programId: program, data, keys: [
    { pubkey: wallet, isSigner: true, isWritable: true }, { pubkey: ata(wallet), isSigner: false, isWritable: true },
    { pubkey: mint, isSigner: false, isWritable: true }, { pubkey: vault, isSigner: false, isWritable: true },
    { pubkey: TOKEN_2022, isSigner: false, isWritable: false }, { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }] });
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 40000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20000 }), ix);
  tx.feePayer = wallet; tx.recentBlockhash = (await conn.getLatestBlockhash()).blockhash;
  $("rGo").disabled = true; $("rMsg").textContent = "Approve in your wallet…";
  try {
    const sim = await conn.simulateTransaction(tx);
    if (sim.value.err) throw new Error("simulation failed: " + JSON.stringify(sim.value.err));
    const { signature } = await provider().signAndSendTransaction(tx);
    $("rMsg").innerHTML = `Sent. <a href="https://solscan.io/tx/${signature}" target="_blank" rel="noopener">View transaction</a>`;
    for (let i = 0; i < 60; i++) { // poll instead of websocket: works with every public RPC
      const st = (await conn.getSignatureStatuses([signature])).value[0];
      if (st?.err) throw new Error("transaction failed on-chain, nothing was burned");
      if (st && ["confirmed", "finalized"].includes(st.confirmationStatus)) break;
      await new Promise(r => setTimeout(r, 1000));
    }
    await refresh(); await loadHolder(); $("rAmt").value = ""; updateQuote();
  } catch (e) { $("rMsg").textContent = "Not redeemed: " + (e.message || e); $("rGo").disabled = false; }
}

addrRows(); setupHero();
$("connect").onclick = () => live ? connect().catch(e => $("connect").textContent = "Connection refused") : ($("connect").textContent = "Redemption opens at launch");
$("rAmt").oninput = updateQuote;
$("rMax").onclick = () => { $("rAmt").value = `${holderBal / 1000000n}.${(holderBal % 1000000n).toString().padStart(6, "0")}`; updateQuote(); };
$("rGo").onclick = redeem;
refresh(); setInterval(refresh, 30000);
