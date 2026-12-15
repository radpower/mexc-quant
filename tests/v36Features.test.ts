import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DEFAULT_NOTIFICATION_PREFS, DEFAULT_RISK_CONFIG } from "../src/config.ts";
import { computeEdgeAttribution, computeRiskCalculatorPreview } from "../src/engine/analytics.ts";
import { ShadowArena } from "../src/engine/shadowTracker.ts";
import type { LiveTicker } from "../src/exchange/mexcPublic.ts";
import { isWithinQuietHours, MultiProfileRunner } from "../src/paper/multiRunner.ts";
import { PaperBroker } from "../src/paper/paperBroker.ts";
import {
  buildAlertsView,
  buildChartMenuView,
  buildHealthView,
  buildMacroView,
  buildNotifyView,
  buildPositionsView,
} from "../src/paper/telegramViews.ts";
import {
  renderAssetPnlChartPng,
  renderCandleChartPng,
  renderDrawdownChartPng,
} from "../src/telegram/chartPng.ts";
import type { BotConfig, Candle, ClosedTrade, PendingOrder } from "../src/types.ts";

function makeBrokerConfig(dir: string, riskOverrides: Partial<BotConfig["risk"]> = {}): BotConfig {
  return {
    instanceName: "v36-test",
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
}

function mkTicker(symbol: string, price: number): LiveTicker {
  return {
    symbol,
    lastPrice: price,
    fairPrice: price,
    bid1: price,
    ask1: price,
    spreadPct: 0,
    fundingRate: 0.0001,
    volume24h: 100_000,
    timestamp: Date.now(),
  };
}

function mkCandles(count: number, startPrice = 50000): Candle[] {
  const out: Candle[] = [];
  const t0 = Date.UTC(2026, 6, 1, 0, 0, 0);
  let p = startPrice;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i / 6) * 180 + i * 25;
    const open = p;
    const close = Math.max(100, startPrice + wave);
    const high = Math.max(open, close) + 90;
    const low = Math.min(open, close) - 90;
    out.push({
      timestamp: t0 + i * 3_600_000,
      open,
      high,
      low,
      close,
      volume: 1000 + i * 10,
    });
    p = close;
  }
  return out;
}

test("PaperBroker pending LIMIT and STOP_ENTRY orders fill, expire, and persist", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mexc-v36-pend-"));
  const broker = new PaperBroker(
    makeBrokerConfig(tmp, { orderExecutionMode: "maker_post_only" })
  );
  try {
    const now = Date.now();
    const limitOrder: PendingOrder = {
      id: "PO-LIMIT1",
      symbol: "BTC_USDT",
      side: "LONG",
      orderType: "LIMIT",
      triggerPrice: 90_000,
      stopLoss: 88_000,
      takeProfit: 96_000,
      createdAt: now,
      status: "OPEN",
    };
    const expiredOrder: PendingOrder = {
      id: "PO-EXP1",
      symbol: "ETH_USDT",
      side: "SHORT",
      orderType: "STOP_ENTRY",
      triggerPrice: 2_800,
      stopLoss: 2_900,
      takeProfit: 2_500,
      createdAt: now - 10_000,
      expiresAt: now - 1_000,
      status: "OPEN",
    };

    broker.storage.upsertPendingOrder(limitOrder);
    broker.storage.upsertPendingOrder(expiredOrder);
    assert.equal(broker.storage.getPendingOrders(false).length, 2);

    // Price above limit -> should not fill limit yet, but should expire expiredOrder
    broker.updateTicker(mkTicker("BTC_USDT", 92_000));
    const r1 = broker.evaluatePendingOrders(now);
    assert.equal(r1.length, 1);
    assert.equal(r1[0]!.outcome, "EXPIRED");
    assert.equal(broker.storage.getPendingOrders(false).length, 1);

    // Price touches limit -> LIMIT LONG fills with 0 entry fee
    broker.updateTicker(mkTicker("BTC_USDT", 89_900));
    const r2 = broker.evaluatePendingOrders(now + 1000);
    assert.equal(r2.length, 1);
    assert.equal(r2[0]!.outcome, "FILLED");
    assert.ok(r2[0]!.position);
    assert.equal(r2[0]!.position!.entryPrice, 90_000);
    assert.equal(r2[0]!.position!.entryFeeUsdt, 0);
    assert.equal(broker.storage.getPendingOrders(false).length, 0);

    // Delete history test
    assert.equal(broker.storage.deletePendingOrder("PO-EXP1"), true);
    assert.equal(broker.storage.deletePendingOrder("PO-NONEXISTENT"), false);
  } finally {
    broker.storage.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("PaperBroker manual partial close (25%/50%) and trailingDist update", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mexc-v36-part-"));
  const broker = new PaperBroker(makeBrokerConfig(tmp));
  try {
    broker.updateTicker(mkTicker("BTC_USDT", 100_000));
    const opened = broker.openCustomOrder(
      {
        symbol: "BTC_USDT",
        side: "LONG",
        stopLoss: 98_000,
        takeProfit: 106_000,
        riskPct: 1.5,
        leverage: 3,
      },
      mkTicker("BTC_USDT", 100_000)
    );
    assert.equal(opened.opened, true);
    const origQty = opened.position!.quantity;

    // Close 25% at profit without moving SL to BE
    const ev25 = broker.closePositionPartialFraction("BTC_USDT", 102_000, 0.25, false);
    assert.ok(ev25.realizedPnlUsdt > 0);
    let pos = broker.storage.getOpenPositions()[0]!;
    assert.ok(Math.abs(pos.quantity - origQty * 0.75) < 1e-8);
    assert.equal(pos.stopLoss, 98_000);

    // Enable manual trailing stop
    broker.updateTicker(mkTicker("BTC_USDT", 103_000));
    pos = broker.updatePositionSlTp("BTC_USDT", { trailingDist: 1500 });
    assert.equal(pos.trailingDist, 1500);

    // Close 50% of remaining and shift SL -> BE
    const ev50 = broker.closePositionPartialFraction("BTC_USDT", 103_000, 0.5, true);
    assert.ok(ev50.newStopLoss > 100_000);
    pos = broker.storage.getOpenPositions()[0]!;
    assert.equal(pos.t1Hit, true);
  } finally {
    broker.storage.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("computeEdgeAttribution aggregates sessions, DOW, 24h hours, strategies, and tags", () => {
  const trades: ClosedTrade[] = [
    {
      id: "T1",
      symbol: "BTC_USDT",
      side: "LONG",
      strategy: "turtle_4h_trend",
      entryTime: Date.UTC(2026, 6, 6, 14, 0, 0), // Monday, New York (14 UTC)
      exitTime: Date.UTC(2026, 6, 6, 16, 0, 0),
      entryPrice: 100,
      exitPrice: 105,
      quantity: 1,
      notional: 100,
      marginUsed: 33,
      leverage: 3,
      stopLoss: 98,
      takeProfit: 105,
      exitReason: "TAKE_PROFIT",
      grossPnlUsdt: 5,
      feesUsdt: 0.1,
      fundingUsdt: 0,
      netPnlUsdt: 4.9,
      rMultiple: 2.45,
      returnOnEquityPct: 0.49,
    },
    {
      id: "T2",
      symbol: "ETH_USDT",
      side: "SHORT",
      strategy: "mean_reversion_rsi",
      entryTime: Date.UTC(2026, 6, 7, 3, 0, 0), // Tuesday, Asia (03 UTC)
      exitTime: Date.UTC(2026, 6, 7, 5, 0, 0),
      entryPrice: 100,
      exitPrice: 102,
      quantity: 1,
      notional: 100,
      marginUsed: 33,
      leverage: 3,
      stopLoss: 102,
      takeProfit: 96,
      exitReason: "STOP_LOSS",
      grossPnlUsdt: -2,
      feesUsdt: 0.1,
      fundingUsdt: 0,
      netPnlUsdt: -2.1,
      rMultiple: -1.05,
      returnOnEquityPct: -0.21,
    },
  ];
  const tags = { T1: ["A+ Setup", "Trend Clean"], T2: ["News Spike"] };
  const ea = computeEdgeAttribution(trades, tags);
  assert.equal(ea.sampleSize, 2);
  assert.equal(ea.bySession.find((s) => s.key === "NEW_YORK")?.netPnlUsdt, 4.9);
  assert.equal(ea.bySession.find((s) => s.key === "ASIA")?.netPnlUsdt, -2.1);
  assert.equal(ea.byDayOfWeek.find((d) => d.key === "MON")?.wins, 1);
  assert.equal(ea.byHourUtc[14]?.trades, 1);
  assert.equal(ea.byHourUtc[3]?.netPnlUsdt, -2.1);
  assert.equal(ea.byStrategy.length, 2);
  assert.equal(ea.byTag.find((tg) => tg.key === "A+ Setup")?.netPnlUsdt, 4.9);

  const preview = computeRiskCalculatorPreview({
    equity: 1000,
    side: "LONG",
    entryPrice: 100,
    stopLoss: 98,
    takeProfit: 106,
    riskPct: 1,
    maxLeverage: 3,
    feeRate: 0.0002,
  });
  assert.equal(preview.valid, true);
  assert.equal(preview.rrRatio, 3);
  assert.ok(preview.liquidationPrice > 0 && preview.liquidationPrice < 100);
});

test("ShadowArena steps closed candles and round-trips serialization", () => {
  const arena = new ShadowArena(["turtle_4h_trend", "cta_trailing_trend"], 1000);
  const candles = mkCandles(260, 50_000);
  arena.stepSymbol(
    "BTC_USDT",
    candles,
    { ...DEFAULT_RISK_CONFIG, tradfiWeekendFilter: false },
    new Map([["BTC_USDT", candles[candles.length - 1]!.close]])
  );
  const snaps = arena.getSnapshots();
  assert.equal(snaps.length, 2);
  const raw = arena.serialize();
  const restored = new ShadowArena(["turtle_4h_trend", "cta_trailing_trend"], 1000, raw);
  assert.equal(restored.getSnapshots().length, 2);
  assert.equal(restored.getSnapshots()[0]!.strategyName, snaps[0]!.strategyName);
});

test("isWithinQuietHours and NotificationPrefs persistence handle overnight and daytime ranges", () => {
  const overnight = {
    ...DEFAULT_NOTIFICATION_PREFS,
    quietHoursEnabled: true,
    quietStartUtc: 23,
    quietEndUtc: 7,
  };
  assert.equal(isWithinQuietHours(overnight, new Date(Date.UTC(2026, 6, 1, 23, 30))), true);
  assert.equal(isWithinQuietHours(overnight, new Date(Date.UTC(2026, 6, 1, 3, 0))), true);
  assert.equal(isWithinQuietHours(overnight, new Date(Date.UTC(2026, 6, 1, 14, 0))), false);

  const daytime = {
    ...DEFAULT_NOTIFICATION_PREFS,
    quietHoursEnabled: true,
    quietStartUtc: 12,
    quietEndUtc: 15,
  };
  assert.equal(isWithinQuietHours(daytime, new Date(Date.UTC(2026, 6, 1, 13, 0))), true);
  assert.equal(isWithinQuietHours(daytime, new Date(Date.UTC(2026, 6, 1, 16, 0))), false);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mexc-v36-prefs-"));
  const broker = new PaperBroker(makeBrokerConfig(tmp));
  try {
    const next = broker.storage.setNotifyPrefs({ regimeAlerts: true, quietHoursEnabled: true });
    assert.equal(next.regimeAlerts, true);
    assert.equal(next.quietHoursEnabled, true);
    assert.equal(broker.storage.getNotifyPrefs().regimeAlerts, true);
  } finally {
    broker.storage.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("PNG renderers (Drawdown, Asset PnL, Candle with Pending Orders) emit valid PNG buffers", () => {
  const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ddPng = renderDrawdownChartPng(
    [
      { ts: 1_700_000_000_000, drawdownPct: 0 },
      { ts: 1_700_003_600_000, drawdownPct: 4.5 },
      { ts: 1_700_007_200_000, drawdownPct: 2.1 },
    ],
    { profileName: "Test", currentDdPct: 2.1, maxDdPct: 4.5, throttlePct: 15, killPct: 20 }
  );
  assert.ok(ddPng.subarray(0, 8).equals(pngSig));
  assert.equal(ddPng.readUInt32BE(16), 1080);
  assert.equal(ddPng.readUInt32BE(20), 620);

  const assetPng = renderAssetPnlChartPng(
    [
      { symbol: "BTC_USDT", pnlUsdt: 42.5, trades: 4, winRatePct: 75 },
      { symbol: "ETH_USDT", pnlUsdt: -12.3, trades: 2, winRatePct: 0 },
    ],
    { profileName: "Test", totalPnlUsdt: 30.2, totalTrades: 6 }
  );
  assert.ok(assetPng.subarray(0, 8).equals(pngSig));
  assert.equal(assetPng.readUInt32BE(16), 1080);
  assert.equal(assetPng.readUInt32BE(20), 620);

  const candlePng = renderCandleChartPng("BTC_USDT", mkCandles(40, 90_000), {
    timeframeLabel: "4H",
    pendingOrders: [{ side: "LONG", orderType: "LIMIT", price: 88_500 }],
  });
  assert.ok(candlePng.subarray(0, 8).equals(pngSig));
});

test("Telegram Pro views build /alerts, /macro, /notify, /health, /chart, and /positions callbacks", () => {
  const tickers = new Map<string, LiveTicker>([["BTC_USDT", mkTicker("BTC_USDT", 95_000)]]);
  const alertsView = buildAlertsView(
    [
      {
        id: "PA-1",
        symbol: "BTC_USDT",
        direction: "above",
        targetPrice: 100_000,
        createdAt: Date.now(),
      },
    ],
    tickers,
    ["BTC_USDT", "ETH_USDT"]
  );
  assert.match(alertsView.text, /Alertas de Preço/);
  assert.ok(alertsView.keyboard?.flat().some((b) => b.callback_data === "alert_del:PA-1"));

  const macroView = buildMacroView({
    inBlackout: false,
    blackoutReason: "",
    guardMinutes: 30,
    activeEvent: null,
    nextEvent: null,
    minutesToNext: null,
    upcoming: [],
    updatedAt: Date.now(),
  });
  assert.match(macroView.text, /Calendário Macro/);

  const notifyView = buildNotifyView(DEFAULT_NOTIFICATION_PREFS);
  assert.ok(notifyView.keyboard?.flat().some((b) => b.callback_data === "notify_toggle:entries"));

  const healthView = buildHealthView({
    ok: true,
    version: "3.6.0",
    uptimeSec: 120,
    wsConnected: true,
    wsLastTickAgoSec: 1,
    memRssMb: 48.5,
    activeProfiles: 2,
  });
  assert.match(healthView.text, /3\.6\.0/);

  const posView = buildPositionsView({
    stats: {
      equity: 1000,
      cash: 900,
      peakEquity: 1000,
      drawdownPct: 0,
      throttled: false,
      paused: false,
      killSwitch: false,
      openPositions: [
        {
          id: "P1",
          symbol: "BTC_USDT",
          side: "LONG",
          strategy: "s",
          entryTime: Date.now(),
          entryPrice: 95_000,
          quantity: 0.01,
          notional: 950,
          marginUsed: 100,
          leverage: 9.5,
          stopLoss: 93_000,
          takeProfit: 99_000,
          initialRiskUsdt: 20,
          entryFeeUsdt: 0,
          fundingPaidUsdt: 0,
          lastFundingTime: Date.now(),
          reason: "test",
        },
      ],
      closedCount: 0,
      winRatePct: 0,
      profitFactor: 0,
      netProfitUsdt: 0,
      netReturnPct: 0,
      totalFeesUsdt: 0,
      totalFundingUsdt: 0,
      daysRunning: 1,
    },
    risk: DEFAULT_RISK_CONFIG,
    symbols: ["BTC_USDT"],
    latestTickers: tickers,
    getLatestPrice: () => 95_500,
    recentTrades: [],
  });
  assert.ok(posView.keyboard?.flat().some((b) => b.callback_data === "partial_pos:BTC_USDT:50"));
  assert.ok(posView.keyboard?.flat().some((b) => b.callback_data === "nudge_sl:BTC_USDT:-0.5"));

  const chartMenu = buildChartMenuView({
    stats: {
      equity: 1000,
      cash: 1000,
      peakEquity: 1000,
      drawdownPct: 0,
      throttled: false,
      paused: false,
      killSwitch: false,
      openPositions: [],
      closedCount: 0,
      winRatePct: 0,
      profitFactor: 0,
      netProfitUsdt: 0,
      netReturnPct: 0,
      totalFeesUsdt: 0,
      totalFundingUsdt: 0,
      daysRunning: 1,
    },
    risk: DEFAULT_RISK_CONFIG,
    symbols: ["BTC_USDT"],
    latestTickers: tickers,
    getLatestPrice: () => 95_000,
    recentTrades: [],
  });
  assert.ok(chartMenu.keyboard?.flat().some((b) => b.callback_data === "chart:dd"));
  assert.ok(chartMenu.keyboard?.flat().some((b) => b.callback_data === "chart:assets"));
});

test("CloudApiServer v3.6.0 routes: /pending-orders, /trade-note tags, /backup, /restore, /health, /events SSE", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mexc-v36-api-"));
  const runner = new MultiProfileRunner(
    makeBrokerConfig(tmp),
    path.join(tmp, "profiles.json"),
    { cloudApiPort: 0 }
  );
  try {
    const { port } = await runner.startCloudApi();
    const base = `http://127.0.0.1:${port}`;
    const regRes = await fetch(`${base}/api/v1/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "tester36", password: "secret_password_36", initialCapital: 1000 }),
    });
    const regJson = (await regRes.json()) as { ok: boolean; token: string };
    assert.equal(regJson.ok, true);
    const authHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${regJson.token}`,
    };

    // Health
    const healthRes = await fetch(`${base}/api/v1/health`);
    const healthJson = (await healthRes.json()) as { ok: boolean; version: string };
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.version, "3.6.0");

    // Pending orders add + cancel
    const addPo = await fetch(`${base}/api/v1/pending-orders`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        op: "add",
        symbol: "BTC_USDT",
        side: "LONG",
        orderType: "LIMIT",
        triggerPrice: 80_000,
        stopLoss: 78_000,
        takeProfit: 86_000,
        expiryHours: 24,
      }),
    });
    const poSnap = (await addPo.json()) as { pendingOrders: PendingOrder[] };
    assert.equal(poSnap.pendingOrders.length, 1);
    const poId = poSnap.pendingOrders[0]!.id;

    const delPo = await fetch(`${base}/api/v1/pending-orders`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ op: "cancel", id: poId }),
    });
    const poSnapAfter = (await delPo.json()) as { pendingOrders: PendingOrder[] };
    assert.equal(poSnapAfter.pendingOrders.length, 0);

    // Trade note + tags
    const noteRes = await fetch(`${base}/api/v1/trade-note`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ tradeId: "TR-1", note: "Clean breakout", tags: ["A+ Setup", "Trend Clean"] }),
    });
    const noteSnap = (await noteRes.json()) as {
      tradeNotes: Record<string, string>;
      tradeTags: Record<string, string[]>;
    };
    assert.equal(noteSnap.tradeNotes["TR-1"], "Clean breakout");
    assert.deepEqual(noteSnap.tradeTags["TR-1"], ["A+ Setup", "Trend Clean"]);

    // Backup & Restore
    const bakRes = await fetch(`${base}/api/v1/backup`, { headers: authHeaders });
    const bakJson = (await bakRes.json()) as { schemaVersion: number; tradeTags: Record<string, string[]> };
    assert.equal(bakJson.schemaVersion, 1);
    assert.deepEqual(bakJson.tradeTags["TR-1"], ["A+ Setup", "Trend Clean"]);

    const restRes = await fetch(`${base}/api/v1/restore`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        ...bakJson,
        notifyPrefs: { regimeAlerts: true, quietHoursEnabled: true },
      }),
    });
    const restSnap = (await restRes.json()) as { notifyPrefs: { regimeAlerts: boolean } };
    assert.equal(restSnap.notifyPrefs.regimeAlerts, true);

    // SSE /api/v1/events initial snapshot frame
    const ac = new AbortController();
    const sseRes = await fetch(`${base}/api/v1/events`, {
      headers: { Authorization: `Bearer ${regJson.token}` },
      signal: ac.signal,
    });
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get("content-type") ?? "", /text\/event-stream/);
    const reader = sseRes.body!.getReader();
    const firstChunk = await reader.read();
    const text = new TextDecoder().decode(firstChunk.value);
    assert.match(text, /event: snapshot/);
    ac.abort();
  } finally {
    runner.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
