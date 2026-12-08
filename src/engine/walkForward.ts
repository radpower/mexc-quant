import type { Strategy } from "../strategies/base.ts";
import type { BacktestMetrics, RiskConfig } from "../types.ts";
import { runPortfolioBacktest, type SymbolDataset } from "./backtester.ts";

export interface WalkForwardFold {
  fold: number;
  startDate: string;
  endDate: string;
  metrics: BacktestMetrics;
}

export interface WalkForwardReport {
  strategy: string;
  symbolOrPortfolio: string;
  folds: WalkForwardFold[];
  positiveFolds: number;
  totalFolds: number;
  avgSharpe: number;
  avgReturnPct: number;
  worstFoldDdPct: number;
  totalTrades: number;
}

/**
 * Splits historical datasets into chronological non-overlapping out-of-sample folds
 * (including indicator warmup bars before each fold's trading start) to verify
 * whether a fixed-parameter strategy holds up across different market regimes.
 */
export function runChronologicalRegimeSplit(
  datasets: SymbolDataset[],
  strategy: Strategy,
  risk: RiskConfig,
  foldCount = 4
): WalkForwardReport {
  const allTs = new Set<number>();
  for (const ds of datasets) {
    for (const c of ds.candles) allTs.add(c.timestamp);
  }
  const sorted = Array.from(allTs).sort((a, b) => a - b);
  const warmupBars = strategy.minBarsRequired + 20;

  if (sorted.length <= warmupBars + foldCount * 100) {
    const single = runPortfolioBacktest(datasets, strategy, risk);
    return {
      strategy: strategy.name,
      symbolOrPortfolio: single.metrics.symbolOrPortfolio,
      folds: [
        {
          fold: 1,
          startDate: single.metrics.startDate,
          endDate: single.metrics.endDate,
          metrics: single.metrics,
        },
      ],
      positiveFolds: single.metrics.netReturnPct > 0 ? 1 : 0,
      totalFolds: 1,
      avgSharpe: single.metrics.sharpeRatio,
      avgReturnPct: single.metrics.netReturnPct,
      worstFoldDdPct: single.metrics.maxDrawdownPct,
      totalTrades: single.metrics.tradeCount,
    };
  }

  const usableCount = sorted.length - warmupBars;
  const foldLen = Math.floor(usableCount / foldCount);
  const folds: WalkForwardFold[] = [];

  for (let f = 0; f < foldCount; f++) {
    const sliceStartIdx = warmupBars + f * foldLen;
    const sliceEndIdx = f === foldCount - 1 ? sorted.length - 1 : sliceStartIdx + foldLen - 1;
    const warmupStartIdx = Math.max(0, sliceStartIdx - warmupBars);

    const warmupStartTs = sorted[warmupStartIdx]!;
    const evalStartTs = sorted[sliceStartIdx]!;
    const evalEndTs = sorted[sliceEndIdx]!;

    const slicedDatasets: SymbolDataset[] = datasets.map((ds) => ({
      symbol: ds.symbol,
      candles: ds.candles.filter((c) => c.timestamp >= warmupStartTs && c.timestamp <= evalEndTs),
      funding: ds.funding.filter((fr) => fr.timestamp >= warmupStartTs && fr.timestamp <= evalEndTs),
    }));

    // Run backtest on fold window (signals only start after warmupBars anyway)
    const result = runPortfolioBacktest(slicedDatasets, strategy, risk);
    folds.push({
      fold: f + 1,
      startDate: new Date(evalStartTs).toISOString().slice(0, 10),
      endDate: new Date(evalEndTs).toISOString().slice(0, 10),
      metrics: result.metrics,
    });
  }

  const positiveFolds = folds.filter((f) => f.metrics.netReturnPct > 0).length;
  const avgSharpe = folds.reduce((s, f) => s + f.metrics.sharpeRatio, 0) / folds.length;
  const avgReturnPct = folds.reduce((s, f) => s + f.metrics.netReturnPct, 0) / folds.length;
  const worstFoldDdPct = Math.max(...folds.map((f) => f.metrics.maxDrawdownPct));
  const totalTrades = folds.reduce((s, f) => s + f.metrics.tradeCount, 0);

  return {
    strategy: strategy.name,
    symbolOrPortfolio: datasets.map((d) => d.symbol).join("+"),
    folds,
    positiveFolds,
    totalFolds: folds.length,
    avgSharpe,
    avgReturnPct,
    worstFoldDdPct,
    totalTrades,
  };
}
