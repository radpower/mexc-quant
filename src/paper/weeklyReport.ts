import type { ClosedTrade, RiskConfig } from "../types.ts";

export interface DailyPnlEntry {
  date: string;
  pnl: number;
  trades: number;
}

const DAY_MS = 86_400_000;

export function utcDateKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Aggregates closed trades by UTC day (YYYY-MM-DD) for the last `days` days, ascending. */
export function computeDailyPnl(
  trades: ClosedTrade[],
  nowMs = Date.now(),
  days = 90
): DailyPnlEntry[] {
  const cutoff = nowMs - days * DAY_MS;
  const map = new Map<string, DailyPnlEntry>();
  for (const t of trades) {
    if (t.exitTime < cutoff) continue;
    const key = utcDateKey(t.exitTime);
    const e = map.get(key) ?? { date: key, pnl: 0, trades: 0 };
    e.pnl += t.netPnlUsdt;
    e.trades += 1;
    map.set(key, e);
  }
  return Array.from(map.values())
    .map((e) => ({ ...e, pnl: Math.round(e.pnl * 1e6) / 1e6 }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** ISO-8601 week key such as "2026-W50" (UTC). */
export function isoWeekKey(ms: number): string {
  const d = new Date(Date.UTC(new Date(ms).getUTCFullYear(), new Date(ms).getUTCMonth(), new Date(ms).getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((d.getTime() - yearStart) / DAY_MS + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** True on Sunday (UTC) from 18:00 onward. */
export function isWeeklyReportWindow(ms: number): boolean {
  const d = new Date(ms);
  return d.getUTCDay() === 0 && d.getUTCHours() >= 18;
}

export function shouldSendWeeklyReport(ms: number, lastSentKey: string): boolean {
  return isWeeklyReportWindow(ms) && lastSentKey !== isoWeekKey(ms);
}

/** True once per UTC day from 21:00 UTC onward. */
export function shouldSendDailyReport(nowMs: number, lastDateKey: string): boolean {
  const d = new Date(nowMs);
  return d.getUTCHours() >= 21 && lastDateKey !== utcDateKey(nowMs);
}

export interface WeeklySummary {
  weekKey: string;
  pnlUsdt: number;
  pnlPct: number;
  trades: number;
  wins: number;
  winRatePct: number;
}

/** Summary of trades closed in the 7 days ending at `nowMs`. */
export function computeWeeklySummary(
  trades: ClosedTrade[],
  initialCapital: number,
  nowMs = Date.now()
): WeeklySummary {
  const cutoff = nowMs - 7 * DAY_MS;
  const week = trades.filter((t) => t.exitTime >= cutoff && t.exitTime <= nowMs);
  const pnlUsdt = week.reduce((s, t) => s + t.netPnlUsdt, 0);
  const wins = week.filter((t) => t.netPnlUsdt > 0).length;
  return {
    weekKey: isoWeekKey(nowMs),
    pnlUsdt,
    pnlPct: initialCapital > 0 ? (pnlUsdt / initialCapital) * 100 : 0,
    trades: week.length,
    wins,
    winRatePct: week.length > 0 ? (wins / week.length) * 100 : 0,
  };
}

export function formatWeeklyReport(
  profileName: string,
  s: WeeklySummary,
  daysRunning: number,
  validationDays = 90
): string {
  const sign = (n: number) => (n >= 0 ? "+" : "");
  const d = Math.min(validationDays, Math.floor(daysRunning));
  const pct = Math.min(100, (daysRunning / validationDays) * 100);
  const filled = Math.round(pct / 10);
  const bar = "█".repeat(filled) + "░".repeat(10 - filled);
  const esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return [
    `📅 <b>Resumo Semanal · ${esc(profileName)}</b> (${s.weekKey})`,
    ``,
    `${s.pnlUsdt >= 0 ? "🟢" : "🔴"} PnL: <b>${sign(s.pnlUsdt)}${s.pnlUsdt.toFixed(2)} USDT</b> (${sign(s.pnlPct)}${s.pnlPct.toFixed(2)}%)`,
    `🎯 Win rate: <b>${s.winRatePct.toFixed(1)}%</b> (${s.wins}/${s.trades})`,
    `🔁 Trades: <b>${s.trades}</b>`,
    ``,
    `🧪 Validação ${validationDays}d: <b>${d}/${validationDays}</b> dias`,
    `${bar} ${pct.toFixed(0)}%`,
  ].join("\n");
}

export interface PerformanceReportData {
  period: "daily" | "weekly" | "snapshot";
  badgeLabel: string;
  profileName: string;
  strategyName: string;
  dateRange: string;
  initialCapital: number;
  equity: number;
  peakEquity: number;
  drawdownPct: number;
  netPnlUsdt: number;
  netPnlPct: number;
  trades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  profitFactor: number;
  expectancyR: number;
  feesPaidUsdt: number;
  feesSavedUsdt: number;
  feeMode: string;
  executionMode: string;
  equitySeries: Array<{ ts: number; equity: number }>;
  symbolAttribution: Array<{ symbol: string; pnl: number; trades: number; winRatePct: number }>;
  daysRunning: number;
  validationDays: number;
  regimes: Array<{ symbol: string; regime: string; trendDir: string }>;
  generatedAt: number;
}

/** Computes executive performance report data for Telegram PNG tearsheet / daily / weekly briefs. */
export function computePerformanceReportData(params: {
  period: "daily" | "weekly" | "snapshot";
  profileName: string;
  strategyName: string;
  risk: RiskConfig;
  equity: number;
  peakEquity: number;
  drawdownPct: number;
  daysRunning: number;
  startedAt: number;
  allClosed: ClosedTrade[];
  regimes?: Record<string, { regime: string; trendDir: string }>;
  nowMs?: number;
}): PerformanceReportData {
  const nowMs = params.nowMs ?? Date.now();
  const windowMs =
    params.period === "daily" ? DAY_MS : params.period === "weekly" ? 7 * DAY_MS : Infinity;
  const cutoff = windowMs === Infinity ? 0 : nowMs - windowMs;
  const scoped = params.allClosed.filter((t) => t.exitTime >= cutoff && t.exitTime <= nowMs);
  const wins = scoped.filter((t) => t.netPnlUsdt > 0);
  const losses = scoped.filter((t) => t.netPnlUsdt <= 0);
  const grossWin = wins.reduce((s, t) => s + t.netPnlUsdt, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.netPnlUsdt, 0));
  const profitFactor = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 99 : 0;
  const expectancyR =
    scoped.length > 0 ? scoped.reduce((s, t) => s + t.rMultiple, 0) / scoped.length : 0;

  const netPnlUsdt =
    params.period === "snapshot"
      ? params.equity - params.risk.initialCapital
      : scoped.reduce((s, t) => s + t.netPnlUsdt, 0);
  const baseCap = Math.max(1, params.risk.initialCapital);
  const netPnlPct = (netPnlUsdt / baseCap) * 100;

  const feesPaidUsdt = scoped.reduce((s, t) => s + t.feesUsdt, 0);
  const conservativeFees = scoped.reduce((s, t) => s + t.notional * 2 * 0.0006, 0);
  const feesSavedUsdt = Math.max(0, conservativeFees - feesPaidUsdt);

  const bySym = new Map<string, { pnl: number; trades: number; wins: number }>();
  for (const t of scoped) {
    const cur = bySym.get(t.symbol) ?? { pnl: 0, trades: 0, wins: 0 };
    cur.pnl += t.netPnlUsdt;
    cur.trades += 1;
    if (t.netPnlUsdt > 0) cur.wins += 1;
    bySym.set(t.symbol, cur);
  }
  const symbolAttribution = Array.from(bySym.entries())
    .map(([symbol, v]) => ({
      symbol,
      pnl: v.pnl,
      trades: v.trades,
      winRatePct: v.trades > 0 ? (v.wins / v.trades) * 100 : 0,
    }))
    .sort((a, b) => Math.abs(b.pnl) - Math.abs(a.pnl));

  const sortedAll = [...params.allClosed].sort((a, b) => a.exitTime - b.exitTime);
  const equitySeries: Array<{ ts: number; equity: number }> = [
    { ts: params.startedAt, equity: params.risk.initialCapital },
  ];
  let eq = params.risk.initialCapital;
  for (const t of sortedAll) {
    eq += t.netPnlUsdt;
    equitySeries.push({ ts: t.exitTime, equity: eq });
  }
  equitySeries.push({ ts: nowMs, equity: params.equity });

  const badgeLabel =
    params.period === "weekly"
      ? "WEEKLY EXECUTIVE REPORT"
      : params.period === "daily"
        ? "DAILY BRIEF"
        : "LIVE TEARSHEET";
  const rangeStart = utcDateKey(windowMs === Infinity ? params.startedAt : cutoff);
  const rangeEnd = utcDateKey(nowMs);

  return {
    period: params.period,
    badgeLabel,
    profileName: params.profileName,
    strategyName: params.strategyName,
    dateRange: `${rangeStart} -> ${rangeEnd}`,
    initialCapital: params.risk.initialCapital,
    equity: params.equity,
    peakEquity: params.peakEquity,
    drawdownPct: params.drawdownPct,
    netPnlUsdt,
    netPnlPct,
    trades: scoped.length,
    wins: wins.length,
    losses: losses.length,
    winRatePct: scoped.length > 0 ? (wins.length / scoped.length) * 100 : 0,
    profitFactor,
    expectancyR,
    feesPaidUsdt,
    feesSavedUsdt,
    feeMode: params.risk.feeMode ?? "mexc_auto",
    executionMode: params.risk.orderExecutionMode ?? "taker_market",
    equitySeries,
    symbolAttribution,
    daysRunning: params.daysRunning,
    validationDays: 90,
    regimes: Object.entries(params.regimes ?? {}).map(([symbol, info]) => ({
      symbol,
      regime: info.regime,
      trendDir: info.trendDir,
    })),
    generatedAt: nowMs,
  };
}
