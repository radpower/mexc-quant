import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DEFAULT_RISK_CONFIG } from "../src/config.ts";
import { evaluateQuantDesk } from "../src/engine/quantDesk.ts";
import { detectMarketRegime } from "../src/engine/regime.ts";
import { evaluateTradingLaws } from "../src/engine/tradingLaws.ts";
import type { LiveTicker } from "../src/exchange/mexcPublic.ts";
import { PaperBroker } from "../src/paper/paperBroker.ts";
import { renderCandleChartPng, renderEquityChartPng } from "../src/telegram/chartPng.ts";
import type { BotConfig, Candle, ClosedTrade, Signal } from "../src/types.ts";

function makeBroker(name: string, riskOverrides: Partial<BotConfig["risk"]> = {}): {
  broker: PaperBroker;
  cleanup: () => void;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `mq-v31-${name}-`));
  const cfg: BotConfig = {
    instanceName: `test-${name}`,
    mode: "paper",
    symbols: ["BTC_USDT", "ETH_USDT"],
    strategyName: "turtle_4h_trend",
    risk: { ...DEFAULT_RISK_CONFIG, tradfiWeekendFilter: false, ...riskOverrides },
    telegramBotToken: "",
    telegramChatId: "",
    heartbeatSeconds: 30,
    dbPath: path.join(dir, "paper.db"),
    mexcApiKey: "",
    mexcApiSecret: "",
  };
  const broker = new PaperBroker(cfg);
  return {
    broker,
    cleanup: () => {
      broker.storage.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function mkTicker(symbol: string, price: number, overrides: Partial<LiveTicker> = {}): LiveTicker {
  return {
    symbol,
    lastPrice: price,
    fairPrice: price,
    bid1: price,
    ask1: price,
    spreadPct: 0.01,
    fundingRate: 0.0001,
    volume24h: 10_000,
    timestamp: Date.now(),
    ...overrides,
  };
}

function mkCandles(
  count: number,
  priceAt: (i: number) => { close: number; spread?: number }
): Candle[] {
  const start = Date.UTC(2026, 10, 1, 0, 0, 0);
  const out: Candle[] = [];
  for (let i = 0; i < count; i++) {
    const { close, spread = 0.8 } = priceAt(i);
    const prev = i > 0 ? out[i - 1]!.close : close;
    const high = Math.max(prev, close) + spread;
    const low = Math.min(prev, close) - spread;
    out.push({
      timestamp: start + i * 3_600_000,
      open: prev,
      high,
      low,
      close,
      volume: 1000 + i * 5,
    });
  }
  return out;
}

test("trailing-stop never tightens before 0.8R profit or tighter than initial slDist", () => {
  const { broker, cleanup } = makeBroker("trail-gate", { slippageRate: 0, takerFeeRate: 0.0002 });
  try {
    // atr=2, trailingAtrMult=0.5 -> trailingDist = max(0.5*2, slDistance=4) = 4
    const sig: Signal = {
      symbol: "BTC_USDT",
      side: "LONG",
      strategy: "test",
      reason: "test",
      signalPrice: 100,
      slDistance: 4,
      tpDistance: 0,
      stopLoss: 96,
      takeProfit: 0,
      trailingAtrMult: 0.5,
      atr: 2,
      timestamp: Date.now(),
    };
    const t0 = mkTicker("BTC_USDT", 100);
    broker.updateTicker(t0);
    const res = broker.openFromSignal(sig, t0);
    assert.equal(res.opened, true);
    assert.equal(res.position!.trailingDist, 4);

    // Move +2.0 (0.5R < 0.8R): stopLoss must remain 96
    broker.updateTicker(mkTicker("BTC_USDT", 102));
    broker.evaluateOpenPositionsAndRisk();
    let pos = broker.storage.getOpenPositions()[0]!;
    assert.equal(pos.stopLoss, 96);

    // Move +5.0 (1.25R >= 0.8R): candidateSl = 105 - 4 = 101 > 96 -> trails cleanly to 101
    broker.updateTicker(mkTicker("BTC_USDT", 105));
    broker.evaluateOpenPositionsAndRisk();
    pos = broker.storage.getOpenPositions()[0]!;
    assert.equal(pos.stopLoss, 101);
  } finally {
    cleanup();
  }
});

test("T1 closes 50%, moves SL to breakeven+fee, and T2 closes remaining 50% runner (SHORT & LONG)", () => {
  const { broker, cleanup } = makeBroker("t1-t2-runner", { slippageRate: 0, takerFeeRate: 0.0002 });
  try {
    const sig: Signal = {
      symbol: "BTC_USDT",
      side: "SHORT",
      strategy: "test",
      reason: "test",
      signalPrice: 200,
      slDistance: 10,
      tpDistance: 20,
      stopLoss: 210,
      takeProfit: 180,
      trailingAtrMult: 1.5,
      atr: 5,
      timestamp: Date.now(),
    };
    const t0 = mkTicker("BTC_USDT", 200);
    broker.updateTicker(t0);
    const res = broker.openFromSignal(sig, t0);
    assert.equal(res.opened, true);
    const p0 = res.position!;
    assert.equal(p0.t1Price, 190);
    assert.equal(p0.t1Hit, false);
    assert.equal(p0.originalQuantity, p0.quantity);

    // Hit T1 at 190 -> 50% closed, SL moved to <= entryPrice - buffer
    broker.updateTicker(mkTicker("BTC_USDT", 190));
    const ev1 = broker.evaluateOpenPositionsAndRisk();
    assert.equal(ev1.partialEvents.length, 1);
    assert.equal(ev1.closedTrades.length, 0);
    const pAfterT1 = broker.storage.getOpenPositions()[0]!;
    assert.equal(pAfterT1.t1Hit, true);
    assert.ok(Math.abs(pAfterT1.quantity - p0.originalQuantity! / 2) < 1e-9);
    assert.ok(Math.abs(pAfterT1.notional - p0.notional / 2) < 1e-6);
    assert.ok(Math.abs(pAfterT1.marginUsed - p0.marginUsed / 2) < 1e-6);
    assert.ok(pAfterT1.stopLoss < pAfterT1.entryPrice);
    assert.ok((pAfterT1.partialRealizedPnlUsdt ?? 0) > 0);

    // Hit T2 at 180 -> remaining 50% runner closes as TAKE_PROFIT with full combined PnL
    broker.updateTicker(mkTicker("BTC_USDT", 180));
    const ev2 = broker.evaluateOpenPositionsAndRisk();
    assert.equal(ev2.closedTrades.length, 1);
    const closed = ev2.closedTrades[0]!;
    assert.equal(closed.exitReason, "TAKE_PROFIT");
    assert.ok(closed.netPnlUsdt > ev1.partialEvents[0]!.realizedPnlUsdt);
    assert.equal(broker.storage.getOpenPositions().length, 0);
  } finally {
    cleanup();
  }
});

test("Trading Laws enforce 3-loss cool-off, symbol SL cooldown, Don't Chase, Min Stop, Min R:R, Cost EV & sizing", () => {
  const now = Date.now();
  const baseSig: Signal = {
    symbol: "BTC_USDT",
    side: "LONG",
    strategy: "test",
    reason: "test",
    signalPrice: 100,
    slDistance: 2,
    tpDistance: 4,
    stopLoss: 98,
    takeProfit: 104,
    atr: 2,
    timestamp: now,
  };

  // 1. 3-loss cool-off active vs expired
  const mkLoss = (minsAgo: number, symbol = "ETH_USDT", exitReason: ClosedTrade["exitReason"] = "SIGNAL_EXIT") =>
    ({
      id: `${minsAgo}-${symbol}`,
      symbol,
      side: "LONG",
      exitTime: now - minsAgo * 60_000,
      netPnlUsdt: -5,
      exitReason,
    }) as unknown as ClosedTrade;

  const cooled = evaluateTradingLaws({
    signal: baseSig,
    risk: DEFAULT_RISK_CONFIG,
    nowMs: now,
    closedTrades: [mkLoss(20), mkLoss(10), mkLoss(5)],
    livePrice: 100,
    takerFee: 0.0002,
  });
  assert.equal(cooled.allowed, false);
  assert.equal(cooled.verdict, "NO_GO");

  const coolExpired = evaluateTradingLaws({
    signal: baseSig,
    risk: DEFAULT_RISK_CONFIG,
    nowMs: now,
    closedTrades: [mkLoss(90), mkLoss(80), mkLoss(60)],
    livePrice: 100,
    takerFee: 0.0002,
  });
  assert.equal(coolExpired.allowed, true);

  // 2. Per-symbol post-SL cooldown blocks same symbol, allows another symbol
  const slTrades = [mkLoss(5, "BTC_USDT", "STOP_LOSS")];
  assert.equal(
    evaluateTradingLaws({
      signal: baseSig,
      risk: DEFAULT_RISK_CONFIG,
      nowMs: now,
      closedTrades: slTrades,
      livePrice: 100,
      takerFee: 0.0002,
    }).allowed,
    false
  );
  assert.equal(
    evaluateTradingLaws({
      signal: { ...baseSig, symbol: "ETH_USDT" },
      risk: DEFAULT_RISK_CONFIG,
      nowMs: now,
      closedTrades: slTrades,
      livePrice: 100,
      takerFee: 0.0002,
    }).allowed,
    true
  );

  // 3. Don't Chase (> 1.0 ATR from signalPrice)
  assert.equal(
    evaluateTradingLaws({
      signal: baseSig,
      risk: DEFAULT_RISK_CONFIG,
      nowMs: now,
      closedTrades: [],
      livePrice: 102.5,
      takerFee: 0.0002,
    }).allowed,
    false
  );

  // 4. Min Stop ATR (< 0.5 ATR)
  assert.equal(
    evaluateTradingLaws({
      signal: { ...baseSig, slDistance: 0.5 },
      risk: DEFAULT_RISK_CONFIG,
      nowMs: now,
      closedTrades: [],
      livePrice: 100,
      takerFee: 0.0002,
    }).allowed,
    false
  );

  // 5. Min R:R (< 1.5)
  assert.equal(
    evaluateTradingLaws({
      signal: { ...baseSig, tpDistance: 2.5 },
      risk: DEFAULT_RISK_CONFIG,
      nowMs: now,
      closedTrades: [],
      livePrice: 100,
      takerFee: 0.0002,
    }).allowed,
    false
  );

  // 6. Cost-to-Target EV gate (tpPct < 4 * roundTripCostPct)
  assert.equal(
    evaluateTradingLaws({
      signal: { ...baseSig, slDistance: 0.05, tpDistance: 0.1, atr: 0.05 }, // 0.1% target vs 0.06% roundtrip -> 4x = 0.24%
      risk: DEFAULT_RISK_CONFIG,
      nowMs: now,
      closedTrades: [],
      livePrice: 100,
      takerFee: 0.0002,
    }).allowed,
    false
  );

  // 7. Monotonic vol_scaled sizing <= 1.0x
  const volScaled = evaluateTradingLaws({
    signal: baseSig,
    risk: { ...DEFAULT_RISK_CONFIG, sizingMode: "vol_scaled" },
    nowMs: now,
    closedTrades: [],
    livePrice: 100,
    takerFee: 0.0002,
    atrPct: 4,
    medianAtrPct: 2,
  });
  assert.equal(volScaled.allowed, true);
  assert.equal(volScaled.verdict, "GO_SMALLER");
  assert.equal(volScaled.sizeMultiplier, 0.5);
});

test("detectMarketRegime classifies TRENDING, RANGING, HIGH_VOL & evaluateQuantDesk builds valid levels", () => {
  // Strong steady uptrend -> TRENDING
  const trendingCandles = mkCandles(220, (i) => ({ close: 100 + i * 1.2, spread: 0.4 }));
  const tr = detectMarketRegime(trendingCandles);
  assert.equal(tr.regime, "TRENDING");
  assert.equal(tr.trendDir, "UP");
  assert.ok(tr.adx >= 22);

  // Oscillating flat range -> RANGING
  const rangingCandles = mkCandles(220, (i) => ({
    close: 100 + Math.sin(i * 0.7) * 2.5,
    spread: 0.5,
  }));
  const rg = detectMarketRegime(rangingCandles);
  assert.equal(rg.regime, "RANGING");

  // Volatility spike on recent bars -> HIGH_VOL
  const highVolCandles = mkCandles(220, (i) => ({
    close: 100 + (i >= 205 ? (i % 2 === 0 ? 12 : -12) : Math.sin(i * 0.5) * 0.4),
    spread: i >= 205 ? 6 : 0.3,
  }));
  const hv = detectMarketRegime(highVolCandles);
  assert.equal(hv.regime, "HIGH_VOL");

  // Quant Desk reports on trending vs insufficient candles
  const lastPrice = trendingCandles[trendingCandles.length - 1]!.close;
  const deskGo = evaluateQuantDesk(
    "BTC_USDT",
    trendingCandles,
    mkTicker("BTC_USDT", lastPrice),
    DEFAULT_RISK_CONFIG,
    0.0002
  );
  assert.equal(deskGo.symbol, "BTC_USDT");
  assert.equal(deskGo.verdict, "GO");
  assert.ok(deskGo.entry > 0 && deskGo.stopLoss < deskGo.entry);
  assert.ok(deskGo.target1 > deskGo.entry && deskGo.target2 > deskGo.target1);
  assert.ok(deskGo.rrRatio >= 1.9);

  const deskEmpty = evaluateQuantDesk("BTC_USDT", trendingCandles.slice(0, 10), undefined, DEFAULT_RISK_CONFIG, 0.0002);
  assert.equal(deskEmpty.verdict, "NO_GO");
});

test("PaperBroker feeMode uses per-symbol MEXC fees in mexc_auto vs 0.06% in conservative", () => {
  const auto = makeBroker("fee-auto", { feeMode: "mexc_auto", takerFeeRate: 0.0002, slippageRate: 0 });
  const cons = makeBroker("fee-cons", { feeMode: "conservative", takerFeeRate: 0.0002, slippageRate: 0 });
  try {
    const feeMap = new Map<string, number>([
      ["BTC_USDT", 0.0001],
      ["ETH_USDT", 0.00025],
    ]);
    auto.broker.updateContractFees(feeMap);
    cons.broker.updateContractFees(feeMap);

    assert.equal(auto.broker.getEffectiveTakerFee("BTC_USDT"), 0.0001);
    assert.equal(auto.broker.getEffectiveTakerFee("ETH_USDT"), 0.00025);
    assert.equal(auto.broker.getEffectiveTakerFee("XAU_USDT"), 0.0002);
    assert.equal(cons.broker.getEffectiveTakerFee("BTC_USDT"), 0.0006);
    assert.equal(cons.broker.getEffectiveTakerFee("ETH_USDT"), 0.0006);

    const sig: Signal = {
      symbol: "BTC_USDT",
      side: "LONG",
      strategy: "test",
      reason: "test",
      signalPrice: 100,
      slDistance: 2,
      tpDistance: 4,
      stopLoss: 98,
      takeProfit: 104,
      atr: 2,
      timestamp: Date.now(),
    };
    const t0 = mkTicker("BTC_USDT", 100);
    auto.broker.updateTicker(t0);
    cons.broker.updateTicker(t0);

    const rAuto = auto.broker.openFromSignal(sig, t0);
    const rCons = cons.broker.openFromSignal(sig, t0);
    assert.equal(rAuto.opened, true);
    assert.equal(rCons.opened, true);
    assert.ok(rAuto.position!.entryFeeUsdt < rCons.position!.entryFeeUsdt);
    assert.equal(rAuto.position!.effectiveTakerFeeRate, 0.0001);
    assert.equal(rCons.position!.effectiveTakerFeeRate, 0.0006);
  } finally {
    auto.cleanup();
    cons.cleanup();
  }
});

test("renderEquityChartPng and renderCandleChartPng emit valid PNG files", () => {
  const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const eqPng = renderEquityChartPng(
    [
      { ts: 1_700_000_000_000, equity: 1000 },
      { ts: 1_700_003_600_000, equity: 1035 },
      { ts: 1_700_007_200_000, equity: 1018 },
      { ts: 1_700_010_800_000, equity: 1062 },
    ],
    {
      profileName: "alpha",
      equity: 1062,
      initialCapital: 1000,
      drawdownPct: 1.6,
      winRatePct: 66.7,
      closedCount: 6,
    }
  );
  assert.ok(eqPng.subarray(0, 8).equals(PNG_SIG));
  assert.equal(eqPng.subarray(12, 16).toString("ascii"), "IHDR");
  assert.equal(eqPng.readUInt32BE(16), 800);
  assert.equal(eqPng.readUInt32BE(20), 420);
  assert.ok(eqPng.includes(Buffer.from("IEND")));

  const candles = mkCandles(60, (i) => ({ close: 100 + Math.sin(i * 0.25) * 3 + i * 0.1, spread: 0.7 }));
  const candlePng = renderCandleChartPng("BTC_USDT", candles, {
    entry: 104,
    stopLoss: 101,
    t1: 107,
    takeProfit: 110,
    side: "LONG",
    regime: "TRENDING",
    verdict: "GO",
  });
  assert.ok(candlePng.subarray(0, 8).equals(PNG_SIG));
  assert.equal(candlePng.subarray(12, 16).toString("ascii"), "IHDR");
  assert.equal(candlePng.readUInt32BE(16), 800);
  assert.equal(candlePng.readUInt32BE(20), 440);
  assert.ok(candlePng.includes(Buffer.from("IEND")));
});
