import fs from "node:fs";
import path from "node:path";
import { ALLOWED_SYMBOLS, classifyAsset, DEFAULT_RISK_CONFIG } from "../src/config.ts";
import { runPortfolioBacktest, type SymbolDataset } from "../src/engine/backtester.ts";
import { calculateUnrealizedPnl } from "../src/engine/riskManager.ts";
import { runChronologicalRegimeSplit } from "../src/engine/walkForward.ts";
import { checkMexcFuturesReadiness } from "../src/exchange/mexcLive.ts";
import {
  fetchContractSpecs,
  fetchFundingHistory,
  fetchHistoricalKlines,
  fetchLiveTicker,
  fetchRecentKlines,
  getClosedCandles,
  loadCachedFunding,
  loadCachedKlines,
  saveCachedData,
  type LiveTicker,
} from "../src/exchange/mexcPublic.ts";
import { PaperBroker } from "../src/paper/paperBroker.ts";
import {
  buildHistoryView,
  buildMarketsView,
  buildPnlView,
  buildPositionsView,
  buildStatusView,
  type TelegramProfileViewContext,
} from "../src/paper/telegramViews.ts";
import { isEntrySessionAllowed } from "../src/strategies/base.ts";
import { getStrategy, listPrimaryStrategies } from "../src/strategies/index.ts";
import { TelegramController } from "../src/telegram/bot.ts";
import type { BotConfig } from "../src/types.ts";
import type {
  CloudLinkConfig,
  DesktopBacktestPayload,
  DesktopSnapshot,
  LogEntry,
  MarketCardSnapshot,
  MexcApiCheckResult,
} from "./ipcTypes.ts";

export type {
  CloudLinkConfig,
  DesktopBacktestPayload,
  DesktopSnapshot,
  LogEntry,
  MarketCardSnapshot,
  MexcApiCheckResult,
};

export const DEFAULT_CLOUD_URL = "http://35.211.75.202:8787";

const ENC_PREFIX = "enc:v1:";

export interface SecretCodec {
  encrypt: (plain: string) => string;
  decrypt: (cipherB64: string) => string;
}

const DEFAULT_CONFIG: BotConfig = {
  instanceName: "friend-paper",
  mode: "paper",
  symbols: [...ALLOWED_SYMBOLS],
  strategyName: "turtle_4h_trend",
  risk: { ...DEFAULT_RISK_CONFIG },
  telegramBotToken: "",
  telegramChatId: "",
  heartbeatSeconds: 30,
  dbPath: "paper_trading.db",
  mexcApiKey: "",
  mexcApiSecret: "",
};

const clamp = (val: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, val));

export class DesktopEngineService {
  readonly userDataDir: string;
  readonly cacheDir: string;
  readonly settingsPath: string;
  private readonly secretCodec?: SecretCodec;
  private config: BotConfig;
  private cloud: CloudLinkConfig = { enabled: false, url: DEFAULT_CLOUD_URL, apiToken: "", username: "" };
  private localSessionApproved = false;
  private cloudLastSnapshot: DesktopSnapshot | null = null;
  private cloudConnected = false;
  private cloudError = "";
  private cloudPollTimer: NodeJS.Timeout | null = null;
  private broker: PaperBroker;
  private telegram: TelegramController;
  private tickers = new Map<string, LiveTicker>();
  private logs: LogEntry[] = [];
  private cachedCacheInfo: Record<string, { bars: number; from: string; to: string }> = {};
  private loopTimer: NodeJS.Timeout | null = null;
  private isCycling = false;
  private running = false;
  private lastSnapshotTime = Date.now();
  private onUpdateCb?: (snap: DesktopSnapshot) => void;
  private onLogCb?: (entry: LogEntry) => void;

  constructor(userDataDir: string, fallbackCacheDir?: string, secretCodec?: SecretCodec) {
    this.userDataDir = userDataDir;
    this.cacheDir = path.join(userDataDir, "market_cache");
    this.settingsPath = path.join(userDataDir, "settings.json");
    this.secretCodec = secretCodec;

    fs.mkdirSync(this.userDataDir, { recursive: true });
    fs.mkdirSync(this.cacheDir, { recursive: true });

    // Seed local cache from workspace `data/` if present on first run
    if (fallbackCacheDir && fs.existsSync(fallbackCacheDir)) {
      for (const file of fs.readdirSync(fallbackCacheDir)) {
        if (!file.endsWith(".json")) continue;
        const dst = path.join(this.cacheDir, file);
        if (!fs.existsSync(dst)) {
          fs.copyFileSync(path.join(fallbackCacheDir, file), dst);
        }
      }
    }

    this.config = this.loadSettings();
    this.refreshCacheInfo();
    this.broker = new PaperBroker(this.config);
    this.telegram = new TelegramController(
      this.config.telegramBotToken,
      this.config.telegramChatId
    );
    if (this.cloud.enabled && this.cloud.url && this.cloud.apiToken) {
      this.addLog("ok", `Modo Cloud ativo (${this.cloud.url}). A sincronizar perfil remoto...`);
      this.startCloudPolling();
    } else {
      this.addLog(
        "info",
        `Engine local inicializado (${this.config.strategyName}, capital ${this.config.risk.initialCapital} USDT).`
      );
    }
  }

  setCallbacks(
    onUpdate: (snap: DesktopSnapshot) => void,
    onLog: (entry: LogEntry) => void
  ): void {
    this.onUpdateCb = onUpdate;
    this.onLogCb = onLog;
  }

  private encodeSecret(raw: string): string {
    const trimmed = raw.trim();
    if (!trimmed) return "";
    if (!this.secretCodec) return trimmed;
    try {
      return `${ENC_PREFIX}${this.secretCodec.encrypt(trimmed)}`;
    } catch {
      return trimmed;
    }
  }

  private decodeSecret(stored: unknown): string {
    const str = String(stored ?? "").trim();
    if (!str) return "";
    if (str.startsWith(ENC_PREFIX) && this.secretCodec) {
      try {
        return this.secretCodec.decrypt(str.slice(ENC_PREFIX.length)).trim();
      } catch {
        return "";
      }
    }
    // Backwards-compatible migration: plaintext stored before safeStorage upgrade
    return str;
  }

  private loadSettings(): BotConfig {
    const dbPath = path.join(this.userDataDir, "paper_trading.db");
    if (!fs.existsSync(this.settingsPath)) {
      const initial: BotConfig = {
        ...DEFAULT_CONFIG,
        symbols: [...DEFAULT_CONFIG.symbols],
        risk: { ...DEFAULT_CONFIG.risk },
        dbPath,
      };
      this.config = initial;
      this.persistSettings();
      return initial;
    }
    try {
      const rawText = fs.readFileSync(this.settingsPath, "utf8").replace(/^\uFEFF/, "");
      const parsed = JSON.parse(rawText) as Partial<BotConfig> & {
        cloud?: Partial<CloudLinkConfig>;
        localSessionApproved?: boolean;
      };
      if (parsed.cloud) {
        this.cloud = {
          enabled: Boolean(parsed.cloud.enabled),
          url: String(parsed.cloud.url || DEFAULT_CLOUD_URL).trim().replace(/\/+$/, ""),
          apiToken: this.decodeSecret(parsed.cloud.apiToken),
          username: String(parsed.cloud.username || "").trim(),
        };
      }
      this.localSessionApproved = Boolean(parsed.localSessionApproved);

      const allowedSet = new Set<string>(ALLOWED_SYMBOLS);
      const parsedSymbols = Array.isArray(parsed.symbols)
        ? parsed.symbols.map((s) => String(s).trim().toUpperCase()).filter((s) => allowedSet.has(s))
        : [];

      return {
        ...DEFAULT_CONFIG,
        ...parsed,
        symbols: parsedSymbols.length > 0 ? parsedSymbols : [...DEFAULT_CONFIG.symbols],
        telegramBotToken: this.decodeSecret(parsed.telegramBotToken),
        telegramChatId: String(parsed.telegramChatId || "").trim(),
        mexcApiKey: this.decodeSecret(parsed.mexcApiKey),
        mexcApiSecret: this.decodeSecret(parsed.mexcApiSecret),
        mode: "paper",
        dbPath,
        risk: {
          ...DEFAULT_CONFIG.risk,
          ...(parsed.risk ?? {}),
        },
      };
    } catch (err) {
      this.addLog("warn", `settings.json inválido; a usar defaults (${String(err)}).`);
      return {
        ...DEFAULT_CONFIG,
        symbols: [...DEFAULT_CONFIG.symbols],
        risk: { ...DEFAULT_CONFIG.risk },
        dbPath,
      };
    }
  }

  private persistSettings(): void {
    const payload = {
      ...this.config,
      telegramBotToken: this.encodeSecret(this.config.telegramBotToken),
      mexcApiKey: this.encodeSecret(this.config.mexcApiKey),
      mexcApiSecret: this.encodeSecret(this.config.mexcApiSecret),
      localSessionApproved: this.localSessionApproved,
      cloud: {
        ...this.cloud,
        apiToken: this.encodeSecret(this.cloud.apiToken),
      },
    };
    fs.writeFileSync(this.settingsPath, JSON.stringify(payload, null, 2), "utf8");
  }

  private isCloudActive(): boolean {
    return Boolean(this.cloud.enabled && this.cloud.url && this.cloud.apiToken);
  }

  private async callCloudApi<T>(
    endpoint: string,
    method: "GET" | "POST" = "GET",
    body?: Record<string, unknown>,
    override?: { url: string; apiToken: string }
  ): Promise<T> {
    const baseUrl = (override?.url ?? this.cloud.url).trim().replace(/\/+$/, "");
    const token = (override?.apiToken ?? this.cloud.apiToken).trim();
    const res = await fetch(`${baseUrl}${endpoint}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const err = new Error(`Cloud HTTP ${res.status}: ${text.slice(0, 140)}`) as Error & {
        status?: number;
      };
      err.status = res.status;
      throw err;
    }
    return (await res.json()) as T;
  }

  /**
   * Shared proxy helper for all Cloud mode mutations — catches errors cleanly,
   * updates connection health, handles 401/403 token revocation, and never leaks rejections.
   */
  private async callCloudAction(
    endpoint: string,
    body?: Record<string, unknown>
  ): Promise<DesktopSnapshot> {
    try {
      const remote = await this.callCloudApi<DesktopSnapshot>(endpoint, "POST", body);
      this.cloudConnected = true;
      this.cloudError = "";
      this.cloudLastSnapshot = this.mergeCloudSnapshot(remote);
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (status === 401 || status === 403) {
        this.addLog("error", "Sessão Cloud expirada ou inválida. Faz login novamente.");
        return this.logoutAccount();
      }
      this.cloudConnected = false;
      this.cloudError = err instanceof Error ? err.message : String(err);
      this.addLog("warn", `Falha na ação Cloud (${endpoint}): ${this.cloudError}`);
    }
    this.emitUpdate();
    return this.getSnapshot();
  }

  private startCloudPolling(): void {
    this.stopCloudPolling();
    if (!this.isCloudActive()) return;
    this.stopTimers();
    void this.syncFromCloud();
    this.cloudPollTimer = setInterval(() => {
      void this.syncFromCloud();
    }, 10_000);
  }

  private stopCloudPolling(): void {
    if (this.cloudPollTimer) {
      clearInterval(this.cloudPollTimer);
      this.cloudPollTimer = null;
    }
  }

  private mergeCloudSnapshot(remote: DesktopSnapshot): DesktopSnapshot {
    return {
      ...remote,
      authenticated: true,
      source: "cloud",
      cloud: { ...this.cloud },
      cloudConnected: true,
      cloudError: "",
      cacheInfo: this.cachedCacheInfo,
    };
  }

  private async authenticateCloud(
    endpoint: "/api/v1/auth/login" | "/api/v1/auth/register",
    payload: Record<string, unknown>,
    serverUrl: string | undefined,
    successMsg: (name: string) => string
  ): Promise<{ ok: boolean; message: string; snapshot: DesktopSnapshot }> {
    const baseUrl = (serverUrl || this.cloud.url || DEFAULT_CLOUD_URL)
      .trim()
      .replace(/\/+$/, "");
    try {
      const res = await fetch(`${baseUrl}${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(12_000),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        token?: string;
        username?: string;
        name?: string;
        snapshot?: DesktopSnapshot;
      };
      if (!res.ok || !data.ok || !data.token) {
        return {
          ok: false,
          message: data.error || `Erro de autenticação (HTTP ${res.status})`,
          snapshot: this.getSnapshot(),
        };
      }
      const user = data.username || String(payload.username || "").trim().toLowerCase();
      this.cloud = {
        enabled: true,
        url: baseUrl,
        apiToken: data.token,
        username: user,
      };
      this.localSessionApproved = false;
      this.cloudConnected = true;
      this.cloudError = "";
      if (data.snapshot) {
        this.cloudLastSnapshot = this.mergeCloudSnapshot(data.snapshot);
      }
      this.persistSettings();
      this.startCloudPolling();
      this.emitUpdate();
      return {
        ok: true,
        message: successMsg(data.name || user),
        snapshot: this.getSnapshot(),
      };
    } catch (err) {
      return {
        ok: false,
        message: `Não foi possível ligar ao servidor Cloud (${baseUrl}): ${String(err)}`,
        snapshot: this.getSnapshot(),
      };
    }
  }

  async loginAccount(params: {
    username: string;
    password: string;
    serverUrl?: string;
  }): Promise<{ ok: boolean; message: string; snapshot: DesktopSnapshot }> {
    return this.authenticateCloud(
      "/api/v1/auth/login",
      { username: params.username, password: params.password },
      params.serverUrl,
      (name) => `Bem-vindo de volta, ${name}!`
    );
  }

  async registerAccount(params: {
    username: string;
    password: string;
    name?: string;
    initialCapital?: number;
    serverUrl?: string;
  }): Promise<{ ok: boolean; message: string; snapshot: DesktopSnapshot }> {
    return this.authenticateCloud(
      "/api/v1/auth/register",
      {
        username: params.username,
        password: params.password,
        name: params.name,
        initialCapital: params.initialCapital ?? 1000,
      },
      params.serverUrl,
      (name) => `Conta "${name}" criada e ligada à Cloud 24/7!`
    );
  }

  logoutAccount(): DesktopSnapshot {
    this.stopCloudPolling();
    this.stopTimers();
    this.cloud = {
      enabled: false,
      url: this.cloud.url || DEFAULT_CLOUD_URL,
      apiToken: "",
      username: "",
    };
    this.localSessionApproved = false;
    this.cloudConnected = false;
    this.cloudError = "";
    this.cloudLastSnapshot = null;
    this.persistSettings();
    this.emitUpdate();
    return this.getSnapshot();
  }

  enterLocalOfflineMode(): DesktopSnapshot {
    this.stopCloudPolling();
    this.cloud = { ...this.cloud, enabled: false };
    this.localSessionApproved = true;
    this.persistSettings();
    this.emitUpdate();
    return this.getSnapshot();
  }

  async syncFromCloud(): Promise<DesktopSnapshot> {
    if (!this.isCloudActive()) return this.getSnapshot();
    try {
      const remote = await this.callCloudApi<DesktopSnapshot>("/api/v1/snapshot", "GET");
      this.cloudConnected = true;
      this.cloudError = "";
      this.cloudLastSnapshot = this.mergeCloudSnapshot(remote);
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (status === 401 || status === 403) {
        return this.logoutAccount();
      }
      this.cloudConnected = false;
      this.cloudError = err instanceof Error ? err.message : String(err);
    }
    const snap = this.getSnapshot();
    this.emitUpdate();
    return snap;
  }

  async testAndSaveCloud(
    enabled: boolean,
    url: string,
    apiToken: string
  ): Promise<{ ok: boolean; message: string; snapshot: DesktopSnapshot }> {
    const cleanUrl = url.trim().replace(/\/+$/, "");
    const cleanToken = apiToken.trim();

    if (!enabled) {
      this.cloud = { enabled: false, url: cleanUrl, apiToken: cleanToken, username: "" };
      this.localSessionApproved = true;
      this.cloudConnected = false;
      this.cloudError = "";
      this.cloudLastSnapshot = null;
      this.stopCloudPolling();
      this.persistSettings();
      this.addLog("info", "Modo Cloud desligado — de volta ao modo Local.");
      this.emitUpdate();
      return { ok: true, message: "Modo Local ativado.", snapshot: this.getSnapshot() };
    }

    if (!cleanUrl || !cleanToken) {
      return {
        ok: false,
        message: "Preenche o URL Cloud e a Chave Pessoal (toca em 🖥️ App PC no Telegram).",
        snapshot: this.getSnapshot(),
      };
    }

    try {
      const remote = await this.callCloudApi<DesktopSnapshot>("/api/v1/snapshot", "GET", undefined, {
        url: cleanUrl,
        apiToken: cleanToken,
      });
      this.cloud = {
        enabled: true,
        url: cleanUrl,
        apiToken: cleanToken,
        username: remote.username || remote.profileName || "",
      };
      this.localSessionApproved = false;
      this.cloudConnected = true;
      this.cloudError = "";
      this.cloudLastSnapshot = this.mergeCloudSnapshot(remote);
      this.persistSettings();
      this.startCloudPolling();
      this.emitUpdate();
      return {
        ok: true,
        message: `Ligado à Cloud 24/7! Perfil: ${remote.profileName || remote.config.instanceName}`,
        snapshot: this.getSnapshot(),
      };
    } catch (err) {
      return {
        ok: false,
        message: `Falha ao ligar à Cloud: ${String(err)}`,
        snapshot: this.getSnapshot(),
      };
    }
  }

  private addLog(level: LogEntry["level"], text: string): void {
    const entry: LogEntry = {
      time: new Date().toTimeString().slice(0, 8),
      level,
      text,
    };
    this.logs.unshift(entry);
    if (this.logs.length > 150) this.logs.length = 150;
    this.onLogCb?.(entry);
  }

  private emitUpdate(): void {
    this.onUpdateCb?.(this.getSnapshot());
  }

  private refreshCacheInfo(): void {
    const out: Record<string, { bars: number; from: string; to: string }> = {};
    for (const sym of this.config.symbols) {
      try {
        const candles = loadCachedKlines(sym, this.cacheDir);
        if (candles.length > 0) {
          out[sym] = {
            bars: candles.length,
            from: new Date(candles[0]!.timestamp).toISOString().slice(0, 10),
            to: new Date(candles[candles.length - 1]!.timestamp).toISOString().slice(0, 10),
          };
        }
      } catch {
        // Not cached yet
      }
    }
    this.cachedCacheInfo = out;
  }

  private getEquitySeries(): Array<{ timestamp: number; equity: number; drawdownPct: number }> {
    const trades = this.broker.storage.getClosedTrades();
    const state = this.broker.storage.getState();
    const pts: Array<{ timestamp: number; equity: number; drawdownPct: number }> = [
      { timestamp: state.startedAt, equity: this.config.risk.initialCapital, drawdownPct: 0 },
    ];
    let runningEq = this.config.risk.initialCapital;
    let peak = runningEq;
    for (const t of trades) {
      runningEq += t.netPnlUsdt;
      if (runningEq > peak) peak = runningEq;
      const dd = peak > 0 ? ((peak - runningEq) / peak) * 100 : 0;
      pts.push({ timestamp: t.exitTime, equity: runningEq, drawdownPct: dd });
    }
    const stats = this.broker.getStats();
    pts.push({ timestamp: Date.now(), equity: stats.equity, drawdownPct: stats.drawdownPct });
    return pts;
  }

  getSnapshot(): DesktopSnapshot {
    if (this.isCloudActive() && this.cloudLastSnapshot) {
      return {
        ...this.cloudLastSnapshot,
        authenticated: true,
        source: "cloud",
        cloud: { ...this.cloud },
        cloudConnected: this.cloudConnected,
        cloudError: this.cloudError,
        cacheInfo: this.cachedCacheInfo,
      };
    }

    const stats = this.broker.getStats();
    const now = Date.now();
    const markets: MarketCardSnapshot[] = this.config.symbols.map((sym) => {
      const t = this.tickers.get(sym);
      return {
        symbol: sym,
        assetClass: classifyAsset(sym),
        sessionOpen: isEntrySessionAllowed(sym, now, this.config.risk.tradfiWeekendFilter),
        lastPrice: t?.lastPrice ?? 0,
        bid1: t?.bid1 ?? 0,
        ask1: t?.ask1 ?? 0,
        spreadPct: t?.spreadPct ?? 0,
        fundingRate: t?.fundingRate ?? 0,
        volume24h: t?.volume24h ?? 0,
        updatedAt: t?.timestamp ?? 0,
      };
    });

    const openPositionsWithMark = stats.openPositions.map((p) => {
      const markPrice = this.broker.getLatestPrice(p.symbol) ?? p.entryPrice;
      const unrealizedPnl = calculateUnrealizedPnl(p.side, p.entryPrice, markPrice, p.quantity);
      return {
        id: p.id,
        symbol: p.symbol,
        side: p.side,
        strategy: p.strategy,
        entryTime: p.entryTime,
        entryPrice: p.entryPrice,
        markPrice,
        quantity: p.quantity,
        notional: p.notional,
        marginUsed: p.marginUsed,
        leverage: p.leverage,
        stopLoss: p.stopLoss,
        takeProfit: p.takeProfit,
        trailingDist: p.trailingDist ?? 0,
        unrealizedPnl,
        fundingPaidUsdt: p.fundingPaidUsdt,
        reason: p.reason,
      };
    });

    return {
      authenticated: this.isCloudActive() || this.localSessionApproved,
      source: this.isCloudActive() ? "cloud" : "local",
      cloud: { ...this.cloud },
      cloudConnected: this.cloudConnected,
      cloudError: this.cloudError,
      profileName: this.config.instanceName,
      username: this.cloud.username || this.config.instanceName,
      config: this.config,
      running: this.running,
      stats,
      markets,
      openPositionsWithMark,
      closedTrades: this.broker.storage.getClosedTrades(80),
      equitySeries: this.getEquitySeries(),
      strategies: listPrimaryStrategies().map((s) => ({
        name: s.name,
        description: s.description,
      })),
      cacheInfo: this.cachedCacheInfo,
      logs: this.logs,
      telegramConnected: this.telegram.isEnabled(),
      dataDir: this.userDataDir,
    };
  }

  private telegramViewContext(): TelegramProfileViewContext {
    return {
      stats: this.broker.getStats(),
      risk: this.config.risk,
      symbols: this.config.symbols,
      latestTickers: this.tickers,
      getLatestPrice: (sym) => this.broker.getLatestPrice(sym),
      recentTrades: this.broker.storage.getClosedTrades(8),
    };
  }

  private setupTelegramPolling(): void {
    this.telegram.stop();
    this.telegram = new TelegramController(
      this.config.telegramBotToken,
      this.config.telegramChatId
    );
    if (!this.telegram.isEnabled()) return;

    this.telegram.startPolling({
      onStatus: () => buildStatusView(this.telegramViewContext()),
      onMarkets: () => buildMarketsView(this.telegramViewContext()),
      onPnl: () => buildPnlView(this.telegramViewContext()),
      onPositions: () => buildPositionsView(this.telegramViewContext()),
      onHistory: () => buildHistoryView(this.telegramViewContext()),
      onExport: () => {
        const out = this.broker.storage.exportTradesCsv(
          path.join(this.userDataDir, `${this.config.instanceName}_trades.csv`)
        );
        return { caption: `Histórico CSV (${this.config.instanceName})`, filePath: out };
      },
      onPause: () => {
        this.broker.setPaused(true);
        this.addLog("warn", "Bot pausado via Telegram.");
        this.emitUpdate();
        return buildStatusView(this.telegramViewContext());
      },
      onResume: () => {
        this.broker.setPaused(false, true);
        if (!this.running) void this.start();
        this.emitUpdate();
        return buildStatusView(this.telegramViewContext());
      },
      onKillConfirm: () => ({
        text: `🚨 <b>Confirmar Emergência?</b>\n\nIsto vai fechar todas as posições abertas e bloquear o bot.`,
        keyboard: [
          [
            { text: "✅ Sim, Fechar Tudo", callback_data: "kill_confirm" },
            { text: "↩️ Cancelar", callback_data: "status" },
          ],
        ],
      }),
      onKillExecute: () => {
        const closed = this.broker.emergencyKillAll();
        this.addLog("error", `KILL-SWITCH Telegram: ${closed.length} posição(ões) fechada(s).`);
        this.emitUpdate();
        return buildStatusView(this.telegramViewContext());
      },
    });
    this.addLog("ok", "Controlador Telegram ativo (long-polling).");
  }

  async start(): Promise<DesktopSnapshot> {
    if (this.isCloudActive()) return this.resume();
    if (this.running) return this.getSnapshot();
    this.running = true;
    this.broker.setPaused(false, false);
    this.setupTelegramPolling();
    this.addLog("ok", `Bot Paper 24/7 iniciado (${this.config.strategyName}).`);
    void this.runCycleNow().catch((err) => this.addLog("warn", `Erro ciclo: ${String(err)}`));
    this.loopTimer = setInterval(() => {
      void this.runCycleNow().catch((err) => this.addLog("warn", `Erro ciclo: ${String(err)}`));
    }, this.config.heartbeatSeconds * 1000);
    this.emitUpdate();
    return this.getSnapshot();
  }

  async pause(): Promise<DesktopSnapshot> {
    if (this.isCloudActive()) return this.callCloudAction("/api/v1/pause");
    this.broker.setPaused(true);
    this.addLog("warn", "Bot pausado: novas entradas bloqueadas (SL/TP ativos).");
    this.emitUpdate();
    return this.getSnapshot();
  }

  async resume(): Promise<DesktopSnapshot> {
    if (this.isCloudActive()) return this.callCloudAction("/api/v1/resume");
    this.broker.setPaused(false, true);
    if (!this.running) return this.start();
    this.addLog("ok", "Bot retomado e pico de equity sincronizado.");
    this.emitUpdate();
    return this.getSnapshot();
  }

  async killAll(): Promise<DesktopSnapshot> {
    if (this.isCloudActive()) return this.callCloudAction("/api/v1/kill");
    const closed = this.broker.emergencyKillAll();
    this.addLog("error", `KILL-SWITCH manual: ${closed.length} posição(ões) fechada(s) e bot bloqueado.`);
    void this.telegram.sendMessage(
      `[${this.config.instanceName}] KILL-SWITCH executado no Desktop: ${closed.length} posição(ões) fechada(s).`
    );
    this.emitUpdate();
    return this.getSnapshot();
  }

  async closeSinglePosition(symbol: string): Promise<DesktopSnapshot> {
    if (this.isCloudActive()) return this.callCloudAction("/api/v1/close-position", { symbol });
    const pos = this.broker.storage.getOpenPositions().find((p) => p.symbol === symbol);
    if (pos) {
      const mark = this.broker.getLatestPrice(symbol) ?? pos.entryPrice;
      const closed = this.broker.closePosition(pos, mark, "MANUAL_CLOSE");
      this.addLog(
        closed.netPnlUsdt >= 0 ? "ok" : "warn",
        `Fecho manual ${symbol}: ${closed.netPnlUsdt >= 0 ? "+" : ""}${closed.netPnlUsdt.toFixed(2)} USDT`
      );
      this.emitUpdate();
    }
    return this.getSnapshot();
  }

  async resetPaperAccount(): Promise<DesktopSnapshot> {
    if (this.isCloudActive()) return this.callCloudAction("/api/v1/reset");
    this.stopTimers();
    this.broker.storage.close();
    for (const suffix of ["", "-wal", "-shm"]) {
      const p = `${this.config.dbPath}${suffix}`;
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
    this.broker = new PaperBroker(this.config);
    for (const t of this.tickers.values()) this.broker.updateTicker(t);
    this.addLog("warn", `Conta Paper reiniciada com ${this.config.risk.initialCapital} USDT.`);
    this.emitUpdate();
    return this.getSnapshot();
  }

  async saveSettings(patch: {
    instanceName?: string;
    symbols?: string[];
    strategyName?: string;
    telegramBotToken?: string;
    telegramChatId?: string;
    mexcApiKey?: string;
    mexcApiSecret?: string;
    heartbeatSeconds?: number;
    risk?: Partial<BotConfig["risk"]>;
  }): Promise<DesktopSnapshot> {
    if (this.isCloudActive()) return this.callCloudAction("/api/v1/settings", patch);

    const prevCapital = this.config.risk.initialCapital;
    const allowedSet = new Set<string>(ALLOWED_SYMBOLS);
    const validSymbols = Array.isArray(patch.symbols)
      ? Array.from(new Set(patch.symbols.map((s) => s.trim().toUpperCase()).filter((s) => allowedSet.has(s))))
      : [];

    if (patch.strategyName) {
      getStrategy(patch.strategyName);
    }

    const r = patch.risk ?? {};
    const nextKillDd = Number.isFinite(Number(r.maxDrawdownKillPct))
      ? clamp(Number(r.maxDrawdownKillPct), 5, 50)
      : this.config.risk.maxDrawdownKillPct;
    const nextThrottle = Number.isFinite(Number(r.drawdownThrottlePct))
      ? clamp(Number(r.drawdownThrottlePct), 2, Math.max(2, nextKillDd - 1))
      : Math.min(this.config.risk.drawdownThrottlePct, Math.max(2, nextKillDd - 1));

    this.config = {
      ...this.config,
      ...(patch.instanceName !== undefined
        ? { instanceName: patch.instanceName.trim().slice(0, 40) || "friend-paper" }
        : {}),
      ...(validSymbols.length > 0 ? { symbols: validSymbols } : {}),
      ...(patch.strategyName !== undefined ? { strategyName: patch.strategyName } : {}),
      ...(patch.telegramBotToken !== undefined ? { telegramBotToken: patch.telegramBotToken.trim() } : {}),
      ...(patch.telegramChatId !== undefined ? { telegramChatId: patch.telegramChatId.trim() } : {}),
      ...(patch.mexcApiKey !== undefined ? { mexcApiKey: patch.mexcApiKey.trim() } : {}),
      ...(patch.mexcApiSecret !== undefined ? { mexcApiSecret: patch.mexcApiSecret.trim() } : {}),
      ...(patch.heartbeatSeconds !== undefined && Number.isFinite(Number(patch.heartbeatSeconds))
        ? { heartbeatSeconds: clamp(Math.floor(Number(patch.heartbeatSeconds)), 10, 300) }
        : {}),
      risk: {
        ...this.config.risk,
        initialCapital: Number.isFinite(Number(r.initialCapital))
          ? clamp(Number(r.initialCapital), 100, 1_000_000)
          : this.config.risk.initialCapital,
        riskPerTradePct: Number.isFinite(Number(r.riskPerTradePct))
          ? clamp(Number(r.riskPerTradePct), 0.1, 5)
          : this.config.risk.riskPerTradePct,
        maxLeverage: Number.isFinite(Number(r.maxLeverage))
          ? clamp(Number(r.maxLeverage), 1, 5)
          : this.config.risk.maxLeverage,
        maxConcurrentPositions: Number.isFinite(Number(r.maxConcurrentPositions))
          ? clamp(Math.floor(Number(r.maxConcurrentPositions)), 1, 5)
          : this.config.risk.maxConcurrentPositions,
        drawdownThrottlePct: nextThrottle,
        maxDrawdownKillPct: nextKillDd,
        takerFeeRate: Number.isFinite(Number(r.takerFeeRate))
          ? clamp(Number(r.takerFeeRate), 0, 0.01)
          : this.config.risk.takerFeeRate,
        slippageRate: Number.isFinite(Number(r.slippageRate))
          ? clamp(Number(r.slippageRate), 0, 0.01)
          : this.config.risk.slippageRate,
        maxAllowedSpreadPct: Number.isFinite(Number(r.maxAllowedSpreadPct))
          ? clamp(Number(r.maxAllowedSpreadPct), 0.01, 5)
          : this.config.risk.maxAllowedSpreadPct,
        tradfiWeekendFilter:
          typeof r.tradfiWeekendFilter === "boolean"
            ? r.tradfiWeekendFilter
            : this.config.risk.tradfiWeekendFilter,
      },
    };
    this.persistSettings();

    this.broker.storage.close();
    this.broker = new PaperBroker(this.config);
    for (const t of this.tickers.values()) this.broker.updateTicker(t);

    const state = this.broker.storage.getState();
    if (
      prevCapital !== this.config.risk.initialCapital &&
      this.broker.storage.getClosedTrades().length === 0 &&
      this.broker.storage.getOpenPositions().length === 0
    ) {
      state.cash = this.config.risk.initialCapital;
      state.peakEquity = this.config.risk.initialCapital;
      this.broker.storage.saveState(state);
    }

    if (this.running) {
      this.setupTelegramPolling();
    }
    this.refreshCacheInfo();
    this.addLog("ok", "Definições guardadas com sucesso.");
    this.emitUpdate();
    return this.getSnapshot();
  }

  async runCycleNow(): Promise<DesktopSnapshot> {
    if (this.isCloudActive()) return this.callCloudAction("/api/v1/cycle");
    if (this.isCycling) return this.getSnapshot();
    this.isCycling = true;
    try {
      const wasFirstTickerSync = this.tickers.size === 0;
      let syncedCount = 0;
      await Promise.all(
        this.config.symbols.map(async (sym) => {
          try {
            const ticker = await fetchLiveTicker(sym);
            this.tickers.set(sym, ticker);
            this.broker.updateTicker(ticker);
            syncedCount += 1;
          } catch (err) {
            this.addLog("warn", `Falha ao ler preço ${sym}: ${String(err)}`);
          }
        })
      );
      if (wasFirstTickerSync && syncedCount > 0) {
        this.addLog(
          "ok",
          `Feed MEXC ligado em tempo real (${syncedCount}/${this.config.symbols.length} ativos).`
        );
      }

      const riskRes = this.broker.evaluateOpenPositionsAndRisk();
      for (const closed of riskRes.closedTrades) {
        this.addLog(
          closed.netPnlUsdt >= 0 ? "ok" : "warn",
          `FECHO ${closed.symbol} (${closed.exitReason}): ${closed.netPnlUsdt >= 0 ? "+" : ""}${closed.netPnlUsdt.toFixed(2)} USDT (${closed.rMultiple.toFixed(2)}R)`
        );
        void this.telegram.sendMessage(
          `[${this.config.instanceName}] FECHO ${closed.symbol} (${closed.exitReason}) | PnL: ${closed.netPnlUsdt >= 0 ? "+" : ""}${closed.netPnlUsdt.toFixed(2)} USDT`
        );
      }
      if (riskRes.killSwitchJustTriggered) {
        const msg = `ALERTA CRITICO: Drawdown atingiu -${this.config.risk.maxDrawdownKillPct}%! Posições fechadas e bot bloqueado.`;
        this.addLog("error", msg);
        void this.telegram.sendMessage(`[${this.config.instanceName}] ${msg}`);
      }

      if (this.running) {
        const strategy = getStrategy(this.config.strategyName);
        const state = this.broker.storage.getState();
        const lastMap = { ...state.lastCandleTsJson };
        let dirty = false;

        for (const sym of this.config.symbols) {
          try {
            const raw = await fetchRecentKlines(sym, "Min60", 480);
            const closedBars = getClosedCandles(raw);
            if (closedBars.length < strategy.minBarsRequired) continue;
            const newest = closedBars[closedBars.length - 1]!;
            const prevTs = lastMap[sym] ?? 0;
            if (newest.timestamp <= prevTs) continue;

            lastMap[sym] = newest.timestamp;
            dirty = true;

            if (prevTs === 0) {
              this.addLog(
                "info",
                `${sym} sincronizado com última vela 1h fechada (${new Date(newest.timestamp).toISOString().slice(0, 16)} UTC).`
              );
              continue;
            }

            const sigs = strategy.generateSignals(sym, closedBars, this.config.risk);
            const latestSig = sigs[sigs.length - 1];
            if (!latestSig) continue;

            const ticker = this.tickers.get(sym) ?? (await fetchLiveTicker(sym));
            const res = this.broker.openFromSignal(latestSig, ticker);
            if (res.opened && res.position) {
              const p = res.position;
              this.addLog(
                "ok",
                `ENTRADA ${p.symbol} ${p.side} ${p.leverage}x @ ${p.entryPrice.toFixed(2)} | SL ${p.stopLoss.toFixed(2)}`
              );
              void this.telegram.sendMessage(
                `[${this.config.instanceName}] ENTRADA ${p.symbol} ${p.side} ${p.leverage}x @ ${p.entryPrice.toFixed(2)} | SL ${p.stopLoss.toFixed(2)}`
              );
            } else {
              this.addLog("info", `Sinal ${sym} ${latestSig.side} ignorado: ${res.reason}`);
            }
          } catch (err) {
            this.addLog("warn", `Erro ciclo ${sym}: ${String(err)}`);
          }
        }

        if (dirty) {
          const fresh = this.broker.storage.getState();
          fresh.lastCandleTsJson = lastMap;
          this.broker.storage.saveState(fresh);
        }
      }

      if (Date.now() - this.lastSnapshotTime >= 15 * 60_000) {
        const s = this.broker.getStats();
        this.broker.storage.recordEquitySnapshot(
          s.equity,
          s.cash,
          s.drawdownPct,
          s.openPositions.length
        );
        this.lastSnapshotTime = Date.now();
      }
    } finally {
      this.isCycling = false;
      this.emitUpdate();
    }
    return this.getSnapshot();
  }

  async testTelegram(token: string, chatId: string): Promise<{ ok: boolean; message: string }> {
    if (!token.trim() || !chatId.trim()) {
      return { ok: false, message: "Preenche o Bot Token e o Chat ID primeiro." };
    }
    try {
      const res = await fetch(`https://api.telegram.org/bot${token.trim()}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId.trim(),
          text: `[${this.config.instanceName}] Ligação Telegram confirmada com sucesso no MEXC Quant Desktop!`,
        }),
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) {
        const txt = await res.text();
        return { ok: false, message: `Telegram devolveu HTTP ${res.status}: ${txt.slice(0, 120)}` };
      }
      this.addLog("ok", "Mensagem de teste enviada com sucesso para o Telegram.");
      return { ok: true, message: "Mensagem de teste enviada! Verifica o teu Telegram." };
    } catch (err) {
      return { ok: false, message: `Erro de rede: ${String(err)}` };
    }
  }

  async checkMexcApi(apiKey: string, apiSecret: string): Promise<MexcApiCheckResult> {
    this.addLog("info", "A verificar permissões MEXC Futures API (read-only)...");
    const res = await checkMexcFuturesReadiness(apiKey, apiSecret);
    this.addLog(
      res.authenticated ? "ok" : "warn",
      res.authenticated
        ? `MEXC API autenticada! USDT livre: ${res.usdtAvailable.toFixed(2)}`
        : `MEXC API não autenticada: ${res.errors.join("; ")}`
    );
    return res;
  }

  async fetchHistoricalData(): Promise<{
    ok: boolean;
    message: string;
    summary: Record<string, { bars: number; from: string; to: string }>;
  }> {
    this.addLog("info", `A descarregar histórico 1h + funding MEXC para ${this.config.symbols.join(", ")}...`);
    await fetchContractSpecs(this.config.symbols);
    for (const sym of this.config.symbols) {
      const candles = await fetchHistoricalKlines(sym, "2022-11-01T00:00:00Z", 22);
      const funding = await fetchFundingHistory(sym, 45);
      saveCachedData(sym, candles, funding, this.cacheDir);
      this.addLog("ok", `Cache atualizada: ${sym} (${candles.length} velas 1h, ${funding.length} funding).`);
    }
    this.refreshCacheInfo();
    this.emitUpdate();
    return {
      ok: true,
      message: "Histórico MEXC atualizado com sucesso.",
      summary: this.cachedCacheInfo,
    };
  }

  async runBacktest(strategyName: string): Promise<DesktopBacktestPayload> {
    const strat = getStrategy(strategyName);
    const datasets: SymbolDataset[] = [];
    for (const sym of this.config.symbols) {
      try {
        const candles = loadCachedKlines(sym, this.cacheDir);
        const funding = loadCachedFunding(sym, this.cacheDir);
        datasets.push({ symbol: sym, candles, funding });
      } catch {
        this.addLog("info", `Sem cache local para ${sym}; a descarregar da MEXC...`);
        const candles = await fetchHistoricalKlines(sym, "2022-11-01T00:00:00Z", 22);
        const funding = await fetchFundingHistory(sym, 45);
        saveCachedData(sym, candles, funding, this.cacheDir);
        datasets.push({ symbol: sym, candles, funding });
      }
    }
    this.refreshCacheInfo();

    const singleAssets = datasets.map(
      (ds) => runPortfolioBacktest([ds], strat, this.config.risk, ds.symbol).metrics
    );
    const allRes = runPortfolioBacktest(datasets, strat, this.config.risk, "ALL_ASSETS");
    const cryptoOnly = datasets.filter((d) => classifyAsset(d.symbol) === "crypto");
    const cryptoRes =
      cryptoOnly.length >= 2
        ? runPortfolioBacktest(cryptoOnly, strat, this.config.risk, "CRYPTO_ONLY").metrics
        : undefined;
    const walkForward = runChronologicalRegimeSplit(datasets, strat, this.config.risk, 4);

    this.addLog(
      "ok",
      `Backtest concluído [${strat.name}]: Ret ${allRes.metrics.netReturnPct.toFixed(2)}% | DD ${allRes.metrics.maxDrawdownPct.toFixed(1)}% | Walk-Forward ${walkForward.positiveFolds}/${walkForward.totalFolds} folds.`
    );
    this.emitUpdate();

    return {
      strategyName: strat.name,
      portfolioAll: allRes.metrics,
      portfolioCrypto: cryptoRes,
      singleAssets,
      walkForward,
      equityCurve: allRes.equityCurve,
    };
  }

  async exportCsvToPath(filePath: string): Promise<string> {
    if (this.isCloudActive()) {
      const baseUrl = this.cloud.url.trim().replace(/\/+$/, "");
      const res = await fetch(`${baseUrl}/api/v1/export.csv`, {
        headers: { Authorization: `Bearer ${this.cloud.apiToken}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`Cloud CSV export failed: HTTP ${res.status}`);
      const csv = await res.text();
      fs.writeFileSync(filePath, csv, "utf8");
      return filePath;
    }
    return this.broker.storage.exportTradesCsv(filePath);
  }

  stopTimers(): void {
    this.running = false;
    if (this.loopTimer) {
      clearInterval(this.loopTimer);
      this.loopTimer = null;
    }
    this.telegram.stop();
  }

  shutdown(): void {
    this.stopCloudPolling();
    this.stopTimers();
    this.broker.storage.close();
  }
}
