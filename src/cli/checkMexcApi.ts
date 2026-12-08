import { loadConfig } from "../config.ts";
import { checkMexcFuturesReadiness } from "../exchange/mexcLive.ts";

async function main(): Promise<void> {
  const cfg = loadConfig();
  console.log(`\n=== MEXC Futures API Preflight Check ===`);
  console.log(`Instance: ${cfg.instanceName}`);

  const res = await checkMexcFuturesReadiness(cfg.mexcApiKey, cfg.mexcApiSecret);
  console.log(`Authenticated:       ${res.authenticated ? "YES" : "NO"}`);
  console.log(`Account Assets OK:   ${res.accountAssetsOk ? "YES" : "NO"}`);
  console.log(`USDT Available:      ${res.usdtAvailable.toFixed(2)}`);
  console.log(`USDC Available:      ${res.usdcAvailable.toFixed(2)}`);
  console.log(`Fee Tier Info:       ${res.futuresFeeTierMessage}`);
  console.log(`Next Step Note:      ${res.orderEndpointNote}`);

  if (res.errors.length > 0) {
    console.log(`\nWarnings / Errors:`);
    for (const e of res.errors) console.log(`  - ${e}`);
  }
}

main().catch((err) => {
  console.error("Preflight failed:", err);
  process.exit(1);
});
