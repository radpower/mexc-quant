import {
  adx,
  atr,
  ema,
  prevDonchianHigh,
  prevDonchianLow,
  relativeVolume,
  rsi,
  sma,
} from "../indicators/technical.ts";
import type { Candle, RiskConfig, Signal } from "../types.ts";
import { isEntrySessionAllowed, type Strategy } from "./base.ts";

const ONE_HOUR_MS = 3_600_000;

/**
 * Causal rolling mean over valid (non-null) values only, avoiding zero-padding distortion.
 */
function validSma(values: Array<number | null>, period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  const ring: number[] = [];
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === null || v === undefined || !Number.isFinite(v)) continue;
    ring.push(v);
    sum += v;
    if (ring.length > period) {
      sum -= ring.shift()!;
    }
    if (ring.length === period) {
      out[i] = sum / period;
    }
  }
  return out;
}

/**
 * Strategy 1: Hardened Tweet Architecture ("trend_atr_breakout")
 * - 1 Trend Indicator: EMA 50 / EMA 200 alignment
 * - 1 Volatility Filter: ADX(14) >= 20 & ATR within [0.8x, 3.0x] of 50-bar ATR mean
 * - Confirmation 1: 24h Donchian Breakout (causal, excluding current bar)
 * - Confirmation 2 (Orthogonal): Relative Volume >= 1.1 + strong candle close in breakout direction
 * - Risk: ATR Stop (2.0x ATR) + Fixed R:R (1:2.5)
 */
export const trendAtrBreakoutStrategy: Strategy = {
  name: "trend_atr_breakout",
  description: "EMA 50/200 trend + ADX/ATR volatility filter + 24h Donchian breakout + Volume/Body confirmation (SL 2.0 ATR, RR 2.5)",
  minBarsRequired: 220,
  generateSignals(symbol: string, candles: Candle[], risk: RiskConfig): Array<Signal | null> {
    const n = candles.length;
    const out: Array<Signal | null> = new Array(n).fill(null);
    if (n < this.minBarsRequired) return out;

    const closes = candles.map((c) => c.close);
    const ema50 = ema(closes, 50);
    const ema200 = ema(closes, 200);
    const atr14 = atr(candles, 14);
    const atrSma50 = validSma(atr14, 50);
    const adx14 = adx(candles, 14);
    const dHigh24 = prevDonchianHigh(candles, 24);
    const dLow24 = prevDonchianLow(candles, 24);
    const relVol = relativeVolume(candles, 20);

    const atrMult = 2.0;
    const rr = 2.5;

    for (let i = this.minBarsRequired; i < n; i++) {
      const c = candles[i]!;
      if (!isEntrySessionAllowed(symbol, c.timestamp + ONE_HOUR_MS, risk.tradfiWeekendFilter)) continue;

      const e50 = ema50[i];
      const e200 = ema200[i];
      const a = atr14[i];
      const aMean = atrSma50[i];
      const adxVal = adx14[i];
      const dh = dHigh24[i];
      const dl = dLow24[i];
      const rv = relVol[i];

      if (
        e50 === null || e50 === undefined ||
        e200 === null || e200 === undefined ||
        a === null || a === undefined || a <= 0 ||
        aMean === null || aMean === undefined || aMean <= 0 ||
        adxVal === null || adxVal === undefined ||
        dh === null || dh === undefined ||
        dl === null || dl === undefined ||
        rv === null || rv === undefined
      ) {
        continue;
      }

      // Volatility filter: trending (ADX >= 20) and neither dead nor panicking
      if (adxVal < 20) continue;
      if (a < 0.8 * aMean || a > 3.0 * aMean) continue;

      // Orthogonal confirmation 2: volume expansion + decisive candle close
      if (rv < 1.1) continue;
      const range = c.high - c.low;
      if (range <= 0) continue;
      const closePos = (c.close - c.low) / range; // 0 = closed at low, 1 = closed at high

      const slDist = atrMult * a;

      if (c.close > e200 && e50 > e200 && c.close > dh && closePos >= 0.65) {
        out[i] = {
          symbol,
          side: "LONG",
          strategy: this.name,
          reason: `EMA50>200, ADX=${adxVal.toFixed(1)}, 24h Breakout, RelVol=${rv.toFixed(2)}`,
          signalPrice: c.close,
          slDistance: slDist,
          tpDistance: slDist * rr,
          stopLoss: c.close - slDist,
          takeProfit: c.close + slDist * rr,
          atr: a,
          timestamp: c.timestamp,
        };
      } else if (c.close < e200 && e50 < e200 && c.close < dl && closePos <= 0.35) {
        out[i] = {
          symbol,
          side: "SHORT",
          strategy: this.name,
          reason: `EMA50<200, ADX=${adxVal.toFixed(1)}, 24h Breakdown, RelVol=${rv.toFixed(2)}`,
          signalPrice: c.close,
          slDistance: slDist,
          tpDistance: slDist * rr,
          stopLoss: c.close + slDist,
          takeProfit: c.close - slDist * rr,
          atr: a,
          timestamp: c.timestamp,
        };
      }
    }

    return out;
  },
};

/**
 * Strategy 2: Trend Pullback Continuation ("trend_pullback")
 * - 1 Trend Indicator: EMA 50 vs EMA 200 + positive/negative 24h slope on EMA 200
 * - 1 Volatility Filter: ADX(14) >= 18 & ATR within normal band
 * - Confirmation 1: RSI(14) pulled back (<42 long / >58 short) in prior 3 bars and curls back
 * - Confirmation 2: Price reclaims EMA 20 with directional candle body
 * - Risk: ATR Stop (2.0x ATR) + Fixed R:R (1:2.0)
 */
export const trendPullbackStrategy: Strategy = {
  name: "trend_pullback",
  description: "EMA 50/200 trend + ADX filter + RSI pullback re-entry + EMA 20 reclaim (SL 2.0 ATR, RR 2.0)",
  minBarsRequired: 230,
  generateSignals(symbol: string, candles: Candle[], risk: RiskConfig): Array<Signal | null> {
    const n = candles.length;
    const out: Array<Signal | null> = new Array(n).fill(null);
    if (n < this.minBarsRequired) return out;

    const closes = candles.map((c) => c.close);
    const ema20 = ema(closes, 20);
    const ema50 = ema(closes, 50);
    const ema200 = ema(closes, 200);
    const atr14 = atr(candles, 14);
    const atrSma50 = validSma(atr14, 50);
    const adx14 = adx(candles, 14);
    const rsi14 = rsi(closes, 14);

    const atrMult = 2.0;
    const rr = 2.0;

    for (let i = this.minBarsRequired; i < n; i++) {
      const c = candles[i]!;
      if (!isEntrySessionAllowed(symbol, c.timestamp + ONE_HOUR_MS, risk.tradfiWeekendFilter)) continue;

      const e20 = ema20[i];
      const e20Prev = ema20[i - 1];
      const e50 = ema50[i];
      const e200 = ema200[i];
      const e200Old = ema200[i - 24];
      const a = atr14[i];
      const aMean = atrSma50[i];
      const adxVal = adx14[i];
      const rNow = rsi14[i];
      const r1 = rsi14[i - 1];
      const r2 = rsi14[i - 2];
      const r3 = rsi14[i - 3];

      if (
        e20 === null || e20 === undefined ||
        e20Prev === null || e20Prev === undefined ||
        e50 === null || e50 === undefined ||
        e200 === null || e200 === undefined ||
        e200Old === null || e200Old === undefined ||
        a === null || a === undefined || a <= 0 ||
        aMean === null || aMean === undefined || aMean <= 0 ||
        adxVal === null || adxVal === undefined ||
        rNow === null || rNow === undefined ||
        r1 === null || r1 === undefined ||
        r2 === null || r2 === undefined ||
        r3 === null || r3 === undefined
      ) {
        continue;
      }

      if (adxVal < 18) continue;
      if (a < 0.7 * aMean || a > 3.0 * aMean) continue;

      const slDist = atrMult * a;
      const prevCandle = candles[i - 1]!;

      // Long pullback: uptrend + recent RSI dip + reclaim above EMA20 on bullish candle
      const dippedLow = Math.min(r1, r2, r3) <= 43;
      const longSetup =
        e50 > e200 &&
        e200 > e200Old &&
        c.close > e200 &&
        dippedLow &&
        rNow > 46 &&
        rNow > r1 &&
        prevCandle.close <= e20Prev &&
        c.close > e20 &&
        c.close > c.open;

      // Short pullback: downtrend + recent RSI bounce + rejection below EMA20 on bearish candle
      const bouncedHigh = Math.max(r1, r2, r3) >= 57;
      const shortSetup =
        e50 < e200 &&
        e200 < e200Old &&
        c.close < e200 &&
        bouncedHigh &&
        rNow < 54 &&
        rNow < r1 &&
        prevCandle.close >= e20Prev &&
        c.close < e20 &&
        c.close < c.open;

      if (longSetup) {
        out[i] = {
          symbol,
          side: "LONG",
          strategy: this.name,
          reason: `Uptrend pullback reclaim EMA20, RSI=${rNow.toFixed(1)}, ADX=${adxVal.toFixed(1)}`,
          signalPrice: c.close,
          slDistance: slDist,
          tpDistance: slDist * rr,
          stopLoss: c.close - slDist,
          takeProfit: c.close + slDist * rr,
          atr: a,
          timestamp: c.timestamp,
        };
      } else if (shortSetup) {
        out[i] = {
          symbol,
          side: "SHORT",
          strategy: this.name,
          reason: `Downtrend rally reject EMA20, RSI=${rNow.toFixed(1)}, ADX=${adxVal.toFixed(1)}`,
          signalPrice: c.close,
          slDistance: slDist,
          tpDistance: slDist * rr,
          stopLoss: c.close + slDist,
          takeProfit: c.close - slDist * rr,
          atr: a,
          timestamp: c.timestamp,
        };
      }
    }

    return out;
  },
};

/**
 * Strategy 3: Low-Turnover Wide Donchian Trend ("donchian_trend_wide")
 * Specifically engineered to beat MEXC API fee + slippage drag on 1h charts:
 * - Wider 48h Donchian breakout (filters hourly noise & slashes overtrading)
 * - Macro Trend: EMA 50 / EMA 200 + Volatility expansion (ATR > 0.9x SMA50, ADX >= 22)
 * - Confirmation: RSI momentum (>55 long / <45 short) + close beyond channel
 * - Risk: Wide 2.5x ATR Stop (makes 0.18% friction < 6% of 1R) + 3.0R Take Profit
 */
export const donchianTrendWideStrategy: Strategy = {
  name: "donchian_trend_wide",
  description: "Low-turnover 48h Donchian trend breakout with EMA 50/200, ADX>=22, RSI momentum (SL 2.5 ATR, RR 3.0)",
  minBarsRequired: 220,
  generateSignals(symbol: string, candles: Candle[], risk: RiskConfig): Array<Signal | null> {
    const n = candles.length;
    const out: Array<Signal | null> = new Array(n).fill(null);
    if (n < this.minBarsRequired) return out;

    const closes = candles.map((c) => c.close);
    const ema50 = ema(closes, 50);
    const ema200 = ema(closes, 200);
    const atr14 = atr(candles, 14);
    const atrSma50 = validSma(atr14, 50);
    const adx14 = adx(candles, 14);
    const rsi14 = rsi(closes, 14);
    const dHigh48 = prevDonchianHigh(candles, 48);
    const dLow48 = prevDonchianLow(candles, 48);

    const atrMult = 2.5;
    const rr = 3.0;

    for (let i = this.minBarsRequired; i < n; i++) {
      const c = candles[i]!;
      if (!isEntrySessionAllowed(symbol, c.timestamp + ONE_HOUR_MS, risk.tradfiWeekendFilter)) continue;

      const e50 = ema50[i];
      const e200 = ema200[i];
      const a = atr14[i];
      const aMean = atrSma50[i];
      const adxVal = adx14[i];
      const r = rsi14[i];
      const dh = dHigh48[i];
      const dl = dLow48[i];

      if (
        e50 === null || e50 === undefined ||
        e200 === null || e200 === undefined ||
        a === null || a === undefined || a <= 0 ||
        aMean === null || aMean === undefined || aMean <= 0 ||
        adxVal === null || adxVal === undefined ||
        r === null || r === undefined ||
        dh === null || dh === undefined ||
        dl === null || dl === undefined
      ) {
        continue;
      }

      if (adxVal < 22) continue;
      if (a < 0.9 * aMean || a > 3.2 * aMean) continue;

      const slDist = atrMult * a;

      if (c.close > e200 && e50 > e200 && c.close > dh && r > 55) {
        out[i] = {
          symbol,
          side: "LONG",
          strategy: this.name,
          reason: `48h Breakout, EMA50>200, ADX=${adxVal.toFixed(1)}, RSI=${r.toFixed(1)}`,
          signalPrice: c.close,
          slDistance: slDist,
          tpDistance: slDist * rr,
          stopLoss: c.close - slDist,
          takeProfit: c.close + slDist * rr,
          atr: a,
          timestamp: c.timestamp,
        };
      } else if (c.close < e200 && e50 < e200 && c.close < dl && r < 45) {
        out[i] = {
          symbol,
          side: "SHORT",
          strategy: this.name,
          reason: `48h Breakdown, EMA50<200, ADX=${adxVal.toFixed(1)}, RSI=${r.toFixed(1)}`,
          signalPrice: c.close,
          slDistance: slDist,
          tpDistance: slDist * rr,
          stopLoss: c.close + slDist,
          takeProfit: c.close - slDist * rr,
          atr: a,
          timestamp: c.timestamp,
        };
      }
    }

    return out;
  },
};

/**
 * Strategy 4: CTA Uncapped Trailing Trend ("cta_trailing_trend")
 * Textbook low-turnover CTA trend-following adapted to 1h bars:
 * - Macro Trend: EMA 100 / EMA 400 (~4d / ~16.6d on 1h bars)
 * - Volatility Filter: ADX(14) >= 20 & ATR not in extreme flash spike
 * - Entry Trigger: 96h (4-day) Donchian breakout (slashes fee-burning hourly chop)
 * - Exits: Initial 3.0x ATR Stop Loss + UNCAPPED 3.5x ATR Chandelier Trailing Stop
 *   (captures fat-tail trends instead of capping winners at fixed 2R-3R)
 */
export const ctaTrailingTrendStrategy: Strategy = {
  name: "cta_trailing_trend",
  description: "Low-turnover 4-day (96h) Donchian breakout + EMA 100/400 + Uncapped 3.5x ATR Chandelier Trailing Stop",
  minBarsRequired: 410,
  generateSignals(symbol: string, candles: Candle[], risk: RiskConfig): Array<Signal | null> {
    const n = candles.length;
    const out: Array<Signal | null> = new Array(n).fill(null);
    if (n < this.minBarsRequired) return out;

    const closes = candles.map((c) => c.close);
    const ema100 = ema(closes, 100);
    const ema400 = ema(closes, 400);
    const atr14 = atr(candles, 14);
    const atrSma50 = validSma(atr14, 50);
    const adx14 = adx(candles, 14);
    const dHigh96 = prevDonchianHigh(candles, 96);
    const dLow96 = prevDonchianLow(candles, 96);

    const initSlMult = 3.0;
    const trailMult = 3.5;

    for (let i = this.minBarsRequired; i < n; i++) {
      const c = candles[i]!;
      if (!isEntrySessionAllowed(symbol, c.timestamp + ONE_HOUR_MS, risk.tradfiWeekendFilter)) continue;

      const e100 = ema100[i];
      const e400 = ema400[i];
      const a = atr14[i];
      const aMean = atrSma50[i];
      const adxVal = adx14[i];
      const dh = dHigh96[i];
      const dl = dLow96[i];

      if (
        e100 === null || e100 === undefined ||
        e400 === null || e400 === undefined ||
        a === null || a === undefined || a <= 0 ||
        aMean === null || aMean === undefined || aMean <= 0 ||
        adxVal === null || adxVal === undefined ||
        dh === null || dh === undefined ||
        dl === null || dl === undefined
      ) {
        continue;
      }

      if (adxVal < 20) continue;
      if (a > 3.5 * aMean) continue;

      const slDist = initSlMult * a;

      if (c.close > e400 && e100 > e400 && c.close > dh) {
        out[i] = {
          symbol,
          side: "LONG",
          strategy: this.name,
          reason: `96h Breakout, EMA100>400, ADX=${adxVal.toFixed(1)}, Trail=${trailMult}xATR`,
          signalPrice: c.close,
          slDistance: slDist,
          tpDistance: 0, // Uncapped: managed by Chandelier Trailing Stop
          stopLoss: c.close - slDist,
          takeProfit: 0,
          trailingAtrMult: trailMult,
          atr: a,
          timestamp: c.timestamp,
        };
      } else if (c.close < e400 && e100 < e400 && c.close < dl) {
        out[i] = {
          symbol,
          side: "SHORT",
          strategy: this.name,
          reason: `96h Breakdown, EMA100<400, ADX=${adxVal.toFixed(1)}, Trail=${trailMult}xATR`,
          signalPrice: c.close,
          slDistance: slDist,
          tpDistance: 0,
          stopLoss: c.close + slDist,
          takeProfit: 0,
          trailingAtrMult: trailMult,
          atr: a,
          timestamp: c.timestamp,
        };
      }
    }

    return out;
  },
};

/**
 * Strategy 5: Textbook 4h-Resampled CTA Turtle Trend ("turtle_4h_trend")
 * Resamples the 1h feed causally into 4h bars (evaluated ONLY at completed 4h boundaries:
 * 00:00, 04:00, 08:00, 12:00, 16:00, 20:00 UTC) so the bot still runs on the 1h loop
 * while eliminating 1h noise and slashing MEXC API fee drag by ~75%.
 * - Textbook Turtle parameters (zero curve-fitting): 55-bar 4h breakout (~9 days),
 *   macro filter EMA(100) on 4h (~16.6 days), fresh breakout crossover (no instant re-entry spam),
 *   Initial SL = 2.5x 4h-ATR, Uncapped Chandelier Trailing Stop = 3.0x 4h-ATR.
 */
export const turtle4hTrendStrategy: Strategy = {
  name: "turtle_4h_trend",
  description: "Textbook 4h-resampled CTA Turtle breakout (55-bar 4h channel, EMA100 4h, 2.5x/3.0x 4h-ATR trailing stop)",
  minBarsRequired: 440,
  generateSignals(symbol: string, candles: Candle[], risk: RiskConfig): Array<Signal | null> {
    const n = candles.length;
    const out: Array<Signal | null> = new Array(n).fill(null);
    if (n < this.minBarsRequired) return out;

    // Causally build completed 4h bars mapped to the 1h index that completes each 4h bucket
    const bars4h: Candle[] = [];
    const bar4hEndIdx: number[] = [];

    let bucketStart = -1;
    let cur: Candle | null = null;
    for (let i = 0; i < n; i++) {
      const c = candles[i]!;
      const bStart = Math.floor(c.timestamp / (4 * 3_600_000)) * (4 * 3_600_000);
      if (bStart !== bucketStart) {
        if (cur !== null && i > 0) {
          bars4h.push(cur);
          bar4hEndIdx.push(i - 1);
        }
        bucketStart = bStart;
        cur = {
          timestamp: bStart,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume,
        };
      } else if (cur !== null) {
        if (c.high > cur.high) cur.high = c.high;
        if (c.low < cur.low) cur.low = c.low;
        cur.close = c.close;
        cur.volume += c.volume;
      }
      // If this 1h bar is the 4th hour of the 4h bucket (hour % 4 === 3), it completes the bucket right now
      const utcHour = new Date(c.timestamp).getUTCHours();
      if (cur !== null && utcHour % 4 === 3) {
        bars4h.push(cur);
        bar4hEndIdx.push(i);
        cur = null;
        bucketStart = -1;
      }
    }

    if (bars4h.length < 110) return out;

    const closes4h = bars4h.map((b) => b.close);
    const ema100 = ema(closes4h, 100);
    const atr14 = atr(bars4h, 14);
    const dHigh55 = prevDonchianHigh(bars4h, 55);
    const dLow55 = prevDonchianLow(bars4h, 55);

    const initSlMult = 2.5;
    const trailMult = 3.0;

    for (let j = 101; j < bars4h.length; j++) {
      const b = bars4h[j]!;
      const prevB = bars4h[j - 1]!;
      const idx1h = bar4hEndIdx[j]!;
      const c1h = candles[idx1h]!;

      if (!isEntrySessionAllowed(symbol, c1h.timestamp + ONE_HOUR_MS, risk.tradfiWeekendFilter)) continue;

      const e100 = ema100[j];
      const a = atr14[j];
      const dh = dHigh55[j];
      const dl = dLow55[j];
      const prevDh = dHigh55[j - 1];
      const prevDl = dLow55[j - 1];

      if (
        e100 === null || e100 === undefined ||
        a === null || a === undefined || a <= 0 ||
        dh === null || dh === undefined ||
        dl === null || dl === undefined ||
        prevDh === null || prevDh === undefined ||
        prevDl === null || prevDl === undefined
      ) {
        continue;
      }

      const slDist = initSlMult * a;

      // Fresh breakout only (previous 4h close was inside channel) -> avoids repeated re-entry chop
      const freshLong = b.close > e100 && b.close > dh && prevB.close <= prevDh;
      const freshShort = b.close < e100 && b.close < dl && prevB.close >= prevDl;

      if (freshLong) {
        out[idx1h] = {
          symbol,
          side: "LONG",
          strategy: this.name,
          reason: `4h Turtle 55-bar Fresh Breakout, Close>EMA100(4h), Trail=${trailMult}xATR4h`,
          signalPrice: c1h.close,
          slDistance: slDist,
          tpDistance: 0,
          stopLoss: c1h.close - slDist,
          takeProfit: 0,
          trailingAtrMult: trailMult,
          atr: a,
          timestamp: c1h.timestamp,
        };
      } else if (freshShort) {
        out[idx1h] = {
          symbol,
          side: "SHORT",
          strategy: this.name,
          reason: `4h Turtle 55-bar Fresh Breakdown, Close<EMA100(4h), Trail=${trailMult}xATR4h`,
          signalPrice: c1h.close,
          slDistance: slDist,
          tpDistance: 0,
          stopLoss: c1h.close + slDist,
          takeProfit: 0,
          trailingAtrMult: trailMult,
          atr: a,
          timestamp: c1h.timestamp,
        };
      }
    }

    return out;
  },
};

/**
 * Strategy 6: Active 15m Intraday Momentum ("intraday_15m_momentum")
 * - Runs directly on 15m closed candles for faster intraday signals
 * - EMA 20 / EMA 50 alignment + RSI(14) momentum + 8-bar (2h) Donchian breakout
 * - Risk: 1.8x ATR stop loss, 3.6x ATR take profit (1:2.0 RR), 2.0x ATR trailing lock
 */
export const intraday15mMomentumStrategy: Strategy = {
  name: "intraday_15m_momentum",
  description: "Intradiária 15m ativa: EMA 20/50 + RSI momentum + rompimento 8 velas (2h), SL 1.8 ATR, RR 2.0",
  minBarsRequired: 60,
  timeframe: "Min15",
  generateSignals(symbol: string, candles: Candle[], risk: RiskConfig): Array<Signal | null> {
    const n = candles.length;
    const out: Array<Signal | null> = new Array(n).fill(null);
    if (n < this.minBarsRequired) return out;

    const closes = candles.map((c) => c.close);
    const e20 = ema(closes, 20);
    const e50 = ema(closes, 50);
    const r14 = rsi(closes, 14);
    const a14 = atr(candles, 14);
    const dHigh = prevDonchianHigh(candles, 8);
    const dLow = prevDonchianLow(candles, 8);

    for (let i = 51; i < n; i++) {
      const c = candles[i]!;
      const fast = e20[i];
      const slow = e50[i];
      const rv = r14[i];
      const av = a14[i];
      const hi = dHigh[i];
      const lo = dLow[i];

      if (
        fast === null || fast === undefined ||
        slow === null || slow === undefined ||
        rv === null || rv === undefined ||
        av === null || av === undefined || av <= 0 ||
        hi === null || hi === undefined ||
        lo === null || lo === undefined
      ) {
        continue;
      }
      if (!isEntrySessionAllowed(symbol, c.timestamp, risk.tradfiWeekendFilter)) continue;

      const slDist = 1.8 * av;
      const tpDist = 3.6 * av;
      if (c.close > fast && fast > slow && rv >= 52 && rv <= 78 && c.close > hi) {
        out[i] = {
          symbol,
          side: "LONG",
          strategy: this.name,
          reason: `15m Momentum Breakout (EMA20>EMA50, RSI=${rv.toFixed(1)}, RR=2.0)`,
          signalPrice: c.close,
          slDistance: slDist,
          tpDistance: tpDist,
          stopLoss: c.close - slDist,
          takeProfit: c.close + tpDist,
          trailingAtrMult: 2.0,
          atr: av,
          timestamp: c.timestamp,
        };
      } else if (c.close < fast && fast < slow && rv <= 48 && rv >= 22 && c.close < lo) {
        out[i] = {
          symbol,
          side: "SHORT",
          strategy: this.name,
          reason: `15m Momentum Breakdown (EMA20<EMA50, RSI=${rv.toFixed(1)}, RR=2.0)`,
          signalPrice: c.close,
          slDistance: slDist,
          tpDistance: tpDist,
          stopLoss: c.close + slDist,
          takeProfit: c.close - tpDist,
          trailingAtrMult: 2.0,
          atr: av,
          timestamp: c.timestamp,
        };
      }
    }

    return out;
  },
};

function generateScalpSignals(params: {
  symbol: string;
  candles: Candle[];
  risk: RiskConfig;
  strategyName: string;
  label: string;
  minBars: number;
  fastEma: number;
  slowEma: number;
  rsiPeriod: number;
  donchianBars: number;
  rsiLongMin: number;
  rsiShortMax: number;
  slAtrMult: number;
  minSlPct: number;
  trailAtrMult: number;
}): Array<Signal | null> {
  const { candles, risk } = params;
  const n = candles.length;
  const out: Array<Signal | null> = new Array(n).fill(null);
  if (n < params.minBars) return out;

  const closes = candles.map((c) => c.close);
  const eFast = ema(closes, params.fastEma);
  const eSlow = ema(closes, params.slowEma);
  const rArr = rsi(closes, params.rsiPeriod);
  const a14 = atr(candles, 14);
  const adx14 = adx(candles, 14);
  const dHigh = prevDonchianHigh(candles, params.donchianBars);
  const dLow = prevDonchianLow(candles, params.donchianBars);

  for (let i = Math.max(params.slowEma, params.rsiPeriod, 14); i < n; i++) {
    const c = candles[i]!;
    const fast = eFast[i];
    const slow = eSlow[i];
    const rv = rArr[i];
    const av = a14[i];
    const hi = dHigh[i];
    const lo = dLow[i];

    if (
      fast === null || fast === undefined ||
      slow === null || slow === undefined ||
      rv === null || rv === undefined ||
      av === null || av === undefined || av <= 0 ||
      hi === null || hi === undefined ||
      lo === null || lo === undefined
    ) {
      continue;
    }
    if (!isEntrySessionAllowed(params.symbol, c.timestamp, risk.tradfiWeekendFilter)) continue;
    const adxV = adx14[i];
    if (adxV === null || adxV === undefined || adxV < 20) continue; // anti-chop filter

    const slDist = Math.max(params.slAtrMult * av, c.close * params.minSlPct, 0.5 * av);
    const tpDist = slDist * 2.0;

    if (c.close > fast && fast > slow && rv >= params.rsiLongMin && rv <= 80 && c.close > hi) {
      out[i] = {
        symbol: params.symbol,
        side: "LONG",
        strategy: params.strategyName,
        reason: `${params.label} Breakout (EMA${params.fastEma}>${params.slowEma}, RSI=${rv.toFixed(1)}, RR=2.0)`,
        signalPrice: c.close,
        slDistance: slDist,
        tpDistance: tpDist,
        stopLoss: c.close - slDist,
        takeProfit: c.close + tpDist,
        trailingAtrMult: params.trailAtrMult,
        atr: av,
        timestamp: c.timestamp,
      };
    } else if (c.close < fast && fast < slow && rv <= params.rsiShortMax && rv >= 20 && c.close < lo) {
      out[i] = {
        symbol: params.symbol,
        side: "SHORT",
        strategy: params.strategyName,
        reason: `${params.label} Breakdown (EMA${params.fastEma}<${params.slowEma}, RSI=${rv.toFixed(1)}, RR=2.0)`,
        signalPrice: c.close,
        slDistance: slDist,
        tpDistance: tpDist,
        stopLoss: c.close + slDist,
        takeProfit: c.close - tpDist,
        trailingAtrMult: params.trailAtrMult,
        atr: av,
        timestamp: c.timestamp,
      };
    }
  }

  return out;
}

/**
 * Strategy 7: Active 5m Scalp Momentum ("scalp_5m_momentum")
 * - Runs on 5-minute closed candles (~every 5m check)
 */
export const scalp5mMomentumStrategy: Strategy = {
  name: "scalp_5m_momentum",
  description: "Scalp 5m ativo: EMA 9/21 + RSI momentum + rompimento 5 velas, SL 1.6 ATR, RR 2.0",
  minBarsRequired: 40,
  timeframe: "Min5",
  generateSignals(symbol: string, candles: Candle[], risk: RiskConfig): Array<Signal | null> {
    return generateScalpSignals({
      symbol,
      candles,
      risk,
      strategyName: this.name,
      label: "5m Scalp",
      minBars: this.minBarsRequired,
      fastEma: 9,
      slowEma: 21,
      rsiPeriod: 14,
      donchianBars: 5,
      rsiLongMin: 51,
      rsiShortMax: 49,
      slAtrMult: 1.6,
      minSlPct: 0.003,
      trailAtrMult: 1.8,
    });
  },
};

/**
 * Strategy 8: Ultra-Active 1m Scalp ("scalp_1m_active")
 * - Evaluates every closed 1-minute candle synced with the 60s Cloud cycle
 */
export const scalp1mActiveStrategy: Strategy = {
  name: "scalp_1m_active",
  description: "Scalp 1m minuto-a-minuto: EMA 5/15 + RSI 10 + rompimento rápido 3 velas (ideal p/ testar Paper ativo)",
  minBarsRequired: 30,
  timeframe: "Min1",
  generateSignals(symbol: string, candles: Candle[], risk: RiskConfig): Array<Signal | null> {
    return generateScalpSignals({
      symbol,
      candles,
      risk,
      strategyName: this.name,
      label: "1m Active",
      minBars: this.minBarsRequired,
      fastEma: 5,
      slowEma: 15,
      rsiPeriod: 10,
      donchianBars: 3,
      rsiLongMin: 50,
      rsiShortMax: 50,
      slAtrMult: 1.5,
      minSlPct: 0.0025,
      trailAtrMult: 1.6,
    });
  },
};

/** Shared builder for the new causal strategies. */
function mkSignal(
  symbol: string,
  name: string,
  side: "LONG" | "SHORT",
  reason: string,
  c: Candle,
  av: number,
  slMult: number,
  rr: number,
  trailMult: number
): Signal {
  const slDist = Math.max(slMult * av, 0.5 * av);
  const tpDist = slDist * rr;
  const dir = side === "LONG" ? 1 : -1;
  return {
    symbol,
    side,
    strategy: name,
    reason,
    signalPrice: c.close,
    slDistance: slDist,
    tpDistance: tpDist,
    stopLoss: c.close - dir * slDist,
    takeProfit: c.close + dir * tpDist,
    trailingAtrMult: trailMult,
    atr: av,
    timestamp: c.timestamp,
  };
}

/** Crypto volatility-trend (1h): EMA 20/100 trend + ADX + Donchian 24 breakout with ATR expansion. */
export const cryptoVolTrendStrategy: Strategy = {
  name: "crypto_vol_trend",
  description: "Tendência com volatilidade 1h: EMA 20/100 + ADX>=22 + rompimento 24 velas, SL 2 ATR, RR 2.0",
  minBarsRequired: 130,
  timeframe: "Min60",
  generateSignals(symbol, candles, risk) {
    const n = candles.length;
    const out: Array<Signal | null> = new Array(n).fill(null);
    if (n < this.minBarsRequired) return out;
    const closes = candles.map((c) => c.close);
    const e20 = ema(closes, 20);
    const e100 = ema(closes, 100);
    const a = atr(candles, 14);
    const ad = adx(candles, 14);
    const hi = prevDonchianHigh(candles, 24);
    const lo = prevDonchianLow(candles, 24);
    for (let i = 101; i < n; i++) {
      const c = candles[i]!;
      const f = e20[i], s = e100[i], av = a[i], adv = ad[i], h = hi[i], l = lo[i];
      if (f == null || s == null || av == null || av <= 0 || adv == null || h == null || l == null) continue;
      if (!isEntrySessionAllowed(symbol, c.timestamp, risk.tradfiWeekendFilter)) continue;
      if (adv < 22) continue;
      if (c.close > f && f > s && c.close > h) {
        out[i] = mkSignal(symbol, this.name, "LONG", `Vol-Trend breakout (ADX=${adv.toFixed(0)})`, c, av, 2.0, 2.0, 2.5);
      } else if (c.close < f && f < s && c.close < l) {
        out[i] = mkSignal(symbol, this.name, "SHORT", `Vol-Trend breakdown (ADX=${adv.toFixed(0)})`, c, av, 2.0, 2.0, 2.5);
      }
    }
    return out;
  },
};

/** Dual momentum (1h): absolute (24h ROC sign) + relative (EMA50 slope agreement), RSI confirmation. */
export const dualMomentumStrategy: Strategy = {
  name: "dual_momentum",
  description: "Momentum duplo 1h: ROC 24h + inclinação EMA50 + RSI, SL 2 ATR, RR 2.0",
  minBarsRequired: 80,
  timeframe: "Min60",
  generateSignals(symbol, candles, risk) {
    const n = candles.length;
    const out: Array<Signal | null> = new Array(n).fill(null);
    if (n < this.minBarsRequired) return out;
    const closes = candles.map((c) => c.close);
    const e50 = ema(closes, 50);
    const r = rsi(closes, 14);
    const a = atr(candles, 14);
    const ad = adx(candles, 14);
    for (let i = 55; i < n; i++) {
      const c = candles[i]!;
      const e = e50[i], ePrev = e50[i - 5], rv = r[i], av = a[i], adv = ad[i];
      if (e == null || ePrev == null || rv == null || av == null || av <= 0 || adv == null) continue;
      if (!isEntrySessionAllowed(symbol, c.timestamp, risk.tradfiWeekendFilter)) continue;
      if (adv < 20) continue;
      const prev = closes[i - 24];
      if (prev === undefined || prev <= 0) continue;
      const roc = (c.close - prev) / prev;
      if (roc > 0.01 && e > ePrev && c.close > e && rv >= 55 && rv <= 75) {
        out[i] = mkSignal(symbol, this.name, "LONG", `Dual momentum (ROC24=${(roc * 100).toFixed(1)}%)`, c, av, 2.0, 2.0, 2.5);
      } else if (roc < -0.01 && e < ePrev && c.close < e && rv <= 45 && rv >= 25) {
        out[i] = mkSignal(symbol, this.name, "SHORT", `Dual momentum (ROC24=${(roc * 100).toFixed(1)}%)`, c, av, 2.0, 2.0, 2.5);
      }
    }
    return out;
  },
};

/** Mean reversion (15m): RSI(14) extremes in a low-ADX range, fade toward the 20-bar mean. */
export const meanReversionRsiStrategy: Strategy = {
  name: "mean_reversion_rsi",
  description: "Reversão à média 15m: RSI extremo em mercado lateral (ADX<20), SL 1.5 ATR, RR 1.6",
  minBarsRequired: 60,
  timeframe: "Min15",
  generateSignals(symbol, candles, risk) {
    const n = candles.length;
    const out: Array<Signal | null> = new Array(n).fill(null);
    if (n < this.minBarsRequired) return out;
    const closes = candles.map((c) => c.close);
    const r = rsi(closes, 14);
    const a = atr(candles, 14);
    const ad = adx(candles, 14);
    const mid = sma(closes, 20);
    for (let i = 30; i < n; i++) {
      const c = candles[i]!;
      const rv = r[i], av = a[i], adv = ad[i], m = mid[i];
      if (rv == null || av == null || av <= 0 || adv == null || m == null) continue;
      if (!isEntrySessionAllowed(symbol, c.timestamp, risk.tradfiWeekendFilter)) continue;
      if (adv >= 20) continue;
      if (rv <= 25 && c.close < m) {
        out[i] = mkSignal(symbol, this.name, "LONG", `Reversão RSI=${rv.toFixed(0)} (lateral)`, c, av, 1.5, 1.6, 0);
      } else if (rv >= 75 && c.close > m) {
        out[i] = mkSignal(symbol, this.name, "SHORT", `Reversão RSI=${rv.toFixed(0)} (lateral)`, c, av, 1.5, 1.6, 0);
      }
    }
    return out;
  },
};

/**
 * Strategy 12: Auto Regime Router ("auto_regime_router")
 * - Strictly causal routing across trending / ranging / high-volatility regimes:
 *   - HIGH_VOL (ATR > 2.4 * 50-bar ATR mean) -> stand aside (null)
 *   - TRENDING (ADX >= 22) -> forwards causal trend_atr_breakout signal
 *   - RANGING (ADX < 19) -> causal RSI(14) mean-reversion (<=28 LONG / >=72 SHORT)
 */
export const autoRegimeRouterStrategy: Strategy = {
  name: "auto_regime_router",
  description: "Auto-router causal de regime: Trend Breakout (ADX>=22), Mean-Reversion RSI (ADX<19), pausa em Alta Volatilidade",
  minBarsRequired: 220,
  timeframe: "Min60",
  generateSignals(symbol: string, candles: Candle[], risk: RiskConfig): Array<Signal | null> {
    const n = candles.length;
    const out: Array<Signal | null> = new Array(n).fill(null);
    if (n < this.minBarsRequired) return out;

    const closes = candles.map((c) => c.close);
    const trendSignals = trendAtrBreakoutStrategy.generateSignals(symbol, candles, risk);
    const adx14 = adx(candles, 14);
    const atr14 = atr(candles, 14);
    const atrSma50 = validSma(atr14, 50);
    const r14 = rsi(closes, 14);

    for (let i = this.minBarsRequired; i < n; i++) {
      const c = candles[i]!;
      if (!isEntrySessionAllowed(symbol, c.timestamp + ONE_HOUR_MS, risk.tradfiWeekendFilter)) continue;

      const adxVal = adx14[i];
      const a = atr14[i];
      const aMean = atrSma50[i];
      const rv = r14[i];
      if (
        adxVal === null || adxVal === undefined || !Number.isFinite(adxVal) ||
        a === null || a === undefined || a <= 0 ||
        aMean === null || aMean === undefined || aMean <= 0 ||
        rv === null || rv === undefined || !Number.isFinite(rv)
      ) {
        continue;
      }

      if (a > 2.4 * aMean) {
        continue; // HIGH_VOL protection
      }

      if (adxVal >= 22) {
        const ts = trendSignals[i];
        if (ts) {
          out[i] = {
            ...ts,
            strategy: this.name,
            reason: `[AUTO:TRENDING] ${ts.reason}`,
          };
        }
      } else if (adxVal < 19) {
        const slDist = 1.5 * a;
        const tpDist = 2.4 * a;
        if (rv <= 28) {
          out[i] = {
            symbol,
            side: "LONG",
            strategy: this.name,
            reason: `[AUTO:RANGING] RSI=${rv.toFixed(1)}, ADX=${adxVal.toFixed(1)}`,
            signalPrice: c.close,
            slDistance: slDist,
            tpDistance: tpDist,
            stopLoss: c.close - slDist,
            takeProfit: c.close + tpDist,
            atr: a,
            timestamp: c.timestamp,
          };
        } else if (rv >= 72) {
          out[i] = {
            symbol,
            side: "SHORT",
            strategy: this.name,
            reason: `[AUTO:RANGING] RSI=${rv.toFixed(1)}, ADX=${adxVal.toFixed(1)}`,
            signalPrice: c.close,
            slDistance: slDist,
            tpDistance: tpDist,
            stopLoss: c.close + slDist,
            takeProfit: c.close - tpDist,
            atr: a,
            timestamp: c.timestamp,
          };
        }
      }
    }

    return out;
  },
};

export const STRATEGIES: Record<string, Strategy> = {
  auto_regime_router: autoRegimeRouterStrategy,
  crypto_vol_trend: cryptoVolTrendStrategy,
  dual_momentum: dualMomentumStrategy,
  mean_reversion_rsi: meanReversionRsiStrategy,
  scalp_1m_active: scalp1mActiveStrategy,
  scalp_5m_momentum: scalp5mMomentumStrategy,
  intraday_15m_momentum: intraday15mMomentumStrategy,
  trend_atr_breakout: trendAtrBreakoutStrategy,
  trend_pullback: trendPullbackStrategy,
  donchian_trend_wide: donchianTrendWideStrategy,
  cta_trailing_trend: ctaTrailingTrendStrategy,
  turtle_4h_trend: turtle4hTrendStrategy,
  regime_hybrid: turtle4hTrendStrategy,
};

export function getStrategy(name: string): Strategy {
  const key = name.trim().toLowerCase();
  const strat = STRATEGIES[key];
  if (!strat) {
    throw new Error(
      `Unknown strategy "${name}". Available: ${Object.keys(STRATEGIES).join(", ")}`
    );
  }
  return strat;
}

export const PRIMARY_STRATEGIES: Strategy[] = [
  autoRegimeRouterStrategy,
  scalp1mActiveStrategy,
  scalp5mMomentumStrategy,
  intraday15mMomentumStrategy,
  trendAtrBreakoutStrategy,
  trendPullbackStrategy,
  donchianTrendWideStrategy,
  ctaTrailingTrendStrategy,
  turtle4hTrendStrategy,
  cryptoVolTrendStrategy,
  dualMomentumStrategy,
  meanReversionRsiStrategy,
];

export function listPrimaryStrategies(): Strategy[] {
  return [...PRIMARY_STRATEGIES];
}
