import fs from "node:fs";
import path from "node:path";
import { classifyAsset } from "../src/config.ts";
import { runPortfolioBacktest, type SymbolDataset } from "../src/engine/backtester.ts";
import { calculateUnrealizedPnl } from "../src/engine/riskManager.ts";
import { runChronologicalRegimeSplit, type WalkForwardReport } from "../src/engine/walkForward.ts";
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
import { PaperBroker, type PaperStats } from "../src/paper/paperBroker.ts";
import { isEntrySessionAllowed } from "../src/strategies/base.ts";
import { getStrategy, listPrimaryStrategies } from "../src/strategies/index.ts";
import { TelegramController } from "../src/telegram/bot.ts";
import type { BacktestMetrics, BotConfig, ClosedTrade } from "../src/types.ts";

export interface LogEntry {
  time: string;
  level: "info" | "ok" | "warn" | "error";
  text: string;
}

export interface MarketCardSnapshot {
  symbol: string;
  assetClass: "crypto" | "tradfi";
  sessionOpen: boolean;
  lastPrice: number;
  bid1: number;
  ask1: number;
  spreadPct: number;
  fundingRate: number;
  volume24h: number;
  updatedAt: number;
}

export const DEFAULT_CLOUD_URL = "http://35.211.75.202:8787";

export interface CloudLinkConfig {
  enabled: boolean;
  url: string;
  apiToken: string;
  username?: string;
}

export interface DesktopSnapshot {
  authenticated: boolean;
  source?: "local" | "cloud";
  cloud: CloudLinkConfig;
  cloudConnected: boolean;
  cloudError?: string;
  profileName?: string;
  username?: string;
  telegramLinkCode?: string;
  telegramLinked?: boolean;
  config: BotConfig;
  running: boolean;
  stats: PaperStats;
  markets: MarketCardSnapshot[];
  openPositionsWithMark: Array<{
    id: string;
    symbol: string;
    side: "LONG" | "SHORT";
    strategy: string;
    entryTime: number;
    entryPrice: number;
    markPrice: number;
    quantity: number;
    notional: number;
    marginUsed: number;
    leverage: number;
    stopLoss: number;
    takeProfit: number;
    trailingDist: number;
    unrealizedPnl: number;
    fundingPaidUsdt: number;
    reason: string;
  }>;
  closedTrades: ClosedTrade[];
  equitySeries: Array<{ timestamp: number; equity: number; drawdownPct: number }>;
  strategies: Array<{ name: string; description: string }>;
  cacheInfo: Record<string, { bars: number; from: string; to: string }>;
  logs: LogEntry[];
  telegramConnected: boolean;
  dataDir: string;
}

export interface DesktopBacktestPayload {
  strategyName: string;
  portfolioAll: BacktestMetrics;
  portfolioCrypto?: BacktestMetrics;
  singleAssets: BacktestMetrics[];
  walkForward: WalkForwardReport;
  equityCurve: Array<{ timestamp: number; equity: number; drawdownPct: number }>;
}

const DEFAULT_CONFIG: BotConfig = {
  instanceName: "friend-paper",
  mode: "paper",
  symbols: ["BTC_USDT", "ETH_USDT", "XAU_USDT", "NAS100_USDT"],
  strategyName: "turtle_4h_trend",
  risk: {
    initialCapital: 1000,
    riskPerTradePct: 1.0,
    maxLeverage: 3,
    maxConcurrentPositions: 3,
    maxPositionsPerCluster: 1,
    drawdownThrottlePct: 15.0,
    maxDrawdownKillPct: 20.0,
    takerFeeRate: 0.0006,
    slippageRate: 0.0003,
    defaultFundingRate8h: 0.0001,
    tradfiWeekendFilter: true,
    maxAllowedSpreadPct: 0.15,
  },
  telegramBotToken: "",
  telegramChatId: "",
  heartbeatSeconds: 30,
  dbPath: "paper_trading.db",
  mexcApiKey: "",
  mexcApiSecret: "",
};

export class DesktopEngineService {
  readonly userDataDir: string;
  readonly cacheDir: string;
  readonly settingsPath: string;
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
  private loopTimer: NodeJS.Timeout | null = null;
  private isCycling = false;
  private running = false;
  private lastSnapshotTime = 0;
  private onUpdateCb?: (snap: DesktopSnapshot) => void;
  private onLogCb?: (entry: LogEntry) => void;

  constructor(userDataDir: string, fallbackCacheDir?: string) {
    this.userDataDir = userDataDir;
    this.cacheDir = path.join(userDataDir, "market_cache");
    this.settingsPath = path.join(userDataDir, "settings.json");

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
    this.broker = new PaperBroker(this.config);
    this.telegram = new TelegramController(
      this.config.telegramBotToken,
      this.config.telegramChatId
    );
    if (this.cloud.enabled && this.cloud.url && this.cloud.apiToken) {
      this.addLog("ok", `Modo Cloud ativo (${this.cloud.url}). A sincronizar perfil remoto...`);
      this.startCloudPolling();
    } else {
      this.addLog("info", `Engine local inicializado (${this.config.strategyName}, capital ${this.config.risk.initialCapital} USDT).`);
    }
  }

  setCallbacks(
    onUpdate: (snap: DesktopSnapshot) => void,
    onLog: (entry: LogEntry) => void
  ): void {
    this.onUpdateCb = onUpdate;
    this.onLogCb = onLog;
  }

  private loadSettings(): BotConfig {
    const dbPath = path.join(this.userDataDir, "paper_trading.db");
    if (!fs.existsSync(this.settingsPath)) {
      const initial: BotConfig = { ...DEFAULT_CONFIG, risk: { ...DEFAULT_CONFIG.risk }, dbPath };
      fs.writeFileSync(this.settingsPath, JSON.stringify(initial, null, 2), "utf8");
      return initial;
    }
    try {
      const rawText = fs.readFileSync(this.settingsPath, "utf8").replace(/^\uFEFF/, "");
      const parsed = JSON.parse(rawText) as Partial<BotConfig> & {
        cloud?: Partial<CloudLinkConfig>;
      };
      if (parsed.cloud) {
        this.cloud = {
          enabled: Boolean(parsed.cloud.enabled),
          url: String(parsed.cloud.url || DEFAULT_CLOUD_URL).trim().replace(/\/+$/, ""),
          apiToken: String(parsed.cloud.apiToken || "").trim(),
          username: String(parsed.cloud.username || "").trim(),
        };
      }
      return {
        ...DEFAULT_CONFIG,
        ...parsed,
        mode: "paper", // Safety lock during 3-month paper phase
        dbPath,
        risk: {
          ...DEFAULT_CONFIG.risk,
          ...(parsed.risk ?? {}),
        },
      };
    } catch {
      return { ...DEFAULT_CONFIG, risk: { ...DEFAULT_CONFIG.risk }, dbPath };
    }
  }

  private persistSettings(): void {
    fs.writeFileSync(
      this.settingsPath,
      JSON.stringify({ ...this.config, cloud: this.cloud }, null, 2),
      "utf8"
    );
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
      throw new Error(`Cloud HTTP ${res.status}: ${text.slice(0, 140)}`);
    }
    return (await res.json()) as T;
  }

  private startCloudPolling(): void {
    this.stopCloudPolling();
    if (!this.isCloudActive()) return;
    // Stop any local paper loop when switched to Cloud mode so Telegram never conflicts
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
      cacheInfo: this.getCacheInfo(),
    };
  }

  async loginAccount(params: {
    username: string;
    password: string;
    serverUrl?: string;
  }): Promise<{ ok: boolean; message: string; snapshot: DesktopSnapshot }> {
    const baseUrl = (params.serverUrl || this.cloud.url || DEFAULT_CLOUD_URL)
      .trim()
      .replace(/\/+$/, "");
    try {
      const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: params.username, password: params.password }),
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
          message: data.error || `Erro de login (HTTP ${res.status})`,
          snapshot: this.getSnapshot(),
        };
      }
      this.cloud = {
        enabled: true,
        url: baseUrl,
        apiToken: data.token,
        username: data.username || params.username.trim().toLowerCase(),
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
        message: `Bem-vindo de volta, ${data.name || this.cloud.username}!`,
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

  async registerAccount(params: {
    username: string;
    password: string;
    name?: string;
    initialCapital?: number;
    serverUrl?: string;
  }): Promise<{ ok: boolean; message: string; snapshot: DesktopSnapshot }> {
    const baseUrl = (params.serverUrl || this.cloud.url || DEFAULT_CLOUD_URL)
      .trim()
      .replace(/\/+$/, "");
    try {
      const res = await fetch(`${baseUrl}/api/v1/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: params.username,
          password: params.password,
          name: params.name,
          initialCapital: params.initialCapital ?? 1000,
        }),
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
          message: data.error || `Erro ao criar conta (HTTP ${res.status})`,
          snapshot: this.getSnapshot(),
        };
      }
      this.cloud = {
        enabled: true,
        url: baseUrl,
        apiToken: data.token,
        username: data.username || params.username.trim().toLowerCase(),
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
        message: `Conta "${data.name || this.cloud.username}" criada e ligada à Cloud 24/7!`,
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
      this.cloudConnected = false;
      this.cloudError = String(err);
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
      this.cloud = { enabled: false, url: cleanUrl, apiToken: cleanToken };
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
      this.cloud = { enabled: true, url: cleanUrl, apiToken: cleanToken };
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

  private getCacheInfo(): Record<string, { bars: number; from: string; to: string }> {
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
    return out;
  }

  private getEquitySeries(): Array<{ timestamp: number; equity: number; drawdownPct: number }> {
    // Build lightweight equity timeline from closed trades + current live point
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
        cacheInfo: this.getCacheInfo(),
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
      cacheInfo: this.getCacheInfo(),
      logs: this.logs,
      telegramConnected: this.telegram.isEnabled(),
      dataDir: this.userDataDir,
    };
  }

  private setupTelegramPolling(): void {
    this.telegram.stop();
    this.telegram = new TelegramController(
      this.config.telegramBotToken,
      this.config.telegramChatId
    );
    if (!this.telegram.isEnabled()) return;

    const makeKb = () => {
      const s = this.broker.getStats();
      const toggle =
        s.paused || s.killSwitch
          ? { text: "▶️ Retomar", callback_data: "resume" }
          : { text: "⏸️ Pausar", callback_data: "pause" };
      return [
        [
          { text: "📊 Estado", callback_data: "status" },
          { text: `📂 Posições (${s.openPositions.length})`, callback_data: "positions" },
        ],
        [
          { text: "💰 Lucro", callback_data: "pnl" },
          { text: "📜 Histórico", callback_data: "history" },
        ],
        [toggle, { text: "🚨 Emergência", callback_data: "kill_ask" }],
      ];
    };

    const statusView = () => {
      const s = this.broker.getStats();
      const tag = s.killSwitch ? "🔴 Bloqueado" : s.paused ? "🟡 Pausado" : "🟢 Ativo";
      return {
        text: [
          `<b>MEXC Quant</b> · ${tag}`,
          ``,
          `Saldo: <b>${s.equity.toFixed(2)} USDT</b> (${s.netReturnPct >= 0 ? "+" : ""}${s.netReturnPct.toFixed(2)}%)`,
          `Drawdown: <b>${s.drawdownPct.toFixed(2)}%</b> de ${this.config.risk.maxDrawdownKillPct}%`,
          `Posições: <b>${s.openPositions.length}</b> de ${this.config.risk.maxConcurrentPositions} abertas`,
        ].join("\n"),
        keyboard: makeKb(),
      };
    };

    this.telegram.startPolling({
      onStatus: statusView,
      onPnl: () => {
        const s = this.broker.getStats();
        return {
          text: [
            `<b>Resumo de Performance</b>`,
            ``,
            `Saldo atual: <b>${s.equity.toFixed(2)} USDT</b>`,
            `Lucro líquido: <b>${s.netProfitUsdt >= 0 ? "+" : ""}${s.netProfitUsdt.toFixed(2)} USDT</b> (${s.netReturnPct.toFixed(2)}%)`,
            `Trades: ${s.closedCount} (Win Rate ${s.winRatePct.toFixed(0)}%) · PF ${s.profitFactor.toFixed(2)}`,
          ].join("\n"),
          keyboard: makeKb(),
        };
      },
      onPositions: () => {
        const list = this.getSnapshot().openPositionsWithMark;
        if (list.length === 0) {
          return { text: `<b>Posições Abertas (0)</b>\n\nSem posições abertas.`, keyboard: makeKb() };
        }
        return {
          text:
            `<b>Posições Abertas (${list.length})</b>\n\n` +
            list
              .map(
                (p) =>
                  `${p.side === "LONG" ? "🟢" : "🔴"} <b>${p.symbol.replace("_USDT", "")}</b> ${p.side} (${p.leverage}x)\n${p.entryPrice.toFixed(2)} → ${p.markPrice.toFixed(2)} · PnL <b>${p.unrealizedPnl >= 0 ? "+" : ""}${p.unrealizedPnl.toFixed(2)} USDT</b>`
              )
              .join("\n\n"),
          keyboard: makeKb(),
        };
      },
      onHistory: () => {
        const list = this.broker.storage.getClosedTrades(8);
        if (list.length === 0) {
          return { text: `<b>Histórico</b>\n\nAinda sem trades fechados.`, keyboard: makeKb() };
        }
        return {
          text:
            `<b>Últimos Trades</b>\n\n` +
            list
              .map(
                (t) =>
                  `${t.netPnlUsdt >= 0 ? "✅" : "❌"} <b>${t.symbol.replace("_USDT", "")}</b> ${t.side} · <b>${t.netPnlUsdt >= 0 ? "+" : ""}${t.netPnlUsdt.toFixed(2)} USDT</b>`
              )
              .join("\n"),
          keyboard: makeKb(),
        };
      },
      onExport: () => {
        const out = this.broker.storage.exportTradesCsv(
          path.join(this.userDataDir, `${this.config.instanceName}_trades.csv`)
        );
        return { caption: `Histórico CSV (${this.config.instanceName})`, filePath: out };
      },
      onPause: () => {
        this.pause();
        return statusView();
      },
      onResume: () => {
        this.resume();
        return statusView();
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
        this.killAll();
        return statusView();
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
    void this.runCycleNow();
    this.loopTimer = setInterval(() => {
      void this.runCycleNow();
    }, this.config.heartbeatSeconds * 1000);
    this.emitUpdate();
    return this.getSnapshot();
  }

  async pause(): Promise<DesktopSnapshot> {
    if (this.isCloudActive()) {
      const remote = await this.callCloudApi<DesktopSnapshot>("/api/v1/pause", "POST");
      this.cloudLastSnapshot = this.mergeCloudSnapshot(remote);
      this.emitUpdate();
      return this.getSnapshot();
    }
    this.broker.setPaused(true);
    this.addLog("warn", "Bot pausado: novas entradas bloqueadas (SL/TP ativos).");
    this.emitUpdate();
    return this.getSnapshot();
  }

  async resume(): Promise<DesktopSnapshot> {
    if (this.isCloudActive()) {
      const remote = await this.callCloudApi<DesktopSnapshot>("/api/v1/resume", "POST");
      this.cloudLastSnapshot = this.mergeCloudSnapshot(remote);
      this.emitUpdate();
      return this.getSnapshot();
    }
    this.broker.setPaused(false, true);
    if (!this.running) return this.start();
    this.addLog("ok", "Bot retomado e pico de equity sincronizado.");
    this.emitUpdate();
    return this.getSnapshot();
  }

  async killAll(): Promise<DesktopSnapshot> {
    if (this.isCloudActive()) {
      const remote = await this.callCloudApi<DesktopSnapshot>("/api/v1/kill", "POST");
      this.cloudLastSnapshot = this.mergeCloudSnapshot(remote);
      this.emitUpdate();
      return this.getSnapshot();
    }
    const closed = this.broker.emergencyKillAll();
    this.addLog("error", `KILL-SWITCH manual: ${closed.length} posição(ões) fechada(s) e bot bloqueado.`);
    void this.telegram.sendMessage(
      `[${this.config.instanceName}] KILL-SWITCH executado no Desktop: ${closed.length} posição(ões) fechada(s).`
    );
    this.emitUpdate();
    return this.getSnapshot();
  }

  async closeSinglePosition(symbol: string): Promise<DesktopSnapshot> {
    if (this.isCloudActive()) {
      const remote = await this.callCloudApi<DesktopSnapshot>("/api/v1/close-position", "POST", {
        symbol,
      });
      this.cloudLastSnapshot = this.mergeCloudSnapshot(remote);
      this.emitUpdate();
      return this.getSnapshot();
    }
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
    if (this.isCloudActive()) {
      const remote = await this.callCloudApi<DesktopSnapshot>("/api/v1/reset", "POST");
      this.cloudLastSnapshot = this.mergeCloudSnapshot(remote);
      this.emitUpdate();
      return this.getSnapshot();
    }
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
    if (this.isCloudActive()) {
      const remote = await this.callCloudApi<DesktopSnapshot>("/api/v1/settings", "POST", patch);
      this.cloudLastSnapshot = this.mergeCloudSnapshot(remote);
      this.emitUpdate();
      return this.getSnapshot();
    }
    const prevCapital = this.config.risk.initialCapital;
    this.config = {
      ...this.config,
      ...(patch.instanceName !== undefined ? { instanceName: patch.instanceName.trim() || "friend-paper" } : {}),
      ...(patch.symbols !== undefined && patch.symbols.length > 0 ? { symbols: patch.symbols } : {}),
      ...(patch.strategyName !== undefined ? { strategyName: patch.strategyName } : {}),
      ...(patch.telegramBotToken !== undefined ? { telegramBotToken: patch.telegramBotToken.trim() } : {}),
      ...(patch.telegramChatId !== undefined ? { telegramChatId: patch.telegramChatId.trim() } : {}),
      ...(patch.mexcApiKey !== undefined ? { mexcApiKey: patch.mexcApiKey.trim() } : {}),
      ...(patch.mexcApiSecret !== undefined ? { mexcApiSecret: patch.mexcApiSecret.trim() } : {}),
      ...(patch.heartbeatSeconds !== undefined
        ? { heartbeatSeconds: Math.max(10, Math.floor(patch.heartbeatSeconds)) }
        : {}),
      risk: {
        ...this.config.risk,
        ...(patch.risk ?? {}),
      },
    };
    this.persistSettings();

    // Update live broker reference
    this.broker.storage.close();
    this.broker = new PaperBroker(this.config);
    for (const t of this.tickers.values()) this.broker.updateTicker(t);

    // If account has zero trades and initial capital changed, update untouched cash/peak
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
    this.addLog("ok", "Definições guardadas com sucesso.");
    this.emitUpdate();
    return this.getSnapshot();
  }

  async runCycleNow(): Promise<DesktopSnapshot> {
    if (this.isCloudActive()) {
      const remote = await this.callCloudApi<DesktopSnapshot>("/api/v1/cycle", "POST");
      this.cloudLastSnapshot = this.mergeCloudSnapshot(remote);
      this.emitUpdate();
      return this.getSnapshot();
    }
    if (this.isCycling) return this.getSnapshot();
    this.isCycling = true;
    try {
      // 1. Refresh live MEXC tickers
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
        this.addLog("ok", `Feed MEXC ligado em tempo real (${syncedCount}/${this.config.symbols.length} ativos).`);
      }

      // 2. Risk & SL/TP heartbeat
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

      // 3. Evaluate newly closed 1h bars only when bot is actively running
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

  async checkMexcApi(apiKey: string, apiSecret: string) {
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
    this.emitUpdate();
    return {
      ok: true,
      message: "Histórico MEXC atualizado com sucesso.",
      summary: this.getCacheInfo(),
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
        // Auto-fetch if missing cache
        this.addLog("info", `Sem cache local para ${sym}; a descarregar da MEXC...`);
        const candles = await fetchHistoricalKlines(sym, "2022-11-01T00:00:00Z", 22);
        const funding = await fetchFundingHistory(sym, 45);
        saveCachedData(sym, candles, funding, this.cacheDir);
        datasets.push({ symbol: sym, candles, funding });
      }
    }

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
