import type { ClosedTrade } from "../types.ts";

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
