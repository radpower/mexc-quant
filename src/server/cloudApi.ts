import crypto from "node:crypto";
import http from "node:http";
import { promisify } from "node:util";
import type { SystemHealthInfo } from "../types.ts";

const scryptAsync = promisify(crypto.scrypt);

export interface AuthResponse {
  ok: boolean;
  error?: string;
  token?: string;
  profileId?: string;
  username?: string;
  name?: string;
  linkCode?: string;
  snapshot?: unknown;
}

export interface CloudApiProfileAdapter {
  findProfileIdByToken: (token: string) => string | null;
  registerAccount?: (params: {
    username: string;
    password: string;
    name?: string;
    initialCapital?: number;
  }) => AuthResponse | Promise<AuthResponse>;
  loginAccount?: (params: { username: string; password: string }) => AuthResponse | Promise<AuthResponse>;
  getSnapshotForProfile: (profileId: string) => unknown;
  pauseProfile: (profileId: string) => unknown;
  resumeProfile: (profileId: string) => unknown;
  killProfile: (profileId: string) => unknown;
  closePositionForProfile: (profileId: string, symbol: string) => unknown;
  openManualTradeForProfile?: (
    profileId: string,
    symbol: string,
    side: "LONG" | "SHORT",
    options?: { stopLoss?: number; takeProfit?: number; riskPct?: number; leverage?: number }
  ) => Promise<unknown>;
  partialCloseForProfile?: (
    profileId: string,
    symbol: string,
    fraction: number,
    moveSlToBe: boolean
  ) => unknown | Promise<unknown>;
  managePendingOrdersForProfile?: (
    profileId: string,
    body: Record<string, unknown>
  ) => unknown | Promise<unknown>;
  exportBackupForProfile?: (profileId: string) => Record<string, unknown>;
  restoreBackupForProfile?: (
    profileId: string,
    bundle: Record<string, unknown>
  ) => unknown | Promise<unknown>;
  getSystemHealth?: () => SystemHealthInfo;
  resetProfile: (profileId: string) => unknown | Promise<unknown>;
  updateProfileSettings: (profileId: string, patch: Record<string, unknown>) => unknown | Promise<unknown>;
  runCycleNowForProfile: (profileId: string) => Promise<unknown>;
  exportCsvStringForProfile: (profileId: string) => string;
  getCandlesForProfile?: (
    profileId: string,
    symbol: string,
    limit: number,
    timeframe: string
  ) => Promise<unknown>;
  getNewsForProfile?: (profileId: string, forceRefresh: boolean) => Promise<unknown>;
  getDeskForProfile?: (profileId: string, symbol: string | null) => Promise<unknown>;
  managePriceAlertsForProfile?: (
    profileId: string,
    body: Record<string, unknown>
  ) => unknown | Promise<unknown>;
  setTradeNoteForProfile?: (
    profileId: string,
    tradeId: string,
    note: string,
    tags?: string[]
  ) => unknown | Promise<unknown>;
  runBacktestForProfile?: (
    profileId: string,
    params: { symbol: string; strategyName: string; days: number }
  ) => Promise<unknown>;
  runBacktestCompareForProfile?: (profileId: string, days: number) => Promise<unknown>;
  getMacroForProfile?: (profileId: string, forceRefresh: boolean) => Promise<unknown>;
  updateSlTpForProfile?: (
    profileId: string,
    symbol: string,
    patch: { stopLoss?: number; takeProfit?: number; trailingDist?: number }
  ) => Promise<unknown> | unknown;
  runLivePreflightForProfile?: (
    profileId: string,
    params: { apiKey: string; apiSecret: string }
  ) => Promise<unknown>;
  monteCarloForProfile?: (
    profileId: string,
    params: Record<string, unknown>
  ) => Promise<unknown>;
  getCorrelationForProfile?: (profileId: string) => Promise<unknown>;
  autoOptimizeSymbolsForProfile?: (
    profileId: string,
    params: { days?: number; apply?: boolean }
  ) => Promise<unknown>;
}

export function generateApiToken(): string {
  return `mq_${crypto.randomBytes(24).toString("hex")}`;
}

export function generateLinkCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.randomBytes(6);
  let out = "";
  for (let i = 0; i < 6; i++) {
    out += alphabet[bytes[i]! % alphabet.length];
  }
  return out;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString("hex");
  const key = (await scryptAsync(password, salt, 64)) as Buffer;
  return `scrypt$${salt}$${key.toString("hex")}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, keyHex] = parts;
  if (!salt || !keyHex || password.length > 256) return false;
  const derived = (await scryptAsync(password, salt, 64)) as Buffer;
  const expected = Buffer.from(keyHex, "hex");
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function timingSafeTokenEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 256 * 1024) throw new Error("Request body too large");
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Request body must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

/**
 * Lightweight zero-dependency HTTP JSON API for remote Desktop `.exe` clients.
 * Supports username/password account creation & login (scrypt), plus per-profile
 * Bearer token authentication strictly scoped to each user's isolated account.
 */
export class CloudApiServer {
  private readonly adapter: CloudApiProfileAdapter;
  private readonly port: number;
  private readonly host: string;
  private server: http.Server | null = null;
  private readonly rateHits = new Map<string, number[]>();
  private readonly sseClients = new Map<string, Set<http.ServerResponse>>();
  private readonly ssePendingPush = new Map<string, NodeJS.Timeout>();
  private sseKeepaliveTimer: NodeJS.Timeout | null = null;

  constructor(adapter: CloudApiProfileAdapter, port = 8787, host = "0.0.0.0") {
    this.adapter = adapter;
    this.port = port;
    this.host = host;
  }

  /**
   * Pushes a debounced snapshot event to connected SSE clients for a profile (max 1/sec).
   */
  notifyProfile(profileId: string): void {
    const clients = this.sseClients.get(profileId);
    if (!clients || clients.size === 0) return;
    if (this.ssePendingPush.has(profileId)) return;
    const timer = setTimeout(() => {
      this.ssePendingPush.delete(profileId);
      const set = this.sseClients.get(profileId);
      if (!set || set.size === 0) return;
      try {
        const snap = this.adapter.getSnapshotForProfile(profileId);
        const frame = `event: snapshot\ndata: ${JSON.stringify(snap)}\n\n`;
        for (const res of set) {
          try {
            res.write(frame);
          } catch {
            set.delete(res);
          }
        }
      } catch {
        // Ignore deleted/unmounted profile
      }
    }, 350);
    timer.unref();
    this.ssePendingPush.set(profileId, timer);
  }

  private checkRateLimit(key: string, maxReq: number, windowMs: number): boolean {
    const now = Date.now();
    const cutoff = now - windowMs;
    const prev = this.rateHits.get(key) ?? [];
    const recent = prev.filter((ts) => ts > cutoff);
    if (recent.length >= maxReq) {
      this.rateHits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.rateHits.set(key, recent);
    if (this.rateHits.size > 2000) {
      for (const [k, arr] of this.rateHits.entries()) {
        if (arr.every((ts) => ts <= cutoff)) this.rateHits.delete(k);
      }
    }
    return true;
  }

  async start(): Promise<{ port: number }> {
    return new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => {
        void this.handleRequest(req, res);
      });
      srv.requestTimeout = 30_000;
      srv.headersTimeout = 10_000;
      srv.on("error", reject);
      srv.listen(this.port, this.host, () => {
        this.server = srv;
        if (!this.sseKeepaliveTimer) {
          this.sseKeepaliveTimer = setInterval(() => {
            for (const set of this.sseClients.values()) {
              for (const r of set) {
                try {
                  r.write(`: keepalive ${Date.now()}\n\n`);
                } catch {
                  set.delete(r);
                }
              }
            }
          }, 15_000);
          this.sseKeepaliveTimer.unref();
        }
        const addr = srv.address();
        const boundPort = typeof addr === "object" && addr ? addr.port : this.port;
        console.log(`[CLOUD-API] Listening on http://${this.host}:${boundPort}`);
        resolve({ port: boundPort });
      });
    });
  }

  stop(): void {
    if (this.sseKeepaliveTimer) {
      clearInterval(this.sseKeepaliveTimer);
      this.sseKeepaliveTimer = null;
    }
    for (const timer of this.ssePendingPush.values()) clearTimeout(timer);
    this.ssePendingPush.clear();
    for (const set of this.sseClients.values()) {
      for (const r of set) {
        try {
          r.end();
        } catch {
          // ignore
        }
      }
      set.clear();
    }
    this.sseClients.clear();
    this.server?.closeAllConnections?.();
    this.server?.close();
    this.server = null;
    this.rateHits.clear();
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      const url = new URL(req.url || "/", "http://localhost");
      const method = (req.method || "GET").toUpperCase();
      const clientIp = req.socket.remoteAddress || "unknown";

      if (method === "GET" && url.pathname === "/api/v1/health") {
        const health = this.adapter.getSystemHealth
          ? this.adapter.getSystemHealth()
          : {
              ok: true,
              version: "3.6.0",
              uptimeSec: Math.floor(process.uptime()),
              wsConnected: false,
              wsLastTickAgoSec: null,
              memRssMb: Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10,
              activeProfiles: 0,
            };
        return sendJson(res, 200, {
          ...health,
          service: "mexc-quant-cloud",
          timestamp: Date.now(),
        });
      }

      const isAuthRoute = url.pathname.startsWith("/api/v1/auth/");
      if (isAuthRoute) {
        if (!this.checkRateLimit(`auth:${clientIp}`, 25, 15 * 60_000)) {
          return sendJson(res, 429, {
            ok: false,
            error: "Demasiadas tentativas de login. Aguarda alguns minutos.",
          });
        }
      } else if (!this.checkRateLimit(`api:${clientIp}`, 180, 60_000)) {
        return sendJson(res, 429, { ok: false, error: "Rate limit exceeded" });
      }

      // Public auth routes: Register & Login
      if (method === "POST" && url.pathname === "/api/v1/auth/register") {
        if (!this.adapter.registerAccount) {
          return sendJson(res, 501, { ok: false, error: "Registration disabled" });
        }
        let body: Record<string, unknown>;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : "Invalid JSON" });
        }
        const result = await this.adapter.registerAccount({
          username: String(body.username ?? ""),
          password: String(body.password ?? ""),
          name: body.name ? String(body.name) : undefined,
          initialCapital: body.initialCapital !== undefined ? Number(body.initialCapital) : undefined,
        });
        return sendJson(res, result.ok ? 200 : 400, result);
      }

      if (method === "POST" && url.pathname === "/api/v1/auth/login") {
        if (!this.adapter.loginAccount) {
          return sendJson(res, 501, { ok: false, error: "Login disabled" });
        }
        let body: Record<string, unknown>;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : "Invalid JSON" });
        }
        const result = await this.adapter.loginAccount({
          username: String(body.username ?? ""),
          password: String(body.password ?? ""),
        });
        return sendJson(res, result.ok ? 200 : 401, result);
      }

      // All routes below require valid per-profile Bearer token
      const authHeader = req.headers.authorization || "";
      const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      if (!token) {
        return sendJson(res, 401, { ok: false, error: "Missing Authorization Bearer token" });
      }

      const profileId = this.adapter.findProfileIdByToken(token);
      if (!profileId) {
        return sendJson(res, 403, { ok: false, error: "Invalid profile API token" });
      }

      if (method === "GET" && (url.pathname === "/api/v1/snapshot" || url.pathname === "/api/v1/auth/me")) {
        return sendJson(res, 200, this.adapter.getSnapshotForProfile(profileId));
      }

      if (method === "GET" && url.pathname === "/api/v1/events") {
        req.setTimeout(0);
        res.setTimeout(0);
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        });
        let set = this.sseClients.get(profileId);
        if (!set) {
          set = new Set<http.ServerResponse>();
          this.sseClients.set(profileId, set);
        }
        set.add(res);
        const snap = this.adapter.getSnapshotForProfile(profileId);
        res.write(`event: snapshot\ndata: ${JSON.stringify(snap)}\n\n`);
        req.on("close", () => {
          set?.delete(res);
          if (set && set.size === 0) this.sseClients.delete(profileId);
        });
        return;
      }

      if (method === "GET" && url.pathname === "/api/v1/backup") {
        if (!this.adapter.exportBackupForProfile) {
          return sendJson(res, 501, { ok: false, error: "Backup unavailable" });
        }
        return sendJson(res, 200, this.adapter.exportBackupForProfile(profileId));
      }

      if (method === "POST" && url.pathname === "/api/v1/restore") {
        if (!this.adapter.restoreBackupForProfile) {
          return sendJson(res, 501, { ok: false, error: "Restore unavailable" });
        }
        let body: Record<string, unknown>;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : "Invalid JSON" });
        }
        try {
          return sendJson(res, 200, await this.adapter.restoreBackupForProfile(profileId, body));
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      }

      if (method === "GET" && url.pathname === "/api/v1/candles") {
        if (!this.adapter.getCandlesForProfile) {
          return sendJson(res, 501, { ok: false, error: "Candles unavailable" });
        }
        const symbol = (url.searchParams.get("symbol") || "").toUpperCase();
        if (!/^[A-Z0-9]{2,20}_[A-Z0-9]{2,10}$/.test(symbol)) {
          return sendJson(res, 400, { ok: false, error: "Invalid or missing symbol" });
        }
        const limitRaw = Number(url.searchParams.get("limit") || 72);
        const limit = Math.max(10, Math.min(300, Number.isFinite(limitRaw) ? Math.floor(limitRaw) : 72));
        const timeframe = url.searchParams.get("timeframe") || "Min60";
        try {
          const out = await this.adapter.getCandlesForProfile(profileId, symbol, limit, timeframe);
          return sendJson(res, 200, out);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      }

      if (method === "GET" && url.pathname === "/api/v1/export.csv") {
        const csv = this.adapter.exportCsvStringForProfile(profileId);
        res.writeHead(200, {
          "Content-Type": "text/csv; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(csv);
        return;
      }

      if (method === "POST" && url.pathname === "/api/v1/pause") {
        return sendJson(res, 200, this.adapter.pauseProfile(profileId));
      }

      if (method === "POST" && url.pathname === "/api/v1/resume") {
        return sendJson(res, 200, this.adapter.resumeProfile(profileId));
      }

      if (method === "POST" && url.pathname === "/api/v1/kill") {
        return sendJson(res, 200, this.adapter.killProfile(profileId));
      }

      if (method === "POST" && url.pathname === "/api/v1/reset") {
        return sendJson(res, 200, await this.adapter.resetProfile(profileId));
      }

      if (method === "POST" && url.pathname === "/api/v1/cycle") {
        const snap = await this.adapter.runCycleNowForProfile(profileId);
        return sendJson(res, 200, snap);
      }

      if (method === "POST" && url.pathname === "/api/v1/close-position") {
        let body: Record<string, unknown>;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : "Invalid JSON" });
        }
        const sym = String(body.symbol || "").toUpperCase();
        if (!sym) return sendJson(res, 400, { ok: false, error: "Missing symbol" });
        return sendJson(res, 200, this.adapter.closePositionForProfile(profileId, sym));
      }

      if (method === "POST" && url.pathname === "/api/v1/open-manual") {
        if (!this.adapter.openManualTradeForProfile) {
          return sendJson(res, 404, { ok: false, error: "Manual orders unavailable" });
        }
        let body: Record<string, unknown>;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : "Invalid JSON" });
        }
        const sym = String(body.symbol || "").trim().toUpperCase();
        const sideRaw = String(body.side || "").trim().toUpperCase();
        if (!sym || (sideRaw !== "LONG" && sideRaw !== "SHORT")) {
          return sendJson(res, 400, { ok: false, error: "Invalid symbol or side (LONG/SHORT)" });
        }
        const opts: { stopLoss?: number; takeProfit?: number; riskPct?: number; leverage?: number } = {};
        if (body.stopLoss !== undefined && body.stopLoss !== null && body.stopLoss !== "") {
          opts.stopLoss = Number(body.stopLoss);
        }
        if (body.takeProfit !== undefined && body.takeProfit !== null && body.takeProfit !== "") {
          opts.takeProfit = Number(body.takeProfit);
        }
        if (body.riskPct !== undefined && body.riskPct !== null && body.riskPct !== "") {
          opts.riskPct = Number(body.riskPct);
        }
        if (body.leverage !== undefined && body.leverage !== null && body.leverage !== "") {
          opts.leverage = Number(body.leverage);
        }
        try {
          const snap = await this.adapter.openManualTradeForProfile(profileId, sym, sideRaw, opts);
          return sendJson(res, 200, snap);
        } catch (err) {
          return sendJson(res, 400, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (method === "POST" && url.pathname === "/api/v1/partial-close") {
        if (!this.adapter.partialCloseForProfile) {
          return sendJson(res, 501, { ok: false, error: "Partial close unavailable" });
        }
        let body: Record<string, unknown>;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : "Invalid JSON" });
        }
        const sym = String(body.symbol || "").trim().toUpperCase();
        const fraction = Number(body.fraction ?? 0.5);
        const moveSlToBe = Boolean(body.moveSlToBe);
        if (!sym || !Number.isFinite(fraction)) {
          return sendJson(res, 400, { ok: false, error: "Invalid symbol or fraction" });
        }
        try {
          return sendJson(
            res,
            200,
            await this.adapter.partialCloseForProfile(profileId, sym, fraction, moveSlToBe)
          );
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      }

      if (method === "POST" && url.pathname === "/api/v1/pending-orders") {
        if (!this.adapter.managePendingOrdersForProfile) {
          return sendJson(res, 501, { ok: false, error: "Pending orders unavailable" });
        }
        let body: Record<string, unknown>;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : "Invalid JSON" });
        }
        try {
          return sendJson(
            res,
            200,
            await this.adapter.managePendingOrdersForProfile(profileId, body)
          );
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      }

      if (method === "POST" && url.pathname === "/api/v1/settings") {
        let body: Record<string, unknown>;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : "Invalid JSON" });
        }
        return sendJson(res, 200, await this.adapter.updateProfileSettings(profileId, body));
      }

      if (method === "GET" && url.pathname === "/api/v1/desk") {
        if (!this.adapter.getDeskForProfile) {
          return sendJson(res, 501, { ok: false, error: "Desk unavailable" });
        }
        const sym = (url.searchParams.get("symbol") || "").toUpperCase() || null;
        if (sym && !/^[A-Z0-9]{2,20}_[A-Z0-9]{2,10}$/.test(sym)) {
          return sendJson(res, 400, { ok: false, error: "Invalid symbol" });
        }
        try {
          return sendJson(res, 200, await this.adapter.getDeskForProfile(profileId, sym));
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      }

      if (method === "GET" && url.pathname === "/api/v1/news") {
        if (!this.adapter.getNewsForProfile) {
          return sendJson(res, 501, { ok: false, error: "News endpoint unavailable" });
        }
        const refresh = url.searchParams.get("refresh") === "1";
        try {
          return sendJson(res, 200, await this.adapter.getNewsForProfile(profileId, refresh));
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      }

      if (method === "POST" && url.pathname === "/api/v1/alerts") {
        if (!this.adapter.managePriceAlertsForProfile) {
          return sendJson(res, 501, { ok: false, error: "Price alerts unavailable" });
        }
        let body: Record<string, unknown>;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : "Invalid JSON" });
        }
        try {
          return sendJson(res, 200, await this.adapter.managePriceAlertsForProfile(profileId, body));
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      }

      if (method === "POST" && url.pathname === "/api/v1/trade-note") {
        if (!this.adapter.setTradeNoteForProfile) {
          return sendJson(res, 501, { ok: false, error: "Trade notes unavailable" });
        }
        let body: Record<string, unknown>;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : "Invalid JSON" });
        }
        const tradeId = String(body.tradeId || "").trim();
        const note = String(body.note ?? "");
        const tags = Array.isArray(body.tags)
          ? body.tags.map((x) => String(x))
          : undefined;
        if (!tradeId) {
          return sendJson(res, 400, { ok: false, error: "Missing tradeId" });
        }
        return sendJson(
          res,
          200,
          await this.adapter.setTradeNoteForProfile(profileId, tradeId, note, tags)
        );
      }

      if (method === "POST" && url.pathname === "/api/v1/backtest") {
        if (!this.adapter.runBacktestForProfile) {
          return sendJson(res, 501, { ok: false, error: "Backtest endpoint unavailable" });
        }
        let body: Record<string, unknown>;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : "Invalid JSON" });
        }
        const symbol = String(body.symbol || "").trim().toUpperCase();
        const strategyName = String(body.strategyName || "").trim();
        const days = Number(body.days) === 90 ? 90 : 30;
        if (!symbol || !strategyName) {
          return sendJson(res, 400, { ok: false, error: "Missing symbol or strategyName" });
        }
        try {
          return sendJson(
            res,
            200,
            await this.adapter.runBacktestForProfile(profileId, { symbol, strategyName, days })
          );
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      }

      if (method === "GET" && url.pathname === "/api/v1/macro") {
        if (!this.adapter.getMacroForProfile) {
          return sendJson(res, 501, { ok: false, error: "Macro calendar unavailable" });
        }
        const refresh = url.searchParams.get("refresh") === "1";
        try {
          return sendJson(res, 200, await this.adapter.getMacroForProfile(profileId, refresh));
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      }

      if (method === "POST" && url.pathname === "/api/v1/update-sl-tp") {
        if (!this.adapter.updateSlTpForProfile) {
          return sendJson(res, 501, { ok: false, error: "SL/TP update unavailable" });
        }
        let body: Record<string, unknown>;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : "Invalid JSON" });
        }
        const sym = String(body.symbol || "").trim().toUpperCase();
        if (!sym) return sendJson(res, 400, { ok: false, error: "Missing symbol" });
        const patch: { stopLoss?: number; takeProfit?: number; trailingDist?: number } = {};
        if (body.stopLoss !== undefined && body.stopLoss !== null && body.stopLoss !== "") {
          patch.stopLoss = Number(body.stopLoss);
        }
        if (body.takeProfit !== undefined && body.takeProfit !== null && body.takeProfit !== "") {
          patch.takeProfit = Number(body.takeProfit);
        }
        if (body.trailingDist !== undefined && body.trailingDist !== null && body.trailingDist !== "") {
          patch.trailingDist = Number(body.trailingDist);
        }
        if (
          patch.stopLoss === undefined &&
          patch.takeProfit === undefined &&
          patch.trailingDist === undefined
        ) {
          return sendJson(res, 400, { ok: false, error: "Provide stopLoss, takeProfit and/or trailingDist" });
        }
        try {
          return sendJson(res, 200, await this.adapter.updateSlTpForProfile(profileId, sym, patch));
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      }

      if (method === "POST" && url.pathname === "/api/v1/backtest-compare") {
        if (!this.adapter.runBacktestCompareForProfile) {
          return sendJson(res, 501, { ok: false, error: "Backtest compare unavailable" });
        }
        let body: Record<string, unknown>;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : "Invalid JSON" });
        }
        const days = Number(body.days) === 90 ? 90 : 30;
        try {
          return sendJson(res, 200, await this.adapter.runBacktestCompareForProfile(profileId, days));
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      }

      if (method === "POST" && url.pathname === "/api/v1/preflight-live") {
        if (!this.adapter.runLivePreflightForProfile) {
          return sendJson(res, 501, { ok: false, error: "Preflight endpoint unavailable" });
        }
        let body: Record<string, unknown>;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : "Invalid JSON" });
        }
        try {
          return sendJson(
            res,
            200,
            await this.adapter.runLivePreflightForProfile(profileId, {
              apiKey: String(body.apiKey || ""),
              apiSecret: String(body.apiSecret || ""),
            })
          );
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      }

      if (method === "POST" && url.pathname === "/api/v1/monte-carlo") {
        if (!this.adapter.monteCarloForProfile) {
          return sendJson(res, 501, { ok: false, error: "Monte Carlo unavailable" });
        }
        let body: Record<string, unknown> = {};
        try {
          body = await readJsonBody(req);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : "Invalid JSON" });
        }
        try {
          return sendJson(res, 200, await this.adapter.monteCarloForProfile(profileId, body));
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      }

      if (method === "GET" && url.pathname === "/api/v1/correlation") {
        if (!this.adapter.getCorrelationForProfile) {
          return sendJson(res, 501, { ok: false, error: "Correlation unavailable" });
        }
        try {
          return sendJson(res, 200, await this.adapter.getCorrelationForProfile(profileId));
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      }

      if (method === "POST" && url.pathname === "/api/v1/auto-optimize-symbols") {
        if (!this.adapter.autoOptimizeSymbolsForProfile) {
          return sendJson(res, 501, { ok: false, error: "Auto-optimize unavailable" });
        }
        let body: Record<string, unknown> = {};
        try {
          body = await readJsonBody(req);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : "Invalid JSON" });
        }
        try {
          return sendJson(
            res,
            200,
            await this.adapter.autoOptimizeSymbolsForProfile(profileId, {
              days: Number(body.days) === 90 ? 90 : 30,
              apply: Boolean(body.apply),
            })
          );
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      }

      return sendJson(res, 404, { ok: false, error: "Not found" });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: String(err) });
    }
  }
}
