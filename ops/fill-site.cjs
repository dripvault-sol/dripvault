// After launch: write the real addresses from launch/launched-<NET>.json into site/config.js.
// Then run ops/publish-github.sh to put them live. Usage: NET=mainnet node ops/fill-site.cjs
const fs = require("fs"), path = require("path");
const ROOT = path.resolve(__dirname, "..");
const NET = process.env.NET || "mainnet";
const rec = JSON.parse(fs.readFileSync(`${ROOT}/launch/launched-${NET}.json`));
const p = `${ROOT}/site/config.js`;
let s = fs.readFileSync(p, "utf8");
const set = (k, v) => { const re = new RegExp(`(\\n  ${k}: )"[^"]*"`); if (!re.test(s)) throw new Error("missing " + k); s = s.replace(re, `$1"${v}"`); };
set("MINT", rec.mint); set("VAULT", rec.vault); set("DEV", rec.dev); set("PROGRAM", rec.program);
set("EMERGENCY", rec.emergency); set("AUDIT", rec.audit); set("OPS", rec.launcher);
fs.writeFileSync(p, s);
console.log("site/config.js updated: MINT", rec.mint, "VAULT", rec.vault);
