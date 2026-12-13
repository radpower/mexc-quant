import { atr as atrSeries, ema, rsi as rsiSeries } from "../indicators/technical.ts";
import type { LiveTicker } from "../exchange/mexcPublic.ts";
import type { Candle, DeskReport, DeskVerdict, RiskConfig } from "../types.ts";
import { detectMarketRegime } from "./regime.ts";

function last(arr: Array<number | null>): number | null {
  for (let i = arr.length - 1; i >= 0; i--) {
    const v = arr[i];
    if (v !== null && v !== undefined && Number.isFinite(v)) return v;
  }
  return null;
}

/** Bull-vs-Bear debate + risk judge for one symbol, from closed candles and a live ticker. */
export function evaluateQuantDesk(
  symbol: string,
  candles: Candle[],
  ticker: LiveTicker | undefined,
  risk: RiskConfig,
  effectiveTakerFee: number
): DeskReport {
  const now = Date.now();
  const closes = candles.map((c) => c.close);
  const price = ticker?.lastPrice || closes[closes.length - 1] || 0;
  const reg = detectMarketRegime(candles);
  const atr = last(atrSeries(candles, 14)) ?? 0;
  const rsi = last(rsiSeries(closes, 14));
  const e20 = last(ema(closes, 20));
  const e50 = last(ema(closes, 50));

  const bull: string[] = [];
  const bear: string[] = [];
  if (e20 !== null && price > e20) bull.push("Preço acima da EMA20");
  else if (e20 !== null) bear.push("Preço abaixo da EMA20");
  if (e50 !== null && price > e50) bull.push("Preço acima da EMA50");
  else if (e50 !== null) bear.push("Preço abaixo da EMA50");
  if (reg.trendDir === "UP") bull.push(`Estrutura de tendência de alta (ADX ${reg.adx.toFixed(0)})`);
  if (reg.trendDir === "DOWN") bear.push(`Estrutura de tendência de baixa (ADX ${reg.adx.toFixed(0)})`);
  if (rsi !== null) {
    if (rsi >= 55 && rsi < 72) bull.push(`RSI ${rsi.toFixed(0)} com momentum`);
    else if (rsi >= 72) bear.push(`RSI ${rsi.toFixed(0)} sobrecomprado`);
    else if (rsi <= 45 && rsi > 28) bear.push(`RSI ${rsi.toFixed(0)} fraco`);
    else if (rsi <= 28) bull.push(`RSI ${rsi.toFixed(0)} sobrevendido`);
  }
  if (ticker && ticker.fundingRate > 0.0003) bear.push("Funding elevado (longs sobrelotados)");
  if (ticker && ticker.fundingRate < -0.0003) bull.push("Funding negativo (shorts sobrelotados)");
  if (ticker && ticker.spreadPct > risk.maxAllowedSpreadPct) bear.push(`Spread alto (${ticker.spreadPct.toFixed(3)}%)`);
  if (reg.regime === "HIGH_VOL") bear.push("Volatilidade elevada — risco de whipsaw");
  if (reg.regime === "RANGING") bear.push("Mercado lateral — tendência pouco fiável");

  const side: "LONG" | "SHORT" = bull.length >= bear.length ? "LONG" : "SHORT";
  const slDist = Math.max(atr * 1.5, price * 0.001);
  const dir = side === "LONG" ? 1 : -1;
  const entry = price;
  const stopLoss = entry - dir * slDist;
  const target1 = entry + dir * slDist * 1.0;
  const target2 = entry + dir * slDist * 2.0;
  const rr = slDist > 0 ? Math.abs(target2 - entry) / slDist : 0;

  const roundTripPct = 2 * (effectiveTakerFee + risk.slippageRate) * 100;
  const t2Pct = entry > 0 ? (Math.abs(target2 - entry) / entry) * 100 : 0;

  const edge = Math.abs(bull.length - bear.length);
  let verdict: DeskVerdict;
  let note: string;
  if (price <= 0 || candles.length < 30) {
    verdict = "NO_GO";
    note = "Dados insuficientes para decidir.";
  } else if (t2Pct < 4 * roundTripPct) {
    verdict = "NO_GO";
    note = `Custos (${roundTripPct.toFixed(3)}%) consomem demasiado do alvo (${t2Pct.toFixed(2)}%).`;
  } else if (reg.regime === "HIGH_VOL" || edge < 2) {
    verdict = edge >= 1 && reg.regime !== "RANGING" ? "GO_SMALLER" : "NO_GO";
    note =
      verdict === "GO_SMALLER"
        ? "Vantagem fraca/volatilidade alta: reduzir o tamanho."
        : "Sem vantagem clara — ficar de fora.";
  } else {
    verdict = reg.regime === "RANGING" ? "GO_SMALLER" : "GO";
    note = verdict === "GO" ? "Contexto alinhado; risco aceitável." : "Mercado lateral: tamanho reduzido.";
  }

  const confidence = Math.max(
    0,
    Math.min(100, Math.round(30 + edge * 12 + (reg.regime === "TRENDING" ? 15 : 0) - (reg.regime === "HIGH_VOL" ? 15 : 0)))
  );

  return {
    symbol,
    updatedAt: now,
    price,
    regime: reg.regime,
    adx: reg.adx,
    trendDir: reg.trendDir,
    verdict,
    confidence: verdict === "NO_GO" ? Math.min(confidence, 40) : confidence,
    entry,
    stopLoss,
    target1,
    target2,
    rrRatio: rr,
    bullPoints: bull,
    bearPoints: bear,
    judgeNote: `${side === "LONG" ? "Viés LONG" : "Viés SHORT"} · ${note}`,
  };
}
