import type { LiveTicker } from "./mexcPublic.ts";

export const MEXC_CONTRACT_WS_URL = "wss://contract.mexc.com/edge";

function toFiniteNumber(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Pure parser for MEXC futures public WebSocket `push.ticker` frames.
 * Returns null for `pong`, subscription acks, heartbeats, or malformed payloads.
 */
export function parseMexcWsTickerMessage(raw: unknown): LiveTicker | null {
  let msg: unknown = raw;
  if (typeof raw === "string") {
    try {
      msg = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!msg || typeof msg !== "object") return null;
  const obj = msg as Record<string, unknown>;
  if (obj.channel !== "push.ticker" || !obj.data || typeof obj.data !== "object") {
    return null;
  }

  const d = obj.data as Record<string, unknown>;
  const symbol = typeof d.symbol === "string" ? d.symbol.trim() : "";
  const lastPrice = toFiniteNumber(d.lastPrice);
  if (!symbol || lastPrice <= 0) return null;

  const fairRaw = toFiniteNumber(d.fairPrice);
  const fairPrice = fairRaw > 0 ? fairRaw : lastPrice;
  const bid1Raw = toFiniteNumber(d.bid1);
  const ask1Raw = toFiniteNumber(d.ask1);
  const bid1 = bid1Raw > 0 ? bid1Raw : lastPrice;
  const ask1 = ask1Raw > 0 ? ask1Raw : lastPrice;
  const spreadPct =
    bid1 > 0 && ask1 > 0 && ask1 >= bid1
      ? ((ask1 - bid1) / lastPrice) * 100
      : 0;
  const fundingRate = toFiniteNumber(d.fundingRate);
  const volume24h = toFiniteNumber(d.volume24h ?? d.volume24);
  const tsRaw = toFiniteNumber(d.timestamp ?? obj.ts);
  const timestamp = tsRaw > 0 ? tsRaw : Date.now();

  return {
    symbol,
    lastPrice,
    fairPrice,
    bid1,
    ask1,
    spreadPct,
    fundingRate,
    volume24h,
    timestamp,
  };
}

export interface MexcWsTickerStreamOptions {
  url?: string;
  pingIntervalMs?: number;
  onTick?: (ticker: LiveTicker) => void;
  log?: (msg: string) => void;
}

/**
 * Lightweight unauthenticated WebSocket stream against `wss://contract.mexc.com/edge`.
 * Keeps an in-memory map of live tickers for ALLOWED_SYMBOLS with auto-reconnect.
 */
export class MexcWsTickerStream {
  private readonly symbols: string[];
  private readonly url: string;
  private readonly pingIntervalMs: number;
  private readonly onTick?: (ticker: LiveTicker) => void;
  private readonly log?: (msg: string) => void;

  private ws: WebSocket | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectDelayMs = 1500;
  private stopped = false;
  private connected = false;
  private openedAt = 0;
  private lastMessageAt = 0;
  private readonly tickers = new Map<string, LiveTicker>();

  constructor(symbols: string[], opts: MexcWsTickerStreamOptions = {}) {
    this.symbols = [...new Set(symbols)];
    this.url = opts.url || MEXC_CONTRACT_WS_URL;
    this.pingIntervalMs = Math.max(5_000, opts.pingIntervalMs ?? 15_000);
    this.onTick = opts.onTick;
    this.log = opts.log;
  }

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.connected = false;
    this.clearTimers();
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore close errors during shutdown
      }
      this.ws = null;
    }
  }

  isConnected(): boolean {
    if (!this.connected) return false;
    const now = Date.now();
    return now - this.openedAt < 20_000 || now - this.lastMessageAt < 45_000;
  }

  getTicker(symbol: string): LiveTicker | undefined {
    return this.tickers.get(symbol);
  }

  getLatestTickers(): Map<string, LiveTicker> {
    return new Map(this.tickers);
  }

  private clearTimers(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const wait = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(30_000, Math.round(this.reconnectDelayMs * 1.8));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped) this.connect();
    }, wait);
    this.reconnectTimer.unref();
  }

  private connect(): void {
    if (this.stopped) return;
    this.clearTimers();
    if (typeof WebSocket === "undefined") {
      this.log?.("[mexc-ws] Global WebSocket unavailable in this runtime");
      return;
    }

    let socket: WebSocket;
    try {
      socket = new WebSocket(this.url);
    } catch (err) {
      this.log?.(`[mexc-ws] Failed to construct WebSocket: ${err instanceof Error ? err.message : String(err)}`);
      this.scheduleReconnect();
      return;
    }

    this.ws = socket;

    socket.addEventListener("open", () => {
      if (this.stopped || this.ws !== socket) return;
      this.connected = true;
      this.openedAt = Date.now();
      this.lastMessageAt = Date.now();
      this.reconnectDelayMs = 1500;
      for (const symbol of this.symbols) {
        try {
          socket.send(JSON.stringify({ method: "sub.ticker", param: { symbol } }));
        } catch {
          // handled by close/error
        }
      }
      this.pingTimer = setInterval(() => {
        if (this.ws !== socket || socket.readyState !== WebSocket.OPEN) return;
        try {
          socket.send(JSON.stringify({ method: "ping" }));
        } catch {
          // ignore
        }
      }, this.pingIntervalMs);
      this.pingTimer.unref();
      this.log?.(`[mexc-ws] Connected (${this.symbols.length} feeds @ ${this.url})`);
    });

    socket.addEventListener("message", (ev) => {
      if (this.ws !== socket) return;
      this.lastMessageAt = Date.now();
      const raw = typeof ev.data === "string" ? ev.data : String(ev.data ?? "");
      const tick = parseMexcWsTickerMessage(raw);
      if (!tick) return;
      this.tickers.set(tick.symbol, tick);
      this.onTick?.(tick);
    });

    socket.addEventListener("error", () => {
      if (this.ws !== socket) return;
      this.connected = false;
    });

    socket.addEventListener("close", () => {
      if (this.ws !== socket) return;
      this.connected = false;
      this.ws = null;
      this.clearTimers();
      if (!this.stopped) {
        this.scheduleReconnect();
      }
    });
  }
}
