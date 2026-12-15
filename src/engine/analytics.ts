import type {
  ClosedTrade,
  EdgeAttribution,
  EdgeAttributionBucket,
  Side,
} from "../types.ts";

function estimateLiqPrice(side: Side, entryPrice: number, leverage: number, mmr = 0.005): number {
  if (!Number.isFinite(entryPrice) || entryPrice <= 0 || !Number.isFinite(leverage) || leverage <= 0) {
    return 0;
  }
  return side === "LONG"
    ? Math.max(0, entryPrice * (1 - 1 / leverage + mmr))
    : entryPrice * (1 + 1 / leverage - mmr);
}

const SESSIONS: Array<{ key: string; label: string; minH: number; maxH: number }> = [
  { key: "ASIA", label: "Asia (00–07 UTC)", minH: 0, maxH: 7 },
  { key: "LONDON", label: "London (08–12 UTC)", minH: 8, maxH: 12 },
  { key: "NEW_YORK", label: "New York (13–20 UTC)", minH: 13, maxH: 20 },
  { key: "LATE", label: "Late (21–23 UTC)", minH: 21, maxH: 23 },
];

const DAYS_UTC: Array<{ dow: number; key: string; label: string }> = [
  { dow: 1, key: "MON", label: "Mon" },
  { dow: 2, key: "TUE", label: "Tue" },
  { dow: 3, key: "WED", label: "Wed" },
  { dow: 4, key: "THU", label: "Thu" },
  { dow: 5, key: "FRI", label: "Fri" },
  { dow: 6, key: "SAT", label: "Sat" },
  { dow: 0, key: "SUN", label: "Sun" },
];

interface BucketAcc {
  key: string;
  label: string;
  trades: number;
  wins: number;
  netPnlUsdt: number;
  sumR: number;
  grossWin: number;
  grossLoss: number;
}

function finalizeBuckets(list: BucketAcc[]): EdgeAttributionBucket[] {
  return list.map((b) => ({
    key: b.key,
    label: b.label,
    trades: b.trades,
    wins: b.wins,
    winRatePct: b.trades > 0 ? (b.wins / b.trades) * 100 : 0,
    netPnlUsdt: b.netPnlUsdt,
    avgR: b.trades > 0 ? b.sumR / b.trades : 0,
    profitFactor:
      b.grossLoss > 0 ? b.grossWin / b.grossLoss : b.grossWin > 0 ? 99 : 0,
  }));
}

function pushToAcc(
  map: Map<string, BucketAcc>,
  key: string,
  label: string,
  tr: ClosedTrade
): void {
  const cur = map.get(key) ?? {
    key,
    label,
    trades: 0,
    wins: 0,
    netPnlUsdt: 0,
    sumR: 0,
    grossWin: 0,
    grossLoss: 0,
  };
  cur.trades += 1;
  if (tr.netPnlUsdt > 0) {
    cur.wins += 1;
    cur.grossWin += tr.netPnlUsdt;
  } else {
    cur.grossLoss += Math.abs(tr.netPnlUsdt);
  }
  cur.netPnlUsdt += tr.netPnlUsdt;
  cur.sumR += Number.isFinite(tr.rMultiple) ? tr.rMultiple : 0;
  map.set(key, cur);
}

/**
 * Computes deterministic performance attribution across UTC trading sessions,
 * days of the week, 24h UTC entry hours, strategies, and journal tags.
 */
export function computeEdgeAttribution(
  trades: ClosedTrade[],
  tradeTags: Record<string, string[]> = {}
): EdgeAttribution {
  const sessionMap = new Map<string, BucketAcc>(
    SESSIONS.map((s) => [
      s.key,
      {
        key: s.key,
        label: s.label,
        trades: 0,
        wins: 0,
        netPnlUsdt: 0,
        sumR: 0,
        grossWin: 0,
        grossLoss: 0,
      },
    ])
  );
  const dowMap = new Map<string, BucketAcc>(
    DAYS_UTC.map((d) => [
      d.key,
      {
        key: d.key,
        label: d.label,
        trades: 0,
        wins: 0,
        netPnlUsdt: 0,
        sumR: 0,
        grossWin: 0,
        grossLoss: 0,
      },
    ])
  );
  const hourBuckets = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    trades: 0,
    wins: 0,
    netPnlUsdt: 0,
  }));
  const stratMap = new Map<string, BucketAcc>();
  const tagMap = new Map<string, BucketAcc>();

  for (const tr of trades) {
    const dt = new Date(tr.entryTime || tr.exitTime);
    const hr = dt.getUTCHours();
    const dow = dt.getUTCDay();

    const sess = SESSIONS.find((s) => hr >= s.minH && hr <= s.maxH) ?? SESSIONS[0]!;
    pushToAcc(sessionMap, sess.key, sess.label, tr);

    const dayInfo = DAYS_UTC.find((d) => d.dow === dow) ?? DAYS_UTC[0]!;
    pushToAcc(dowMap, dayInfo.key, dayInfo.label, tr);

    const hb = hourBuckets[hr]!;
    hb.trades += 1;
    if (tr.netPnlUsdt > 0) hb.wins += 1;
    hb.netPnlUsdt += tr.netPnlUsdt;

    const stratKey = tr.strategy || "unknown";
    pushToAcc(stratMap, stratKey, stratKey, tr);

    const tags = tradeTags[tr.id] ?? [];
    for (const rawTag of tags) {
      const clean = rawTag.trim();
      if (!clean) continue;
      pushToAcc(tagMap, clean, clean, tr);
    }
  }

  return {
    sampleSize: trades.length,
    bySession: finalizeBuckets(Array.from(sessionMap.values())),
    byDayOfWeek: finalizeBuckets(Array.from(dowMap.values())),
    byHourUtc: hourBuckets.map((h) => ({
      hour: h.hour,
      trades: h.trades,
      netPnlUsdt: h.netPnlUsdt,
      winRatePct: h.trades > 0 ? (h.wins / h.trades) * 100 : 0,
    })),
    byStrategy: finalizeBuckets(Array.from(stratMap.values())).sort(
      (a, b) => b.netPnlUsdt - a.netPnlUsdt
    ),
    byTag: finalizeBuckets(Array.from(tagMap.values())).sort(
      (a, b) => b.netPnlUsdt - a.netPnlUsdt
    ),
  };
}

export interface RiskCalculatorPreview {
  valid: boolean;
  error?: string;
  quantity: number;
  notionalUsdt: number;
  marginUsdt: number;
  effectiveLeverage: number;
  riskUsdt: number;
  rewardUsdt: number;
  rrRatio: number;
  liquidationPrice: number;
  estRoundTripFeeUsdt: number;
}

/**
 * Deterministic position & risk calculator preview matching PaperBroker sizing rules.
 */
export function computeRiskCalculatorPreview(params: {
  equity: number;
  side: Side;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  riskPct: number;
  maxLeverage: number;
  feeRate: number;
  slippageRate?: number;
}): RiskCalculatorPreview {
  const {
    equity,
    side,
    entryPrice,
    stopLoss,
    takeProfit,
    riskPct,
    maxLeverage,
    feeRate,
    slippageRate = 0.0001,
  } = params;

  const zero: RiskCalculatorPreview = {
    valid: false,
    quantity: 0,
    notionalUsdt: 0,
    marginUsdt: 0,
    effectiveLeverage: 0,
    riskUsdt: 0,
    rewardUsdt: 0,
    rrRatio: 0,
    liquidationPrice: 0,
    estRoundTripFeeUsdt: 0,
  };

  if (!Number.isFinite(equity) || equity <= 0) return { ...zero, error: "Invalid equity" };
  if (!Number.isFinite(entryPrice) || entryPrice <= 0) return { ...zero, error: "Invalid entry price" };
  if (!Number.isFinite(stopLoss) || stopLoss <= 0) return { ...zero, error: "Invalid stop loss" };
  if (!Number.isFinite(riskPct) || riskPct <= 0) return { ...zero, error: "Invalid risk %" };

  const stopDist = side === "LONG" ? entryPrice - stopLoss : stopLoss - entryPrice;
  if (stopDist <= 0) {
    return {
      ...zero,
      error: side === "LONG" ? "SL must be below entry" : "SL must be above entry",
    };
  }

  const tpDist =
    takeProfit > 0 ? (side === "LONG" ? takeProfit - entryPrice : entryPrice - takeProfit) : 0;
  if (takeProfit > 0 && tpDist <= 0) {
    return {
      ...zero,
      error: side === "LONG" ? "TP must be above entry" : "TP must be below entry",
    };
  }

  const levCap = Math.max(1, Math.min(50, maxLeverage || 3));
  const targetRisk = equity * (Math.min(10, riskPct) / 100);
  const friction = 2 * (Math.max(0, feeRate) + Math.max(0, slippageRate));
  const effStop = stopDist + entryPrice * friction;

  let qty = targetRisk / effStop;
  let notional = qty * entryPrice;
  const maxNotional = equity * levCap * 0.92;
  if (notional > maxNotional) {
    notional = maxNotional;
    qty = notional / entryPrice;
  }

  const minMarginLev = notional / levCap;
  const minMarginSafety = Math.min(notional, qty * stopDist * 2.5);
  const margin = Math.min(equity * 0.95, Math.max(minMarginLev, minMarginSafety));
  const effLev = margin > 0 ? notional / margin : levCap;

  const actualRisk = qty * effStop;
  const reward = tpDist > 0 ? qty * tpDist : 0;
  const rr = stopDist > 0 && tpDist > 0 ? tpDist / stopDist : 0;
  const liq = estimateLiqPrice(side, entryPrice, effLev);
  const estFees = notional * Math.max(0, feeRate) * 2;

  return {
    valid: notional >= 10 && margin > 0,
    error: notional < 10 ? "Notional below 10 USDT min" : undefined,
    quantity: qty,
    notionalUsdt: notional,
    marginUsdt: margin,
    effectiveLeverage: Number(effLev.toFixed(2)),
    riskUsdt: actualRisk,
    rewardUsdt: reward,
    rrRatio: rr,
    liquidationPrice: liq,
    estRoundTripFeeUsdt: estFees,
  };
}
