import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseRssXml, scoreNewsForPlan } from "../src/news/newsService.ts";
import { getClosedCandles } from "../src/exchange/mexcPublic.ts";
import { getStrategy, listPrimaryStrategies } from "../src/strategies/index.ts";
import { PaperBroker } from "../src/paper/paperBroker.ts";
import { PaperStorage } from "../src/paper/storage.ts";
import { CloudApiServer } from "../src/server/cloudApi.ts";
import type { BotConfig, Signal } from "../src/types.ts";

function makeTempDb(name: string): { dir: string; dbPath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `mq-v3-${name}-`));
  return { dir, dbPath: path.join(dir, "paper.db") };
}

test("parseRssXml extracts items and strips HTML safely", () => {
  const rss = `
    <rss version="2.0"><channel>
      <item>
        <title><![CDATA[Bitcoin surges &amp; leads crypto breakout]]></title>
        <link>https://example.com/btc</link>
        <media:content url="https://cdn.example.com/btc-cover.jpg?w=1200&amp;q=80" medium="image" />
        <description>&lt;p&gt;BTC rallies past key resistance.&lt;/p&gt;</description>
        <pubDate>Tue, 08 Dec 2026 10:00:00 GMT</pubDate>
      </item>
      <item>
        <title>Gold rally continues</title>
        <link>https://example.com/gold</link>
        <enclosure url="https://cdn.example.com/gold.jpg" type="image/jpeg" />
        <description>Gold futures rise.</description>
      </item>
      <item>
        <title>Invalid JS scheme ignored</title>
        <link>javascript:alert(1)</link>
      </item>
    </channel></rss>
  `;
  const parsed = parseRssXml(rss, "CoinDesk", "crypto");
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]!.title, "Bitcoin surges & leads crypto breakout");
  assert.equal(parsed[0]!.summary, "BTC rallies past key resistance.");
  assert.equal(parsed[0]!.url, "https://example.com/btc");
  assert.equal(parsed[0]!.imageUrl, "https://cdn.example.com/btc-cover.jpg?w=1200&q=80");
  assert.equal(parsed[1]!.imageUrl, "https://cdn.example.com/gold.jpg");
});

test("scoreNewsForPlan ranks open-position news above plan symbols and general news", () => {
  const now = Date.UTC(2026, 11, 8, 12, 0, 0);
  const scored = scoreNewsForPlan(
    [
      {
        id: "1",
        title: "Regional retail sales steady",
        summary: "Consumer metrics unchanged this month.",
        url: "https://example.com/1",
        source: "MarketWatch",
        category: "macro",
        publishedAt: now - 30 * 60_000,
      },
      {
        id: "2",
        title: "Gold rises on safe-haven demand",
        summary: "XAU bullion approaches resistance.",
        url: "https://example.com/2",
        source: "Investing.com",
        category: "metals",
        publishedAt: now - 45 * 60_000,
      },
      {
        id: "3",
        title: "Bitcoin ETF inflows hit monthly record",
        summary: "Spot Bitcoin (BTC) attracts institutional volume.",
        url: "https://example.com/3",
        source: "CoinDesk",
        category: "crypto",
        publishedAt: now - 3 * 3_600_000,
      },
      {
        id: "4",
        title: "Bitcoin ETF inflows hit monthly record!",
        summary: "Duplicate punctuation variant? No, same normalized title.",
        url: "https://example.com/4",
        source: "Cointelegraph",
        category: "crypto",
        publishedAt: now - 10_000,
      },
    ],
    {
      symbols: ["BTC_USDT", "XAU_USDT"],
      openSymbols: ["BTC_USDT"],
      strategyName: "trend_atr_breakout",
      riskPerTradePct: 1,
      maxLeverage: 3,
    },
    now
  );

  assert.equal(scored.length, 3);
  assert.equal(scored[0]!.id, "3");
  assert.equal(scored[0]!.impact, "high");
  assert.deepEqual(scored[0]!.openPositionMatches, ["BTC_USDT"]);
  assert.equal(scored[1]!.id, "2");
  assert.equal(scored[1]!.impact, "relevant");
  assert.equal(scored[2]!.id, "1");
  assert.equal(scored[2]!.impact, "market");
});

test("PaperStorage persists price alerts and trade journal notes", () => {
  const { dir, dbPath } = makeTempDb("storage");
  const st = new PaperStorage(dbPath, 1000);
  try {
    assert.deepEqual(st.getPriceAlerts(), []);
    st.savePriceAlerts([
      {
        id: "PA-1",
        symbol: "BTC_USDT",
        direction: "above",
        targetPrice: 60000,
        note: "Breakout level",
        createdAt: 1000,
      },
    ]);
    const alerts = st.getPriceAlerts();
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0]!.targetPrice, 60000);

    st.setTradeNote("T-99", "  Clean pullback entry  ");
    assert.deepEqual(st.getTradeNotes(), { "T-99": "Clean pullback entry" });
    st.setTradeNote("T-99", "");
    assert.deepEqual(st.getTradeNotes(), {});
  } finally {
    st.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("PaperBroker blocks new entries when dailyMaxLossPct is breached", () => {
  const { dir, dbPath } = makeTempDb("daily-guard");
  const cfg: BotConfig = {
    instanceName: "test",
    mode: "paper",
    symbols: ["BTC_USDT"],
    strategyName: "trend_atr_breakout",
    heartbeatSeconds: 60,
    dbPath,
    telegramBotToken: "",
    telegramChatId: "",
    mexcApiKey: "",
    mexcApiSecret: "",
    risk: {
      initialCapital: 1000,
      riskPerTradePct: 1,
      maxLeverage: 3,
      maxConcurrentPositions: 3,
      drawdownThrottlePct: 15,
      maxDrawdownKillPct: 20,
      dailyMaxLossPct: 2,
      takerFeeRate: 0.0006,
      slippageRate: 0.0003,
      defaultFundingRate8h: 0.0001,
      tradfiWeekendFilter: false,
      maxAllowedSpreadPct: 0.5,
    },
  };
  const broker = new PaperBroker(cfg);
  try {
    broker.storage.recordClosedTrade({
      id: "T-LOSS",
      symbol: "ETH_USDT",
      side: "LONG",
      strategy: "trend_atr_breakout",
      entryTime: Date.now() - 60_000,
      exitTime: Date.now() - 5_000,
      entryPrice: 1500,
      exitPrice: 1450,
      quantity: 0.5,
      notional: 750,
      marginUsed: 250,
      leverage: 3,
      stopLoss: 1450,
      takeProfit: 1600,
      exitReason: "STOP_LOSS",
      grossPnlUsdt: -25,
      feesUsdt: 0.9,
      fundingUsdt: 0,
      netPnlUsdt: -25.9,
      rMultiple: -1,
      returnOnEquityPct: -2.59,
    });
    const sig: Signal = {
      symbol: "BTC_USDT",
      side: "LONG",
      strategy: "trend_atr_breakout",
      reason: "test",
      signalPrice: 50000,
      slDistance: 500,
      tpDistance: 1000,
      stopLoss: 49500,
      takeProfit: 51000,
      atr: 250,
      timestamp: Date.now(),
    };
    const res = broker.openFromSignal(sig, {
      symbol: "BTC_USDT",
      lastPrice: 50000,
      fairPrice: 50000,
      bid1: 49999,
      ask1: 50001,
      spreadPct: 0.004,
      fundingRate: 0.0001,
      volume24h: 1000,
      timestamp: Date.now(),
    });
    assert.equal(res.opened, false);
    assert.match(res.reason, /Daily Max Loss Guard/i);
  } finally {
    broker.storage.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CloudApiServer routes /news, /alerts, /trade-note, and /preflight-live", async () => {
  const token = "mq_testtoken123";
  let alertCalls = 0;
  let noteCalls = 0;
  const server = new CloudApiServer(
    {
      findProfileIdByToken: (t) => (t === token ? "user1" : null),
      getSnapshotForProfile: () => ({ ok: true }),
      pauseProfile: () => ({ ok: true }),
      resumeProfile: () => ({ ok: true }),
      killProfile: () => ({ ok: true }),
      closePositionForProfile: () => ({ ok: true }),
      resetProfile: () => ({ ok: true }),
      updateProfileSettings: () => ({ ok: true }),
      runCycleNowForProfile: async () => ({ ok: true }),
      exportCsvStringForProfile: () => "id\n",
      getNewsForProfile: async (_id, refresh) => ({ ok: true, refresh, items: [] }),
      managePriceAlertsForProfile: (_id, body) => {
        alertCalls += 1;
        return { ok: true, body };
      },
      setTradeNoteForProfile: (_id, tradeId, note) => {
        noteCalls += 1;
        return { ok: true, tradeId, note };
      },
      runLivePreflightForProfile: async (_id, params) => ({
        ok: true,
        hadKeys: Boolean(params.apiKey && params.apiSecret),
        checks: [],
      }),
    },
    0,
    "127.0.0.1"
  );

  const { port } = await server.start();
  const base = `http://127.0.0.1:${port}`;
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

  try {
    const newsRes = await fetch(`${base}/api/v1/news?refresh=1`, { headers });
    assert.equal(newsRes.status, 200);
    const newsJson = (await newsRes.json()) as { refresh: boolean };
    assert.equal(newsJson.refresh, true);

    const alRes = await fetch(`${base}/api/v1/alerts`, {
      method: "POST",
      headers,
      body: JSON.stringify({ op: "add", symbol: "BTC_USDT", direction: "above", targetPrice: 60000 }),
    });
    assert.equal(alRes.status, 200);
    assert.equal(alertCalls, 1);

    const noteRes = await fetch(`${base}/api/v1/trade-note`, {
      method: "POST",
      headers,
      body: JSON.stringify({ tradeId: "T-1", note: "Good trade" }),
    });
    assert.equal(noteRes.status, 200);
    assert.equal(noteCalls, 1);

    const pfRes = await fetch(`${base}/api/v1/preflight-live`, {
      method: "POST",
      headers,
      body: JSON.stringify({ apiKey: "k", apiSecret: "s" }),
    });
    assert.equal(pfRes.status, 200);
    const pfJson = (await pfRes.json()) as { hadKeys: boolean };
    assert.equal(pfJson.hadKeys, true);
  } finally {
    server.stop();
  }
});

test("getClosedCandles respects custom 15m interval within the current hour", () => {
  const hourStart = Date.UTC(2026, 11, 8, 23, 0, 0);
  const nowMs = hourStart + 20 * 60_000; // 23:20:00 UTC -> 23:00 closed, 23:15 forming
  const candles = [
    { timestamp: hourStart - 15 * 60_000, open: 1, high: 1, low: 1, close: 1, volume: 1 }, // 22:45
    { timestamp: hourStart, open: 2, high: 2, low: 2, close: 2, volume: 2 }, // 23:00 (closed!)
    { timestamp: hourStart + 15 * 60_000, open: 3, high: 3, low: 3, close: 3, volume: 3 }, // 23:15 (forming!)
  ];
  const closed15m = getClosedCandles(candles, nowMs, 15 * 60_000);
  assert.deepEqual(
    closed15m.map((c) => c.timestamp),
    [hourStart - 15 * 60_000, hourStart]
  );
});

test("scalp_5m_momentum and scalp_1m_active are causal and listed in primary strategies", () => {
  const names = listPrimaryStrategies().map((s) => s.name);
  assert.ok(names.includes("scalp_1m_active"));
  assert.ok(names.includes("scalp_5m_momentum"));

  const baseRisk: BotConfig["risk"] = {
    initialCapital: 1000,
    riskPerTradePct: 1,
    maxLeverage: 3,
    maxConcurrentPositions: 3,
    drawdownThrottlePct: 15,
    maxDrawdownKillPct: 20,
    takerFeeRate: 0.0006,
    slippageRate: 0.0003,
    defaultFundingRate8h: 0.0001,
    tradfiWeekendFilter: false,
    maxAllowedSpreadPct: 0.15,
  };

  for (const name of ["scalp_5m_momentum", "scalp_1m_active"] as const) {
    const strat = getStrategy(name);
    const bars = Array.from({ length: 80 }, (_, idx) => {
      const px = 50_000 + idx * 35 + Math.sin(idx / 3) * 40;
      return {
        timestamp: 1_700_000_000_000 + idx * 60_000,
        open: px - 10,
        high: px + 25,
        low: px - 25,
        close: px,
        volume: 100,
      };
    });
    const sigA = strat.generateSignals("BTC_USDT", bars, baseRisk);
    const mutated = bars.map((b, i) =>
      i >= 60 ? { ...b, close: b.close * 0.5, low: b.low * 0.5, high: b.high * 0.5 } : b
    );
    const sigB = strat.generateSignals("BTC_USDT", mutated, baseRisk);
    assert.deepEqual(sigA.slice(0, 60), sigB.slice(0, 60));
  }
});
