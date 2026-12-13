import type { Strategy } from "../strategies/base.ts";
import type { ClosedTrade, MonteCarloResult, RiskConfig, WalkForwardResult } from "../types.ts";
import { runPortfolioBacktest, type SymbolDataset } from "./backtester.ts";

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let x = Math.imul(t ^ (t >>> 15), 1 | t);
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, (p / 100) * (sorted.length - 1)));
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! * (1 - (idx - lo)) + sorted[hi]! * (idx - lo);
}

/**
 * Runs a deterministic bootstrap Monte Carlo simulation over closed trade returns
 * to estimate return percentiles (P5/Median/P95), P95 Max Drawdown, and kill-switch probability.
 */
export function runMonteCarloSimulation(
  trades: ClosedTrade[],
  initialCapital: number,
  runs = 1000,
  seed = 42,
  killSwitchDdPct = 20
): MonteCarloResult {
  const safeCap = Math.max(1, initialCapital);
  const safeRuns = Math.max(10, Math.min(5000, Math.floor(runs)));
  const n = trades.length;

  if (n === 0) {
    return {
      runs: safeRuns,
      sampleSize: 0,
      initialCapital: safeCap,
      p5ReturnPct: 0,
      medianReturnPct: 0,
      p95ReturnPct: 0,
      p95MaxDdPct: 0,
      probPositivePct: 0,
      probKillSwitchPct: 0,
      percentileCurves: { p5: [safeCap], median: [safeCap], p95: [safeCap] },
    };
  }

  const returnFracs = trades.map((t) => {
    const frac = t.netPnlUsdt / safeCap;
    return Number.isFinite(frac) ? Math.max(-0.95, frac) : 0;
  });

  const pathSteps = Math.max(10, Math.min(200, n));
  const checkpoints = 24;
  const rng = mulberry32(seed);

  const finalReturns: number[] = [];
  const maxDrawdowns: number[] = [];
  const curveMatrix: number[][] = Array.from({ length: checkpoints + 1 }, () => []);
  let positiveCount = 0;
  let killCount = 0;

  for (let r = 0; r < safeRuns; r++) {
    let eq = safeCap;
    let peak = safeCap;
    let maxDd = 0;
    curveMatrix[0]!.push(eq);

    let nextCheckpointIdx = 1;
    for (let s = 1; s <= pathSteps; s++) {
      const pick = returnFracs[Math.floor(rng() * n)]!;
      eq = Math.max(0, eq * (1 + pick));
      if (eq > peak) peak = eq;
      const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 0;
      if (dd > maxDd) maxDd = dd;

      const progressStep = Math.round((s / pathSteps) * checkpoints);
      while (nextCheckpointIdx <= progressStep && nextCheckpointIdx <= checkpoints) {
        curveMatrix[nextCheckpointIdx]!.push(eq);
        nextCheckpointIdx++;
      }
    }
    while (nextCheckpointIdx <= checkpoints) {
      curveMatrix[nextCheckpointIdx]!.push(eq);
      nextCheckpointIdx++;
    }

    const retPct = ((eq - safeCap) / safeCap) * 100;
    finalReturns.push(retPct);
    maxDrawdowns.push(maxDd);
    if (eq > safeCap) positiveCount++;
    if (maxDd >= killSwitchDdPct) killCount++;
  }

  finalReturns.sort((a, b) => a - b);
  maxDrawdowns.sort((a, b) => a - b);

  const p5: number[] = [];
  const median: number[] = [];
  const p95: number[] = [];
  for (const col of curveMatrix) {
    col.sort((a, b) => a - b);
    p5.push(Math.round(percentile(col, 5) * 100) / 100);
    median.push(Math.round(percentile(col, 50) * 100) / 100);
    p95.push(Math.round(percentile(col, 95) * 100) / 100);
  }

  return {
    runs: safeRuns,
    sampleSize: n,
    initialCapital: safeCap,
    p5ReturnPct: Math.round(percentile(finalReturns, 5) * 100) / 100,
    medianReturnPct: Math.round(percentile(finalReturns, 50) * 100) / 100,
    p95ReturnPct: Math.round(percentile(finalReturns, 95) * 100) / 100,
    p95MaxDdPct: Math.round(percentile(maxDrawdowns, 95) * 100) / 100,
    probPositivePct: Math.round((positiveCount / safeRuns) * 1000) / 10,
    probKillSwitchPct: Math.round((killCount / safeRuns) * 1000) / 10,
    percentileCurves: { p5, median, p95 },
  };
}

/**
 * Evaluates a strategy on a 67% In-Sample / 33% Out-Of-Sample chronological split
 * to detect curve-fitting and measure out-of-sample robustness.
 */
export function runWalkForwardSplit(
  datasets: SymbolDataset[],
  strategy: Strategy,
  risk: RiskConfig
): WalkForwardResult {
  const splitRatio = 0.67;
  const isDatasets: SymbolDataset[] = [];
  const oosDatasets: SymbolDataset[] = [];

  for (const ds of datasets) {
    const splitIdx = Math.floor(ds.candles.length * splitRatio);
    const isCandles = ds.candles.slice(0, splitIdx);
    const oosStart = Math.max(0, Math.min(splitIdx, ds.candles.length - Math.max(strategy.minBarsRequired + 10, ds.candles.length - splitIdx)));
    const oosCandles = ds.candles.slice(oosStart);
    const splitTs = ds.candles[splitIdx]?.timestamp ?? 0;

    isDatasets.push({
      symbol: ds.symbol,
      candles: isCandles,
      funding: ds.funding.filter((f) => f.timestamp < splitTs),
    });
    oosDatasets.push({
      symbol: ds.symbol,
      candles: oosCandles,
      funding: ds.funding.filter((f) => f.timestamp >= (oosCandles[0]?.timestamp ?? 0)),
    });
  }

  const isOut = runPortfolioBacktest(isDatasets, strategy, risk);
  const oosOut = runPortfolioBacktest(oosDatasets, strategy, risk);

  const isRet = isOut.metrics.netReturnPct;
  const oosRet = oosOut.metrics.netReturnPct;
  const robustnessRatio =
    isRet > 0.5
      ? Math.max(-2, Math.min(3, oosRet / isRet))
      : oosRet >= 0
        ? 1
        : 0;

  let verdict: WalkForwardResult["verdict"] = "FAIL";
  if (oosOut.metrics.netReturnPct > 0 && oosOut.metrics.profitFactor >= 1.1) {
    verdict = "PASS";
  } else if (oosOut.metrics.netReturnPct > -5 && oosOut.metrics.tradeCount > 0) {
    verdict = "WARN";
  }

  return {
    splitRatio,
    inSample: isOut.metrics,
    outOfSample: oosOut.metrics,
    robustnessRatio: Math.round(robustnessRatio * 100) / 100,
    verdict,
  };
}
