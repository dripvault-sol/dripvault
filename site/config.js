// Filled in at launch (ops/fill-site.cjs). Until MINT is set the site shows the pre-launch state.
window.DRIPVAULT = {
  NAME: "Dripvault",
  SYMBOL: "DRPV",
  MINT: "YNwAkbbH4dnAxaxvMthJDEQrhPL1FKpW25FoLH7DRPV",                                                     // token contract address (CA)
  PROGRAM: "6yKMBDeiF3u32pnnSGYBRtfPiHkr3afzTkYzZzAAYBqL",     // vault program (immutable)
  PROGRAM_SHA256: "e21acd1cf7e7750d957028891d13d117dc9e6c1bdb667a531764b58bbe5ef2a9",
  VAULT: "CFzyJeiN9Pcu9xUUMSpiSvvbWU1Mu3YYiD9nj3gfZE7Y",                                                    // vault PDA ["vault", mint]
  DEV: "uXxGtAsmMesDeBqgvtsQPh3BLtPmjvdDBhZYGV8WAbk",                                                      // development treasury (25% of creator fees + launch buy)
  EMERGENCY: "3QLLryAzzav5yNeVRmahfVYJjQjGU3TksW5q3115XTq9",   // emergency operating reserve (10%)
  AUDIT: "Euk7DZ9Q61H195ZLhDvo8zB5Mb4BLgVhRsAJMyUpnZ3Y",       // independent audit fund (5%)
  OPS: "3drMGQPWCW4xbtEN5ASKwgURx4JyWtvYwJwPGU2ioyey",         // launch + buyback & burn wallet
  RPC: "https://solana-rpc.publicnode.com",
  X: "https://x.com/DripvaultSOL",
  GITHUB: "https://github.com/dripvault-sol/dripvault",
};
