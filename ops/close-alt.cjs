// Recover the launch lookup table's rent (~0.0031 SOL on mainnet). Run once to deactivate, then again
// ~5 minutes later (513 slots) to close. Usage: NET=mainnet node ops/close-alt.cjs [--send]
const fs = require("fs");
const { Connection, PublicKey, Transaction, AddressLookupTableProgram } = require("@solana/web3.js");
const CFG = require("./config.cjs");
const NET = CFG.NET, SEND = process.argv.includes("--send");
const rec = JSON.parse(fs.readFileSync(`${CFG.ROOT}/launch/launched-${NET}.json`));
const c = new Connection(NET === "mainnet" ? CFG.MAINNET.RPC : "http://127.0.0.1:8999", "confirmed");
const L = CFG.key("launcher"), alt = new PublicKey(rec.alt);
(async () => {
  const t = (await c.getAddressLookupTable(alt)).value;
  if (!t) return console.log("lookup table already closed");
  const deactivated = t.state.deactivationSlot < 2n ** 64n - 1n;
  const ix = deactivated
    ? AddressLookupTableProgram.closeLookupTable({ lookupTable: alt, authority: L.publicKey, recipient: L.publicKey })
    : AddressLookupTableProgram.deactivateLookupTable({ lookupTable: alt, authority: L.publicKey });
  const tx = new Transaction().add(ix); tx.feePayer = L.publicKey; tx.recentBlockhash = (await c.getLatestBlockhash()).blockhash; tx.sign(L);
  const sim = await c.simulateTransaction(tx);
  console.log(deactivated ? "close" : "deactivate", "simulation:", sim.value.err ? JSON.stringify(sim.value.err) + " (if close: wait until 513 slots after deactivation)" : "OK");
  if (SEND && !sim.value.err) console.log("sent", await c.sendRawTransaction(tx.serialize()));
})();
