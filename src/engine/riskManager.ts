import { classifyCluster } from "../config.ts";
import type { RiskConfig, Side } from "../types.ts";

export interface PositionSizingResult {
  allowed: boolean;
  rejectReason?: string;
  quantity: number;
  notional: number;
  marginUsed: number;
  leverage: number;
  riskUsdt: number;
  effectiveRiskPct: number;
}

export interface DrawdownCheck {
  drawdownPct: number;
  throttled: boolean;
  killSwitchTriggered: boolean;
}

export function evaluateDrawdown(
  currentEquity: number,
  peakEquity: number,
  risk: RiskConfig
): DrawdownCheck {
  const safePeak =
    Number.isFinite(peakEquity) && peakEquity > 0
      ? peakEquity
      : Math.max(1, Number.isFinite(risk.initialCapital) ? risk.initialCapital : 1000);
  const safeEquity = Number.isFinite(currentEquity) ? currentEquity : 0;
  const drawdownPct = safePeak > 0 ? Math.max(0, ((safePeak - safeEquity) / safePeak) * 100) : 0;
  return {
    drawdownPct,
    throttled: drawdownPct >= risk.drawdownThrottlePct,
    killSwitchTriggered: drawdownPct >= risk.maxDrawdownKillPct,
  };
}

/**
 * Computes fixed-fractional isolated-margin position size respecting:
 * 1. Exact fixed risk per trade (auto-halved when drawdown >= drawdownThrottlePct)
 * 2. Hard max isolated leverage cap (e.g. 3x)
 * 3. Available free margin in the account
 * 4. Minimum realistic notional check (>= 10 USDT)
 */
export function computePositionSize(params: {
  equity: number;
  freeMargin: number;
  peakEquity: number;
  entryPrice: number;
  stopLoss: number;
  side: Side;
  openPositionsCount: number;
  symbol?: string;
  openSymbols?: string[];
  risk: RiskConfig;
}): PositionSizingResult {
  const {
    equity,
    freeMargin,
    peakEquity,
    entryPrice,
    stopLoss,
    side,
    openPositionsCount,
    symbol,
    openSymbols,
    risk,
  } = params;

  const dd = evaluateDrawdown(equity, peakEquity, risk);
  if (dd.killSwitchTriggered) {
    return {
      allowed: false,
      rejectReason: `Kill-switch active (DD ${dd.drawdownPct.toFixed(2)}% >= ${risk.maxDrawdownKillPct}%)`,
      quantity: 0,
      notional: 0,
      marginUsed: 0,
      leverage: 1,
      riskUsdt: 0,
      effectiveRiskPct: 0,
    };
  }

  if (openPositionsCount >= risk.maxConcurrentPositions) {
    return {
      allowed: false,
      rejectReason: `Max concurrent positions reached (${openPositionsCount}/${risk.maxConcurrentPositions})`,
      quantity: 0,
      notional: 0,
      marginUsed: 0,
      leverage: 1,
      riskUsdt: 0,
      effectiveRiskPct: 0,
    };
  }

  // Correlation Cluster Guard: avoid doubling risk on highly correlated pairs (e.g. BTC+ETH or NAS100+SPX500)
  const clusterLimit = risk.maxPositionsPerCluster ?? 1;
  if (symbol && openSymbols && clusterLimit > 0) {
    const targetCluster = classifyCluster(symbol);
    const openInCluster = openSymbols.filter((s) => classifyCluster(s) === targetCluster).length;
    if (openInCluster >= clusterLimit) {
      return {
        allowed: false,
        rejectReason: `Max ${clusterLimit} position(s) per cluster (${targetCluster}) reached`,
        quantity: 0,
        notional: 0,
        marginUsed: 0,
        leverage: 1,
        riskUsdt: 0,
        effectiveRiskPct: 0,
      };
    }
  }

  if (
    !Number.isFinite(equity) ||
    equity <= 0 ||
    !Number.isFinite(freeMargin) ||
    freeMargin <= 0 ||
    !Number.isFinite(risk.riskPerTradePct) ||
    risk.riskPerTradePct <= 0 ||
    !Number.isFinite(risk.maxLeverage) ||
    risk.maxLeverage <= 0 ||
    !Number.isFinite(risk.takerFeeRate) ||
    risk.takerFeeRate < 0 ||
    !Number.isFinite(risk.slippageRate) ||
    risk.slippageRate < 0
  ) {
    return {
      allowed: false,
      rejectReason: "Invalid equity, margin, or risk parameters",
      quantity: 0,
      notional: 0,
      marginUsed: 0,
      leverage: 1,
      riskUsdt: 0,
      effectiveRiskPct: 0,
    };
  }

  const stopDist = side === "LONG" ? entryPrice - stopLoss : stopLoss - entryPrice;
  if (!Number.isFinite(stopDist) || stopDist <= 0 || !Number.isFinite(entryPrice) || entryPrice <= 0) {
    return {
      allowed: false,
      rejectReason: "Invalid stop loss distance",
      quantity: 0,
      notional: 0,
      marginUsed: 0,
      leverage: 1,
      riskUsdt: 0,
      effectiveRiskPct: 0,
    };
  }

  // Halve risk per trade when drawdown crosses the throttle threshold (-15%)
  const effectiveRiskPct = dd.throttled ? risk.riskPerTradePct * 0.5 : risk.riskPerTradePct;
  const targetRiskUsdt = equity * (effectiveRiskPct / 100);

  // Account for round-trip fees + slippage in effective stop distance so actual loss stays near 1R
  const roundTripFrictionPct = 2 * (risk.takerFeeRate + risk.slippageRate);
  const effectiveStopDist = stopDist + entryPrice * roundTripFrictionPct;

  let quantity = targetRiskUsdt / effectiveStopDist;
  let notional = quantity * entryPrice;

  // Cap notional per position by (equity * maxLeverage) / maxConcurrentPositions * safety factor
  // Ensures we never exceed isolated maxLeverage and keep liquidation far from stop loss.
  const maxNotionalByLeverage = (equity * risk.maxLeverage) / Math.max(1, risk.maxConcurrentPositions * 0.75);
  const maxNotionalByFreeMargin = freeMargin * risk.maxLeverage * 0.92;
  const hardMaxNotional = Math.min(maxNotionalByLeverage, maxNotionalByFreeMargin);

  if (notional > hardMaxNotional) {
    notional = hardMaxNotional;
    quantity = notional / entryPrice;
  }

  if (
    !Number.isFinite(notional) ||
    !Number.isFinite(quantity) ||
    notional < 10
  ) {
    return {
      allowed: false,
      rejectReason: `Computed notional (${Number.isFinite(notional) ? notional.toFixed(2) : "NaN"} USDT) below minimum 10 USDT`,
      quantity: 0,
      notional: 0,
      marginUsed: 0,
      leverage: 1,
      riskUsdt: 0,
      effectiveRiskPct,
    };
  }

  // Allocate isolated margin so effective leverage stays <= maxLeverage
  // Always keep isolated margin >= 2.5x stop-loss risk so liquidation price is far beyond SL
  const minMarginForLeverage = notional / risk.maxLeverage;
  const minMarginForSafety = Math.min(notional, quantity * stopDist * 2.5);
  const marginUsed = Math.min(freeMargin * 0.95, Math.max(minMarginForLeverage, minMarginForSafety));
  const effectiveLeverage = marginUsed > 0 ? notional / marginUsed : risk.maxLeverage;

  if (
    !Number.isFinite(marginUsed) ||
    marginUsed <= 0 ||
    !Number.isFinite(effectiveLeverage) ||
    effectiveLeverage > risk.maxLeverage + 0.05
  ) {
    return {
      allowed: false,
      rejectReason: "Insufficient free margin under max leverage cap",
      quantity: 0,
      notional: 0,
      marginUsed: 0,
      leverage: effectiveLeverage,
      riskUsdt: 0,
      effectiveRiskPct,
    };
  }

  const actualRiskUsdt = quantity * effectiveStopDist;

  return {
    allowed: true,
    quantity,
    notional,
    marginUsed,
    leverage: Number(effectiveLeverage.toFixed(2)),
    riskUsdt: actualRiskUsdt,
    effectiveRiskPct,
  };
}

export function applySlippage(price: number, side: Side, isEntry: boolean, slippageRate: number): number {
  const isBuy = (side === "LONG" && isEntry) || (side === "SHORT" && !isEntry);
  return isBuy ? price * (1 + slippageRate) : price * (1 - slippageRate);
}

export function calculateUnrealizedPnl(
  side: Side,
  entryPrice: number,
  markPrice: number,
  quantity: number
): number {
  return side === "LONG"
    ? (markPrice - entryPrice) * quantity
    : (entryPrice - markPrice) * quantity;
}

/**
 * Estimates isolated-margin liquidation price given entry price, leverage, and maintenance margin rate.
 */
export function computeLiquidationPrice(
  side: Side,
  entryPrice: number,
  leverage: number,
  mmr = 0.005
): number {
  if (
    !Number.isFinite(entryPrice) ||
    entryPrice <= 0 ||
    !Number.isFinite(leverage) ||
    leverage <= 0 ||
    !Number.isFinite(mmr) ||
    mmr < 0
  ) {
    return 0;
  }
  if (side === "LONG") {
    return Math.max(0, entryPrice * (1 - 1 / leverage + mmr));
  }
  return entryPrice * (1 + 1 / leverage - mmr);
}
