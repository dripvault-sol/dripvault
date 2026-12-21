// Resume a program-deploy buffer upload one paced, confirmed write at a time (for RPCs that block the CLI).
// Only writes into the existing buffer (owner = upgradeable loader, authority = launcher). Never moves SOL elsewhere.
// Usage: node ops/fill-buffer.cjs [--send]
const fs = require("fs"), path = require("path"), crypto = require("crypto"), assert = require("assert");
const { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, ComputeBudgetProgram } = require("@solana/web3.js");
const ROOT = path.resolve(__dirname, "..");
const RPC = process.env.RPC || "https://solana-rpc.publicnode.com";
const kp = f => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(f, "utf8"))));
const L = kp(`${ROOT}/keys/launcher.json`);
const buffer = kp(`${ROOT}/keys/buffer-mainnet.json`).publicKey;
const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const SEND = process.argv.includes("--send"), CHUNK = 900;
assert.equal(L.publicKey.toBase58(), "3drMGQPWCW4xbtEN5ASKwgURx4JyWtvYwJwPGU2ioyey");
const so = fs.readFileSync(`${ROOT}/program/target/deploy/dripvault.so`);
assert.equal(crypto.createHash("sha256").update(so).digest("hex"), "e21acd1cf7e7750d957028891d13d117dc9e6c1bdb667a531764b58bbe5ef2a9");
const C = new Connection(RPC, "confirmed");
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function readBuffer() {
  const a = await C.getAccountInfo(buffer, "confirmed");
  assert(a && a.owner.equals(LOADER), "buffer missing or not owned by loader");
  assert.equal(a.data.readUInt32LE(0), 1, "not a Buffer account");
  assert.equal(a.data[4], 1); assert(new PublicKey(a.data.subarray(5, 37)).equals(L.publicKey), "buffer authority is not the launcher");
  assert.equal(a.data.length - 37, so.length, "buffer size differs");
  return a.data.subarray(37);
}
const missing = d => { const r = []; for (let o = 0; o < so.length; o += CHUNK) { const e = Math.min(o + CHUNK, so.length); if (!d.subarray(o, e).equals(so.subarray(o, e))) r.push(o); } return r; };

(async () => {
  let todo = missing(await readBuffer());
  console.log(JSON.stringify({ buffer: buffer.toBase58(), pieces: Math.ceil(so.length / CHUNK), missing: todo.length, launcherSol: (await C.getBalance(L.publicKey)) / 1e9 }));
  if (!SEND) return;
  for (const o of todo) {
    const bytes = so.subarray(o, Math.min(o + CHUNK, so.length));
    const data = Buffer.alloc(16 + bytes.length); data.writeUInt32LE(1, 0); data.writeUInt32LE(o, 4); data.writeBigUInt64LE(BigInt(bytes.length), 8); bytes.copy(data, 16);
    for (let attempt = 1; ; attempt++) {
      try {
        const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 4000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 100000 }),
          new TransactionInstruction({ programId: LOADER, keys: [{ pubkey: buffer, isSigner: false, isWritable: true }, { pubkey: L.publicKey, isSigner: true, isWritable: false }], data }));
        tx.recentBlockhash = (await C.getLatestBlockhash("confirmed")).blockhash; tx.feePayer = L.publicKey; tx.sign(L);
        const sig = await C.sendRawTransaction(tx.serialize(), { maxRetries: 10 });
        let done = false;
        for (let i = 0; i < 60 && !done; i++) { await sleep(1000); const st = (await C.getSignatureStatuses([sig])).value[0]; if (st?.err) throw new Error("tx err " + JSON.stringify(st.err)); done = st && ["confirmed", "finalized"].includes(st.confirmationStatus); }
        if (!done) throw new Error("not confirmed " + sig);
        console.log(`wrote offset ${o} (${bytes.length} B) ${sig}`); break;
      } catch (e) { console.log(`offset ${o} attempt ${attempt}: ${String(e.message).slice(0, 140)}`); assert(attempt < 15, "giving up on this piece"); await sleep(2000 * attempt); }
    }
    await sleep(400);
  }
  todo = missing(await readBuffer());
  console.log(JSON.stringify({ missing: todo.length, launcherSol: (await C.getBalance(L.publicKey)) / 1e9 }));
  assert.equal(todo.length, 0, "buffer still incomplete");
  console.log("BUFFER_COMPLETE");
})().catch(e => { console.error("ERROR", e.message); process.exit(1); });
