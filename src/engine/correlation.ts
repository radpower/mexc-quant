import type { Candle, CorrelationMatrixResult } from "../types.ts";

function pearson(xs: number[], ys: number[]): number {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return 0;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += xs[i]!;
    sumY += ys[i]!;
  }
  const meanX = sumX / n;
  const meanY = sumY / n;
  let num = 0;
  let denX = 0;
  let denY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i]! - meanX;
    const dy = ys[i]! - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  const den = Math.sqrt(denX * denY);
  if (!Number.isFinite(den) || den <= 0) return 0;
  return Math.max(-1, Math.min(1, num / den));
}

/**
 * Computes pairwise Pearson correlation of candle log-returns across symbols
 * and highlights strongly correlated pairs (|r| >= 0.70).
 */
export function computeCorrelationMatrix(
  candlesBySymbol: Map<string, Candle[]>
): CorrelationMatrixResult {
  const symbols = Array.from(candlesBySymbol.keys()).sort();
  const nSym = symbols.length;
  if (nSym === 0) {
    return { symbols: [], matrix: [], highPairs: [], barsUsed: 0 };
  }

  // Build timestamp -> log-return map per symbol
  const retMaps = new Map<string, Map<number, number>>();
  for (const sym of symbols) {
    const candles = [...(candlesBySymbol.get(sym) ?? [])].sort((a, b) => a.timestamp - b.timestamp);
    const map = new Map<number, number>();
    for (let i = 1; i < candles.length; i++) {
      const prev = candles[i - 1]!.close;
      const cur = candles[i]!.close;
      if (prev > 0 && cur > 0) {
        map.set(candles[i]!.timestamp, Math.log(cur / prev));
      }
    }
    retMaps.set(sym, map);
  }

  const matrix: number[][] = Array.from({ length: nSym }, () => new Array(nSym).fill(0));
  const highPairs: Array<{ a: string; b: string; corr: number }> = [];
  let maxBarsUsed = 0;

  for (let i = 0; i < nSym; i++) {
    matrix[i]![i] = 1;
    const symA = symbols[i]!;
    const mapA = retMaps.get(symA)!;
    for (let j = i + 1; j < nSym; j++) {
      const symB = symbols[j]!;
      const mapB = retMaps.get(symB)!;
      const xs: number[] = [];
      const ys: number[] = [];
      for (const [ts, rA] of mapA.entries()) {
        const rB = mapB.get(ts);
        if (rB !== undefined) {
          xs.push(rA);
          ys.push(rB);
        }
      }
      if (xs.length > maxBarsUsed) maxBarsUsed = xs.length;
      const corr = Math.round(pearson(xs, ys) * 1000) / 1000;
      matrix[i]![j] = corr;
      matrix[j]![i] = corr;
      if (Math.abs(corr) >= 0.7 && xs.length >= 10) {
        highPairs.push({ a: symA, b: symB, corr });
      }
    }
  }

  highPairs.sort((p, q) => Math.abs(q.corr) - Math.abs(p.corr));

  return {
    symbols,
    matrix,
    highPairs,
    barsUsed: maxBarsUsed,
  };
}
