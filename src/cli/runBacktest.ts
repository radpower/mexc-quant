import fs from "node:fs";
import path from "node:path";
import { classifyAsset, loadConfig } from "../config.ts";
import { runPortfolioBacktest, type SymbolDataset } from "../engine/backtester.ts";
import { runChronologicalRegimeSplit } from "../engine/walkForward.ts";
import { loadCachedFunding, loadCachedKlines } from "../exchange/mexcPublic.ts";
import { listPrimaryStrategies } from "../strategies/index.ts";
import type { BacktestMetrics } from "../types.ts";

function fmtPct(v: number): string {
  return `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
}

function pad(val: string, len: number): string {
  return val.length >= len ? val.slice(0, len) : val + " ".repeat(len - val.length);
}

function printMetricsRow(m: BacktestMetrics): void {
  const bh =
    m.buyAndHoldReturnPct !== undefined
      ? `${fmtPct(m.buyAndHoldReturnPct)} (DD ${m.buyAndHoldMaxDdPct?.toFixed(1)}%)`
      : "n/a";
  console.log(
    [
      pad(m.symbolOrPortfolio, 18),
      pad(m.strategy, 20),
      pad(`${m.startDate}..${m.endDate}`, 23),
      pad(String(m.tradeCount), 6),
      pad(fmtPct(m.netReturnPct), 9),
      pad(`${m.maxDrawdownPct.toFixed(1)}%`, 7),
      pad(m.profitFactor.toFixed(2), 6),
      pad(`${m.winRatePct.toFixed(1)}%`, 7),
      pad(m.sharpeRatio.toFixed(2), 7),
      pad(m.killSwitchTriggered ? "KILL!" : "OK", 6),
      bh,
    ].join(" | ")
  );
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  const datasets: SymbolDataset[] = [];

  for (const sym of cfg.symbols) {
    const candles = loadCachedKlines(sym);
    const funding = loadCachedFunding(sym);
    datasets.push({ symbol: sym, candles, funding });
  }

  const strategies = listPrimaryStrategies();
  const walkForwardSummaries: unknown[] = [];

  console.log(`\n=== MEXC Quant Backtest & Regime Walk-Forward ===`);
  console.log(
    `Capital: ${cfg.risk.initialCapital} USDT | Risk/Trade: ${cfg.risk.riskPerTradePct}% | MaxLev: ${cfg.risk.maxLeverage}x | MaxDD Kill: ${cfg.risk.maxDrawdownKillPct}%`
  );
  console.log(
    `Cost Model: API Taker ${(cfg.risk.takerFeeRate * 100).toFixed(3)}%/side + Slippage ${(
      cfg.risk.slippageRate * 100
    ).toFixed(3)}%/side + Real MEXC 8h Funding\n`
  );

  const header = [
    pad("Target", 18),
    pad("Strategy", 20),
    pad("Period", 23),
    pad("Trades", 6),
    pad("NetRet", 9),
    pad("MaxDD", 7),
    pad("PF", 6),
    pad("WinR", 7),
    pad("Sharpe", 7),
    pad("Guard", 6),
    "Buy&Hold Benchmark",
  ].join(" | ");
  const sep = "-".repeat(header.length + 10);

  console.log("1) SINGLE-ASSET BACKTESTS (FULL AVAILABLE MEXC HISTORY)");
  console.log(header);
  console.log(sep);

  const summaryResults: Array<{
    scope: string;
    metrics: BacktestMetrics;
  }> = [];

  for (const strat of strategies) {
    for (const ds of datasets) {
      const res = runPortfolioBacktest([ds], strat, cfg.risk, ds.symbol);
      printMetricsRow(res.metrics);
      summaryResults.push({ scope: "single", metrics: res.metrics });
    }
    console.log(sep);
  }

  console.log(
    `\n2) MULTI-ASSET PORTFOLIO BACKTEST (SHARED ${cfg.risk.initialCapital} USDT ACCOUNT, MAX ${cfg.risk.maxConcurrentPositions} POSITIONS)`
  );
  console.log(header);
  console.log(sep);

  const cryptoDatasets = datasets.filter((d) => classifyAsset(d.symbol) === "crypto");

  for (const strat of strategies) {
    const fullPort = runPortfolioBacktest(datasets, strat, cfg.risk, `ALL_${datasets.length}_ASSETS`);
    printMetricsRow(fullPort.metrics);
    summaryResults.push({ scope: "portfolio_all", metrics: fullPort.metrics });

    if (cryptoDatasets.length >= 2) {
      const cryptoPort = runPortfolioBacktest(cryptoDatasets, strat, cfg.risk, "BTC+ETH_ONLY");
      printMetricsRow(cryptoPort.metrics);
      summaryResults.push({ scope: "portfolio_crypto", metrics: cryptoPort.metrics });
    }
  }

  console.log("\n3) CHRONOLOGICAL WALK-FORWARD / REGIME CONSISTENCY (4 NON-OVERLAPPING FOLDS)");
  for (const strat of strategies) {
    const wf = runChronologicalRegimeSplit(datasets, strat, cfg.risk, 4);
    console.log(
      `\n[${strat.name}] Positive Folds: ${wf.positiveFolds}/${wf.totalFolds} | Avg Return: ${fmtPct(
        wf.avgReturnPct
      )} | Avg Sharpe: ${wf.avgSharpe.toFixed(2)} | Worst Fold DD: ${wf.worstFoldDdPct.toFixed(
        1
      )}% | Total Trades: ${wf.totalTrades}`
    );
    for (const f of wf.folds) {
      console.log(
        `   Fold ${f.fold} (${f.startDate} -> ${f.endDate}): Ret=${fmtPct(
          f.metrics.netReturnPct
        )} | DD=${f.metrics.maxDrawdownPct.toFixed(1)}% | PF=${f.metrics.profitFactor.toFixed(
          2
        )} | Trades=${f.metrics.tradeCount} | Fees=${f.metrics.totalFeesUsdt.toFixed(
          1
        )} | Funding=${f.metrics.totalFundingUsdt.toFixed(1)} | Kill=${f.metrics.killSwitchTriggered}`
      );
    }
    walkForwardSummaries.push(wf);
  }

  // Save machine-readable summary JSON for analysis/auditing
  const reportsDir = path.resolve(process.cwd(), "reports");
  if (!fs.existsSync(reportsDir)) fs.mkdirSync(reportsDir, { recursive: true });
  fs.writeFileSync(
    path.join(reportsDir, "latest_backtest_summary.json"),
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        config: cfg.risk,
        symbols: cfg.symbols,
        summaryResults,
        walkForward: walkForwardSummaries,
      },
      null,
      2
    )
  );
  console.log(`\nSaved detailed JSON summary to reports/latest_backtest_summary.json`);
}

main().catch((err) => {
  console.error("Backtest failed:", err);
  process.exit(1);
});
