import type { ClosedTrade, TradeAutopsySummary } from "../types.ts";

/**
 * Analyzes closed trades using Maximum Favorable Excursion (MFE) and Maximum Adverse
 * Excursion (MAE) in R-multiples to diagnose profit give-back, stop placement, and hold times.
 */
export function computeTradeAutopsy(trades: ClosedTrade[]): TradeAutopsySummary {
  const n = trades.length;
  if (n === 0) {
    return {
      sampleSize: 0,
      avgMfeR: 0,
      avgMaeR: 0,
      captureEfficiencyPct: 0,
      lossesThatWereGreenPct: 0,
      avgHoldHours: 0,
      insights: {
        en: ["No closed trades yet. Run a few Paper cycles or a backtest to unlock MFE/MAE autopsy."],
        pt: ["Ainda não existem trades fechados. Executa alguns ciclos Paper ou um backtest para desbloquear a autópsia MFE/MAE."],
      },
    };
  }

  let sumMfe = 0;
  let sumMae = 0;
  let sumHoldMs = 0;
  let totalFavorableR = 0;
  let totalRealizedR = 0;
  let greenTurnedLoss = 0;

  const losses = trades.filter((t) => t.netPnlUsdt < 0);

  for (const t of trades) {
    const mfeR = t.mfeR !== undefined && Number.isFinite(t.mfeR)
      ? Math.max(0, t.mfeR)
      : Math.max(0, t.rMultiple);
    const maeR = t.maeR !== undefined && Number.isFinite(t.maeR)
      ? Math.max(0, t.maeR)
      : t.netPnlUsdt < 0
        ? Math.abs(t.rMultiple)
        : 0;

    sumMfe += mfeR;
    sumMae += maeR;
    sumHoldMs += Math.max(0, t.exitTime - t.entryTime);

    if (mfeR > 0) {
      totalFavorableR += mfeR;
      totalRealizedR += Math.max(0, t.rMultiple);
    }

    if (t.netPnlUsdt < 0 && mfeR >= 0.8) {
      greenTurnedLoss += 1;
    }
  }

  const avgMfeR = sumMfe / n;
  const avgMaeR = sumMae / n;
  const avgHoldHours = sumHoldMs / n / 3_600_000;
  const captureEfficiencyPct =
    totalFavorableR > 0
      ? Math.min(100, Math.max(0, (totalRealizedR / totalFavorableR) * 100))
      : 0;
  const lossesThatWereGreenPct =
    losses.length > 0 ? (greenTurnedLoss / losses.length) * 100 : 0;

  const en: string[] = [];
  const pt: string[] = [];

  if (lossesThatWereGreenPct >= 25) {
    en.push(
      `${lossesThatWereGreenPct.toFixed(0)}% of losing trades reached >= +0.8R before reversing — consider tighter T1 partial or earlier breakeven.`
    );
    pt.push(
      `${lossesThatWereGreenPct.toFixed(0)}% das perdas chegaram a >= +0.8R antes de reverter — considera T1 parcial mais cedo ou breakeven mais rápido.`
    );
  }

  if (captureEfficiencyPct > 0 && captureEfficiencyPct < 45) {
    en.push(
      `Capture efficiency is ${captureEfficiencyPct.toFixed(0)}% (avg MFE +${avgMfeR.toFixed(2)}R). Trailing stop or T2 distance may be leaving profits on the table.`
    );
    pt.push(
      `Eficiência de captura de ${captureEfficiencyPct.toFixed(0)}% (MFE médio +${avgMfeR.toFixed(2)}R). O trailing stop ou T2 podem estar a devolver lucro.`
    );
  } else if (captureEfficiencyPct >= 65) {
    en.push(
      `Strong exit discipline: capturing ${captureEfficiencyPct.toFixed(0)}% of available MFE (+${avgMfeR.toFixed(2)}R avg peak).`
    );
    pt.push(
      `Boa disciplina de saída: capturas ${captureEfficiencyPct.toFixed(0)}% do MFE disponível (pico médio +${avgMfeR.toFixed(2)}R).`
    );
  }

  if (avgMaeR >= 0.85) {
    en.push(
      `Average MAE is ${avgMaeR.toFixed(2)}R — entries are experiencing heavy heat; check Don't Chase or entry timing.`
    );
    pt.push(
      `MAE médio de ${avgMaeR.toFixed(2)}R — as entradas estão a sofrer drawdown inicial elevado; revê o filtro de entrada.`
    );
  }

  if (avgHoldHours >= 36) {
    en.push(
      `Average hold duration is ${avgHoldHours.toFixed(1)}h — enabling Time-Stop (e.g. 24h-48h) can free stagnant capital.`
    );
    pt.push(
      `Duração média de ${avgHoldHours.toFixed(1)}h — ativar Time-Stop (ex: 24h-48h) ajuda a libertar capital estagnado.`
    );
  }

  if (en.length === 0) {
    en.push(
      `Balanced profile across ${n} trades: avg MFE +${avgMfeR.toFixed(2)}R, avg MAE -${avgMaeR.toFixed(2)}R, avg hold ${avgHoldHours.toFixed(1)}h.`
    );
    pt.push(
      `Perfil equilibrado em ${n} trades: MFE médio +${avgMfeR.toFixed(2)}R, MAE médio -${avgMaeR.toFixed(2)}R, duração média ${avgHoldHours.toFixed(1)}h.`
    );
  }

  return {
    sampleSize: n,
    avgMfeR,
    avgMaeR,
    captureEfficiencyPct,
    lossesThatWereGreenPct,
    avgHoldHours,
    insights: { en, pt },
  };
}
