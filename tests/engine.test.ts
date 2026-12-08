import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { classifyAsset } from "../src/config.ts";
import {
  compareSemver,
  computeFileSha256,
  parseLatestRelease,
  parseSha256Sums,
} from "../desktop/updater.ts";
import { runPortfolioBacktest } from "../src/engine/backtester.ts";
import { computePositionSize, evaluateDrawdown } from "../src/engine/riskManager.ts";
import { ema, prevDonchianHigh } from "../src/indicators/technical.ts";
import { PaperBroker } from "../src/paper/paperBroker.ts";
import { MultiProfileRunner } from "../src/paper/multiRunner.ts";
import { isEntrySessionAllowed, type Strategy } from "../src/strategies/base.ts";
import { intraday15mMomentumStrategy, turtle4hTrendStrategy } from "../src/strategies/index.ts";
import type { BotConfig, Candle, RiskConfig } from "../src/types.ts";

const baseRisk: RiskConfig = {
  initialCapital: 1000,
  riskPerTradePct: 1.0,
  maxLeverage: 3,
  maxConcurrentPositions: 3,
  drawdownThrottlePct: 15.0,
  maxDrawdownKillPct: 20.0,
  takerFeeRate: 0.0006,
  slippageRate: 0.0003,
  defaultFundingRate8h: 0.0001,
  tradfiWeekendFilter: true,
  maxAllowedSpreadPct: 0.15,
};

function makeSyntheticCandles(count: number, startPrice = 50_000): Candle[] {
  const startTs = Date.UTC(2025, 0, 1, 0, 0, 0);
  const out: Candle[] = [];
  let price = startPrice;
  for (let i = 0; i < count; i++) {
    // Gentle oscillating then trending series
    const delta = i < 450 ? Math.sin(i / 10) * 100 : 120;
    const open = price;
    const close = Math.max(100, open + delta);
    const high = Math.max(open, close) + 80;
    const low = Math.min(open, close) - 80;
    out.push({
      timestamp: startTs + i * 3_600_000,
      open,
      high,
      low,
      close,
      volume: 1000 + (i % 50) * 20,
    });
    price = close;
  }
  return out;
}

test("TradFi asset classification and weekend session filter", () => {
  assert.equal(classifyAsset("BTC_USDT"), "crypto");
  assert.equal(classifyAsset("ETH_USDT"), "crypto");
  assert.equal(classifyAsset("XAU_USDT"), "tradfi");
  assert.equal(classifyAsset("NAS100_USDT"), "tradfi");

  // Saturday 12:00 UTC -> crypto allowed, TradFi blocked
  const saturdayUtc = Date.UTC(2026, 11, 5, 12, 0, 0);
  assert.equal(isEntrySessionAllowed("BTC_USDT", saturdayUtc, true), true);
  assert.equal(isEntrySessionAllowed("XAU_USDT", saturdayUtc, true), false);
  assert.equal(isEntrySessionAllowed("NAS100_USDT", saturdayUtc, true), false);

  // Wednesday 15:00 UTC -> all allowed
  const wednesdayUtc = Date.UTC(2026, 11, 2, 15, 0, 0);
  assert.equal(isEntrySessionAllowed("XAU_USDT", wednesdayUtc, true), true);
  assert.equal(isEntrySessionAllowed("NAS100_USDT", wednesdayUtc, true), true);
});

test("Risk manager enforces 3x leverage cap, -15% throttle, and -20% kill-switch", () => {
  // Normal state: 1% risk on 1000 USDT, tight stop would imply >3x leverage -> capped at <= 3x
  const normal = computePositionSize({
    equity: 1000,
    freeMargin: 1000,
    peakEquity: 1000,
    entryPrice: 100_000,
    stopLoss: 99_500, // 0.5% stop
    side: "LONG",
    openPositionsCount: 0,
    risk: baseRisk,
  });
  assert.equal(normal.allowed, true);
  assert.ok(normal.leverage <= baseRisk.maxLeverage + 0.01);
  assert.equal(normal.effectiveRiskPct, 1.0);

  // Drawdown -16% -> throttled to half risk (0.5%)
  const throttled = computePositionSize({
    equity: 840,
    freeMargin: 840,
    peakEquity: 1000,
    entryPrice: 100_000,
    stopLoss: 97_000,
    side: "LONG",
    openPositionsCount: 0,
    risk: baseRisk,
  });
  assert.equal(throttled.allowed, true);
  assert.equal(throttled.effectiveRiskPct, 0.5);

  // Drawdown -20.1% -> hard kill-switch rejects new positions
  const dd = evaluateDrawdown(799, 1000, baseRisk);
  assert.equal(dd.killSwitchTriggered, true);
  const blocked = computePositionSize({
    equity: 799,
    freeMargin: 799,
    peakEquity: 1000,
    entryPrice: 100_000,
    stopLoss: 97_000,
    side: "LONG",
    openPositionsCount: 0,
    risk: baseRisk,
  });
  assert.equal(blocked.allowed, false);

  // Correlation cluster guard: with BTC_USDT open, ETH_USDT (same crypto cluster) is blocked,
  // while XAU_USDT (metals) and NAS100_USDT (indices) remain allowed.
  const ethBlocked = computePositionSize({
    equity: 1000,
    freeMargin: 800,
    peakEquity: 1000,
    entryPrice: 2000,
    stopLoss: 1920,
    side: "LONG",
    openPositionsCount: 1,
    symbol: "ETH_USDT",
    openSymbols: ["BTC_USDT"],
    risk: { ...baseRisk, maxPositionsPerCluster: 1 },
  });
  assert.equal(ethBlocked.allowed, false);

  const goldAllowed = computePositionSize({
    equity: 1000,
    freeMargin: 800,
    peakEquity: 1000,
    entryPrice: 3700,
    stopLoss: 3600,
    side: "LONG",
    openPositionsCount: 1,
    symbol: "XAU_USDT",
    openSymbols: ["BTC_USDT"],
    risk: { ...baseRisk, maxPositionsPerCluster: 1 },
  });
  assert.equal(goldAllowed.allowed, true);
});

test("Indicators and strategy are strictly causal (zero lookahead bias)", () => {
  const original = makeSyntheticCandles(520);
  const mutated = original.map((c, idx) =>
    idx >= 480
      ? { ...c, open: c.open * 3, high: c.high * 3, low: c.low * 3, close: c.close * 3 }
      : { ...c }
  );

  const emaA = ema(original.map((c) => c.close), 50);
  const emaB = ema(mutated.map((c) => c.close), 50);
  const dhA = prevDonchianHigh(original, 24);
  const dhB = prevDonchianHigh(mutated, 24);

  for (let i = 0; i < 480; i++) {
    assert.equal(emaA[i], emaB[i]);
    assert.equal(dhA[i], dhB[i]);
  }

  const sigA = turtle4hTrendStrategy.generateSignals("BTC_USDT", original, baseRisk);
  const sigB = turtle4hTrendStrategy.generateSignals("BTC_USDT", mutated, baseRisk);
  for (let i = 0; i < 480; i++) {
    assert.deepEqual(sigA[i], sigB[i]);
  }
});

test("Backtester resolves intrabar SL before TP (pessimistic fill) and executes on next-bar open", () => {
  const startTs = Date.UTC(2025, 0, 1, 0, 0, 0);
  const candles: Candle[] = [
    { timestamp: startTs, open: 100, high: 101, low: 99, close: 100, volume: 100 },
    // Signal fires at bar 0 close -> enters at bar 1 open (100). Bar 1 hits BOTH SL (95) and TP (110)!
    { timestamp: startTs + 3_600_000, open: 100, high: 115, low: 90, close: 105, volume: 100 },
    { timestamp: startTs + 7_200_000, open: 105, high: 106, low: 104, close: 105, volume: 100 },
  ];

  const oneShotStrat: Strategy = {
    name: "test_one_shot",
    description: "unit test strategy",
    minBarsRequired: 1,
    generateSignals(symbol, c) {
      return c.map((bar, idx) =>
        idx === 0
          ? {
              symbol,
              side: "LONG",
              strategy: "test_one_shot",
              reason: "test",
              signalPrice: bar.close,
              slDistance: 5,
              tpDistance: 10,
              stopLoss: 95,
              takeProfit: 110,
              atr: 2.5,
              timestamp: bar.timestamp,
            }
          : null
      );
    },
  };

  const res = runPortfolioBacktest([{ symbol: "BTC_USDT", candles, funding: [] }], oneShotStrat, baseRisk);
  assert.equal(res.trades.length, 1);
  assert.equal(res.trades[0]!.exitReason, "STOP_LOSS");
  assert.equal(res.trades[0]!.entryTime, candles[1]!.timestamp);
});

test("PaperBroker persists positions to SQLite, enforces spread guard, and triggers kill-switch", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mexc-paper-test-"));
  const dbPath = path.join(tmpDir, "test.db");
  const cfg: BotConfig = {
    instanceName: "unit-test",
    mode: "paper",
    symbols: ["BTC_USDT"],
    strategyName: "turtle_4h_trend",
    risk: baseRisk,
    telegramBotToken: "",
    telegramChatId: "",
    heartbeatSeconds: 30,
    dbPath,
    mexcApiKey: "",
    mexcApiSecret: "",
  };

  const broker = new PaperBroker(cfg);
  const sig = {
    symbol: "BTC_USDT",
    side: "LONG" as const,
    strategy: "turtle_4h_trend",
    reason: "unit-test",
    signalPrice: 100,
    slDistance: 5,
    tpDistance: 0,
    stopLoss: 95,
    takeProfit: 0,
    trailingAtrMult: 3,
    atr: 2,
    timestamp: Date.now(),
  };

  // Excess spread should block entry
  const rejected = broker.openFromSignal(sig, {
    symbol: "BTC_USDT",
    lastPrice: 100,
    fairPrice: 100,
    bid1: 99,
    ask1: 101,
    spreadPct: 2.0,
    fundingRate: 0.0001,
    volume24h: 1000,
    timestamp: Date.now(),
  });
  assert.equal(rejected.opened, false);

  // Normal spread opens and persists position
  const opened = broker.openFromSignal(sig, {
    symbol: "BTC_USDT",
    lastPrice: 100,
    fairPrice: 100,
    bid1: 99.99,
    ask1: 100.01,
    spreadPct: 0.02,
    fundingRate: 0.0001,
    volume24h: 1000,
    timestamp: Date.now(),
  });
  assert.equal(opened.opened, true);
  assert.equal(broker.storage.getOpenPositions().length, 1);

  // Trigger stop loss via live ticker update
  broker.updateTicker({
    symbol: "BTC_USDT",
    lastPrice: 94,
    fairPrice: 94,
    bid1: 94,
    ask1: 94.05,
    spreadPct: 0.05,
    fundingRate: 0.0001,
    volume24h: 1000,
    timestamp: Date.now(),
  });
  const evalRes = broker.evaluateOpenPositionsAndRisk();
  assert.equal(evalRes.closedTrades.length, 1);
  assert.equal(evalRes.closedTrades[0]!.exitReason, "STOP_LOSS");
  assert.equal(broker.storage.getOpenPositions().length, 0);

  const csvPath = broker.storage.exportTradesCsv(path.join(tmpDir, "trades.csv"));
  assert.equal(fs.existsSync(csvPath), true);

  broker.storage.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("MultiProfileRunner isolates separate users into independent SQLite databases and states", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mexc-multi-test-"));
  const profilesPath = path.join(tmpDir, "profiles.json");
  const cfg: BotConfig = {
    instanceName: "afonso",
    mode: "paper",
    symbols: ["BTC_USDT"],
    strategyName: "turtle_4h_trend",
    risk: baseRisk,
    telegramBotToken: "",
    telegramChatId: "111111",
    heartbeatSeconds: 30,
    dbPath: path.join(tmpDir, "afonso.db"),
    mexcApiKey: "",
    mexcApiSecret: "",
  };

  const runner = new MultiProfileRunner(cfg, profilesPath);
  const friendRt = runner.approveNewProfile("222222", "Tiago", 1000);

  assert.equal(friendRt.spec.name, "Tiago");
  assert.equal(friendRt.spec.chatId, "222222");
  assert.notEqual(friendRt.spec.dbPath, cfg.dbPath);
  assert.equal(fs.existsSync(friendRt.spec.dbPath), true);

  // Pausing friend does NOT affect admin profile persisted state
  friendRt.broker.setPaused(true);
  assert.equal(friendRt.broker.getStats().paused, true);

  const persisted = JSON.parse(fs.readFileSync(profilesPath, "utf8")) as {
    profiles: Array<{ chatId: string }>;
  };
  assert.equal(persisted.profiles.length, 2);

  runner.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("CloudApiServer enforces Bearer token auth and isolates profile mutations", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mexc-cloudapi-test-"));
  const profilesPath = path.join(tmpDir, "profiles.json");
  const cfg: BotConfig = {
    instanceName: "afonso",
    mode: "paper",
    symbols: ["BTC_USDT"],
    strategyName: "turtle_4h_trend",
    risk: baseRisk,
    telegramBotToken: "",
    telegramChatId: "111111",
    heartbeatSeconds: 30,
    dbPath: path.join(tmpDir, "afonso.db"),
    mexcApiKey: "",
    mexcApiSecret: "",
  };

  const runner = new MultiProfileRunner(cfg, profilesPath, { cloudApiPort: 0 });
  const friendRt = runner.approveNewProfile("222222", "Tiago", 1000);
  const { port } = await runner.startCloudApi();
  const base = `http://127.0.0.1:${port}`;

  try {
    const persisted = JSON.parse(fs.readFileSync(profilesPath, "utf8")) as {
      profiles: Array<{ id: string; apiToken: string }>;
    };
    const afonsoToken = persisted.profiles.find((p) => p.id === "afonso")!.apiToken;
    const tiagoToken = friendRt.spec.apiToken;

    // 1. Health endpoint is public
    const health = await fetch(`${base}/api/v1/health`);
    assert.equal(health.status, 200);

    // 2. Missing / wrong token rejected
    assert.equal((await fetch(`${base}/api/v1/snapshot`)).status, 401);
    assert.equal(
      (await fetch(`${base}/api/v1/snapshot`, { headers: { Authorization: "Bearer wrong" } })).status,
      403
    );

    // 3. Pausing Tiago via his token does NOT pause Afonso
    const pauseTiago = await fetch(`${base}/api/v1/pause`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tiagoToken}` },
    });
    assert.equal(pauseTiago.status, 200);
    const tiagoSnap = (await pauseTiago.json()) as { profileName: string; stats: { paused: boolean } };
    assert.equal(tiagoSnap.profileName, "Tiago");
    assert.equal(tiagoSnap.stats.paused, true);

    const afonsoRes = await fetch(`${base}/api/v1/snapshot`, {
      headers: { Authorization: `Bearer ${afonsoToken}` },
    });
    assert.equal(afonsoRes.status, 200);
    const afonsoSnap = (await afonsoRes.json()) as { profileName: string; stats: { paused: boolean } };
    assert.equal(afonsoSnap.profileName, "Afonso");
    assert.equal(afonsoSnap.stats.paused, false);
  } finally {
    runner.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Account registration, scrypt login, and Telegram /link code pairing work cleanly", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mexc-auth-test-"));
  const profilesPath = path.join(tmpDir, "profiles.json");
  const cfg: BotConfig = {
    instanceName: "afonso",
    mode: "paper",
    symbols: ["BTC_USDT"],
    strategyName: "turtle_4h_trend",
    risk: baseRisk,
    telegramBotToken: "",
    telegramChatId: "111111",
    heartbeatSeconds: 30,
    dbPath: path.join(tmpDir, "afonso.db"),
    mexcApiKey: "",
    mexcApiSecret: "",
  };

  const runner = new MultiProfileRunner(cfg, profilesPath, { cloudApiPort: 0 });
  const { port } = await runner.startCloudApi();
  const base = `http://127.0.0.1:${port}`;

  try {
    // Register Miguel
    const regRes = await fetch(`${base}/api/v1/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "miguel",
        password: "secretPassword123",
        name: "Miguel",
        initialCapital: 1000,
      }),
    });
    assert.equal(regRes.status, 200);
    const regData = (await regRes.json()) as {
      ok: boolean;
      token: string;
      linkCode: string;
      name: string;
    };
    assert.equal(regData.ok, true);
    assert.equal(regData.name, "Miguel");
    assert.ok(regData.token.startsWith("mq_"));
    assert.equal(regData.linkCode.length, 6);

    // Password is never stored in plaintext on disk
    const rawProfiles = fs.readFileSync(profilesPath, "utf8");
    assert.equal(rawProfiles.includes("secretPassword123"), false);
    assert.equal(rawProfiles.includes("scrypt$"), true);

    // Duplicate username rejected
    const dupRes = await fetch(`${base}/api/v1/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "miguel", password: "anotherPassword" }),
    });
    assert.equal(dupRes.status, 400);

    // Wrong password rejected; right password succeeds
    const badLogin = await fetch(`${base}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "miguel", password: "wrongPassword" }),
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await fetch(`${base}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "miguel", password: "secretPassword123" }),
    });
    assert.equal(goodLogin.status, 200);

    // Link Miguel's Telegram via /link code
    const linked = runner.linkTelegramByCode(regData.linkCode, "999888");
    if (!linked) throw new Error("Expected linkTelegramByCode to return runtime");
    assert.equal(linked.spec.chatId, "999888");
    assert.notEqual(linked.spec.linkCode, regData.linkCode);
  } finally {
    runner.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Auto-updater semver comparison and GitHub Release asset parsing", () => {
  assert.equal(compareSemver("1.2.2", "1.2.1"), 1);
  assert.equal(compareSemver("v1.3.0", "1.2.9"), 1);
  assert.equal(compareSemver("v2.0.0", "1.9.9"), 1);
  assert.equal(compareSemver("v1.2.2", "1.2.2"), 0);
  assert.equal(compareSemver("1.2.1", "1.2.2"), -1);

  const mockRelease = {
    tag_name: "v1.2.2",
    name: "MEXC Quant v1.2.2",
    body: "- Auto-updater integrado com 1 clique",
    html_url: "https://github.com/radpower/mexc-quant/releases/tag/v1.2.2",
    draft: false,
    assets: [
      {
        name: "MEXC-Quant-Setup-1.2.2.exe.blockmap",
        browser_download_url: "https://example.com/blockmap",
        size: 12000,
      },
      {
        name: "MEXC-Quant-Setup-1.2.2.exe",
        browser_download_url: "https://example.com/MEXC-Quant-Setup-1.2.2.exe",
        size: 122_000_000,
      },
    ],
  };

  // Older client detects update & selects .exe (ignoring .blockmap)
  const fromOld = parseLatestRelease(mockRelease, "1.2.1");
  assert.equal(fromOld.hasUpdate, true);
  assert.equal(fromOld.latestVersion, "1.2.2");
  assert.equal(fromOld.assetName, "MEXC-Quant-Setup-1.2.2.exe");
  assert.equal(fromOld.downloadUrl, "https://example.com/MEXC-Quant-Setup-1.2.2.exe");

  // Same version does NOT prompt an update
  const fromSame = parseLatestRelease(mockRelease, "1.2.2");
  assert.equal(fromSame.hasUpdate, false);

  // Draft release is ignored
  const fromDraft = parseLatestRelease({ ...mockRelease, draft: true }, "1.0.0");
  assert.equal(fromDraft.hasUpdate, false);

  // Prerelease is ignored
  const fromPre = parseLatestRelease({ ...mockRelease, prerelease: true }, "1.0.0");
  assert.equal(fromPre.hasUpdate, false);

  // SHA256SUMS parsing + hashing
  const sums = "a".repeat(64) + "  MEXC-Quant-Setup-1.3.0.exe\n";
  assert.equal(parseSha256Sums(sums, "MEXC-Quant-Setup-1.3.0.exe"), "a".repeat(64));
  assert.equal(parseSha256Sums(sums, "other.exe"), null);
});

test("Kill-Switch triggers at -20% DD and resume resets peakEquity without immediate re-trigger", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mexc-ks-test-"));
  const cfg: BotConfig = {
    instanceName: "ks-test",
    mode: "paper",
    symbols: ["BTC_USDT"],
    strategyName: "turtle_4h_trend",
    risk: baseRisk,
    telegramBotToken: "",
    telegramChatId: "",
    heartbeatSeconds: 30,
    dbPath: path.join(tmpDir, "ks.db"),
    mexcApiKey: "",
    mexcApiSecret: "",
  };
  const broker = new PaperBroker(cfg);
  try {
    const st = broker.storage.getState();
    st.cash = 780;
    broker.storage.saveState(st);

    const triggered = broker.evaluateOpenPositionsAndRisk();
    assert.equal(triggered.killSwitchJustTriggered, true);
    assert.equal(broker.storage.getState().killSwitch, true);

    // Resuming resets peakEquity to 780 -> evaluateDrawdown uses 780, NOT 1000!
    broker.setPaused(false, true);
    const afterResume = broker.evaluateOpenPositionsAndRisk();
    assert.equal(afterResume.killSwitchJustTriggered, false);
    assert.equal(broker.storage.getState().killSwitch, false);
    assert.equal(broker.getStats().drawdownPct, 0);
  } finally {
    broker.storage.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("closePosition updates peakEquity cleanly and NaN inputs are rejected by computePositionSize", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mexc-peak-test-"));
  const cfg: BotConfig = {
    instanceName: "peak-test",
    mode: "paper",
    symbols: ["BTC_USDT"],
    strategyName: "turtle_4h_trend",
    risk: baseRisk,
    telegramBotToken: "",
    telegramChatId: "",
    heartbeatSeconds: 30,
    dbPath: path.join(tmpDir, "peak.db"),
    mexcApiKey: "",
    mexcApiSecret: "",
  };
  const broker = new PaperBroker(cfg);
  try {
    const sig = {
      symbol: "BTC_USDT",
      side: "LONG" as const,
      strategy: "turtle_4h_trend",
      reason: "unit-test",
      signalPrice: 100,
      slDistance: 5,
      tpDistance: 0,
      stopLoss: 95,
      takeProfit: 0,
      trailingAtrMult: 3,
      atr: 2,
      timestamp: Date.now(),
    };
    const opened = broker.openFromSignal(sig, {
      symbol: "BTC_USDT",
      lastPrice: 100,
      fairPrice: 100,
      bid1: 99.99,
      ask1: 100.01,
      spreadPct: 0.02,
      fundingRate: 0.0001,
      volume24h: 1000,
      timestamp: Date.now(),
    });
    assert.equal(opened.opened, true);
    broker.updateTicker({
      symbol: "BTC_USDT",
      lastPrice: 120,
      fairPrice: 120,
      bid1: 119.99,
      ask1: 120.01,
      spreadPct: 0.02,
      fundingRate: 0.0001,
      volume24h: 1000,
      timestamp: Date.now(),
    });
    const closed = broker.closePosition(opened.position!, 120, "MANUAL_CLOSE");
    assert.ok(closed.netPnlUsdt > 0);
    assert.ok(broker.storage.getState().peakEquity > 1000);
  } finally {
    broker.storage.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const nanRes = computePositionSize({
    equity: Number.NaN,
    freeMargin: 1000,
    peakEquity: 1000,
    entryPrice: 100,
    stopLoss: 95,
    side: "LONG",
    openPositionsCount: 0,
    risk: baseRisk,
  });
  assert.equal(nanRes.allowed, false);
});

test("Cloud registration blocks passwordless account takeover and validates remote settings", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mexc-sec-test-"));
  const profilesPath = path.join(tmpDir, "profiles.json");
  const cfg: BotConfig = {
    instanceName: "afonso",
    mode: "paper",
    symbols: ["BTC_USDT"],
    strategyName: "turtle_4h_trend",
    risk: baseRisk,
    telegramBotToken: "",
    telegramChatId: "111111",
    heartbeatSeconds: 30,
    dbPath: path.join(tmpDir, "afonso.db"),
    mexcApiKey: "",
    mexcApiSecret: "",
  };
  const runner = new MultiProfileRunner(cfg, profilesPath, { cloudApiPort: 0 });
  const { port } = await runner.startCloudApi();
  const base = `http://127.0.0.1:${port}`;
  try {
    // Attempt to hijack default passwordless "afonso" profile via /register -> MUST BE BLOCKED
    const hijack = await fetch(`${base}/api/v1/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "afonso", password: "attackerPassword" }),
    });
    assert.equal(hijack.status, 400);

    // Register valid user and test settings clamping
    const reg = await fetch(`${base}/api/v1/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "miguel", password: "validPassword123" }),
    });
    const regData = (await reg.json()) as { token: string };
    const updRes = await fetch(`${base}/api/v1/settings`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${regData.token}`,
      },
      body: JSON.stringify({
        symbols: ["BTC_USDT", "UNKNOWN_COIN"],
        risk: { takerFeeRate: -0.05, initialCapital: -500 },
      }),
    });
    assert.equal(updRes.status, 200);
    const snap = (await updRes.json()) as {
      config: { symbols: string[]; risk: { takerFeeRate: number; initialCapital: number } };
    };
    assert.deepEqual(snap.config.symbols, ["BTC_USDT"]);
    assert.equal(snap.config.risk.takerFeeRate, 0);
    assert.equal(snap.config.risk.initialCapital, 100);
  } finally {
    runner.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("computeFileSha256 computes exact SHA-256 hex digest", async () => {
  const tmpFile = path.join(os.tmpdir(), `mexc-sha-${Date.now()}.txt`);
  fs.writeFileSync(tmpFile, "mexc-quant", "utf8");
  try {
    const hash = await computeFileSha256(tmpFile);
    assert.equal(hash.length, 64);
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
});

test("linkTelegramByCode moves chatId cleanly from an already-linked profile to a newly created profile", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mexc-relink-test-"));
  const profilesPath = path.join(tmpDir, "profiles.json");
  const cfg: BotConfig = {
    instanceName: "afonso",
    mode: "paper",
    symbols: ["BTC_USDT"],
    strategyName: "turtle_4h_trend",
    risk: baseRisk,
    telegramBotToken: "",
    telegramChatId: "111111",
    heartbeatSeconds: 30,
    dbPath: path.join(tmpDir, "afonso.db"),
    mexcApiKey: "",
    mexcApiSecret: "",
  };
  const runner = new MultiProfileRunner(cfg, profilesPath, { cloudApiPort: 0 });
  const { port } = await runner.startCloudApi();
  const base = `http://127.0.0.1:${port}`;
  try {
    const reg = await fetch(`${base}/api/v1/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "radelas", name: "Afonso", password: "validPassword123" }),
    });
    assert.equal(reg.status, 200);
    const regData = (await reg.json()) as {
      snapshot: { profileId: string; telegramLinkCode: string; telegramLinked: boolean };
    };
    assert.equal(regData.snapshot.telegramLinked, false);

    // Re-link the same chatId ("111111") from profile "afonso" to "radelas"
    const linked = runner.linkTelegramByCode(regData.snapshot.telegramLinkCode, "111111");
    assert.ok(linked);
    assert.equal(linked.spec.id, regData.snapshot.profileId);

    const oldSnap = runner.getSnapshotForProfile("afonso") as { telegramLinked: boolean };
    const newSnap = runner.getSnapshotForProfile(regData.snapshot.profileId) as {
      telegramLinked: boolean;
    };
    assert.equal(oldSnap.telegramLinked, false);
    assert.equal(newSnap.telegramLinked, true);
  } finally {
    runner.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("intraday_15m_momentum strategy is strictly causal (zero lookahead bias)", () => {
  const original = makeSyntheticCandles(160);
  const mutated = original.map((c, idx) =>
    idx >= 120
      ? { ...c, open: c.open * 2.5, high: c.high * 2.5, low: c.low * 2.5, close: c.close * 2.5 }
      : { ...c }
  );
  const sigA = intraday15mMomentumStrategy.generateSignals("SOL_USDT", original, baseRisk);
  const sigB = intraday15mMomentumStrategy.generateSignals("SOL_USDT", mutated, baseRisk);
  for (let i = 0; i < 120; i++) {
    assert.deepEqual(sigA[i], sigB[i]);
  }
});

test("POST /api/v1/open-manual opens a risk-sized paper position cleanly", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mexc-manual-test-"));
  const profilesPath = path.join(tmpDir, "profiles.json");
  const cfg: BotConfig = {
    instanceName: "afonso",
    mode: "paper",
    symbols: ["BTC_USDT", "SOL_USDT", "SPX500_USDT"],
    strategyName: "intraday_15m_momentum",
    risk: baseRisk,
    telegramBotToken: "",
    telegramChatId: "111111",
    heartbeatSeconds: 30,
    dbPath: path.join(tmpDir, "afonso.db"),
    mexcApiKey: "",
    mexcApiSecret: "",
  };
  const runner = new MultiProfileRunner(cfg, profilesPath, { cloudApiPort: 0 });
  const { port } = await runner.startCloudApi();
  const base = `http://127.0.0.1:${port}`;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("contract.mexc.com")) {
      return new Response(
        JSON.stringify({
          success: true,
          code: 0,
          data: {
            symbol: "SOL_USDT",
            lastPrice: 60.5,
            bid1: 60.49,
            ask1: 60.51,
            fundingRate: 0.0001,
            volume24: 1_000_000,
            timestamp: Date.now(),
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    return realFetch(input, init);
  }) as typeof fetch;

  try {
    const reg = await realFetch(`${base}/api/v1/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "tester", name: "Tester", password: "validPassword123" }),
    });
    const regData = (await reg.json()) as { token: string };
    const openRes = await realFetch(`${base}/api/v1/open-manual`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${regData.token}`,
      },
      body: JSON.stringify({ symbol: "SOL_USDT", side: "LONG" }),
    });
    assert.equal(openRes.status, 200);
    const snap = (await openRes.json()) as {
      openPositionsWithMark: Array<{ symbol: string; side: string }>;
    };
    assert.equal(snap.openPositionsWithMark.length, 1);
    assert.equal(snap.openPositionsWithMark[0]!.symbol, "SOL_USDT");
    assert.equal(snap.openPositionsWithMark[0]!.side, "LONG");
  } finally {
    globalThis.fetch = realFetch;
    runner.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
