import { classifyAsset } from "../config.ts";
import type { Candle, RiskConfig, Signal } from "../types.ts";

export interface Strategy {
  readonly name: string;
  readonly description: string;
  readonly minBarsRequired: number;
  readonly timeframe?: "Min1" | "Min5" | "Min15" | "Min60";
  /**
   * Computes causal signals for every bar index `i` (using ONLY candles `0..i`).
   * Returning `Signal | null` at index `i` means: at the close of bar `i`, enter on bar `i+1` open.
   */
  generateSignals(symbol: string, candles: Candle[], risk: RiskConfig): Array<Signal | null>;
}

/**
 * Checks whether a timestamp (UTC ms) falls inside the TradFi illiquid weekend window:
 * Friday 21:00 UTC through Sunday 23:00 UTC.
 */
export function isTradfiWeekendClosed(timestampMs: number): boolean {
  const d = new Date(timestampMs);
  const day = d.getUTCDay(); // 0 = Sun, 5 = Fri, 6 = Sat
  const hour = d.getUTCHours();
  if (day === 6) return true;
  if (day === 5 && hour >= 21) return true;
  if (day === 0 && hour < 23) return true;
  return false;
}

export function isEntrySessionAllowed(
  symbol: string,
  timestampMs: number,
  tradfiWeekendFilter: boolean
): boolean {
  if (!tradfiWeekendFilter) return true;
  if (classifyAsset(symbol) === "crypto") return true;
  return !isTradfiWeekendClosed(timestampMs);
}
