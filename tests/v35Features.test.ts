import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { MexcWsTickerStream, parseMexcWsTickerMessage } from "../src/exchange/mexcWs.ts";
import { ALLOWED_CANDLE_TIMEFRAMES, resolveCandleTimeframe } from "../src/paper/multiRunner.ts";

test("parseMexcWsTickerMessage parses push.ticker JSON & object frames and rejects noise", () => {
  const rawJson = JSON.stringify({
    channel: "push.ticker",
    ts: 1734200000123,
    data: {
      symbol: "BTC_USDT",
      lastPrice: 95000,
      fairPrice: 95010,
      bid1: 94995,
      ask1: 95005,
      fundingRate: 0.00012,
      volume24: 123456.78,
      timestamp: 1734200000456,
    },
  });

  const parsed = parseMexcWsTickerMessage(rawJson);
  assert.ok(parsed);
  assert.equal(parsed.symbol, "BTC_USDT");
  assert.equal(parsed.lastPrice, 95000);
  assert.equal(parsed.fairPrice, 95010);
  assert.equal(parsed.bid1, 94995);
  assert.equal(parsed.ask1, 95005);
  assert.ok(Math.abs(parsed.spreadPct - ((10 / 95000) * 100)) < 1e-9);
  assert.equal(parsed.fundingRate, 0.00012);
  assert.equal(parsed.volume24h, 123456.78);
  assert.equal(parsed.timestamp, 1734200000456);

  // Fallback fairPrice/bid1/ask1 to lastPrice when omitted
  const minimal = parseMexcWsTickerMessage({
    channel: "push.ticker",
    data: { symbol: "SOL_USDT", lastPrice: 210.5 },
  });
  assert.ok(minimal);
  assert.equal(minimal.fairPrice, 210.5);
  assert.equal(minimal.bid1, 210.5);
  assert.equal(minimal.ask1, 210.5);
  assert.equal(minimal.spreadPct, 0);

  // Non-ticker / pong / malformed frames return null
  assert.equal(parseMexcWsTickerMessage(JSON.stringify({ channel: "pong", data: 12345 })), null);
  assert.equal(parseMexcWsTickerMessage("{not valid json"), null);
  assert.equal(parseMexcWsTickerMessage({ channel: "push.ticker", data: { symbol: "", lastPrice: 100 } }), null);
  assert.equal(parseMexcWsTickerMessage({ channel: "push.ticker", data: { symbol: "BTC_USDT", lastPrice: 0 } }), null);
});

test("MexcWsTickerStream reports clean initial state and handles stop cleanly", () => {
  const stream = new MexcWsTickerStream(["BTC_USDT", "ETH_USDT", "BTC_USDT"]);
  assert.equal(stream.isConnected(), false);
  assert.equal(stream.getTicker("BTC_USDT"), undefined);
  assert.equal(stream.getLatestTickers().size, 0);
  stream.stop();
  assert.equal(stream.isConnected(), false);
});

test("Candle timeframe routing supports Min1 through Day1 without falling back to Min60", () => {
  for (const tf of ["Min1", "Min5", "Min15", "Min30", "Min60", "Hour4", "Day1"]) {
    assert.ok((ALLOWED_CANDLE_TIMEFRAMES as readonly string[]).includes(tf));
    assert.equal(resolveCandleTimeframe(tf), tf);
  }
  assert.equal(resolveCandleTimeframe("InvalidTf"), "Min60");

  // Also ensure TradingView mapping in desktop-ui maps 1m -> Min1
  const tvSrc = fs.readFileSync(path.resolve(process.cwd(), "desktop-ui/views/tradingview.ts"), "utf8");
  assert.match(tvSrc, /"1":\s*"Min1"/);
});
