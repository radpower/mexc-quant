import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DEFAULT_RISK_CONFIG } from "../src/config.ts";
import { evaluateTradingLaws } from "../src/engine/tradingLaws.ts";
import { PaperBroker } from "../src/paper/paperBroker.ts";
import type { BotConfig, ClosedTrade, Signal } from "../src/types.ts";

const sig: Signal = {
  symbol: "BTC_USDT",
  side: "LONG",
  strategy: "t",
  reason: "t",
  signalPrice: 100,
  slDistance: 2,
  tpDistance: 4,
  stopLoss: 98,
  takeProfit: 104,
  trailingAtrMult: 1.5,
  atr: 2,
  timestamp: 0,
};

function mkTicker(p: number) {
  return {
    symbol: "BTC_USDT",
    lastPrice: p,
    fairPrice: p,
    bid1: p,
    ask1: p,
    spreadPct: 0,
    fundingRate: 0,
    volume24h: 1,
    timestamp: Date.now(),
  };
}

test("trading laws: bad R:R is NO_GO, chasing blocked, good signal GO at 1.0x", () => {
  const base = { risk: DEFAULT_RISK_CONFIG, nowMs: Date.now(), closedTrades: [], livePrice: 100, takerFee: 0.0002 };
  assert.equal(evaluateTradingLaws({ ...base, signal: { ...sig, tpDistance: 2 } }).verdict, "NO_GO");
  assert.equal(evaluateTradingLaws({ ...base, signal: sig, livePrice: 103 }).allowed, false);
  const ok = evaluateTradingLaws({ ...base, signal: sig });
  assert.equal(ok.verdict, "GO");
  assert.equal(ok.sizeMultiplier, 1);
});

test("trading laws: 3 consecutive losses trigger cool-off", () => {
  const now = Date.now();
  const loss = (i: number) =>
    ({ id: String(i), symbol: "ETH_USDT", side: "LONG", exitTime: now - 60_000 * i, netPnlUsdt: -1, exitReason: "SIGNAL_EXIT" }) as unknown as ClosedTrade;
  const r = evaluateTradingLaws({
    signal: sig,
    risk: DEFAULT_RISK_CONFIG,
    nowMs: now,
    closedTrades: [loss(1), loss(2), loss(3)],
    livePrice: 100,
    takerFee: 0.0002,
  });
  assert.equal(r.allowed, false);
});

test("T1 closes 50% and moves SL to breakeven; trailing waits for profit", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mexc-t1-"));
  const cfg: BotConfig = {
    instanceName: "t",
    mode: "paper",
    symbols: ["BTC_USDT"],
    strategyName: "turtle_4h_trend",
    risk: { ...DEFAULT_RISK_CONFIG, tradfiWeekendFilter: false },
    telegramBotToken: "",
    telegramChatId: "",
    heartbeatSeconds: 30,
    dbPath: path.join(tmp, "t.db"),
    mexcApiKey: "",
    mexcApiSecret: "",
  };
  const b = new PaperBroker(cfg);
  try {
    const t0 = mkTicker(100);
    b.updateTicker(t0);
    const res = b.openFromSignal(sig, t0);
    assert.equal(res.opened, true);
    const q0 = res.position!.quantity;
    // small favorable move (< 0.8 * SL dist): trailing must not tighten SL
    b.updateTicker(mkTicker(100.5));
    b.evaluateOpenPositionsAndRisk();
    const slBefore = b.storage.getOpenPositions()[0]!.stopLoss;
    assert.ok(slBefore < 100, "SL must stay below entry");
    // reach T1 (~102)
    b.updateTicker(mkTicker(102.2));
    const out = b.evaluateOpenPositionsAndRisk();
    assert.equal(out.partialEvents.length, 1);
    const pos = b.storage.getOpenPositions()[0]!;
    assert.ok(Math.abs(pos.quantity - q0 / 2) < 1e-9);
    assert.equal(pos.t1Hit, true);
    assert.ok(pos.stopLoss >= pos.entryPrice);
  } finally {
    b.storage.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
