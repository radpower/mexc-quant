import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { chatWithQuantAi, evaluateSignalWithAi } from "../src/ai/geminiAssistant.ts";
import { DEFAULT_RISK_CONFIG } from "../src/config.ts";
import { computeTradeAutopsy } from "../src/engine/autopsy.ts";
import { computeCorrelationMatrix } from "../src/engine/correlation.ts";
import { runMonteCarloSimulation } from "../src/engine/monteCarlo.ts";
import { computeLiquidationPrice } from "../src/engine/riskManager.ts";
import type { LiveTicker } from "../src/exchange/mexcPublic.ts";
import { PaperBroker } from "../src/paper/paperBroker.ts";
import type { AiProviderConfig, BotConfig, Candle, ClosedTrade, Signal } from "../src/types.ts";

function makeBrokerConfig(dir: string, riskOverrides: Partial<BotConfig["risk"]> = {}): BotConfig {
  return {
    instanceName: "v34-test",
    mode: "paper",
    symbols: ["BTC_USDT"],
    strategyName: "turtle_4h_trend",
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
    bid1: price,
    ask1: price,
    spreadPct: 0,
    fundingRate: 0,
    volume24h: 100_000,
    timestamp: Date.now(),
  };
}

test("computeLiquidationPrice computes LONG & SHORT bounds at 3x / 10x / 50x", () => {
  const entry = 100_000;
  for (const lev of [3, 10, 50]) {
    const liqLong = computeLiquidationPrice("LONG", entry, lev);
    const liqShort = computeLiquidationPrice("SHORT", entry, lev);
    assert.ok(liqLong > 0 && liqLong < entry, `LONG liq at ${lev}x must be (0, entry), got ${liqLong}`);
    assert.ok(liqShort > entry, `SHORT liq at ${lev}x must be > entry, got ${liqShort}`);
    // Higher leverage moves liquidation closer to entry
    if (lev === 50) {
      assert.ok(liqLong > computeLiquidationPrice("LONG", entry, 10));
      assert.ok(liqShort < computeLiquidationPrice("SHORT", entry, 10));
    }
  }
  assert.equal(computeLiquidationPrice("LONG", 0, 10), 0);
  assert.equal(computeLiquidationPrice("SHORT", 100, 0), 0);
});

test("computeTradeAutopsy computes capture efficiency, green-turned-loss %, and EN/PT insights", () => {
  const empty = computeTradeAutopsy([]);
  assert.equal(empty.sampleSize, 0);
  assert.ok(empty.insights.en.length >= 1 && empty.insights.pt.length >= 1);

  const tBase = Date.UTC(2026, 11, 1, 0, 0, 0);
  const trades: ClosedTrade[] = [
    {
      id: "T1",
      symbol: "BTC_USDT",
      side: "LONG",
      strategy: "s",
      entryTime: tBase,
      exitTime: tBase + 40 * 3_600_000,
      entryPrice: 100,
      exitPrice: 98,
      quantity: 1,
      notional: 100,
      marginUsed: 33,
      leverage: 3,
      stopLoss: 96,
      takeProfit: 108,
      exitReason: "STOP_LOSS",
      grossPnlUsdt: -2,
      feesUsdt: 0.1,
      fundingUsdt: 0,
      netPnlUsdt: -2.1,
      rMultiple: -0.5,
      returnOnEquityPct: -0.21,
      mfeR: 1.2,
      maeR: 1.0,
    },
    {
      id: "T2",
      symbol: "ETH_USDT",
      side: "LONG",
      strategy: "s",
      entryTime: tBase,
      exitTime: tBase + 40 * 3_600_000,
      entryPrice: 100,
      exitPrice: 104,
      quantity: 1,
      notional: 100,
      marginUsed: 33,
      leverage: 3,
      stopLoss: 96,
      takeProfit: 108,
      exitReason: "TAKE_PROFIT",
      grossPnlUsdt: 4,
      feesUsdt: 0.1,
      fundingUsdt: 0,
      netPnlUsdt: 3.9,
      rMultiple: 1.0,
      returnOnEquityPct: 0.39,
      mfeR: 2.0,
      maeR: 0.9,
    },
  ];

  const autopsy = computeTradeAutopsy(trades);
  assert.equal(autopsy.sampleSize, 2);
  assert.ok(Math.abs(autopsy.avgMfeR - 1.6) < 1e-6);
  assert.ok(Math.abs(autopsy.avgMaeR - 0.95) < 1e-6);
  assert.equal(autopsy.lossesThatWereGreenPct, 100);
  // realized positive R = 1.0 over total favorable R = 3.2 -> 31.25%
  assert.ok(autopsy.captureEfficiencyPct > 30 && autopsy.captureEfficiencyPct < 33);
  assert.ok(autopsy.avgHoldHours >= 39);
  assert.ok(autopsy.insights.en.length >= 2);
  assert.ok(autopsy.insights.pt.length >= 2);
});

test("PaperBroker tracks MFE/MAE ticks, enforces TIME_STOP, and persists mfeR/maeR in SQLite", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mq-v34-timestop-"));
  const cfg = makeBrokerConfig(dir, {
    slippageRate: 0,
    takerFeeRate: 0.0002,
    timeStopHours: 24,
  });
  const broker = new PaperBroker(cfg);
  let reloaded: PaperBroker | null = null;
  let brokerClosed = false;
  try {
    const t0 = mkTicker("BTC_USDT", 100);
    broker.updateTicker(t0);
    const sig: Signal = {
      symbol: "BTC_USDT",
      side: "LONG",
      strategy: "turtle_4h_trend",
      reason: "test",
      signalPrice: 100,
      slDistance: 4,
      tpDistance: 12,
      stopLoss: 96,
      takeProfit: 112,
      atr: 2,
      timestamp: Date.now(),
    };
    const open = broker.openFromSignal(sig, t0);
    assert.equal(open.opened, true);
    const pos0 = open.position!;
    assert.ok((pos0.liquidationPrice ?? 0) > 0 && (pos0.liquidationPrice ?? 0) < 100);

    // Tick +3 -> MFE ~ +0.75R
    broker.updateTicker(mkTicker("BTC_USDT", 103));
    let ev = broker.evaluateOpenPositionsAndRisk();
    assert.equal(ev.closedTrades.length, 0);

    // Tick -2 -> MAE ~ 0.50R
    broker.updateTicker(mkTicker("BTC_USDT", 98));
    ev = broker.evaluateOpenPositionsAndRisk();
    assert.equal(ev.closedTrades.length, 0);

    // Verify MFE/MAE updated on open position
    const tracked = broker.storage.getOpenPositions()[0]!;
    assert.ok((tracked.mfeR ?? 0) >= 0.7);
    assert.ok((tracked.maeR ?? 0) >= 0.45);

    // Backdate entryTime by 26h (> timeStopHours=24) and move price back near entry (|R| < 0.35)
    tracked.entryTime = Date.now() - 26 * 3_600_000;
    broker.storage.deleteOpenPosition("BTC_USDT");
    broker.storage.upsertOpenPosition(tracked);

    broker.updateTicker(mkTicker("BTC_USDT", 100.5));
    ev = broker.evaluateOpenPositionsAndRisk();
    assert.equal(ev.closedTrades.length, 1);
    const closed = ev.closedTrades[0]!;
    assert.equal(closed.exitReason, "TIME_STOP");
    assert.ok((closed.mfeR ?? 0) >= 0.7);
    assert.ok((closed.maeR ?? 0) >= 0.45);
    broker.storage.close();
    brokerClosed = true;

    // Reload DB to verify SQLite persistence of mfeR/maeR
    reloaded = new PaperBroker(cfg);
    const saved = reloaded.storage.getClosedTrades()[0]!;
    assert.equal(saved.exitReason, "TIME_STOP");
    assert.ok((saved.mfeR ?? 0) >= 0.7);
    assert.ok((saved.maeR ?? 0) >= 0.45);
  } finally {
    if (!brokerClosed) {
      try { broker.storage.close(); } catch { /* ignore */ }
    }
    if (reloaded) {
      try { reloaded.storage.close(); } catch { /* ignore */ }
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    } catch {
      /* ignore transient Windows SQLite temp lock */
    }
  }
});

test("runMonteCarloSimulation & computeCorrelationMatrix respect mathematical bounds", () => {
  const sampleTrades: ClosedTrade[] = Array.from({ length: 12 }, (_, i) => ({
    id: `MC-${i}`,
    symbol: "BTC_USDT",
    side: "LONG",
    strategy: "s",
    entryTime: 1_700_000_000_000 + i * 3_600_000,
    exitTime: 1_700_000_000_000 + (i + 1) * 3_600_000,
    entryPrice: 100,
    exitPrice: i % 3 === 0 ? 97 : 103,
    quantity: 1,
    notional: 100,
    marginUsed: 33,
    leverage: 3,
    stopLoss: 96,
    takeProfit: 106,
    exitReason: i % 3 === 0 ? "STOP_LOSS" : "TAKE_PROFIT",
    grossPnlUsdt: i % 3 === 0 ? -15 : 22,
    feesUsdt: 0.1,
    fundingUsdt: 0,
    netPnlUsdt: i % 3 === 0 ? -15.1 : 21.9,
    rMultiple: i % 3 === 0 ? -0.5 : 0.75,
    returnOnEquityPct: i % 3 === 0 ? -1.51 : 2.19,
  }));

  const mc = runMonteCarloSimulation(sampleTrades, 1000, 500, 42, 20);
  assert.equal(mc.runs, 500);
  assert.equal(mc.sampleSize, 12);
  assert.ok(mc.p5ReturnPct <= mc.medianReturnPct);
  assert.ok(mc.medianReturnPct <= mc.p95ReturnPct);
  assert.ok(mc.probPositivePct >= 0 && mc.probPositivePct <= 100);
  assert.ok(mc.probKillSwitchPct >= 0 && mc.probKillSwitchPct <= 100);
  assert.ok(mc.p95MaxDdPct >= 0 && mc.p95MaxDdPct <= 100);

  // Correlation matrix across BTC, ETH (correlated), XAU (inverse/uncorrelated)
  const makeSeries = (fn: (i: number) => number): Candle[] => {
    const start = Date.UTC(2026, 10, 1);
    return Array.from({ length: 40 }, (_, i) => {
      const c = fn(i);
      return { timestamp: start + i * 3_600_000, open: c, high: c * 1.005, low: c * 0.995, close: c, volume: 100 };
    });
  };
  const map = new Map<string, Candle[]>([
    ["BTC_USDT", makeSeries((i) => 100 * Math.exp(0.01 * Math.sin(i * 0.5) + i * 0.002))],
    ["ETH_USDT", makeSeries((i) => 50 * Math.exp(0.01 * Math.sin(i * 0.5) + i * 0.002))],
    ["XAU_USDT", makeSeries((i) => 2000 * Math.exp(-0.005 * Math.sin(i * 0.5) + (i % 2 === 0 ? 0.003 : -0.002)))],
  ]);

  const corr = computeCorrelationMatrix(map);
  assert.deepEqual(corr.symbols, ["BTC_USDT", "ETH_USDT", "XAU_USDT"]);
  for (let i = 0; i < corr.matrix.length; i++) {
    assert.equal(corr.matrix[i]![i], 1);
    for (let j = 0; j < corr.matrix.length; j++) {
      const v = corr.matrix[i]![j]!;
      assert.ok(v >= -1 && v <= 1, `off-diagonal correlation ${v} out of [-1, 1]`);
    }
  }
  assert.ok(corr.highPairs.some((p) => p.a === "BTC_USDT" && p.b === "ETH_USDT" && p.corr >= 0.9));
});

test("chatWithQuantAi & evaluateSignalWithAi call Gemini format, parse actions, and fail open on 429/error", async () => {
  const cfg: AiProviderConfig = {
    provider: "gemini",
    mode: "veto_and_size",
    model: "gemini-2.5-flash",
    apiKey: "test-key-1234",
  };

  let capturedUrl = "";
  let capturedBody = "";
  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedBody = String(init?.body ?? "");
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                {
                  text:
                    "Consider switching to auto_regime_router.\n\n```actions\n" +
                    JSON.stringify([
                      { label: "Usar Auto Regime", kind: "set_strategy", payload: { strategyName: "auto_regime_router" } },
                    ]) +
                    "\n```",
                },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }) as typeof fetch;

  const chat = await chatWithQuantAi(cfg, "Qual estratégia devo usar?", [], { equity: 1000 }, "pt", mockFetch);
  assert.ok(capturedUrl.includes("generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent"));
  assert.ok(capturedUrl.includes("key=test-key-1234"));
  const parsedReq = JSON.parse(capturedBody) as { systemInstruction?: { parts?: unknown[] }; contents?: unknown[] };
  assert.ok(Array.isArray(parsedReq.systemInstruction?.parts));
  assert.ok(Array.isArray(parsedReq.contents));
  assert.equal(chat.reply, "Consider switching to auto_regime_router.");
  assert.equal(chat.suggestedActions.length, 1);
  assert.equal(chat.suggestedActions[0]!.kind, "set_strategy");

  // evaluateSignalWithAi graceful APPROVE fallback on HTTP 429 and network failure
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response("rate limited", { status: 429 })) as typeof fetch;
    const v429 = await evaluateSignalWithAi(cfg, {
      symbol: "BTC_USDT",
      side: "LONG",
      strategy: "auto_regime_router",
      signalPrice: 100,
      stopLoss: 96,
      takeProfit: 108,
      reason: "test",
    });
    assert.equal(v429.decision, "APPROVE");

    globalThis.fetch = (async () => {
      throw new Error("network down");
    }) as typeof fetch;
    const vNet = await evaluateSignalWithAi(cfg, {
      symbol: "BTC_USDT",
      side: "LONG",
      strategy: "auto_regime_router",
      signalPrice: 100,
      stopLoss: 96,
      takeProfit: 108,
      reason: "test",
    });
    assert.equal(vNet.decision, "APPROVE");
  } finally {
    globalThis.fetch = origFetch;
  }
});
