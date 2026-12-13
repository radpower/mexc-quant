import type { Strategy } from "../strategies/base.ts";
import type {
  BacktestMetrics,
  Candle,
  ClosedTrade,
  FundingRateRecord,
  Position,
  RiskConfig,
  Signal,
} from "../types.ts";
import {
  applySlippage,
  calculateUnrealizedPnl,
  computePositionSize,
  evaluateDrawdown,
} from "./riskManager.ts";

const EIGHT_HOURS_MS = 8 * 3_600_000;
const YEAR_MS = 365.25 * 24 * 3_600_000;

export interface SymbolDataset {
  symbol: string;
  candles: Candle[];
  funding: FundingRateRecord[];
}

export interface BacktestOutput {
  metrics: BacktestMetrics;
  trades: ClosedTrade[];
  equityCurve: Array<{ timestamp: number; equity: number; drawdownPct: number }>;
}

function buildFundingLookup(records: FundingRateRecord[]): Map<number, number> {
  const map = new Map<number, number>();
  for (const r of records) {
    // Snap to nearest hour for clean 8h boundary alignment
    const snapped = Math.round(r.timestamp / 3_600_000) * 3_600_000;
    map.set(snapped, r.fundingRate);
  }
  return map;
}

function getFundingRateAt(
  lookup: Map<number, number>,
  timestampMs: number,
  defaultRate: number
): number {
  const exact = lookup.get(timestampMs);
  if (exact !== undefined) return exact;
  return defaultRate;
}

function computeBuyAndHold(candles: Candle[]): { returnPct: number; maxDdPct: number } {
  if (candles.length < 2) return { returnPct: 0, maxDdPct: 0 };
  const first = candles[0]!.close;
  if (!Number.isFinite(first) || first <= 0) return { returnPct: 0, maxDdPct: 0 };
  const last = candles[candles.length - 1]!.close;
  let peak = Math.max(first, candles[0]!.high);
  let maxDd = 0;
  for (const c of candles) {
    if (c.high > peak) peak = c.high;
    const dd = peak > 0 ? ((peak - c.low) / peak) * 100 : 0;
    if (dd > maxDd) maxDd = dd;
  }
  return {
    returnPct: ((last - first) / first) * 100,
    maxDdPct: maxDd,
  };
}

/**
 * Event-driven multi-asset portfolio backtester:
 * - Zero lookahead: signals on bar t close execute at bar t+1 open
 * - Worst-case intrabar fills: if a candle hits both SL and TP, SL executes first
 * - Real MEXC API fees (takerFeeRate), slippage, and 8-hour funding payments
 * - Enforces maxConcurrentPositions, isolated leverage cap, -15% throttle, -20% hard kill-switch
 */
export function runPortfolioBacktest(
  datasets: SymbolDataset[],
  strategy: Strategy,
  risk: RiskConfig,
  label?: string
): BacktestOutput {
  // Precompute causal signals per symbol
  const signalsBySymbol = new Map<string, Map<number, Signal>>();
  const candleMaps = new Map<string, Map<number, Candle>>();
  const fundingLookups = new Map<string, Map<number, number>>();
  const allTimestamps = new Set<number>();

  for (const ds of datasets) {
    const sigs = strategy.generateSignals(ds.symbol, ds.candles, risk);
    const sigMap = new Map<number, Signal>();
    const cMap = new Map<number, Candle>();
    for (let i = 0; i < ds.candles.length; i++) {
      const c = ds.candles[i]!;
      cMap.set(c.timestamp, c);
      allTimestamps.add(c.timestamp);
      const s = sigs[i];
      if (s) sigMap.set(c.timestamp, s);
    }
    signalsBySymbol.set(ds.symbol, sigMap);
    candleMaps.set(ds.symbol, cMap);
    fundingLookups.set(ds.symbol, buildFundingLookup(ds.funding));
  }

  const timeline = Array.from(allTimestamps).sort((a, b) => a - b);
  const symbolOrder = datasets.map((d) => d.symbol);

  let cash = risk.initialCapital;
  let peakEquity = risk.initialCapital;
  let maxDdPct = 0;
  let maxDdUsdt = 0;
  let killSwitchTriggered = false;
  let tradeSeq = 0;

  const openPositions = new Map<string, Position>();
  const pendingSignals = new Map<string, Signal>();
  const lastPriceBySymbol = new Map<string, number>();
  const trades: ClosedTrade[] = [];
  const equityCurve: Array<{ timestamp: number; equity: number; drawdownPct: number }> = [];

  const getTotalEquity = (): number => {
    let eq = cash;
    for (const pos of openPositions.values()) {
      const mark = lastPriceBySymbol.get(pos.symbol) ?? pos.entryPrice;
      const upnl = calculateUnrealizedPnl(pos.side, pos.entryPrice, mark, pos.quantity);
      eq += pos.marginUsed + upnl;
    }
    return eq;
  };

  const closePosition = (
    pos: Position,
    rawExitPrice: number,
    exitTime: number,
    exitReason: ClosedTrade["exitReason"]
  ): void => {
    const exitPrice = applySlippage(rawExitPrice, pos.side, false, risk.slippageRate);
    const exitNotional = exitPrice * pos.quantity;
    const exitFee = exitNotional * risk.takerFeeRate;
    const grossPnl = calculateUnrealizedPnl(pos.side, pos.entryPrice, exitPrice, pos.quantity);
    const totalFees = pos.entryFeeUsdt + exitFee;
    const netPnl = grossPnl - totalFees - pos.fundingPaidUsdt;

    // Return isolated margin + realized PnL - exit fee (entryFee & funding were already deducted from cash)
    cash += pos.marginUsed + grossPnl - exitFee;
    openPositions.delete(pos.symbol);

    const rMultiple = pos.initialRiskUsdt > 0 ? netPnl / pos.initialRiskUsdt : 0;
    trades.push({
      id: pos.id,
      symbol: pos.symbol,
      side: pos.side,
      strategy: pos.strategy,
      entryTime: pos.entryTime,
      exitTime,
      entryPrice: pos.entryPrice,
      exitPrice,
      quantity: pos.quantity,
      notional: pos.notional,
      marginUsed: pos.marginUsed,
      leverage: pos.leverage,
      stopLoss: pos.stopLoss,
      takeProfit: pos.takeProfit,
      exitReason,
      grossPnlUsdt: grossPnl,
      feesUsdt: totalFees,
      fundingUsdt: pos.fundingPaidUsdt,
      netPnlUsdt: netPnl,
      rMultiple,
      returnOnEquityPct: (netPnl / Math.max(1, risk.initialCapital)) * 100,
    });
  };

  for (let tIdx = 0; tIdx < timeline.length; tIdx++) {
    const ts = timeline[tIdx]!;

    // 1. Update open prices & execute pending signals from previous bar close at THIS bar's open
    if (!killSwitchTriggered) {
      for (const sym of symbolOrder) {
        const pending = pendingSignals.get(sym);
        if (!pending) continue;

        const bar = candleMaps.get(sym)?.get(ts);
        if (!bar) continue; // Market closed (e.g. TradFi weekend) — hold pending signal until next open bar

        pendingSignals.delete(sym);
        if (openPositions.has(sym)) continue;

        lastPriceBySymbol.set(sym, bar.open);
        const entryPrice = applySlippage(bar.open, pending.side, true, risk.slippageRate);

        // Preserve exact strategy-defined ATR stop & take-profit distances from actual fill price
        const stopLoss =
          pending.side === "LONG"
            ? entryPrice - pending.slDistance
            : entryPrice + pending.slDistance;
        const takeProfit =
          pending.tpDistance > 0
            ? pending.side === "LONG"
              ? entryPrice + pending.tpDistance
              : entryPrice - pending.tpDistance
            : 0;
        const trailingDist =
          pending.trailingAtrMult && pending.trailingAtrMult > 0
            ? pending.trailingAtrMult * pending.atr
            : 0;

        const equityNow = getTotalEquity();
        const sizing = computePositionSize({
          equity: equityNow,
          freeMargin: cash,
          peakEquity,
          entryPrice,
          stopLoss,
          side: pending.side,
          openPositionsCount: openPositions.size,
          symbol: sym,
          openSymbols: Array.from(openPositions.keys()),
          risk,
        });

        if (!sizing.allowed) continue;

        const entryFee = sizing.notional * risk.takerFeeRate;
        if (cash < sizing.marginUsed + entryFee) continue;

        cash -= sizing.marginUsed + entryFee;
        tradeSeq += 1;

        openPositions.set(sym, {
          id: `BT-${tradeSeq}`,
          symbol: sym,
          side: pending.side,
          strategy: pending.strategy,
          entryTime: ts,
          entryPrice,
          quantity: sizing.quantity,
          notional: sizing.notional,
          marginUsed: sizing.marginUsed,
          leverage: sizing.leverage,
          stopLoss,
          takeProfit,
          trailingDist,
          bestPrice: entryPrice,
          initialRiskUsdt: sizing.riskUsdt,
          entryFeeUsdt: entryFee,
          fundingPaidUsdt: 0,
          lastFundingTime: ts,
          reason: pending.reason,
        });
      }
    } else {
      pendingSignals.clear();
    }

    // 2. Apply 8-hour funding payments on open positions (00:00, 08:00, 16:00 UTC)
    const utcHour = new Date(ts).getUTCHours();
    if (utcHour % 8 === 0) {
      for (const pos of openPositions.values()) {
        if (ts > pos.lastFundingTime) {
          const bar = candleMaps.get(pos.symbol)?.get(ts);
          const mark = bar?.open ?? lastPriceBySymbol.get(pos.symbol) ?? pos.entryPrice;
          const lookup = fundingLookups.get(pos.symbol)!;
          const rate = getFundingRateAt(lookup, ts, risk.defaultFundingRate8h);
          // Positive funding rate: longs pay shorts; negative: shorts pay longs
          const notionalAtFunding = pos.quantity * mark;
          const payment = pos.side === "LONG" ? notionalAtFunding * rate : -notionalAtFunding * rate;
          pos.fundingPaidUsdt += payment;
          cash -= payment;
          pos.lastFundingTime = ts;
        }
      }
    }

    // 3. Check intrabar Stop Loss & Take Profit (pessimistic: SL checked BEFORE TP)
    for (const sym of symbolOrder) {
      const pos = openPositions.get(sym);
      if (!pos) continue;
      const bar = candleMaps.get(sym)?.get(ts);
      if (!bar) continue;

      if (pos.side === "LONG") {
        if (bar.low <= pos.stopLoss) {
          closePosition(pos, Math.min(bar.open, pos.stopLoss), ts, "STOP_LOSS");
        } else if (pos.takeProfit > 0 && bar.high >= pos.takeProfit) {
          closePosition(pos, Math.max(bar.open, pos.takeProfit), ts, "TAKE_PROFIT");
        } else if (pos.trailingDist && pos.trailingDist > 0) {
          // Update Chandelier trailing stop ONLY after bar confirms it was not stopped out
          const best = Math.max(pos.bestPrice ?? pos.entryPrice, bar.high);
          pos.bestPrice = best;
          const candidateSl = best - pos.trailingDist;
          if (candidateSl > pos.stopLoss) pos.stopLoss = candidateSl;
        }
      } else {
        if (bar.high >= pos.stopLoss) {
          closePosition(pos, Math.max(bar.open, pos.stopLoss), ts, "STOP_LOSS");
        } else if (pos.takeProfit > 0 && bar.low <= pos.takeProfit) {
          closePosition(pos, Math.min(bar.open, pos.takeProfit), ts, "TAKE_PROFIT");
        } else if (pos.trailingDist && pos.trailingDist > 0) {
          const best = Math.min(pos.bestPrice ?? pos.entryPrice, bar.low);
          pos.bestPrice = best;
          const candidateSl = best + pos.trailingDist;
          if (candidateSl < pos.stopLoss) pos.stopLoss = candidateSl;
        }
      }
      lastPriceBySymbol.set(sym, bar.close);
    }

    // Update marks for symbols without open positions too
    for (const sym of symbolOrder) {
      const bar = candleMaps.get(sym)?.get(ts);
      if (bar) lastPriceBySymbol.set(sym, bar.close);
    }

    // 4. Mark-to-market equity & enforce -20% HARD KILL-SWITCH
    const equity = getTotalEquity();
    if (equity > peakEquity) peakEquity = equity;
    const ddUsdt = peakEquity - equity;
    const ddCheck = evaluateDrawdown(equity, peakEquity, risk);
    if (ddCheck.drawdownPct > maxDdPct) maxDdPct = ddCheck.drawdownPct;
    if (ddUsdt > maxDdUsdt) maxDdUsdt = ddUsdt;

    if (!killSwitchTriggered && ddCheck.killSwitchTriggered) {
      killSwitchTriggered = true;
      pendingSignals.clear();
      for (const pos of Array.from(openPositions.values())) {
        const mark = lastPriceBySymbol.get(pos.symbol) ?? pos.entryPrice;
        closePosition(pos, mark, ts, "KILL_SWITCH");
      }
    }

    // Sample equity curve once every 6 hours (or on final bar) to keep memory compact
    if (tIdx % 6 === 0 || tIdx === timeline.length - 1) {
      equityCurve.push({ timestamp: ts, equity: getTotalEquity(), drawdownPct: ddCheck.drawdownPct });
    }

    // 5. Queue new signals generated at THIS bar close for NEXT bar open
    if (!killSwitchTriggered) {
      for (const sym of symbolOrder) {
        if (openPositions.has(sym)) continue;
        const sig = signalsBySymbol.get(sym)?.get(ts);
        if (sig) pendingSignals.set(sym, sig);
      }
    }
  }

  // Close any remaining positions at end of dataset for clean accounting
  const finalTs = timeline[timeline.length - 1] ?? Date.now();
  for (const pos of Array.from(openPositions.values())) {
    const mark = lastPriceBySymbol.get(pos.symbol) ?? pos.entryPrice;
    closePosition(pos, mark, finalTs, "END_OF_DATA");
  }

  const safeInitial = Math.max(1, risk.initialCapital);
  const finalEquity = cash;
  const netProfitUsdt = finalEquity - risk.initialCapital;
  const netReturnPct = (netProfitUsdt / safeInitial) * 100;

  const startMs = timeline[0] ?? 0;
  const endMs = timeline[timeline.length - 1] ?? 0;
  const years = Math.max(1 / 365, (endMs - startMs) / YEAR_MS);
  const cagrPct =
    finalEquity > 0 ? (Math.pow(finalEquity / safeInitial, 1 / years) - 1) * 100 : -100;

  const wins = trades.filter((t) => t.netPnlUsdt > 0);
  const losses = trades.filter((t) => t.netPnlUsdt <= 0);
  const grossWin = wins.reduce((s, t) => s + t.netPnlUsdt, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.netPnlUsdt, 0));
  const profitFactor = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 99 : 0;
  const winRatePct = trades.length > 0 ? (wins.length / trades.length) * 100 : 0;
  const expectancyR =
    trades.length > 0 ? trades.reduce((s, t) => s + t.rMultiple, 0) / trades.length : 0;
  const avgWinR = wins.length > 0 ? wins.reduce((s, t) => s + t.rMultiple, 0) / wins.length : 0;
  const avgLossR =
    losses.length > 0 ? losses.reduce((s, t) => s + t.rMultiple, 0) / losses.length : 0;

  // Annualized Sharpe from equity curve (6h sampled -> 4 * 365.25 = 1461 periods/year)
  const returns: number[] = [];
  for (let i = 1; i < equityCurve.length; i++) {
    const prev = equityCurve[i - 1]!.equity;
    const curr = equityCurve[i]!.equity;
    if (prev > 0) returns.push((curr - prev) / prev);
  }
  let sharpeRatio = 0;
  if (returns.length > 10) {
    const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
    const variance =
      returns.reduce((a, r) => a + (r - mean) ** 2, 0) / Math.max(1, returns.length - 1);
    const std = Math.sqrt(variance);
    const periodsPerYear = (YEAR_MS / (6 * 3_600_000));
    sharpeRatio = std > 0 ? (mean / std) * Math.sqrt(periodsPerYear) : 0;
  }

  const calmarRatio = maxDdPct > 0 ? cagrPct / maxDdPct : 0;

  let sortinoRatio = 0;
  if (returns.length > 10) {
    const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
    const downVar = returns.reduce((a, r) => a + (r < 0 ? r * r : 0), 0) / returns.length;
    const downStd = Math.sqrt(downVar);
    const periodsPerYear = YEAR_MS / (6 * 3_600_000);
    sortinoRatio = downStd > 0 ? (mean / downStd) * Math.sqrt(periodsPerYear) : mean > 0 ? 99 : 0;
  }

  type Check = { id: string; label: string; status: "pass" | "warn" | "fail"; detail: string };
  const grade = (id: string, label: string, pass: boolean, warn: boolean, detail: string): Check => ({
    id,
    label,
    status: pass ? "pass" : warn ? "warn" : "fail",
    detail,
  });
  const qualityChecklist: Check[] = [
    grade("sample", "Amostra de trades", trades.length >= 100, trades.length >= 30, `${trades.length} trades (ideal >= 100)`),
    grade("expectancy", "Expectancy positiva", expectancyR > 0.1, expectancyR > 0, `${expectancyR.toFixed(2)}R por trade`),
    grade("pf", "Profit Factor", profitFactor >= 1.3, profitFactor >= 1.0, `PF ${profitFactor.toFixed(2)}`),
    grade("dd", "Drawdown máximo", maxDdPct <= 15, maxDdPct <= 25, `${maxDdPct.toFixed(1)}%`),
    grade("sortino", "Sortino", sortinoRatio >= 1.0, sortinoRatio > 0, `Sortino ${sortinoRatio.toFixed(2)}`),
    grade(
      "costs",
      "Custos vs lucro bruto",
      grossWin > 0 && (grossWin - grossLoss > 0) && (trades.reduce((s, t) => s + t.feesUsdt, 0) / Math.max(1e-9, grossWin)) < 0.25,
      grossWin > 0 && (trades.reduce((s, t) => s + t.feesUsdt, 0) / Math.max(1e-9, grossWin)) < 0.5,
      `Taxas = ${(grossWin > 0 ? (trades.reduce((s, t) => s + t.feesUsdt, 0) / grossWin) * 100 : 0).toFixed(0)}% do ganho bruto`
    ),
  ];
  const totalFeesUsdt = trades.reduce((s, t) => s + t.feesUsdt, 0);
  const totalFundingUsdt = trades.reduce((s, t) => s + t.fundingUsdt, 0);

  let buyAndHoldReturnPct: number | undefined;
  let buyAndHoldMaxDdPct: number | undefined;
  if (datasets.length === 1) {
    const bh = computeBuyAndHold(datasets[0]!.candles);
    buyAndHoldReturnPct = bh.returnPct;
    buyAndHoldMaxDdPct = bh.maxDdPct;
  }

  return {
    metrics: {
      symbolOrPortfolio: label ?? datasets.map((d) => d.symbol).join("+"),
      strategy: strategy.name,
      startDate: startMs > 0 ? new Date(startMs).toISOString().slice(0, 10) : "n/a",
      endDate: endMs > 0 ? new Date(endMs).toISOString().slice(0, 10) : "n/a",
      barsCount: timeline.length,
      initialCapital: risk.initialCapital,
      finalEquity,
      netProfitUsdt,
      netReturnPct,
      cagrPct,
      maxDrawdownPct: maxDdPct,
      maxDrawdownUsdt: maxDdUsdt,
      tradeCount: trades.length,
      winCount: wins.length,
      lossCount: losses.length,
      winRatePct,
      profitFactor,
      expectancyR,
      avgWinR,
      avgLossR,
      sharpeRatio,
      calmarRatio,
      sortinoRatio,
      qualityChecklist,
      totalFeesUsdt,
      totalFundingUsdt,
      killSwitchTriggered,
      buyAndHoldReturnPct,
      buyAndHoldMaxDdPct,
    },
    trades,
    equityCurve,
  };
}
