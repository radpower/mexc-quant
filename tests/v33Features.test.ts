import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DEFAULT_RISK_CONFIG } from "../src/config.ts";
import type { LiveTicker } from "../src/exchange/mexcPublic.ts";
import { evaluateMacroBlackout } from "../src/macro/macroCalendar.ts";
import { PaperBroker } from "../src/paper/paperBroker.ts";
import { buildPositionsView, formatOpenAlert } from "../src/paper/telegramViews.ts";
import { getStrategy, listPrimaryStrategies } from "../src/strategies/index.ts";
import { renderPerformanceReportPng } from "../src/telegram/chartPng.ts";
import type { BotConfig, Candle, MacroEvent, Signal } from "../src/types.ts";

function makeBrokerConfig(dir: string, riskOverrides: Partial<BotConfig["risk"]> = {}): BotConfig {
  return {
    instanceName: "v33-test",
    mode: "paper",
    symbols: ["BTC_USDT"],
    strategyName: "auto_regime_router",
    risk: { ...DEFAULT_RISK_CONFIG, tradfiWeekendFilter: false, ...riskOverrides },
    telegramBotToken: "",
    telegramChatId: "",
    heartbeatSeconds: 30,
    dbPath: path.join(dir, "paper.db"),
    mexcApiKey: "",
    mexcApiSecret: "",
  };
}

function mkTicker(symbol: string, price: number): LiveTicker {
  return {
    symbol,
    lastPrice: price,
    fairPrice: price,
    bid1: price * 0.9999,
    ask1: price * 1.0001,
    spreadPct: 0.02,
    fundingRate: 0.0001,
    volume24h: 100_000,
    timestamp: Date.now(),
  };
}

function mkHourlyCandles(
  count: number,
  gen: (i: number) => { close: number; spread?: number; volume?: number }
): Candle[] {
  const start = Date.UTC(2026, 9, 1, 0, 0, 0);
  const out: Candle[] = [];
  for (let i = 0; i < count; i++) {
    const { close, spread = 0.6, volume = 1000 } = gen(i);
    const prev = i > 0 ? out[i - 1]!.close : close;
    const high = Math.max(prev, close) + spread;
    const low = Math.min(prev, close) - spread;
    out.push({
      timestamp: start + i * 3_600_000,
      open: prev,
      high,
      low,
      close,
      volume,
    });
  }
  return out;
}

test("auto_regime_router: 12 primary strategies, causal prefix invariance, TRENDING / RANGING / HIGH_VOL routing", () => {
  const primaries = listPrimaryStrategies();
  assert.equal(primaries.length, 12);
  assert.ok(primaries.some((s) => s.name === "auto_regime_router"));

  const strat = getStrategy("auto_regime_router");
  const risk = { ...DEFAULT_RISK_CONFIG, tradfiWeekendFilter: false };

  // Build mixed series: uptrend (with breakout + volume spike), then flat choppy oversold drop, then huge vol spike
  const candles = mkHourlyCandles(310, (i) => {
    if (i < 245) {
      // Steady uptrend + breakout jump at bar 240 with high volume
      const base = 100 + i * 0.6;
      const close = i === 240 ? base + 5 : base;
      return { close, spread: 0.5, volume: i === 240 ? 4000 : 1000 };
    }
    if (i < 290) {
      // Sideways chop then sharp oversold dip to push ADX < 19 and RSI <= 28
      const base = 247 + Math.sin(i * 1.1) * 1.2;
      const close = i >= 285 ? base - (i - 284) * 3.5 : base;
      return { close, spread: 0.4, volume: 1000 };
    }
    // Extreme HIGH_VOL bars (atr > 2.4 * atrMean)
    return {
      close: 235 + (i % 2 === 0 ? 25 : -25),
      spread: 15,
      volume: 5000,
    };
  });

  const full = strat.generateSignals("BTC_USDT", candles, risk);

  // 1. Prefix invariance (strict causality / zero lookahead)
  for (const cutoff of [235, 241, 265, 290, 305]) {
    const prefix = strat.generateSignals("BTC_USDT", candles.slice(0, cutoff), risk);
    assert.deepEqual(prefix, full.slice(0, cutoff), `prefix mismatch at cutoff ${cutoff}`);
  }

  // 2. Verify HIGH_VOL tail bars are suppressed (null)
  for (let i = 295; i < full.length; i++) {
    assert.equal(full[i], null, `expected HIGH_VOL suppression at bar ${i}`);
  }

  // 3. Verify TRENDING signal forwarding when ADX >= 22 on breakout bar
  const trendSignals = full.filter((s) => s !== null && s.reason.startsWith("[AUTO:TRENDING]"));
  assert.ok(trendSignals.length >= 1, "expected at least 1 [AUTO:TRENDING] signal");
  assert.equal(trendSignals[0]!.strategy, "auto_regime_router");

  // 4. Pure RANGING market with oversold dip -> [AUTO:RANGING] RSI mean-reversion signal
  const ranging = mkHourlyCandles(260, (i) => {
    const osc = 100 + Math.sin(i * 0.9) * 1.5;
    if (i >= 252) return { close: osc - (i - 251) * 2.2, spread: 0.3, volume: 1000 };
    return { close: osc, spread: 0.3, volume: 1000 };
  });
  const rangingSigs = strat.generateSignals("BTC_USDT", ranging, risk);
  const mrSigs = rangingSigs.filter((s) => s !== null && s.reason.startsWith("[AUTO:RANGING]"));
  assert.ok(mrSigs.length >= 1, "expected at least 1 [AUTO:RANGING] signal");
  assert.equal(mrSigs[0]!.side, "LONG");
});

test("macroCalendar evaluateMacroBlackout blocks inside +/-guardMinutes and allows outside", () => {
  const fomcTs = Date.UTC(2026, 11, 16, 19, 0, 0);
  const events: MacroEvent[] = [
    {
      id: "fomc-2026-12",
      title: "FOMC Rate Decision & Statement",
      country: "US",
      impact: "HIGH",
      timestamp: fomcTs,
      source: "schedule",
    },
  ];

  // Inside +/- 30m window
  assert.equal(evaluateMacroBlackout(events, fomcTs - 30 * 60_000, 30).inBlackout, true);
  assert.equal(evaluateMacroBlackout(events, fomcTs, 30).inBlackout, true);
  assert.equal(evaluateMacroBlackout(events, fomcTs + 29 * 60_000, 30).inBlackout, true);

  // Outside +/- 30m window
  const before = evaluateMacroBlackout(events, fomcTs - 31 * 60_000, 30);
  assert.equal(before.inBlackout, false);
  assert.equal(before.minutesToNext, 31);

  const after = evaluateMacroBlackout(events, fomcTs + 31 * 60_000, 30);
  assert.equal(after.inBlackout, false);
});

test("PaperBroker updatePositionSlTp validates side-correct SL/TP, updates t1Price, and persists across reload", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mq-v33-sltp-"));
  const cfg = makeBrokerConfig(dir, { slippageRate: 0, takerFeeRate: 0.0002 });
  const broker = new PaperBroker(cfg);
  try {
    const t0 = mkTicker("BTC_USDT", 100);
    t0.bid1 = 100;
    t0.ask1 = 100;
    broker.updateTicker(t0);

    const sig: Signal = {
      symbol: "BTC_USDT",
      side: "LONG",
      strategy: "auto_regime_router",
      reason: "test",
      signalPrice: 100,
      slDistance: 4,
      tpDistance: 8,
      stopLoss: 96,
      takeProfit: 108,
      atr: 2,
      timestamp: Date.now(),
    };
    const open = broker.openFromSignal(sig, t0);
    assert.equal(open.opened, true);

    // Side-incorrect validation errors
    assert.throws(() => broker.updatePositionSlTp("BTC_USDT", { stopLoss: 101 }), /Stop Loss/);
    assert.throws(() => broker.updatePositionSlTp("BTC_USDT", { takeProfit: 99 }), /Take Profit/);

    // Valid update before T1: updates SL, TP, and recalculates t1Price
    const updated = broker.updatePositionSlTp("BTC_USDT", { stopLoss: 98, takeProfit: 112 });
    assert.equal(updated.stopLoss, 98);
    assert.equal(updated.takeProfit, 112);
    assert.equal(updated.t1Price, 106);

    broker.storage.close();

    // Reload from same SQLite DB
    const reloaded = new PaperBroker(cfg);
    try {
      const pos = reloaded.storage.getOpenPositions()[0]!;
      assert.equal(pos.stopLoss, 98);
      assert.equal(pos.takeProfit, 112);
      assert.equal(pos.t1Price, 106);
    } finally {
      reloaded.storage.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("PaperBroker maker_post_only charges 0 fee & 0 slippage on entry/T1/TP, taker fee & slippage on SL/manual close", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mq-v33-maker-"));
  const cfg = makeBrokerConfig(dir, {
    orderExecutionMode: "maker_post_only",
    feeMode: "manual",
    takerFeeRate: 0.0005,
    slippageRate: 0.001,
  });
  const broker = new PaperBroker(cfg);
  try {
    const t0: LiveTicker = {
      symbol: "BTC_USDT",
      lastPrice: 100,
      fairPrice: 100,
      bid1: 100,
      ask1: 100,
      spreadPct: 0,
      fundingRate: 0,
      volume24h: 10_000,
      timestamp: Date.now(),
    };
    broker.updateTicker(t0);

    const sig: Signal = {
      symbol: "BTC_USDT",
      side: "LONG",
      strategy: "auto_regime_router",
      reason: "test",
      signalPrice: 100,
      slDistance: 5,
      tpDistance: 10,
      stopLoss: 95,
      takeProfit: 110,
      atr: 2,
      timestamp: Date.now(),
    };

    // Normal entry -> 0 fee & 0 slippage
    const r1 = broker.openFromSignal(sig, t0);
    assert.equal(r1.opened, true);
    assert.equal(r1.position!.entryPrice, 100);
    assert.equal(r1.position!.entryFeeUsdt, 0);

    // T1 partial at 105 -> 0 fee & 0 slippage
    const t1 = { ...t0, lastPrice: 105, fairPrice: 105, bid1: 105, ask1: 105 };
    broker.updateTicker(t1);
    const ev1 = broker.evaluateOpenPositionsAndRisk();
    assert.equal(ev1.partialEvents.length, 1);
    assert.equal(ev1.partialEvents[0]!.price, 105);

    // T2 TP at 110 -> 0 fee & 0 slippage (total feesUsdt === 0)
    const t2 = { ...t0, lastPrice: 110, fairPrice: 110, bid1: 110, ask1: 110 };
    broker.updateTicker(t2);
    const ev2 = broker.evaluateOpenPositionsAndRisk();
    assert.equal(ev2.closedTrades.length, 1);
    assert.equal(ev2.closedTrades[0]!.exitReason, "TAKE_PROFIT");
    assert.equal(ev2.closedTrades[0]!.exitPrice, 110);
    assert.equal(ev2.closedTrades[0]!.feesUsdt, 0);

    // Open a 2nd trade and hit STOP_LOSS -> must pay takerFeeRate + slippageRate
    broker.updateTicker(t0);
    const r2 = broker.openFromSignal(sig, t0);
    assert.equal(r2.opened, true);
    const tSl = { ...t0, lastPrice: 94, fairPrice: 94, bid1: 94, ask1: 94 };
    broker.updateTicker(tSl);
    const evSl = broker.evaluateOpenPositionsAndRisk();
    assert.equal(evSl.closedTrades.length, 1);
    const slTrade = evSl.closedTrades[0]!;
    assert.equal(slTrade.exitReason, "STOP_LOSS");
    assert.ok(slTrade.exitPrice < 94, "STOP_LOSS exit should include adverse slippage");
    assert.ok(slTrade.feesUsdt > 0, "STOP_LOSS exit should charge taker fee");

    // Open a 3rd trade and MANUAL_CLOSE -> must pay takerFeeRate + slippageRate
    broker.updateTicker(t0);
    const r3 = broker.openFromSignal(sig, t0);
    assert.equal(r3.opened, true);
    const manClosed = broker.closePosition(r3.position!, 101, "MANUAL_CLOSE");
    assert.ok(manClosed.exitPrice < 101, "MANUAL_CLOSE should include adverse slippage");
    assert.ok(manClosed.feesUsdt > 0, "MANUAL_CLOSE should charge taker fee");
  } finally {
    broker.storage.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("renderPerformanceReportPng emits 1080x720 valid PNG with non-empty IDAT", () => {
  const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const buf = renderPerformanceReportPng({
    badge: "WEEKLY EXECUTIVE REPORT",
    profileName: "alpha",
    dateRange: "06 Dec - 13 Dec 2026",
    strategyName: "auto_regime_router",
    equity: 1142.5,
    initialCapital: 1000,
    netPnlUsdt: 142.5,
    netReturnPct: 14.25,
    winRatePct: 62.5,
    wins: 10,
    losses: 6,
    profitFactor: 2.15,
    expectancyR: 0.48,
    tradeCount: 16,
    feesPaidUsdt: 4.2,
    feesSavedUsdt: 8.4,
    feeModeLabel: "MEXC AUTO",
    executionModeLabel: "MAKER 0%",
    drawdownPct: 2.1,
    maxDrawdownKillPct: 20,
    daysRunning: 18,
    validationDays: 90,
    equitySeries: [
      { ts: 1_700_000_000_000, equity: 1000 },
      { ts: 1_700_086_400_000, equity: 1060 },
      { ts: 1_700_172_800_000, equity: 1038 },
      { ts: 1_700_259_200_000, equity: 1142.5 },
    ],
    symbolBreakdown: [
      { symbol: "BTC_USDT", pnlUsdt: 98.2, trades: 8, winRatePct: 75 },
      { symbol: "ETH_USDT", pnlUsdt: 52.1, trades: 5, winRatePct: 60 },
      { symbol: "XAU_USDT", pnlUsdt: -7.8, trades: 3, winRatePct: 33.3 },
    ],
    regimes: {
      BTC_USDT: { regime: "TRENDING", adx: 28, trendDir: "UP" },
      ETH_USDT: { regime: "RANGING", adx: 15, trendDir: "FLAT" },
    },
    generatedAtMs: 1_700_259_200_000,
  });

  assert.ok(buf.subarray(0, 8).equals(PNG_SIG));
  assert.equal(buf.subarray(12, 16).toString("ascii"), "IHDR");
  assert.equal(buf.readUInt32BE(16), 1080);
  assert.equal(buf.readUInt32BE(20), 720);

  // Parse chunks to confirm non-empty IDAT and IEND
  let offset = 8;
  let idatBytes = 0;
  let hasIend = false;
  while (offset + 12 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    if (type === "IDAT") idatBytes += len;
    if (type === "IEND") hasIend = true;
    offset += 12 + len;
  }
  assert.ok(idatBytes > 1000, `expected non-empty IDAT (>1000 bytes), got ${idatBytes}`);
  assert.equal(hasIend, true);
});

test("formatOpenAlert and buildPositionsView show invested margin amount cleanly", () => {
  const alert = formatOpenAlert(
    {
      id: "POS-1",
      symbol: "BTC_USDT",
      side: "LONG",
      strategy: "trend_atr_breakout",
      entryTime: 1_700_000_000_000,
      entryPrice: 50000,
      quantity: 0.01,
      notional: 500,
      marginUsed: 100,
      leverage: 5,
      stopLoss: 49000,
      takeProfit: 52500,
      initialRiskUsdt: 10,
      entryFeeUsdt: 0.05,
      fundingPaidUsdt: 0,
      lastFundingTime: 1_700_000_000_000,
      reason: "test",
    },
    "Demo"
  );
  assert.match(alert.text, /Investido \(Margem\): <b>100\.00 USDT<\/b>/);
  assert.match(alert.text, /Exposição \(5x\): 500\.00 USDT/);
  assert.match(alert.text, /Take Profit: <b>52,500\.00<\/b>/);

  const posView = buildPositionsView({
    stats: {
      equity: 1000,
      cash: 900,
      peakEquity: 1000,
      drawdownPct: 0,
      netProfitUsdt: 0,
      netReturnPct: 0,
      closedCount: 0,
      winRatePct: 0,
      profitFactor: 0,
      totalFeesUsdt: 0.05,
      totalFundingUsdt: 0,
      daysRunning: 1,
      paused: false,
      killSwitch: false,
      throttled: false,
      openPositions: [
        {
          id: "POS-1",
          symbol: "BTC_USDT",
          side: "LONG",
          strategy: "trend_atr_breakout",
          entryTime: 1_700_000_000_000,
          entryPrice: 50000,
          quantity: 0.01,
          notional: 500,
          marginUsed: 100,
          leverage: 5,
          stopLoss: 49000,
          takeProfit: 52500,
          initialRiskUsdt: 10,
          entryFeeUsdt: 0.05,
          fundingPaidUsdt: 0,
          lastFundingTime: 1_700_000_000_000,
          reason: "test",
        },
      ],
    },
    risk: DEFAULT_RISK_CONFIG,
    symbols: ["BTC_USDT"],
    latestTickers: new Map(),
    getLatestPrice: () => 50200,
    recentTrades: [],
  });
  assert.match(posView.text, /Investido: <b>100\.00 USDT<\/b> · Exposição: 500\.00 USDT/);
});
