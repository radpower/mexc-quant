import { getStrategy } from "../strategies/index.ts";
import type {
  Candle,
  RiskConfig,
  ShadowPosition,
  ShadowStrategySnapshot,
} from "../types.ts";
import { computePositionSize, calculateUnrealizedPnl } from "./riskManager.ts";

export const DEFAULT_SHADOW_STRATEGIES = [
  "auto_regime_router",
  "turtle_4h_trend",
  "cta_trailing_trend",
] as const;

export interface ShadowStrategyState {
  strategyName: string;
  initialCapital: number;
  cash: number;
  peakEquity: number;
  maxDrawdownPct: number;
  tradeCount: number;
  winCount: number;
  positions: ShadowPosition[];
  lastCandleTsBySymbol: Record<string, number>;
  lastUpdatedAt: number;
}

export interface ShadowArenaState {
  version: 1;
  strategies: Record<string, ShadowStrategyState>;
}

function createEmptyStrategyState(strategyName: string, initialCapital: number): ShadowStrategyState {
  return {
    strategyName,
    initialCapital,
    cash: initialCapital,
    peakEquity: initialCapital,
    maxDrawdownPct: 0,
    tradeCount: 0,
    winCount: 0,
    positions: [],
    lastCandleTsBySymbol: {},
    lastUpdatedAt: Date.now(),
  };
}

/**
 * Lightweight causal multi-strategy shadow paper evaluator.
 * Evaluates closed candles alongside the live account without placing live orders
 * or making any extra network requests.
 */
export class ShadowArena {
  private state: ShadowArenaState;

  constructor(
    strategyNames: readonly string[],
    initialCapital: number,
    serializedJson?: string | null
  ) {
    this.state = this.initOrRestore(strategyNames, initialCapital, serializedJson);
  }

  private initOrRestore(
    strategyNames: readonly string[],
    initialCapital: number,
    serializedJson?: string | null
  ): ShadowArenaState {
    const cleanCap = Math.max(100, Number.isFinite(initialCapital) ? initialCapital : 1000);
    let parsed: ShadowArenaState | null = null;
    if (serializedJson) {
      try {
        const raw = JSON.parse(serializedJson) as Partial<ShadowArenaState>;
        if (raw && raw.version === 1 && raw.strategies && typeof raw.strategies === "object") {
          parsed = raw as ShadowArenaState;
        }
      } catch {
        parsed = null;
      }
    }

    const nextStrategies: Record<string, ShadowStrategyState> = {};
    const uniqueNames = Array.from(new Set(strategyNames.map((s) => s.trim()).filter(Boolean))).slice(
      0,
      4
    );
    const activeNames = uniqueNames.length ? uniqueNames : [...DEFAULT_SHADOW_STRATEGIES];

    for (const name of activeNames) {
      try {
        getStrategy(name);
      } catch {
        continue;
      }
      const existing = parsed?.strategies?.[name];
      if (existing && Number.isFinite(existing.cash) && Array.isArray(existing.positions)) {
        nextStrategies[name] = {
          ...existing,
          strategyName: name,
          initialCapital: existing.initialCapital > 0 ? existing.initialCapital : cleanCap,
          lastCandleTsBySymbol: existing.lastCandleTsBySymbol ?? {},
        };
      } else {
        nextStrategies[name] = createEmptyStrategyState(name, cleanCap);
      }
    }

    return {
      version: 1,
      strategies: nextStrategies,
    };
  }

  syncStrategyList(strategyNames: readonly string[], initialCapital: number): void {
    this.state = this.initOrRestore(strategyNames, initialCapital, JSON.stringify(this.state));
  }

  reset(initialCapital: number): void {
    const names = Object.keys(this.state.strategies);
    const cap = Math.max(100, initialCapital);
    const fresh: Record<string, ShadowStrategyState> = {};
    for (const name of names) {
      fresh[name] = createEmptyStrategyState(name, cap);
    }
    this.state = { version: 1, strategies: fresh };
  }

  /**
   * Advances each shadow strategy using already-fetched closed candles for a symbol.
   */
  stepSymbol(
    symbol: string,
    closedCandles: Candle[],
    risk: RiskConfig,
    latestPriceMap?: Map<string, number>
  ): void {
    if (closedCandles.length < 30) return;
    const latestCandle = closedCandles[closedCandles.length - 1]!;
    const latestTs = latestCandle.timestamp;

    for (const stratState of Object.values(this.state.strategies)) {
      const prevTs = stratState.lastCandleTsBySymbol[symbol] ?? 0;
      if (latestTs <= prevTs) continue;

      let strategy;
      try {
        strategy = getStrategy(stratState.strategyName);
      } catch {
        continue;
      }

      // 1. Evaluate open shadow position on this symbol against latest candle high/low
      const posIdx = stratState.positions.findIndex((p) => p.symbol === symbol);
      if (posIdx >= 0) {
        const pos = stratState.positions[posIdx]!;
        let exitPrice: number | null = null;
        if (pos.side === "LONG") {
          if (latestCandle.low <= pos.stopLoss) exitPrice = pos.stopLoss;
          else if (pos.takeProfit > 0 && latestCandle.high >= pos.takeProfit) exitPrice = pos.takeProfit;
        } else {
          if (latestCandle.high >= pos.stopLoss) exitPrice = pos.stopLoss;
          else if (pos.takeProfit > 0 && latestCandle.low <= pos.takeProfit) exitPrice = pos.takeProfit;
        }

        if (exitPrice !== null) {
          const feeRate = risk.orderExecutionMode === "maker_post_only" ? 0 : risk.takerFeeRate;
          const gross = calculateUnrealizedPnl(pos.side, pos.entryPrice, exitPrice, pos.quantity);
          const exitFee = exitPrice * pos.quantity * feeRate;
          const net = gross - pos.entryFeeUsdt - exitFee;
          stratState.cash += pos.marginUsed + gross - exitFee;
          stratState.tradeCount += 1;
          if (net > 0) stratState.winCount += 1;
          stratState.positions.splice(posIdx, 1);
        }
      }

      // 2. Check causal signal at latest closed bar if flat on this symbol
      const stillOpen = stratState.positions.some((p) => p.symbol === symbol);
      if (!stillOpen && closedCandles.length >= strategy.minBarsRequired) {
        const signals = strategy.generateSignals(symbol, closedCandles, risk);
        const sig = signals[signals.length - 1];
        if (sig) {
          const equity = this.computeEquity(stratState, latestPriceMap);
          const sizing = computePositionSize({
            equity,
            freeMargin: stratState.cash,
            peakEquity: stratState.peakEquity,
            entryPrice: latestCandle.close,
            stopLoss: sig.side === "LONG" ? latestCandle.close - sig.slDistance : latestCandle.close + sig.slDistance,
            side: sig.side,
            openPositionsCount: stratState.positions.length,
            symbol,
            openSymbols: stratState.positions.map((p) => p.symbol),
            risk,
          });
          if (sizing.allowed) {
            const feeRate = risk.orderExecutionMode === "maker_post_only" ? 0 : risk.takerFeeRate;
            const entryFee = sizing.notional * feeRate;
            if (stratState.cash >= sizing.marginUsed + entryFee) {
              const entryPrice = latestCandle.close;
              const stopLoss =
                sig.side === "LONG" ? entryPrice - sig.slDistance : entryPrice + sig.slDistance;
              const takeProfit =
                sig.tpDistance > 0
                  ? sig.side === "LONG"
                    ? entryPrice + sig.tpDistance
                    : entryPrice - sig.tpDistance
                  : 0;
              stratState.cash -= sizing.marginUsed + entryFee;
              stratState.positions.push({
                symbol,
                side: sig.side,
                entryTime: Date.now(),
                entryPrice,
                quantity: sizing.quantity,
                notional: sizing.notional,
                marginUsed: sizing.marginUsed,
                stopLoss,
                takeProfit,
                initialRiskUsdt: sizing.riskUsdt,
                entryFeeUsdt: entryFee,
                lastCandleTs: latestTs,
              });
            }
          }
        }
      }

      stratState.lastCandleTsBySymbol[symbol] = latestTs;
      const equityNow = this.computeEquity(stratState, latestPriceMap);
      if (equityNow > stratState.peakEquity) stratState.peakEquity = equityNow;
      if (stratState.peakEquity > 0) {
        const dd = ((stratState.peakEquity - equityNow) / stratState.peakEquity) * 100;
        if (dd > stratState.maxDrawdownPct) stratState.maxDrawdownPct = dd;
      }
      stratState.lastUpdatedAt = Date.now();
    }
  }

  private computeEquity(
    st: ShadowStrategyState,
    latestPriceMap?: Map<string, number>
  ): number {
    let eq = st.cash;
    for (const pos of st.positions) {
      const mark = latestPriceMap?.get(pos.symbol) ?? pos.entryPrice;
      eq += pos.marginUsed + calculateUnrealizedPnl(pos.side, pos.entryPrice, mark, pos.quantity);
    }
    return eq;
  }

  getSnapshots(latestPriceMap?: Map<string, number>): ShadowStrategySnapshot[] {
    return Object.values(this.state.strategies).map((st) => {
      const equity = this.computeEquity(st, latestPriceMap);
      const cap = Math.max(1, st.initialCapital);
      return {
        strategyName: st.strategyName,
        equity,
        initialCapital: st.initialCapital,
        netReturnPct: ((equity - st.initialCapital) / cap) * 100,
        maxDrawdownPct: st.maxDrawdownPct,
        tradeCount: st.tradeCount,
        winCount: st.winCount,
        winRatePct: st.tradeCount > 0 ? (st.winCount / st.tradeCount) * 100 : 0,
        openPositionsCount: st.positions.length,
        lastUpdatedAt: st.lastUpdatedAt,
      };
    });
  }

  serialize(): string {
    return JSON.stringify(this.state);
  }
}
