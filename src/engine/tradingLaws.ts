import type { ClosedTrade, DeskVerdict, RiskConfig, Signal, TradingLawCheckResult } from "../types.ts";

export interface TradingLawContext {
  signal: Signal;
  risk: RiskConfig;
  nowMs: number;
  /** Closed trades, any order. */
  closedTrades: ClosedTrade[];
  /** Current live price used to measure "chasing". */
  livePrice: number;
  /** Effective taker fee rate for the symbol. */
  takerFee: number;
  /** Optional ATR% of the symbol vs its median (for vol_scaled sizing). */
  atrPct?: number;
  medianAtrPct?: number;
}

/**
 * Evaluates the trading laws. Outcome is strictly monotonic: a law can only keep
 * the multiplier or lower it (full -> smaller -> NO-GO); size is never raised above 1.0x.
 */
export function evaluateTradingLaws(ctx: TradingLawContext): TradingLawCheckResult {
  const { signal, risk, nowMs, closedTrades } = ctx;
  const reasons: string[] = [];
  let blocked = false;
  let mult = 1;

  const sorted = [...closedTrades].sort((a, b) => a.exitTime - b.exitTime);

  // Law 1: loss-streak cool-off
  if (risk.lossStreakCoolOff !== false) {
    const maxLosses = Math.max(1, risk.maxConsecutiveLosses ?? 3);
    const coolMs = Math.max(0, risk.coolOffMinutes ?? 45) * 60_000;
    let streak = 0;
    for (let i = sorted.length - 1; i >= 0 && sorted[i]!.netPnlUsdt <= 0; i--) streak++;
    const lastExit = sorted.length ? sorted[sorted.length - 1]!.exitTime : 0;
    if (streak >= maxLosses && nowMs - lastExit < coolMs) {
      blocked = true;
      reasons.push(
        `Cool-off: ${streak} perdas seguidas, aguarda ${Math.ceil((coolMs - (nowMs - lastExit)) / 60_000)} min.`
      );
    }
  }

  // Law 2: per-symbol cooldown after a stop-loss
  const symCoolMs = Math.max(0, risk.symbolCooldownMinutes ?? 15) * 60_000;
  if (symCoolMs > 0) {
    const lastSl = [...sorted]
      .reverse()
      .find((t) => t.symbol === signal.symbol && t.exitReason === "STOP_LOSS");
    if (lastSl && nowMs - lastSl.exitTime < symCoolMs) {
      blocked = true;
      reasons.push(`Cooldown ${signal.symbol} após Stop-Loss recente.`);
    }
  }

  // Law 3: don't chase (<= 1.0 ATR from signal price)
  if (signal.atr > 0 && ctx.livePrice > 0) {
    const dist = Math.abs(ctx.livePrice - signal.signalPrice);
    if (dist > 1.0 * signal.atr) {
      blocked = true;
      reasons.push(`Não perseguir: preço a ${(dist / signal.atr).toFixed(2)} ATR do sinal (máx 1.0).`);
    }
  }

  // Law 4: minimum stop distance (>= 0.5 ATR)
  if (signal.atr > 0 && signal.slDistance < 0.5 * signal.atr) {
    blocked = true;
    reasons.push(`Stop demasiado curto (${(signal.slDistance / signal.atr).toFixed(2)} ATR < 0.5).`);
  }

  // Law 5: minimum R:R >= 1.5 (only when a fixed TP exists)
  if (signal.tpDistance > 0 && signal.slDistance > 0) {
    const rr = signal.tpDistance / signal.slDistance;
    if (rr < 1.5) {
      blocked = true;
      reasons.push(`R:R ${rr.toFixed(2)} < 1.5.`);
    }
    // Law 6: cost-to-target EV gate
    const price = signal.signalPrice || ctx.livePrice;
    if (price > 0) {
      const tpPct = (signal.tpDistance / price) * 100;
      const roundTripPct = 2 * (ctx.takerFee + risk.slippageRate) * 100;
      if (tpPct < 4 * roundTripPct) {
        blocked = true;
        reasons.push(`Custos altos: alvo ${tpPct.toFixed(2)}% < 4x custo ${roundTripPct.toFixed(3)}%.`);
      }
    }
  }

  // Sizing modifiers (only ever <= 1.0)
  if (!blocked && risk.sizingMode === "vol_scaled" && ctx.atrPct && ctx.medianAtrPct && ctx.atrPct > 0) {
    const m = Math.min(1, ctx.medianAtrPct / ctx.atrPct);
    if (m < 1) {
      mult = Math.min(mult, Math.max(0.25, m));
      reasons.push(`Tamanho reduzido por volatilidade (${mult.toFixed(2)}x).`);
    }
  } else if (!blocked && risk.sizingMode === "quarter_kelly") {
    const recent = sorted.slice(-30);
    if (recent.length >= 10) {
      const wins = recent.filter((t) => t.netPnlUsdt > 0);
      const losses = recent.filter((t) => t.netPnlUsdt <= 0);
      const p = wins.length / recent.length;
      const avgW = wins.reduce((s, t) => s + t.netPnlUsdt, 0) / Math.max(1, wins.length);
      const avgL = Math.abs(losses.reduce((s, t) => s + t.netPnlUsdt, 0)) / Math.max(1, losses.length);
      const b = avgL > 0 ? avgW / avgL : 0;
      const kelly = b > 0 ? p - (1 - p) / b : 0;
      const m = Math.min(1, Math.max(0.25, kelly * 0.25 * 10));
      mult = Math.min(mult, m);
      reasons.push(`Quarter-Kelly: ${mult.toFixed(2)}x.`);
    }
  }

  const verdict: DeskVerdict = blocked ? "NO_GO" : mult < 1 ? "GO_SMALLER" : "GO";
  return { allowed: !blocked, sizeMultiplier: blocked ? 0 : Math.min(1, mult), verdict, reasons };
}
