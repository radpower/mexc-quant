import assert from "node:assert/strict";
import test from "node:test";
import {
  computeDailyPnl,
  computeWeeklySummary,
  isoWeekKey,
  shouldSendWeeklyReport,
} from "../src/paper/weeklyReport.ts";
import type { ClosedTrade } from "../src/types.ts";

function trade(exitTime: number, net: number): ClosedTrade {
  return {
    id: String(exitTime),
    symbol: "BTC_USDT",
    side: "LONG",
    strategy: "x",
    entryTime: exitTime - 1000,
    exitTime,
    entryPrice: 100,
    exitPrice: 101,
    quantity: 1,
    notional: 100,
    marginUsed: 50,
    leverage: 2,
    stopLoss: 99,
    takeProfit: 102,
    exitReason: "TAKE_PROFIT",
    grossPnlUsdt: net,
    feesUsdt: 0,
    fundingUsdt: 0,
    netPnlUsdt: net,
    rMultiple: 1,
    returnOnEquityPct: 1,
  };
}

test("computeDailyPnl aggregates per UTC day and drops >90d", () => {
  const now = Date.UTC(2026, 11, 8, 12);
  const d1 = Date.UTC(2026, 11, 7, 1);
  const out = computeDailyPnl(
    [trade(d1, 5), trade(d1 + 3600_000, -2), trade(now - 100 * 86_400_000, 9)],
    now
  );
  assert.deepEqual(out, [{ date: "2026-12-07", pnl: 3, trades: 2 }]);
});

test("weekly report fires only Sunday >=18:00 UTC once per ISO week", () => {
  const sun17 = Date.UTC(2026, 11, 6, 17);
  const sun18 = Date.UTC(2026, 11, 6, 18);
  assert.equal(new Date(sun18).getUTCDay(), 0);
  assert.equal(shouldSendWeeklyReport(sun17, ""), false);
  assert.equal(shouldSendWeeklyReport(sun18, ""), true);
  assert.equal(shouldSendWeeklyReport(sun18 + 3600_000, isoWeekKey(sun18)), false);
  assert.equal(shouldSendWeeklyReport(sun18 + 7 * 86_400_000, isoWeekKey(sun18)), true);
  assert.equal(shouldSendWeeklyReport(Date.UTC(2026, 11, 7, 20), ""), false);
});

test("computeWeeklySummary", () => {
  const now = Date.UTC(2026, 11, 6, 18);
  const s = computeWeeklySummary([trade(now - 86_400_000, 10), trade(now - 2 * 86_400_000, -5), trade(now - 9 * 86_400_000, 50)], 1000, now);
  assert.equal(s.trades, 2);
  assert.equal(s.pnlUsdt, 5);
  assert.equal(s.pnlPct, 0.5);
  assert.equal(s.winRatePct, 50);
});
