import type { Candle } from "../types.ts";

/**
 * Strictly causal technical indicators (at index i, only candles 0..i are used).
 * No lookahead bias is possible.
 */

export function sma(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i]!;
    if (i >= period) sum -= values[i - period]!;
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function ema(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  const k = 2 / (period + 1);
  let seed = 0;
  for (let i = 0; i < period; i++) seed += values[i]!;
  let prev = seed / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = values[i]! * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function atr(candles: Candle[], period = 14): Array<number | null> {
  const n = candles.length;
  const out: Array<number | null> = new Array(n).fill(null);
  if (n < period + 1) return out;

  const tr: number[] = new Array(n).fill(0);
  tr[0] = candles[0]!.high - candles[0]!.low;
  for (let i = 1; i < n; i++) {
    const c = candles[i]!;
    const prevClose = candles[i - 1]!.close;
    tr[i] = Math.max(
      c.high - c.low,
      Math.abs(c.high - prevClose),
      Math.abs(c.low - prevClose)
    );
  }

  let sum = 0;
  for (let i = 1; i <= period; i++) sum += tr[i]!;
  let prevAtr = sum / period;
  out[period] = prevAtr;

  for (let i = period + 1; i < n; i++) {
    prevAtr = (prevAtr * (period - 1) + tr[i]!) / period;
    out[i] = prevAtr;
  }
  return out;
}

export function rsi(closes: number[], period = 14): Array<number | null> {
  const n = closes.length;
  const out: Array<number | null> = new Array(n).fill(null);
  if (n <= period) return out;

  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i]! - closes[i - 1]!;
    if (diff >= 0) avgGain += diff;
    else avgLoss -= diff;
  }
  avgGain /= period;
  avgLoss /= period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < n; i++) {
    const diff = closes[i]! - closes[i - 1]!;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

export function adx(candles: Candle[], period = 14): Array<number | null> {
  const n = candles.length;
  const out: Array<number | null> = new Array(n).fill(null);
  if (n < period * 2 + 1) return out;

  const tr: number[] = new Array(n).fill(0);
  const plusDm: number[] = new Array(n).fill(0);
  const minusDm: number[] = new Array(n).fill(0);

  for (let i = 1; i < n; i++) {
    const c = candles[i]!;
    const p = candles[i - 1]!;
    const upMove = c.high - p.high;
    const downMove = p.low - c.low;
    plusDm[i] = upMove > downMove && upMove > 0 ? upMove : 0;
    minusDm[i] = downMove > upMove && downMove > 0 ? downMove : 0;
    tr[i] = Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
  }

  let smoothTr = 0;
  let smoothPlus = 0;
  let smoothMinus = 0;
  for (let i = 1; i <= period; i++) {
    smoothTr += tr[i]!;
    smoothPlus += plusDm[i]!;
    smoothMinus += minusDm[i]!;
  }

  const dx: Array<number | null> = new Array(n).fill(null);
  const calcDx = (sTr: number, sP: number, sM: number): number => {
    if (sTr === 0) return 0;
    const pDi = (100 * sP) / sTr;
    const mDi = (100 * sM) / sTr;
    const denom = pDi + mDi;
    return denom === 0 ? 0 : (100 * Math.abs(pDi - mDi)) / denom;
  };
  dx[period] = calcDx(smoothTr, smoothPlus, smoothMinus);

  for (let i = period + 1; i < n; i++) {
    smoothTr = smoothTr - smoothTr / period + tr[i]!;
    smoothPlus = smoothPlus - smoothPlus / period + plusDm[i]!;
    smoothMinus = smoothMinus - smoothMinus / period + minusDm[i]!;
    dx[i] = calcDx(smoothTr, smoothPlus, smoothMinus);
  }

  let dxSum = 0;
  for (let i = period; i < period * 2; i++) {
    dxSum += dx[i] ?? 0;
  }
  let prevAdx = dxSum / period;
  out[period * 2 - 1] = prevAdx;

  for (let i = period * 2; i < n; i++) {
    prevAdx = (prevAdx * (period - 1) + (dx[i] ?? 0)) / period;
    out[i] = prevAdx;
  }
  return out;
}

/**
 * Highest high of the PREVIOUS `period` bars (excluding current bar i)
 * so breakout check `close[i] > donchianHigh[i]` has zero lookahead.
 */
export function prevDonchianHigh(candles: Candle[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(candles.length).fill(null);
  for (let i = period; i < candles.length; i++) {
    let maxH = -Infinity;
    for (let j = i - period; j < i; j++) {
      if (candles[j]!.high > maxH) maxH = candles[j]!.high;
    }
    out[i] = maxH;
  }
  return out;
}

export function prevDonchianLow(candles: Candle[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(candles.length).fill(null);
  for (let i = period; i < candles.length; i++) {
    let minL = Infinity;
    for (let j = i - period; j < i; j++) {
      if (candles[j]!.low < minL) minL = candles[j]!.low;
    }
    out[i] = minL;
  }
  return out;
}

export interface BollingerPoint {
  mid: number;
  upper: number;
  lower: number;
  widthPct: number;
}

export function bollingerBands(
  closes: number[],
  period = 20,
  stdMult = 2
): Array<BollingerPoint | null> {
  const out: Array<BollingerPoint | null> = new Array(closes.length).fill(null);
  for (let i = period - 1; i < closes.length; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += closes[j]!;
    const mean = sum / period;
    let sq = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const d = closes[j]! - mean;
      sq += d * d;
    }
    const std = Math.sqrt(sq / period);
    const upper = mean + stdMult * std;
    const lower = mean - stdMult * std;
    out[i] = {
      mid: mean,
      upper,
      lower,
      widthPct: mean > 0 ? ((upper - lower) / mean) * 100 : 0,
    };
  }
  return out;
}

export function relativeVolume(candles: Candle[], period = 20): Array<number | null> {
  const vols = candles.map((c) => c.volume);
  const avgVol = sma(vols, period);
  return candles.map((c, i) => {
    const avg = avgVol[i];
    if (avg === null || avg === undefined || avg <= 0) return null;
    return c.volume / avg;
  });
}
