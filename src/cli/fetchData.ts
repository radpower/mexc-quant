import { loadConfig } from "../config.ts";
import {
  fetchContractSpecs,
  fetchFundingHistory,
  fetchHistoricalKlines,
  saveCachedData,
} from "../exchange/mexcPublic.ts";

async function main(): Promise<void> {
  const cfg = loadConfig();
  const startIso = process.argv[2] || "2022-11-01T00:00:00Z";

  console.log(`\n=== MEXC Historical Data Fetcher (1h Futures) ===`);
  console.log(`Symbols: ${cfg.symbols.join(", ")}`);
  console.log(`Target start date: ${startIso}\n`);

  const specs = await fetchContractSpecs(cfg.symbols);
  for (const sym of cfg.symbols) {
    const spec = specs.get(sym);
    if (!spec) {
      console.warn(`[WARN] Symbol ${sym} not found in MEXC active contracts!`);
      continue;
    }
    console.log(
      `[SPEC] ${sym} (${spec.assetClass}) | contractSize=${spec.contractSize} | priceUnit=${spec.priceUnit} | webTaker=${(
        spec.exchangeTakerFee * 100
      ).toFixed(3)}% | simApiTaker=${(cfg.risk.takerFeeRate * 100).toFixed(3)}%`
    );

    const candles = await fetchHistoricalKlines(sym, startIso, 22);
    const funding = await fetchFundingHistory(sym, 45);
    saveCachedData(sym, candles, funding);

    const first = candles[0] ? new Date(candles[0].timestamp).toISOString().slice(0, 16) : "n/a";
    const last = candles[candles.length - 1]
      ? new Date(candles[candles.length - 1]!.timestamp).toISOString().slice(0, 16)
      : "n/a";
    console.log(
      `[SAVED] ${sym}: ${candles.length} hourly bars (${first} -> ${last}) | ${funding.length} funding records\n`
    );
  }

  console.log("Done! Run `npm run backtest` next.");
}

main().catch((err) => {
  console.error("Fetch failed:", err);
  process.exit(1);
});
