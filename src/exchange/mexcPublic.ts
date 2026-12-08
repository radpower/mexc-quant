import fs from "node:fs";
import path from "node:path";
import { classifyAsset } from "../config.ts";
import type { Candle, ContractSpec, FundingRateRecord } from "../types.ts";

const MEXC_CONTRACT_BASE = "https://contract.mexc.com";
const HOUR_MS = 3_600_000;
const CHUNK_HOURS = 1950;

export interface LiveTicker {
  symbol: string;
  lastPrice: number;
  fairPrice: number;
  bid1: number;
  ask1: number;
  spreadPct: number;
  fundingRate: number;
  volume24h: number;
  timestamp: number;
}

interface MexcApiEnvelope<T> {
  success: boolean;
  code: number;
  data: T;
  message?: string;
}

async function fetchJson<T>(url: string, retries = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          "User-Agent": "mexc-quant-bot/1.0",
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} for ${url}`);
      }
      const payload = (await res.json()) as MexcApiEnvelope<T>;
      if (!payload.success) {
        throw new Error(`MEXC API error ${payload.code}: ${payload.message ?? "unknown"}`);
      }
      return payload.data;
    } catch (err) {
      lastError = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 400 * attempt));
      }
    }
  }
  throw lastError;
}

export async function fetchContractSpecs(symbols: string[]): Promise<Map<string, ContractSpec>> {
  const raw = await fetchJson<Array<Record<string, unknown>>>(
    `${MEXC_CONTRACT_BASE}/api/v1/contract/detail`
  );
  const wanted = new Set(symbols.map((s) => s.toUpperCase()));
  const specs = new Map<string, ContractSpec>();

  for (const item of raw) {
    const sym = String(item.symbol ?? "").toUpperCase();
    if (!wanted.has(sym)) continue;
    specs.set(sym, {
      symbol: sym,
      assetClass: classifyAsset(sym),
      contractSize: Number(item.contractSize ?? 1),
      priceUnit: Number(item.priceUnit ?? 0.01),
      volUnit: Number(item.volUnit ?? 1),
      minVol: Number(item.minVol ?? 1),
      maxLeverage: Number(item.maxLeverage ?? 20),
      exchangeMakerFee: Number(item.makerFeeRate ?? 0),
      exchangeTakerFee: Number(item.takerFeeRate ?? 0.0002),
    });
  }
  return specs;
}

interface MexcKlinePayload {
  time: number[];
  open: number[];
  high: number[];
  low: number[];
  close: number[];
  vol: number[];
}

const INTERVAL_SECONDS: Record<string, number> = {
  Min1: 60,
  Min5: 300,
  Min15: 900,
  Min30: 1800,
  Min60: 3600,
  Hour4: 14_400,
  Hour8: 28_800,
  Day1: 86_400,
};

export async function fetchRecentKlines(
  symbol: string,
  interval = "Min60",
  limitBars = 500
): Promise<Candle[]> {
  const stepSec = INTERVAL_SECONDS[interval] ?? 3600;
  const byTimestamp = new Map<number, Candle>();
  let cursorEndSec = Math.floor(Date.now() / 1000);

  // Request an expanded calendar window + up to 3 backward pages so TradFi symbols
  // (which close on weekends/holidays) still receive >= limitBars closed candles.
  for (let page = 0; page < 3; page++) {
    const windowBars = Math.ceil(limitBars * (page === 0 ? 1.65 : 1.5));
    const startSec = cursorEndSec - windowBars * stepSec;
    const data = await fetchJson<MexcKlinePayload>(
      `${MEXC_CONTRACT_BASE}/api/v1/contract/kline/${encodeURIComponent(
        symbol
      )}?interval=${interval}&start=${startSec}&end=${cursorEndSec}`
    );
    const parsed = parseMexcKlines(data);
    if (parsed.length === 0) break;

    let earliestSec = cursorEndSec;
    for (const c of parsed) {
      byTimestamp.set(c.timestamp, c);
      const sec = Math.floor(c.timestamp / 1000);
      if (sec < earliestSec) earliestSec = sec;
    }

    if (byTimestamp.size >= limitBars || earliestSec >= cursorEndSec) break;
    cursorEndSec = earliestSec - stepSec;
  }

  const sorted = Array.from(byTimestamp.values()).sort((a, b) => a.timestamp - b.timestamp);
  return sorted.slice(-limitBars);
}

function parseMexcKlines(data: MexcKlinePayload | null | undefined): Candle[] {
  if (!data || !Array.isArray(data.time) || !Array.isArray(data.open) || data.time.length === 0) {
    return [];
  }
  const candles: Candle[] = [];
  for (let i = 0; i < data.time.length; i++) {
    const tsSec = Number(data.time[i]);
    const open = Number(data.open[i]);
    const high = Number(data.high?.[i]);
    const low = Number(data.low?.[i]);
    const close = Number(data.close?.[i]);
    const volume = Number(data.vol?.[i] ?? 0);
    if (
      !Number.isFinite(tsSec) ||
      tsSec <= 0 ||
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close) ||
      open <= 0 ||
      high <= 0 ||
      low <= 0 ||
      close <= 0 ||
      high < low
    ) {
      continue;
    }
    candles.push({
      timestamp: tsSec * 1000,
      open,
      high,
      low,
      close,
      volume: Number.isFinite(volume) ? volume : 0,
    });
  }
  return candles;
}

export async function fetchHistoricalKlines(
  symbol: string,
  startIso = "2022-01-01T00:00:00Z",
  maxChunks = 25
): Promise<Candle[]> {
  const targetStartSec = Math.floor(Date.parse(startIso) / 1000);
  let cursorEndSec = Math.floor(Date.now() / 1000);
  const byTimestamp = new Map<number, Candle>();

  for (let chunk = 0; chunk < maxChunks; chunk++) {
    if (cursorEndSec <= targetStartSec) break;
    const chunkStartSec = Math.max(targetStartSec, cursorEndSec - CHUNK_HOURS * 3600);
    const url = `${MEXC_CONTRACT_BASE}/api/v1/contract/kline/${encodeURIComponent(
      symbol
    )}?interval=Min60&start=${chunkStartSec}&end=${cursorEndSec}`;

    const data = await fetchJson<MexcKlinePayload>(url);
    const parsed = parseMexcKlines(data);
    if (parsed.length === 0) break;

    let oldestSec = cursorEndSec;
    for (const c of parsed) {
      byTimestamp.set(c.timestamp, c);
      const sec = Math.floor(c.timestamp / 1000);
      if (sec < oldestSec) oldestSec = sec;
    }

    if (oldestSec >= cursorEndSec) break;
    cursorEndSec = oldestSec - 3600;

    // Gentle pacing to respect MEXC rate limits
    await new Promise((r) => setTimeout(r, 120));
  }

  return Array.from(byTimestamp.values()).sort((a, b) => a.timestamp - b.timestamp);
}

interface MexcFundingPage {
  resultList?: Array<{
    fundingRate: number;
    settleTime: number;
  }>;
}

export async function fetchFundingHistory(
  symbol: string,
  maxPages = 40
): Promise<FundingRateRecord[]> {
  const byTs = new Map<number, FundingRateRecord>();
  for (let page = 1; page <= maxPages; page++) {
    const url = `${MEXC_CONTRACT_BASE}/api/v1/contract/funding_rate/history?symbol=${encodeURIComponent(
      symbol
    )}&page_num=${page}&page_size=100`;
    const data = await fetchJson<MexcFundingPage>(url);
    const list = data.resultList ?? [];
    if (list.length === 0) break;

    for (const item of list) {
      const ts = Number(item.settleTime);
      const rate = Number(item.fundingRate);
      if (Number.isFinite(ts) && Number.isFinite(rate)) {
        byTs.set(ts, { timestamp: ts, fundingRate: rate });
      }
    }
    if (list.length < 100) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  return Array.from(byTs.values()).sort((a, b) => a.timestamp - b.timestamp);
}

export async function fetchLiveTicker(symbol: string): Promise<LiveTicker> {
  const data = await fetchJson<Record<string, unknown>>(
    `${MEXC_CONTRACT_BASE}/api/v1/contract/ticker?symbol=${encodeURIComponent(symbol)}`
  );
  const lastPrice = Number(data?.lastPrice ?? 0);
  if (!Number.isFinite(lastPrice) || lastPrice <= 0) {
    throw new Error(`Invalid live ticker lastPrice for ${symbol}`);
  }
  const rawFair = Number(data?.fairPrice ?? lastPrice);
  const fairPrice = Number.isFinite(rawFair) && rawFair > 0 ? rawFair : lastPrice;
  const rawBid = Number(data?.bid1 ?? lastPrice);
  const rawAsk = Number(data?.ask1 ?? lastPrice);
  const bid1 = Number.isFinite(rawBid) && rawBid > 0 ? rawBid : lastPrice;
  const ask1 = Number.isFinite(rawAsk) && rawAsk > 0 ? rawAsk : lastPrice;
  const mid = (bid1 + ask1) / 2 || lastPrice;
  const spreadPct = mid > 0 ? ((ask1 - bid1) / mid) * 100 : 0;
  if (!Number.isFinite(spreadPct)) {
    throw new Error(`Invalid live ticker spread for ${symbol}`);
  }

  return {
    symbol,
    lastPrice,
    fairPrice,
    bid1,
    ask1,
    spreadPct: Math.max(0, spreadPct),
    fundingRate: Number.isFinite(Number(data?.fundingRate)) ? Number(data.fundingRate) : 0,
    volume24h: Number.isFinite(Number(data?.volume24)) ? Number(data.volume24) : 0,
    timestamp: Number.isFinite(Number(data?.timestamp)) ? Number(data.timestamp) : Date.now(),
  };
}

export function getCachePaths(
  symbol: string,
  dataDir = "data",
  ensureDir = false
): {
  klinesPath: string;
  fundingPath: string;
} {
  const dir = path.resolve(process.cwd(), dataDir);
  if (ensureDir && !fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return {
    klinesPath: path.join(dir, `${symbol}_1h.json`),
    fundingPath: path.join(dir, `${symbol}_funding.json`),
  };
}

export function saveCachedData(
  symbol: string,
  candles: Candle[],
  funding: FundingRateRecord[],
  dataDir = "data"
): void {
  const { klinesPath, fundingPath } = getCachePaths(symbol, dataDir, true);
  fs.writeFileSync(klinesPath, JSON.stringify(candles));
  fs.writeFileSync(fundingPath, JSON.stringify(funding));
}

export function loadCachedKlines(symbol: string, dataDir = "data"): Candle[] {
  const { klinesPath } = getCachePaths(symbol, dataDir);
  if (!fs.existsSync(klinesPath)) {
    throw new Error(`Cache not found for ${symbol}. Run "npm run fetch" first.`);
  }
  return JSON.parse(fs.readFileSync(klinesPath, "utf8")) as Candle[];
}

export function loadCachedFunding(symbol: string, dataDir = "data"): FundingRateRecord[] {
  const { fundingPath } = getCachePaths(symbol, dataDir);
  if (!fs.existsSync(fundingPath)) return [];
  return JSON.parse(fs.readFileSync(fundingPath, "utf8")) as FundingRateRecord[];
}

/**
 * Returns only fully closed candles for the given interval (drops the currently forming candle).
 */
export function getClosedCandles(
  candles: Candle[],
  nowMs = Date.now(),
  intervalMs = HOUR_MS
): Candle[] {
  const safeInterval = Math.max(60_000, intervalMs);
  const currentBucketOpen = Math.floor(nowMs / safeInterval) * safeInterval;
  return candles.filter((c) => c.timestamp < currentBucketOpen);
}
