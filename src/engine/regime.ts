import { adx as adxSeries, atr as atrSeries, ema } from "../indicators/technical.ts";
import type { Candle, MarketRegime } from "../types.ts";

export interface RegimeInfo {
  regime: MarketRegime;
  adx: number;
  atrPct: number;
  trendDir: "UP" | "DOWN" | "FLAT";
  summary: string;
}

function lastNum(arr: Array<number | null>): number | null {
  for (let i = arr.length - 1; i >= 0; i--) {
    const v = arr[i];
    if (v !== null && v !== undefined && Number.isFinite(v)) return v;
  }
  return null;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Classifies the current market regime from closed candles (ADX14, EMA50/200, ATR% vs 100-bar median). */
export function detectMarketRegime(candles: Candle[]): RegimeInfo {
  if (candles.length < 30) {
    return { regime: "RANGING", adx: 0, atrPct: 0, trendDir: "FLAT", summary: "Dados insuficientes" };
  }
  const closes = candles.map((c) => c.close);
  const adx = lastNum(adxSeries(candles, 14)) ?? 0;
  const atrArr = atrSeries(candles, 14);
  const price = closes[closes.length - 1]!;
  const atrNow = lastNum(atrArr) ?? 0;
  const atrPct = price > 0 ? (atrNow / price) * 100 : 0;

  const pctSeries: number[] = [];
  for (let i = Math.max(0, candles.length - 100); i < candles.length; i++) {
    const a = atrArr[i];
    const c = closes[i]!;
    if (a !== null && a !== undefined && c > 0) pctSeries.push((a / c) * 100);
  }
  const medAtrPct = median(pctSeries);

  const e50 = lastNum(ema(closes, 50));
  const e200 = lastNum(ema(closes, Math.min(200, Math.max(60, candles.length - 1))));
  let trendDir: RegimeInfo["trendDir"] = "FLAT";
  if (e50 !== null && e200 !== null) {
    if (price > e50 && e50 > e200) trendDir = "UP";
    else if (price < e50 && e50 < e200) trendDir = "DOWN";
  }

  let regime: MarketRegime;
  if (medAtrPct > 0 && atrPct >= 1.8 * medAtrPct) regime = "HIGH_VOL";
  else if (adx >= 22 && trendDir !== "FLAT") regime = "TRENDING";
  else regime = "RANGING";

  const names: Record<MarketRegime, string> = {
    TRENDING: "Tendência",
    RANGING: "Lateral",
    HIGH_VOL: "Alta volatilidade",
  };
  return {
    regime,
    adx,
    atrPct,
    trendDir,
    summary: `${names[regime]} · ADX ${adx.toFixed(0)} · ATR ${atrPct.toFixed(2)}%`,
  };
}
