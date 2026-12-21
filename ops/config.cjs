// Dripvault launch configuration. Every address here is public and printed on the website.
// NET=local  -> local mainnet-clone chain (rehearsal, auto-funded throwaway wallets)
// NET=mainnet -> real chain (scripts simulate unless --send is given)
const fs = require("fs");
const { Keypair, PublicKey } = require("@solana/web3.js");

const NET = process.env.NET || "local";
const ROOT = require("path").resolve(__dirname, "..");
const key = name => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(`${ROOT}/keys/${name}.json`))));

const TOKEN = {
  NAME: process.env.TOKEN_NAME || "Dripvault",
  SYMBOL: process.env.TOKEN_SYMBOL || "DRPV",
  // pump.fun metadata JSON (hosted on the project's GitHub Pages site)
  URI: process.env.TOKEN_URI || "https://dripvault-sol.github.io/metadata.json",
};

const LAUNCH_BUY_SOL = Number(process.env.LAUNCH_BUY_SOL || 0.01); // public dev buy in the launch transaction

// Creator-fee split, locked forever at launch (basis points, total 10000).
const SPLIT = { VAULT: 6000, DEV: 2500, EMERGENCY: 1000, AUDIT: 500 };

const MAINNET = {
  RPC: process.env.RPC || "https://api.mainnet-beta.solana.com",
  PROGRAM: new PublicKey("6yKMBDeiF3u32pnnSGYBRtfPiHkr3afzTkYzZzAAYBqL"),
  LAUNCHER: "3drMGQPWCW4xbtEN5ASKwgURx4JyWtvYwJwPGU2ioyey", // pays deploy + launch, then runs buyback & burn
  EMERGENCY: "3QLLryAzzav5yNeVRmahfVYJjQjGU3TksW5q3115XTq9",
  AUDIT: "Euk7DZ9Q61H195ZLhDvo8zB5Mb4BLgVhRsAJMyUpnZ3Y",
  DEV: process.env.DEV_WALLET || "", // founder's development treasury (own Phantom). REQUIRED before launch.
};

function load() {
  if (NET === "mainnet") {
    const launcher = key("launcher");
    if (launcher.publicKey.toBase58() !== MAINNET.LAUNCHER) throw new Error("launcher key mismatch");
    if (key("emergency").publicKey.toBase58() !== MAINNET.EMERGENCY) throw new Error("emergency key mismatch");
    if (key("audit").publicKey.toBase58() !== MAINNET.AUDIT) throw new Error("audit key mismatch");
    if (!key("program-mainnet").publicKey.equals(MAINNET.PROGRAM)) throw new Error("program key mismatch");
    if (!MAINNET.DEV || !PublicKey.isOnCurve(new PublicKey(MAINNET.DEV).toBytes())) throw new Error("DEV_WALLET must be a normal wallet address");
    return { NET, RPC: MAINNET.RPC, PROGRAM: MAINNET.PROGRAM, launcher, DEV: new PublicKey(MAINNET.DEV),
      EMERGENCY: new PublicKey(MAINNET.EMERGENCY), AUDIT: new PublicKey(MAINNET.AUDIT) };
  }
  return { NET, RPC: "http://127.0.0.1:8999", PROGRAM: new PublicKey(process.env.PROGRAM || "ADEpduTzLUorapuKBmmTXt5hcV7PnGzFqmEux12MWDTQ"),
    launcher: Keypair.generate(), DEV: Keypair.generate().publicKey, EMERGENCY: Keypair.generate().publicKey, AUDIT: Keypair.generate().publicKey };
}

module.exports = { NET, ROOT, TOKEN, LAUNCH_BUY_SOL, SPLIT, MAINNET, load, key };
