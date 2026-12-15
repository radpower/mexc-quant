import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ALLOWED_SYMBOLS, classifyAsset } from "../config.ts";
import { computeEdgeAttribution } from "../engine/analytics.ts";
import { runPortfolioBacktest } from "../engine/backtester.ts";
import { computeTradeAutopsy } from "../engine/autopsy.ts";
import { computeCorrelationMatrix } from "../engine/correlation.ts";
import { runMonteCarloSimulation, runWalkForwardSplit } from "../engine/monteCarlo.ts";
import { calculateUnrealizedPnl, computeLiquidationPrice } from "../engine/riskManager.ts";
import { DEFAULT_SHADOW_STRATEGIES, ShadowArena } from "../engine/shadowTracker.ts";
import { checkMexcFuturesReadiness } from "../exchange/mexcLive.ts";
import {
  fetchLiveTicker,
  fetchContractSpecs,
  fetchRecentKlines,
  getClosedCandles,
  type LiveTicker,
} from "../exchange/mexcPublic.ts";
import { MexcWsTickerStream } from "../exchange/mexcWs.ts";
import { getPersonalizedNews } from "../news/newsService.ts";
import {
  CloudApiServer,
  generateApiToken,
  generateLinkCode,
  hashPassword,
  timingSafeTokenEqual,
  verifyPassword,
  type AuthResponse,
} from "../server/cloudApi.ts";
import { isEntrySessionAllowed } from "../strategies/base.ts";
import { getStrategy, listPrimaryStrategies } from "../strategies/index.ts";
import {
  renderAssetPnlChartPng,
  renderCandleChartPng,
  renderDrawdownChartPng,
  renderEquityChartPng,
  renderPerformanceReportPng,
} from "../telegram/chartPng.ts";
import { ReleaseWatcher } from "../telegram/releaseWatcher.ts";
import {
  escapeHtml,
  TelegramController,
  type TelegramPhotoResponse,
  type TelegramView,
} from "../telegram/bot.ts";
import type {
  BotConfig,
  Candle,
  DeskReport,
  MacroEvent,
  NotificationPrefs,
  PendingOrder,
  PriceAlert,
  RiskConfig,
  Signal,
  StrategyCompareRow,
  SystemHealthInfo,
} from "../types.ts";
import { PaperBroker } from "./paperBroker.ts";
import { detectMarketRegime, type RegimeInfo } from "../engine/regime.ts";
import { evaluateQuantDesk } from "../engine/quantDesk.ts";
import { evaluateTradingLaws } from "../engine/tradingLaws.ts";
import {
  buildDeterministicMacroSchedule,
  evaluateMacroBlackout,
  getMacroCalendar,
} from "../macro/macroCalendar.ts";
import {
  computeDailyPnl,
  computePerformanceReportData,
  computeWeeklySummary,
  formatWeeklyReport,
  isoWeekKey,
  shouldSendDailyReport,
  shouldSendWeeklyReport,
  utcDateKey,
} from "./weeklyReport.ts";
import {
  buildAlertsView,
  buildChartMenuView,
  buildDeskView,
  buildHealthView,
  buildHistoryView,
  buildMacroView,
  buildMainKeyboard,
  buildMarketsView,
  buildNewsView,
  buildNotifyView,
  buildPnlView,
  buildPositionsView,
  buildRiskMenuView,
  buildStatusView,
  buildStrategyMenuView,
  buildTradeMenuView,
  fmtMoney,
  fmtPrice,
  formatBreakevenAlert,
  formatCloseAlert,
  formatExtremeFundingAlert,
  formatOpenAlert,
  shortSym,
  type TelegramProfileViewContext,
} from "./telegramViews.ts";

const ENGINE_VERSION = "3.6.0";

export function isWithinQuietHours(prefs: NotificationPrefs, nowDate = new Date()): boolean {
  if (!prefs.quietHoursEnabled) return false;
  const hour = nowDate.getUTCHours();
  const start = ((Math.floor(prefs.quietStartUtc) % 24) + 24) % 24;
  const end = ((Math.floor(prefs.quietEndUtc) % 24) + 24) % 24;
  if (start === end) return false;
  if (start > end) {
    return hour >= start || hour < end;
  }
  return hour >= start && hour < end;
}

export interface UserProfileSpec {
  id: string;
  username: string;
  name: string;
  passwordHash: string;
  chatId: string;
  linkCode: string;
  isAdmin?: boolean;
  apiToken: string;
  dbPath: string;
  symbols: string[];
  strategyName: string;
  symbolStrategies?: Record<string, string>;
  shadowStrategies?: string[];
  risk: RiskConfig;
}

export interface MultiProfileConfigFile {
  adminChatId: string;
  profiles: UserProfileSpec[];
}

export type LogKind = "buy" | "sell" | "close" | "protect" | "system" | "config" | "risk";

export interface ProfileLogEntry {
  time: string;
  ts?: number;
  level: "info" | "ok" | "warn" | "error";
  kind?: LogKind;
  symbol?: string;
  side?: "LONG" | "SHORT";
  price?: number;
  pnl?: number;
  detail?: string;
  text: string;
}

export interface TelegramChatRecord {
  id: string;
  ts: number;
  text: string;
  buttons?: Array<Array<{ text: string; action: string }>>;
}

interface ActiveProfileRuntime {
  spec: UserProfileSpec;
  broker: PaperBroker;
  shadowArena: ShadowArena;
  breakevenNotified: Set<string>;
  logs: ProfileLogEntry[];
  telegramMessages: TelegramChatRecord[];
  lastExtremeFundingAlertAt: Map<string, number>;
  lastRegimeBySymbol: Map<string, string>;
  lastRegimeAlertAt: Map<string, number>;
}

const ALLOWED_SYMBOL_SET = new Set<string>(ALLOWED_SYMBOLS);

export const ALLOWED_CANDLE_TIMEFRAMES = [
  "Min1",
  "Min5",
  "Min15",
  "Min30",
  "Min60",
  "Hour4",
  "Day1",
] as const;

export function resolveCandleTimeframe(timeframe: string): string {
  return (ALLOWED_CANDLE_TIMEFRAMES as readonly string[]).includes(timeframe) ? timeframe : "Min60";
}

/**
 * Runs multiple completely isolated trading profiles (separate SQLite DBs,
 * equity, positions, pause/kill states, alerts, and per-profile Desktop Cloud API tokens)
 * inside ONE Telegram bot and ONE lightweight Node.js process.
 */
export class MultiProfileRunner {
  private readonly baseConfig: BotConfig;
  private readonly profilesPath: string;
  private readonly telegram: TelegramController;
  private readonly profilesByChat = new Map<string, ActiveProfileRuntime>();
  private readonly profilesById = new Map<string, ActiveProfileRuntime>();
  private readonly profilesByUsername = new Map<string, ActiveProfileRuntime>();
  private readonly pendingRequests = new Map<string, { firstName: string; username?: string }>();
  private readonly latestTickers = new Map<string, LiveTicker>();
  private readonly recentSparklines = new Map<string, number[]>();
  private telegramBotMeta = {
    online: false,
    username: "your_trading_bot",
    displayName: "MEXC Quant Bot",
  };
  private lastBotInfoRefreshAt = 0;
  private readonly contractFees = new Map<string, number>();
  private lastFeeRefreshAt = 0;
  private readonly latestRegimes = new Map<string, RegimeInfo>();
  private readonly lawsStatus = new Map<
    string,
    { symbol: string; verdict: string; allowed: boolean; sizeMultiplier: number; reasons: string[]; at: number }
  >();
  private readonly deskCache = new Map<string, { at: number; report: DeskReport }>();
  private latestMacroEvents: MacroEvent[] = buildDeterministicMacroSchedule();
  private releaseWatcher: ReleaseWatcher | null = null;
  private wsStream: MexcWsTickerStream | null = null;
  private wsLastTickAt = 0;
  private wsDisconnectedSince: number | null = null;
  private wsWatchdogAlertSent = false;
  private readonly processStartedAt = Date.now();
  private fastRiskTimer: NodeJS.Timeout | null = null;
  private fastRiskBusy = false;
  private readonly cloudApiPort: number;
  private readonly cloudPublicUrl: string;
  private cloudApi: CloudApiServer | null = null;
  private adminChatId: string;
  private running = false;
  private lastSnapshotTime = 0;
  private cycleInFlight: Promise<void> | null = null;
  private readonly lastProfileCycleAt = new Map<string, number>();
  private nextCycleAt = 0;
  private readonly candleCache = new Map<string, { at: number; candles: Candle[] }>();

  constructor(
    baseConfig: BotConfig,
    profilesPath: string,
    options?: { cloudApiPort?: number; cloudPublicUrl?: string }
  ) {
    this.baseConfig = baseConfig;
    this.profilesPath = path.resolve(process.cwd(), profilesPath);
    this.adminChatId = baseConfig.telegramChatId;
    this.cloudApiPort = options?.cloudApiPort ?? Number(process.env.CLOUD_API_PORT || 8787);
    this.cloudPublicUrl =
      options?.cloudPublicUrl ||
      process.env.CLOUD_PUBLIC_URL ||
      `http://localhost:${this.cloudApiPort}`;
    this.telegram = new TelegramController(
      baseConfig.telegramBotToken,
      baseConfig.telegramChatId
    );
    this.loadOrInitProfiles();
  }

  private buildProfileBotConfig(spec: UserProfileSpec): BotConfig {
    return {
      ...this.baseConfig,
      instanceName: spec.id,
      symbols: spec.symbols,
      strategyName: spec.strategyName,
      risk: spec.risk,
      telegramChatId: spec.chatId,
      dbPath: spec.dbPath,
    };
  }

  private logFor(
    rt: ActiveProfileRuntime,
    level: ProfileLogEntry["level"],
    text: string,
    meta?: Partial<Omit<ProfileLogEntry, "time" | "level" | "text">>
  ): void {
    rt.logs.unshift({
      time: new Date().toTimeString().slice(0, 8),
      ts: Date.now(),
      level,
      text,
      ...meta,
    });
    if (rt.logs.length > 100) rt.logs.length = 100;
  }

  private loadOrInitProfiles(): void {
    let fileData: MultiProfileConfigFile;
    let needsSave = false;

    if (fs.existsSync(this.profilesPath)) {
      fileData = JSON.parse(fs.readFileSync(this.profilesPath, "utf8")) as MultiProfileConfigFile;
      this.adminChatId = fileData.adminChatId || this.baseConfig.telegramChatId;
      for (const spec of fileData.profiles) {
        if (spec.risk && spec.risk.feeMode === undefined) {
          // Migrate legacy default-fee profiles to MEXC auto fees
          if (spec.risk.takerFeeRate === 0.0006) spec.risk.takerFeeRate = 0.0002;
          if (spec.risk.slippageRate === 0.0003) spec.risk.slippageRate = 0.0001;
          spec.risk.feeMode = "mexc_auto";
          spec.risk.lossStreakCoolOff ??= true;
          spec.risk.maxConsecutiveLosses ??= 3;
          spec.risk.coolOffMinutes ??= 45;
          spec.risk.symbolCooldownMinutes ??= 15;
          spec.risk.sizingMode ??= "fixed";
          needsSave = true;
        }
        if (!spec.apiToken) {
          spec.apiToken = generateApiToken();
          needsSave = true;
        }
        if (!spec.username) {
          spec.username = spec.id.toLowerCase().replace(/[^a-z0-9_-]/g, "");
          needsSave = true;
        }
        if (spec.passwordHash === undefined) {
          spec.passwordHash = "";
          needsSave = true;
        }
        if (!spec.linkCode) {
          spec.linkCode = generateLinkCode();
          needsSave = true;
        }
      }
    } else {
      const dir = path.dirname(this.profilesPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const defaultId = (this.baseConfig.instanceName || "admin")
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, "") || "admin";
      const defaultName = this.baseConfig.instanceName?.trim() || "Admin";
      fileData = {
        adminChatId: this.baseConfig.telegramChatId,
        profiles: [
          {
            id: defaultId,
            username: defaultId,
            name: defaultName,
            passwordHash: "",
            chatId: this.baseConfig.telegramChatId,
            linkCode: generateLinkCode(),
            isAdmin: true,
            apiToken: generateApiToken(),
            dbPath: this.baseConfig.dbPath,
            symbols: this.baseConfig.symbols,
            strategyName: this.baseConfig.strategyName,
            risk: { ...this.baseConfig.risk },
          },
        ],
      };
      needsSave = true;
    }

    for (const spec of fileData.profiles) {
      this.mountProfile(spec);
    }

    if (needsSave) this.persistProfiles();
  }

  private persistProfiles(): void {
    const data: MultiProfileConfigFile = {
      adminChatId: this.adminChatId,
      profiles: Array.from(this.profilesById.values()).map((r) => r.spec),
    };
    fs.writeFileSync(this.profilesPath, JSON.stringify(data, null, 2), "utf8");
    try {
      fs.chmodSync(this.profilesPath, 0o600);
    } catch {
      // Ignore on Windows
    }
  }

  private mountProfile(spec: UserProfileSpec): ActiveProfileRuntime {
    const broker = new PaperBroker(this.buildProfileBotConfig(spec));
    broker.updateContractFees(this.contractFees);
    for (const t of this.latestTickers.values()) broker.updateTicker(t);
    const seededLogs: ProfileLogEntry[] = [
      {
        time: new Date().toTimeString().slice(0, 8),
        ts: Date.now(),
        level: "ok",
        kind: "system",
        detail: `Estratégia ${spec.strategyName} · ${spec.symbols.length} mercados`,
        text: `Perfil Cloud ${spec.name} ativo (${spec.strategyName}).`,
      },
    ];
    for (const pos of broker.storage.getOpenPositions()) {
      seededLogs.push({
        time: new Date(pos.entryTime).toTimeString().slice(0, 8),
        ts: pos.entryTime,
        level: "ok",
        kind: pos.side === "LONG" ? "buy" : "sell",
        symbol: pos.symbol,
        side: pos.side,
        price: pos.entryPrice,
        detail: `Investido ${fmtMoney(pos.marginUsed)} (${pos.leverage}x · Exp. ${fmtMoney(pos.notional)}) · SL ${fmtPrice(pos.stopLoss)} · TP ${fmtPrice(pos.takeProfit)}`,
        text: `Entrada ${pos.symbol} ${pos.side} @ ${fmtPrice(pos.entryPrice)} (${fmtMoney(pos.marginUsed)})`,
      });
    }
    for (const tr of broker.storage.getClosedTrades(6)) {
      seededLogs.push({
        time: new Date(tr.exitTime).toTimeString().slice(0, 8),
        ts: tr.exitTime,
        level: tr.netPnlUsdt >= 0 ? "ok" : "warn",
        kind: "close",
        symbol: tr.symbol,
        side: tr.side,
        price: tr.exitPrice,
        pnl: tr.netPnlUsdt,
        detail: `${tr.exitReason} · Entrada ${fmtPrice(tr.entryPrice)}`,
        text: `Fecho ${tr.symbol} ${tr.side} @ ${fmtPrice(tr.exitPrice)}`,
      });
    }
    seededLogs.sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0));

    const shadowArena = new ShadowArena(
      spec.shadowStrategies?.length ? spec.shadowStrategies : DEFAULT_SHADOW_STRATEGIES,
      spec.risk.initialCapital,
      broker.storage.getShadowArenaRaw()
    );

    const runtime: ActiveProfileRuntime = {
      spec,
      broker,
      shadowArena,
      breakevenNotified: new Set<string>(),
      logs: seededLogs.slice(0, 100),
      telegramMessages: [],
      lastExtremeFundingAlertAt: new Map<string, number>(),
      lastRegimeBySymbol: new Map<string, string>(),
      lastRegimeAlertAt: new Map<string, number>(),
    };
    if (spec.chatId) this.profilesByChat.set(spec.chatId, runtime);
    this.profilesById.set(spec.id, runtime);
    this.profilesByUsername.set(spec.username.toLowerCase(), runtime);
    return runtime;
  }

  private getProfile(chatId: string): ActiveProfileRuntime {
    const rt = this.profilesByChat.get(chatId);
    if (!rt) throw new Error(`Profile not found for chatId=${chatId}`);
    return rt;
  }

  private getProfileById(profileId: string): ActiveProfileRuntime {
    const rt = this.profilesById.get(profileId);
    if (!rt) throw new Error(`Profile not found for id=${profileId}`);
    return rt;
  }

  async registerAccount(params: {
    username: string;
    password: string;
    name?: string;
    initialCapital?: number;
  }): Promise<AuthResponse> {
    const cleanUser = params.username.trim().toLowerCase();
    if (!/^[a-z0-9_-]{3,20}$/.test(cleanUser)) {
      return {
        ok: false,
        error: "Username deve ter 3 a 20 caracteres (apenas letras, números, - ou _).",
      };
    }
    if (!params.password || params.password.length < 6 || params.password.length > 128) {
      return { ok: false, error: "A password deve ter entre 6 e 128 caracteres." };
    }

    const existing = this.profilesByUsername.get(cleanUser);
    if (existing) {
      return {
        ok: false,
        error: "Este username já está em uso.",
      };
    }

    if (this.profilesById.size >= 20) {
      return { ok: false, error: "Limite de contas atingido neste servidor." };
    }

    const displayName =
      params.name?.trim() || cleanUser.charAt(0).toUpperCase() + cleanUser.slice(1);
    const capital =
      Number.isFinite(params.initialCapital) &&
      (params.initialCapital ?? 0) >= 100 &&
      (params.initialCapital ?? 0) <= 1_000_000
        ? Number(params.initialCapital)
        : 1000;
    const dbDir = path.dirname(this.baseConfig.dbPath);
    const dbPath = path.join(dbDir, `profile_${cleanUser}.db`);

    const passwordHash = await hashPassword(params.password);

    const spec: UserProfileSpec = {
      id: cleanUser,
      username: cleanUser,
      name: displayName,
      passwordHash,
      chatId: "",
      linkCode: generateLinkCode(),
      isAdmin: false,
      apiToken: generateApiToken(),
      dbPath,
      symbols: [...this.baseConfig.symbols],
      strategyName: this.baseConfig.strategyName,
      risk: {
        ...this.baseConfig.risk,
        initialCapital: capital,
      },
    };

    const rt = this.mountProfile(spec);
    this.persistProfiles();
    this.logFor(rt, "ok", `Conta "${displayName}" criada com ${capital} USDT em Paper Trading.`);

    if (this.adminChatId) {
      void this.telegram.sendMessageTo(
        this.adminChatId,
        `🆕 <b>Nova conta criada na App PC</b>\n\nNome: <b>${escapeHtml(displayName)}</b> (@${escapeHtml(cleanUser)})\nCapital Paper: ${fmtMoney(capital)}`
      );
    }

    return {
      ok: true,
      token: spec.apiToken,
      profileId: spec.id,
      username: spec.username,
      name: spec.name,
      linkCode: spec.linkCode,
      snapshot: this.getSnapshotForProfile(spec.id),
    };
  }

  async loginAccount(params: { username: string; password: string }): Promise<AuthResponse> {
    const cleanUser = params.username.trim().toLowerCase();
    const rt = this.profilesByUsername.get(cleanUser);
    if (!rt || !rt.spec.passwordHash) {
      return { ok: false, error: "Username ou password inválidos." };
    }
    const ok = await verifyPassword(params.password, rt.spec.passwordHash);
    if (!ok) {
      return { ok: false, error: "Username ou password inválidos." };
    }
    return {
      ok: true,
      token: rt.spec.apiToken,
      profileId: rt.spec.id,
      username: rt.spec.username,
      name: rt.spec.name,
      linkCode: rt.spec.linkCode,
      snapshot: this.getSnapshotForProfile(rt.spec.id),
    };
  }

  linkTelegramByCode(codeRaw: string, chatId: string): ActiveProfileRuntime | null {
    const code = codeRaw.trim().toUpperCase();
    for (const rt of this.profilesById.values()) {
      if (rt.spec.linkCode && rt.spec.linkCode.toUpperCase() === code) {
        const prev = this.profilesByChat.get(chatId);
        if (prev && prev !== rt) {
          prev.spec.chatId = "";
        }
        if (rt.spec.chatId) this.profilesByChat.delete(rt.spec.chatId);
        rt.spec.chatId = chatId;
        rt.spec.linkCode = generateLinkCode(); // rotate code after successful bind
        this.profilesByChat.set(chatId, rt);
        this.persistProfiles();
        this.logFor(rt, "ok", "Telegram ligado à tua conta com sucesso!");
        return rt;
      }
    }
    return null;
  }

  findProfileIdByToken(token: string): string | null {
    for (const rt of this.profilesById.values()) {
      if (rt.spec.apiToken && timingSafeTokenEqual(rt.spec.apiToken, token)) {
        return rt.spec.id;
      }
    }
    return null;
  }

  getSnapshotForProfile(profileId: string): Record<string, unknown> {
    const rt = this.getProfileById(profileId);
    const stats = rt.broker.getStats();
    const now = Date.now();

    const markets = rt.spec.symbols.map((sym) => {
      const t = this.latestTickers.get(sym);
      return {
        symbol: sym,
        assetClass: classifyAsset(sym),
        sessionOpen: isEntrySessionAllowed(sym, now, rt.spec.risk.tradfiWeekendFilter),
        lastPrice: t?.lastPrice ?? 0,
        bid1: t?.bid1 ?? 0,
        ask1: t?.ask1 ?? 0,
        spreadPct: t?.spreadPct ?? 0,
        fundingRate: t?.fundingRate ?? 0,
        volume24h: t?.volume24h ?? 0,
        updatedAt: t?.timestamp ?? 0,
        sparkline: this.recentSparklines.get(sym) ?? [],
      };
    });

    const openPositionsWithMark = stats.openPositions.map((p) => {
      const markPrice = rt.broker.getLatestPrice(p.symbol) ?? p.entryPrice;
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
        t1Price: p.t1Price ?? 0,
        t1Hit: Boolean(p.t1Hit),
        mfeR: p.mfeR ?? 0,
        maeR: p.maeR ?? 0,
        liquidationPrice:
          p.liquidationPrice && p.liquidationPrice > 0
            ? p.liquidationPrice
            : computeLiquidationPrice(p.side, p.entryPrice, p.leverage),
        unrealizedPnl,
        fundingPaidUsdt: p.fundingPaidUsdt,
        reason: p.reason,
      };
    });

    const allClosed = rt.broker.storage.getClosedTrades();
    const tradeTags = rt.broker.storage.getTradeTags();
    const notifyPrefs = rt.broker.storage.getNotifyPrefs();
    const pendingOrders = rt.broker.storage.getPendingOrders(false);
    const closedTrades = allClosed
      .slice(-80)
      .reverse()
      .map((t) => ({
        ...t,
        pnl: t.netPnlUsdt,
        closedAt: t.exitTime,
        openedAt: t.entryTime,
        riskAmount: Math.abs(t.entryPrice - t.stopLoss) * t.quantity,
      }));
    const dailyPnl = computeDailyPnl(allClosed, now, 90);
    const nextCycleAt =
      this.nextCycleAt > now ? this.nextCycleAt : now + this.baseConfig.heartbeatSeconds * 1000;
    const state = rt.broker.storage.getState();
    const equitySeries: Array<{ timestamp: number; equity: number; drawdownPct: number }> = [
      { timestamp: state.startedAt, equity: rt.spec.risk.initialCapital, drawdownPct: 0 },
    ];
    let eq = rt.spec.risk.initialCapital;
    let peak = eq;
    for (const t of allClosed) {
      eq += t.netPnlUsdt;
      if (eq > peak) peak = eq;
      equitySeries.push({
        timestamp: t.exitTime,
        equity: eq,
        drawdownPct: peak > 0 ? ((peak - eq) / peak) * 100 : 0,
      });
    }
    equitySeries.push({ timestamp: now, equity: stats.equity, drawdownPct: stats.drawdownPct });

    const statusView = this.buildStatusView(rt);
    const chatFeed: TelegramChatRecord[] = [...rt.telegramMessages];
    if (chatFeed.length === 0) {
      for (const pos of rt.broker.storage.getOpenPositions().slice(0, 2)) {
        const a = formatOpenAlert(pos, rt.spec.name);
        chatFeed.push({
          id: `pos-${pos.id}`,
          ts: pos.entryTime,
          text: a.text,
          buttons: a.keyboard?.map((row) =>
            row.map((b) => ({ text: b.text, action: b.callback_data }))
          ),
        });
      }
      for (const tr of rt.broker.storage.getClosedTrades(2)) {
        const a = formatCloseAlert(tr, stats.equity, rt.spec.name);
        chatFeed.push({
          id: `tr-${tr.id}`,
          ts: tr.exitTime,
          text: a.text,
          buttons: a.keyboard?.map((row) =>
            row.map((b) => ({ text: b.text, action: b.callback_data }))
          ),
        });
      }
      chatFeed.sort((a, b) => a.ts - b.ts);
    }
    chatFeed.push({
      id: "live-status",
      ts: now,
      text: statusView.text,
      buttons: statusView.keyboard?.map((row) =>
        row.map((b) => ({ text: b.text, action: b.callback_data }))
      ),
    });

    return {
      source: "cloud",
      profileId: rt.spec.id,
      username: rt.spec.username,
      profileName: rt.spec.name,
      telegramLinkCode: rt.spec.linkCode,
      telegramLinked: Boolean(rt.spec.chatId),
      config: {
        instanceName: rt.spec.name,
        mode: "paper",
        symbols: rt.spec.symbols,
        strategyName: rt.spec.strategyName,
        risk: rt.spec.risk,
        telegramBotToken: "",
        telegramChatId: rt.spec.chatId,
        heartbeatSeconds: this.baseConfig.heartbeatSeconds,
        dbPath: rt.spec.dbPath,
        mexcApiKey: "",
        mexcApiSecret: "",
      },
      running: true,
      stats,
      markets,
      openPositionsWithMark,
      closedTrades,
      dailyPnl,
      nextCycleAt,
      cycleSeconds: this.baseConfig.heartbeatSeconds,
      equitySeries,
      strategies: listPrimaryStrategies().map((s) => ({
        name: s.name,
        description: s.description,
      })),
      cacheInfo: {},
      contractFees: Object.fromEntries(this.contractFees),
      regimes: Object.fromEntries(this.latestRegimes),
      lawsStatus: this.lawsStatus.get(rt.spec.id) ?? null,
      symbolStrategies: rt.spec.symbolStrategies ?? {},
      realtimeWs: Boolean(this.wsStream?.isConnected()),
      autopsy: computeTradeAutopsy(allClosed),
      edgeAttribution: computeEdgeAttribution(allClosed, tradeTags),
      shadowArena: rt.shadowArena.getSnapshots(
        new Map(
          Array.from(this.latestTickers.entries()).map(([k, v]) => [k, v.lastPrice])
        )
      ),
      pendingOrders,
      tradeTags,
      notifyPrefs,
      systemHealth: this.getSystemHealth(),
      macroStatus: evaluateMacroBlackout(
        this.latestMacroEvents,
        now,
        rt.spec.risk.macroBlackoutMinutes ?? 30
      ),
      logs: rt.logs,
      telegramConnected: this.telegram.isEnabled(),
      telegramBot: {
        online: this.telegram.isEnabled() && this.telegramBotMeta.online,
        username: this.telegramBotMeta.username,
        displayName: this.telegramBotMeta.displayName,
        linked: Boolean(rt.spec.chatId),
      },
      telegramMessages: chatFeed,
      priceAlerts: rt.broker.storage.getPriceAlerts(),
      tradeNotes: rt.broker.storage.getTradeNotes(),
      dataDir: `Cloud VM (${this.cloudPublicUrl})`,
    };
  }

  getSystemHealth(): SystemHealthInfo {
    const wsConnected = Boolean(this.wsStream?.isConnected());
    const wsLastTickAgoSec =
      this.wsLastTickAt > 0
        ? Math.max(0, Math.round((Date.now() - this.wsLastTickAt) / 1000))
        : null;
    return {
      ok: true,
      version: ENGINE_VERSION,
      uptimeSec: Math.max(0, Math.floor((Date.now() - this.processStartedAt) / 1000)),
      wsConnected,
      wsLastTickAgoSec,
      memRssMb: Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10,
      activeProfiles: this.profilesById.size,
    };
  }

  private emitSseSnapshot(profileId: string): void {
    this.cloudApi?.notifyProfile(profileId);
  }

  private async updateProfileSettingsFromApi(
    profileId: string,
    patch: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    if (this.cycleInFlight) await this.cycleInFlight;
    const rt = this.getProfileById(profileId);
    const prevCapital = rt.spec.risk.initialCapital;

    const prevStrategy = rt.spec.strategyName;
    if (typeof patch.instanceName === "string" && patch.instanceName.trim()) {
      rt.spec.name = patch.instanceName.trim().slice(0, 40);
    }
    if (typeof patch.strategyName === "string" && patch.strategyName.trim()) {
      getStrategy(patch.strategyName);
      rt.spec.strategyName = patch.strategyName.trim();
    }
    if (Array.isArray(patch.symbols) && patch.symbols.length > 0) {
      const validSymbols = Array.from(
        new Set(patch.symbols.map((s) => String(s).trim().toUpperCase()).filter((s) => ALLOWED_SYMBOL_SET.has(s)))
      );
      if (validSymbols.length > 0) {
        rt.spec.symbols = validSymbols;
      }
    }
    if (patch.symbolStrategies && typeof patch.symbolStrategies === "object" && !Array.isArray(patch.symbolStrategies)) {
      const nextMap: Record<string, string> = {};
      for (const [rawSym, rawStrat] of Object.entries(patch.symbolStrategies as Record<string, unknown>)) {
        const sym = rawSym.trim().toUpperCase();
        if (!ALLOWED_SYMBOL_SET.has(sym)) continue;
        const stratName = typeof rawStrat === "string" ? rawStrat.trim() : "";
        if (!stratName) continue;
        getStrategy(stratName);
        nextMap[sym] = stratName;
      }
      rt.spec.symbolStrategies = nextMap;
    }
    if (
      Array.isArray(patch.shadowStrategies) &&
      patch.shadowStrategies.length > 0
    ) {
      const valid = Array.from(
        new Set(
          patch.shadowStrategies
            .map((s) => String(s).trim())
            .filter((s) => {
              try {
                getStrategy(s);
                return true;
              } catch {
                return false;
              }
            })
        )
      ).slice(0, 4);
      if (valid.length > 0) {
        rt.spec.shadowStrategies = valid;
        rt.shadowArena.syncStrategyList(valid, rt.spec.risk.initialCapital);
        rt.broker.storage.setShadowArenaRaw(rt.shadowArena.serialize());
      }
    }
    if (patch.notifyPrefs && typeof patch.notifyPrefs === "object" && !Array.isArray(patch.notifyPrefs)) {
      rt.broker.storage.setNotifyPrefs(patch.notifyPrefs as Partial<NotificationPrefs>);
    }
    const clamp = (val: number, min: number, max: number) => Math.min(max, Math.max(min, val));
    if (patch.risk && typeof patch.risk === "object") {
      const r = patch.risk as Partial<RiskConfig>;
      const nextCapital = Number.isFinite(Number(r.initialCapital))
        ? clamp(Number(r.initialCapital), 100, 1_000_000)
        : rt.spec.risk.initialCapital;
      const nextKillDd = Number.isFinite(Number(r.maxDrawdownKillPct))
        ? clamp(Number(r.maxDrawdownKillPct), 5, 50)
        : rt.spec.risk.maxDrawdownKillPct;
      const nextThrottle = Number.isFinite(Number(r.drawdownThrottlePct))
        ? clamp(Number(r.drawdownThrottlePct), 2, Math.max(2, nextKillDd - 1))
        : Math.min(rt.spec.risk.drawdownThrottlePct, Math.max(2, nextKillDd - 1));

      rt.spec.risk = {
        ...rt.spec.risk,
        initialCapital: nextCapital,
        riskPerTradePct: Number.isFinite(Number(r.riskPerTradePct))
          ? clamp(Number(r.riskPerTradePct), 0.1, 5)
          : rt.spec.risk.riskPerTradePct,
        maxLeverage: Number.isFinite(Number(r.maxLeverage))
          ? clamp(Number(r.maxLeverage), 1, 50)
          : rt.spec.risk.maxLeverage,
        maxConcurrentPositions: Number.isFinite(Number(r.maxConcurrentPositions))
          ? clamp(Math.floor(Number(r.maxConcurrentPositions)), 1, 12)
          : rt.spec.risk.maxConcurrentPositions,
        maxPositionsPerCluster: Number.isFinite(Number(r.maxPositionsPerCluster))
          ? clamp(Math.floor(Number(r.maxPositionsPerCluster)), 1, 6)
          : rt.spec.risk.maxPositionsPerCluster,
        feeMode:
          r.feeMode === "mexc_auto" || r.feeMode === "conservative" || r.feeMode === "manual"
            ? r.feeMode
            : rt.spec.risk.feeMode,
        lossStreakCoolOff:
          typeof r.lossStreakCoolOff === "boolean" ? r.lossStreakCoolOff : rt.spec.risk.lossStreakCoolOff,
        maxConsecutiveLosses: Number.isFinite(Number(r.maxConsecutiveLosses))
          ? clamp(Math.floor(Number(r.maxConsecutiveLosses)), 1, 10)
          : rt.spec.risk.maxConsecutiveLosses,
        coolOffMinutes: Number.isFinite(Number(r.coolOffMinutes))
          ? clamp(Number(r.coolOffMinutes), 0, 1440)
          : rt.spec.risk.coolOffMinutes,
        symbolCooldownMinutes: Number.isFinite(Number(r.symbolCooldownMinutes))
          ? clamp(Number(r.symbolCooldownMinutes), 0, 1440)
          : rt.spec.risk.symbolCooldownMinutes,
        sizingMode:
          r.sizingMode === "fixed" || r.sizingMode === "vol_scaled" || r.sizingMode === "quarter_kelly"
            ? r.sizingMode
            : rt.spec.risk.sizingMode,
        drawdownThrottlePct: nextThrottle,
        maxDrawdownKillPct: nextKillDd,
        dailyMaxLossPct: Number.isFinite(Number(r.dailyMaxLossPct))
          ? clamp(Number(r.dailyMaxLossPct), 0, 25)
          : rt.spec.risk.dailyMaxLossPct ?? 0,
        takerFeeRate: Number.isFinite(Number(r.takerFeeRate))
          ? clamp(Number(r.takerFeeRate), 0, 0.01)
          : rt.spec.risk.takerFeeRate,
        slippageRate: Number.isFinite(Number(r.slippageRate))
          ? clamp(Number(r.slippageRate), 0, 0.01)
          : rt.spec.risk.slippageRate,
        maxAllowedSpreadPct: Number.isFinite(Number(r.maxAllowedSpreadPct))
          ? clamp(Number(r.maxAllowedSpreadPct), 0.01, 5)
          : rt.spec.risk.maxAllowedSpreadPct,
        tradfiWeekendFilter:
          typeof r.tradfiWeekendFilter === "boolean"
            ? r.tradfiWeekendFilter
            : rt.spec.risk.tradfiWeekendFilter,
        macroBlackoutGuard:
          typeof r.macroBlackoutGuard === "boolean"
            ? r.macroBlackoutGuard
            : rt.spec.risk.macroBlackoutGuard,
        macroBlackoutMinutes: Number.isFinite(Number(r.macroBlackoutMinutes))
          ? clamp(Math.floor(Number(r.macroBlackoutMinutes)), 5, 120)
          : rt.spec.risk.macroBlackoutMinutes,
        orderExecutionMode:
          r.orderExecutionMode === "maker_post_only" || r.orderExecutionMode === "taker_market"
            ? r.orderExecutionMode
            : rt.spec.risk.orderExecutionMode,
        liveMaxOrderUsdt: Number.isFinite(Number(r.liveMaxOrderUsdt))
          ? clamp(Number(r.liveMaxOrderUsdt), 5, 10_000)
          : rt.spec.risk.liveMaxOrderUsdt,
        dailyReportEnabled:
          typeof r.dailyReportEnabled === "boolean"
            ? r.dailyReportEnabled
            : rt.spec.risk.dailyReportEnabled,
        timeStopHours: Number.isFinite(Number(r.timeStopHours))
          ? clamp(Number(r.timeStopHours), 0, 720)
          : rt.spec.risk.timeStopHours,
        extremeFundingAlertPct: Number.isFinite(Number(r.extremeFundingAlertPct))
          ? clamp(Number(r.extremeFundingAlertPct), 0, 1)
          : rt.spec.risk.extremeFundingAlertPct,
      };
    }

    this.persistProfiles();

    // Reload broker with updated risk config
    rt.broker.storage.close();
    rt.broker = new PaperBroker(this.buildProfileBotConfig(rt.spec));
    for (const t of this.latestTickers.values()) rt.broker.updateTicker(t);
    rt.broker.updateContractFees(this.contractFees);

    if (prevStrategy !== rt.spec.strategyName) {
      const st = rt.broker.storage.getState();
      st.lastCandleTsJson = {};
      rt.broker.storage.saveState(st);
    }

    if (
      prevCapital !== rt.spec.risk.initialCapital &&
      rt.broker.storage.getClosedTrades().length === 0 &&
      rt.broker.storage.getOpenPositions().length === 0
    ) {
      const st = rt.broker.storage.getState();
      st.cash = rt.spec.risk.initialCapital;
      st.peakEquity = rt.spec.risk.initialCapital;
      rt.broker.storage.saveState(st);
    }

    this.logFor(rt, "ok", "Definições atualizadas remotamente a partir do Desktop .exe.", {
      kind: "config",
      detail: `${rt.spec.strategyName} · ${rt.spec.symbols.length} ativos · Risco ${rt.spec.risk.riskPerTradePct}%`,
    });
    this.emitSseSnapshot(profileId);
    return this.getSnapshotForProfile(profileId);
  }

  private async resetProfileFromApi(profileId: string): Promise<Record<string, unknown>> {
    if (this.cycleInFlight) await this.cycleInFlight;
    const rt = this.getProfileById(profileId);
    rt.broker.storage.close();
    for (const suffix of ["", "-wal", "-shm"]) {
      const p = `${rt.spec.dbPath}${suffix}`;
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
    rt.broker = new PaperBroker(this.buildProfileBotConfig(rt.spec));
    rt.shadowArena.reset(rt.spec.risk.initialCapital);
    for (const t of this.latestTickers.values()) rt.broker.updateTicker(t);
    this.logFor(rt, "warn", `Conta Paper reiniciada (${rt.spec.risk.initialCapital} USDT) via Desktop .exe.`);
    this.emitSseSnapshot(profileId);
    return this.getSnapshotForProfile(profileId);
  }

  private exportCsvStringForProfile(profileId: string): string {
    const rt = this.getProfileById(profileId);
    return rt.broker.storage.formatTradesCsv();
  }

  async startCloudApi(): Promise<{ port: number }> {
    if (this.cloudApi) return { port: this.cloudApiPort };
    this.cloudApi = new CloudApiServer(
      {
        findProfileIdByToken: (token) => this.findProfileIdByToken(token),
        registerAccount: (params) => this.registerAccount(params),
        loginAccount: (params) => this.loginAccount(params),
        getSnapshotForProfile: (id) => this.getSnapshotForProfile(id),
        pauseProfile: (id) => {
          const rt = this.getProfileById(id);
          rt.broker.setPaused(true);
          void this.notifyProfile(rt, `⏸️ <b>Entradas pausadas</b> (App PC). SL/TP continuam ativos.`);
          this.logFor(rt, "warn", "Entradas pausadas via App PC.", {
            kind: "risk",
            detail: "Stop Loss e Take Profit permanecem ativos nas posições abertas",
          });
          this.emitSseSnapshot(id);
          return this.getSnapshotForProfile(id);
        },
        resumeProfile: (id) => {
          const rt = this.getProfileById(id);
          rt.broker.setPaused(false, true);
          void this.notifyProfile(rt, `▶️ <b>Bot retomado</b> (App PC).`);
          this.logFor(rt, "ok", "Bot retomado via App PC.", {
            kind: "system",
            detail: `Monitorização 24/7 ativa · ${rt.spec.strategyName}`,
          });
          this.emitSseSnapshot(id);
          return this.getSnapshotForProfile(id);
        },
        killProfile: (id) => {
          const rt = this.getProfileById(id);
          const closed = rt.broker.emergencyKillAll();
          void this.notifyProfile(
            rt,
            `🚨 <b>Kill-Switch executado</b> (App PC) — ${closed.length} posição(ões) fechadas, bot em pausa.`,
            undefined,
            undefined,
            true
          );
          const pnlSum = closed.reduce((acc, c) => acc + c.netPnlUsdt, 0);
          this.logFor(rt, "error", `Kill-Switch executado via App PC (${closed.length} fechadas).`, {
            kind: "risk",
            ...(closed.length > 0 ? { pnl: pnlSum } : {}),
            detail: closed.length > 0 ? "Todas as posições liquidadas ao mercado" : "Sem posições abertas",
          });
          this.emitSseSnapshot(id);
          return this.getSnapshotForProfile(id);
        },
        closePositionForProfile: (id, symbol) => this.closePositionForProfile(id, symbol),
        openManualTradeForProfile: (id, symbol, side, opts) =>
          this.openManualPaperTrade(id, symbol, side, opts),
        partialCloseForProfile: (id, symbol, fraction, moveSlToBe) =>
          this.partialCloseForProfile(id, symbol, fraction, moveSlToBe),
        managePendingOrdersForProfile: (id, body) =>
          this.managePendingOrdersForProfile(id, body),
        exportBackupForProfile: (id) => {
          const rt = this.getProfileById(id);
          return rt.broker.storage.exportAccountBackup({
            profileId: rt.spec.id,
            username: rt.spec.username,
            name: rt.spec.name,
            strategyName: rt.spec.strategyName,
            symbols: rt.spec.symbols,
            symbolStrategies: rt.spec.symbolStrategies ?? {},
            risk: rt.spec.risk,
          });
        },
        restoreBackupForProfile: (id, bundle) => this.restoreBackupForProfile(id, bundle),
        getSystemHealth: () => this.getSystemHealth(),
        resetProfile: (id) => this.resetProfileFromApi(id),
        updateProfileSettings: (id, patch) => this.updateProfileSettingsFromApi(id, patch),
        runCycleNowForProfile: async (id) => {
          await this.runProfileCycleNow(id);
          return this.getSnapshotForProfile(id);
        },
        exportCsvStringForProfile: (id) => this.exportCsvStringForProfile(id),
        getCandlesForProfile: (id, symbol, limit, tf) => this.getCandlesForProfile(id, symbol, limit, tf),
        getNewsForProfile: (id, refresh) => this.getNewsForProfile(id, refresh),
        getDeskForProfile: (id, sym) => this.getDeskForProfile(id, sym),
        managePriceAlertsForProfile: (id, body) => this.managePriceAlertsForProfile(id, body),
        setTradeNoteForProfile: (id, tradeId, note, tags) =>
          this.setTradeNoteForProfile(id, tradeId, note, tags),
        runBacktestForProfile: (id, params) => this.runBacktestForProfile(id, params),
        runBacktestCompareForProfile: (id, days) => this.runBacktestCompareForProfile(id, days),
        getMacroForProfile: (id, refresh) => this.getMacroForProfile(id, refresh),
        updateSlTpForProfile: (id, symbol, patch) => this.updateSlTpForProfile(id, symbol, patch),
        runLivePreflightForProfile: (id, params) =>
          this.runLivePreflightForProfile(id, params),
        monteCarloForProfile: (id, params) => this.monteCarloForProfile(id, params),
        getCorrelationForProfile: (id) => this.getCorrelationForProfile(id),
        autoOptimizeSymbolsForProfile: (id, params) =>
          this.autoOptimizeSymbolsForProfile(id, params),
      },
      this.cloudApiPort
    );
    return this.cloudApi.start();
  }

  private managePriceAlertsForProfile(
    profileId: string,
    body: Record<string, unknown>
  ): Record<string, unknown> {
    const rt = this.getProfileById(profileId);
    const op = String(body.op || "").trim().toLowerCase();
    const existing = rt.broker.storage.getPriceAlerts();

    if (op === "add") {
      const symbol = String(body.symbol || "").trim().toUpperCase();
      const direction = String(body.direction || "").trim().toLowerCase();
      const targetPrice = Number(body.targetPrice);
      const note = typeof body.note === "string" ? body.note.trim().slice(0, 120) : "";

      if (!ALLOWED_SYMBOL_SET.has(symbol)) {
        throw new Error(`Invalid symbol: ${symbol}`);
      }
      if (direction !== "above" && direction !== "below") {
        throw new Error("Direction must be 'above' or 'below'");
      }
      if (!Number.isFinite(targetPrice) || targetPrice <= 0) {
        throw new Error("Target price must be a positive number");
      }
      if (existing.length >= 25) {
        throw new Error("Maximum of 25 price alerts per profile reached");
      }

      const nextAlert: PriceAlert = {
        id: `PA-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
        symbol,
        direction,
        targetPrice,
        note: note || undefined,
        createdAt: Date.now(),
      };
      rt.broker.storage.savePriceAlerts([nextAlert, ...existing]);
      this.logFor(rt, "info", `Price alert set: ${symbol} ${direction === "above" ? ">=" : "<="} ${fmtPrice(targetPrice)}`, {
        kind: "config",
        symbol,
        price: targetPrice,
        detail: note || "Windows & Telegram notification armed",
      });
      return this.getSnapshotForProfile(profileId);
    }

    if (op === "delete") {
      const id = String(body.id || "").trim();
      rt.broker.storage.savePriceAlerts(existing.filter((a) => a.id !== id));
      return this.getSnapshotForProfile(profileId);
    }

    throw new Error("Unsupported price alert operation");
  }

  private setTradeNoteForProfile(
    profileId: string,
    tradeId: string,
    note: string,
    tags?: string[]
  ): Record<string, unknown> {
    const rt = this.getProfileById(profileId);
    rt.broker.storage.setTradeNote(tradeId, note);
    if (Array.isArray(tags)) {
      rt.broker.storage.setTradeTags(tradeId, tags);
    }
    this.emitSseSnapshot(profileId);
    return this.getSnapshotForProfile(profileId);
  }

  private partialCloseForProfile(
    profileId: string,
    symbolRaw: string,
    fraction: number,
    moveSlToBe: boolean
  ): Record<string, unknown> {
    const rt = this.getProfileById(profileId);
    const symbol = symbolRaw.trim().toUpperCase();
    const pos = rt.broker.storage.getOpenPositions().find((p) => p.symbol === symbol);
    if (!pos) throw new Error(`Sem posição aberta em ${symbol}.`);
    const mark = rt.broker.getLatestPrice(symbol) ?? pos.entryPrice;
    const ev = rt.broker.closePositionPartialFraction(symbol, mark, fraction, moveSlToBe);
    const pctLabel = `${Math.round(Math.min(0.9, Math.max(0.1, fraction)) * 100)}%`;
    this.logFor(
      rt,
      ev.realizedPnlUsdt >= 0 ? "ok" : "warn",
      `Fecho parcial (${pctLabel}) ${symbol} @ ${fmtPrice(ev.price)}`,
      {
        kind: "protect",
        symbol,
        side: ev.side,
        price: ev.price,
        pnl: ev.realizedPnlUsdt,
        detail: `SL atual: ${fmtPrice(ev.newStopLoss)}`,
      }
    );
    void this.notifyProfile(
      rt,
      `✂️ <b>Fecho Parcial (${pctLabel}) · ${escapeHtml(shortSym(symbol))}</b>\nPreço: ${fmtPrice(ev.price)} (${ev.realizedPnlUsdt >= 0 ? "+" : ""}${ev.realizedPnlUsdt.toFixed(2)} USDT)\nSL: ${fmtPrice(ev.newStopLoss)}`,
      undefined,
      "partials"
    );
    this.emitSseSnapshot(profileId);
    return this.getSnapshotForProfile(profileId);
  }

  private managePendingOrdersForProfile(
    profileId: string,
    body: Record<string, unknown>
  ): Record<string, unknown> {
    const rt = this.getProfileById(profileId);
    const op = String(body.op || "").trim().toLowerCase();

    if (op === "add") {
      const symbol = String(body.symbol || "").trim().toUpperCase();
      const side = String(body.side || "").trim().toUpperCase();
      const orderType = String(body.orderType || "LIMIT").trim().toUpperCase();
      const triggerPrice = Number(body.triggerPrice);
      const stopLoss = Number(body.stopLoss);
      const takeProfit = Number(body.takeProfit ?? 0);
      const riskPct = body.riskPct !== undefined ? Number(body.riskPct) : undefined;
      const leverage = body.leverage !== undefined ? Number(body.leverage) : undefined;
      const expiryHours = Number(body.expiryHours ?? 0);
      const note = typeof body.note === "string" ? body.note.trim().slice(0, 120) : "";

      if (!ALLOWED_SYMBOL_SET.has(symbol)) throw new Error(`Ativo inválido: ${symbol}`);
      if (side !== "LONG" && side !== "SHORT") throw new Error("Direção inválida (LONG/SHORT).");
      if (orderType !== "LIMIT" && orderType !== "STOP_ENTRY") {
        throw new Error("Tipo de ordem inválido (LIMIT / STOP_ENTRY).");
      }
      if (!Number.isFinite(triggerPrice) || triggerPrice <= 0) {
        throw new Error("Preço gatilho inválido.");
      }
      if (!Number.isFinite(stopLoss) || stopLoss <= 0) {
        throw new Error("Stop Loss inválido.");
      }
      if (side === "LONG" && stopLoss >= triggerPrice) {
        throw new Error("Stop Loss para LONG tem de ser inferior à entrada.");
      }
      if (side === "SHORT" && stopLoss <= triggerPrice) {
        throw new Error("Stop Loss para SHORT tem de ser superior à entrada.");
      }
      if (!Number.isFinite(takeProfit) || takeProfit < 0) {
        throw new Error("Take Profit inválido.");
      }
      if (takeProfit > 0) {
        if (side === "LONG" && takeProfit <= triggerPrice) {
          throw new Error("Take Profit para LONG tem de ser superior à entrada.");
        }
        if (side === "SHORT" && takeProfit >= triggerPrice) {
          throw new Error("Take Profit para SHORT tem de ser inferior à entrada.");
        }
      }
      const existingOpen = rt.broker.storage.getPendingOrders(false);
      if (existingOpen.length >= 20) {
        throw new Error("Máximo de 20 ordens pendentes atingido.");
      }

      const now = Date.now();
      const order: PendingOrder = {
        id: `PO-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
        symbol,
        side,
        orderType,
        triggerPrice,
        stopLoss,
        takeProfit,
        riskPct: riskPct && Number.isFinite(riskPct) ? Math.min(5, Math.max(0.1, riskPct)) : undefined,
        leverage:
          leverage && Number.isFinite(leverage)
            ? Math.min(rt.spec.risk.maxLeverage, Math.max(1, leverage))
            : undefined,
        note: note || undefined,
        createdAt: now,
        expiresAt:
          Number.isFinite(expiryHours) && expiryHours > 0
            ? now + Math.min(168, expiryHours) * 3_600_000
            : undefined,
        status: "OPEN",
      };
      rt.broker.storage.upsertPendingOrder(order);
      this.logFor(
        rt,
        "info",
        `Ordem pendente ${orderType} ${symbol} ${side} @ ${fmtPrice(triggerPrice)}`,
        {
          kind: "config",
          symbol,
          side,
          price: triggerPrice,
          detail: `SL ${fmtPrice(stopLoss)} · TP ${takeProfit > 0 ? fmtPrice(takeProfit) : "None"}`,
        }
      );
      this.emitSseSnapshot(profileId);
      return this.getSnapshotForProfile(profileId);
    }

    if (op === "cancel" || op === "delete") {
      const id = String(body.id || "").trim();
      if (!id) throw new Error("Missing order id");
      rt.broker.storage.deletePendingOrder(id);
      this.emitSseSnapshot(profileId);
      return this.getSnapshotForProfile(profileId);
    }

    throw new Error("Unsupported pending order operation");
  }

  private restoreBackupForProfile(
    profileId: string,
    bundle: Record<string, unknown>
  ): Record<string, unknown> {
    const rt = this.getProfileById(profileId);
    if (!bundle || typeof bundle !== "object") {
      throw new Error("Backup JSON inválido.");
    }
    if (Array.isArray(bundle.priceAlerts)) {
      const validAlerts = (bundle.priceAlerts as PriceAlert[]).filter(
        (a) => a && typeof a.id === "string" && typeof a.symbol === "string" && Number.isFinite(a.targetPrice)
      );
      rt.broker.storage.savePriceAlerts(validAlerts);
    }
    if (bundle.tradeNotes && typeof bundle.tradeNotes === "object" && !Array.isArray(bundle.tradeNotes)) {
      for (const [tid, txt] of Object.entries(bundle.tradeNotes as Record<string, unknown>)) {
        if (typeof txt === "string") rt.broker.storage.setTradeNote(tid, txt);
      }
    }
    if (bundle.tradeTags && typeof bundle.tradeTags === "object" && !Array.isArray(bundle.tradeTags)) {
      for (const [tid, arr] of Object.entries(bundle.tradeTags as Record<string, unknown>)) {
        if (Array.isArray(arr)) rt.broker.storage.setTradeTags(tid, arr.map((x) => String(x)));
      }
    }
    if (bundle.notifyPrefs && typeof bundle.notifyPrefs === "object" && !Array.isArray(bundle.notifyPrefs)) {
      rt.broker.storage.setNotifyPrefs(bundle.notifyPrefs as Partial<NotificationPrefs>);
    }
    this.logFor(rt, "ok", "Backup restaurado (alertas, notas, tags e notificações).");
    this.emitSseSnapshot(profileId);
    return this.getSnapshotForProfile(profileId);
  }

  private async getNewsForProfile(
    profileId: string,
    forceRefresh: boolean
  ): Promise<Record<string, unknown>> {
    const rt = this.getProfileById(profileId);
    const openSymbols = rt.broker.storage.getOpenPositions().map((p) => p.symbol);
    const plan = {
      symbols: rt.spec.symbols,
      openSymbols,
      strategyName: rt.spec.strategyName,
      riskPerTradePct: rt.spec.risk.riskPerTradePct,
      maxLeverage: rt.spec.risk.maxLeverage,
    };
    const res = await getPersonalizedNews(plan, forceRefresh);
    return {
      ok: true,
      updatedAt: res.updatedAt,
      planSummary: {
        strategyName: plan.strategyName,
        symbols: plan.symbols,
        openSymbols: plan.openSymbols,
      },
      items: res.items,
    };
  }

  private async runBacktestForProfile(
    profileId: string,
    params: { symbol: string; strategyName: string; days: number }
  ): Promise<Record<string, unknown>> {
    const rt = this.getProfileById(profileId);
    const symbol = params.symbol.trim().toUpperCase();
    if (!ALLOWED_SYMBOL_SET.has(symbol)) {
      throw new Error(`Unsupported symbol: ${symbol}`);
    }
    const strategy = getStrategy(params.strategyName);
    const days = params.days === 90 ? 90 : 30;
    const interval = strategy.timeframe ?? "Min60";
    // Include warmup bars + requested lookback window
    const limitBars =
      interval === "Min1"
        ? 900
        : interval === "Min5"
          ? 1200
          : interval === "Min15"
            ? days === 90
              ? 1500
              : 1000
            : days === 90
              ? 2380
              : 940;

    const candles = await fetchRecentKlines(symbol, interval, limitBars);
    if (candles.length < strategy.minBarsRequired) {
      throw new Error(
        `Insufficient historical candles (${candles.length}/${strategy.minBarsRequired} required) for ${symbol}`
      );
    }

    const out = runPortfolioBacktest(
      [{ symbol, candles, funding: [] }],
      strategy,
      rt.spec.risk,
      symbol
    );

    const curve = out.equityCurve;
    const maxPts = 140;
    const sampled: Array<{ timestamp: number; equity: number; drawdownPct: number }> = [];
    if (curve.length <= maxPts) {
      sampled.push(...curve);
    } else {
      const step = (curve.length - 1) / (maxPts - 1);
      for (let i = 0; i < maxPts; i++) {
        const idx = Math.min(curve.length - 1, Math.round(i * step));
        sampled.push(curve[idx]!);
      }
    }

    return {
      ok: true,
      symbol,
      strategyName: strategy.name,
      interval,
      days,
      metrics: out.metrics,
      equityCurve: sampled,
    };
  }

  private async runBacktestCompareForProfile(
    profileId: string,
    days: number
  ): Promise<Record<string, unknown>> {
    const rt = this.getProfileById(profileId);
    const lookbackDays = days === 90 ? 90 : 30;
    const strategies = listPrimaryStrategies();
    const timeframes = Array.from(new Set(strategies.map((s) => s.timeframe ?? "Min60")));
    const klineCache = new Map<string, Map<string, Candle[]>>();

    await Promise.all(
      timeframes.map(async (tf) => {
        const tfMap = new Map<string, Candle[]>();
        klineCache.set(tf, tfMap);
        const limitBars =
          tf === "Min1"
            ? 900
            : tf === "Min5"
              ? 1200
              : tf === "Min15"
                ? lookbackDays === 90
                  ? 1500
                  : 1000
                : lookbackDays === 90
                  ? 2380
                  : 940;
        await Promise.allSettled(
          rt.spec.symbols.map(async (sym) => {
            const candles = await fetchRecentKlines(sym, tf, limitBars);
            if (candles.length > 0) tfMap.set(sym, candles);
          })
        );
      })
    );

    const rows: StrategyCompareRow[] = [];
    for (const strat of strategies) {
      const tf = strat.timeframe ?? "Min60";
      const tfMap = klineCache.get(tf);
      const datasets = rt.spec.symbols
        .map((sym) => ({ symbol: sym, candles: tfMap?.get(sym) ?? [], funding: [] }))
        .filter((d) => d.candles.length >= strat.minBarsRequired);
      if (datasets.length === 0) continue;

      const out = runPortfolioBacktest(
        datasets,
        strat,
        rt.spec.risk,
        datasets.map((d) => d.symbol).join("+")
      );
      rows.push({
        strategyName: strat.name,
        timeframe: tf,
        description: strat.description,
        netReturnPct: out.metrics.netReturnPct,
        winRatePct: out.metrics.winRatePct,
        profitFactor: out.metrics.profitFactor,
        sharpeRatio: out.metrics.sharpeRatio,
        sortinoRatio: out.metrics.sortinoRatio,
        maxDrawdownPct: out.metrics.maxDrawdownPct,
        tradeCount: out.metrics.tradeCount,
        expectancyR: out.metrics.expectancyR,
      });
    }

    rows.sort((a, b) => b.netReturnPct - a.netReturnPct);
    return {
      ok: true,
      days: lookbackDays,
      symbols: rt.spec.symbols,
      rows,
      generatedAt: Date.now(),
    };
  }

  private async getMacroForProfile(
    profileId: string,
    forceRefresh: boolean
  ): Promise<Record<string, unknown>> {
    const rt = this.getProfileById(profileId);
    const now = Date.now();
    this.latestMacroEvents = await getMacroCalendar(now, forceRefresh);
    const status = evaluateMacroBlackout(
      this.latestMacroEvents,
      now,
      rt.spec.risk.macroBlackoutMinutes ?? 30
    );
    return { ok: true, ...status };
  }

  private async monteCarloForProfile(
    profileId: string,
    params: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const rt = this.getProfileById(profileId);
    const runs = Math.max(50, Math.min(2000, Math.floor(Number(params.runs) || 1000)));
    const symbol = typeof params.symbol === "string" ? params.symbol.trim().toUpperCase() : "";
    const strategyName = typeof params.strategyName === "string" ? params.strategyName.trim() : "";
    const days = Number(params.days) === 90 ? 90 : 30;
    const useBacktest =
      params.source === "backtest" || (Boolean(symbol) && Boolean(strategyName));

    if (useBacktest) {
      const targetSym = symbol && ALLOWED_SYMBOL_SET.has(symbol) ? symbol : rt.spec.symbols[0] || "BTC_USDT";
      const strat = getStrategy(strategyName || rt.spec.strategyName);
      const tf = strat.timeframe ?? "Min60";
      const limitBars = tf === "Min1" ? 900 : tf === "Min5" ? 1200 : tf === "Min15" ? 1500 : days === 90 ? 2380 : 940;
      const candles = await fetchRecentKlines(targetSym, tf, limitBars);
      if (candles.length < strat.minBarsRequired) {
        throw new Error(`Candles insuficientes (${candles.length}/${strat.minBarsRequired}) para ${targetSym}.`);
      }
      const datasets = [{ symbol: targetSym, candles, funding: [] }];
      const bt = runPortfolioBacktest(datasets, strat, rt.spec.risk, targetSym);
      const walkForward = runWalkForwardSplit(datasets, strat, rt.spec.risk);
      const monteCarlo = runMonteCarloSimulation(
        bt.trades,
        rt.spec.risk.initialCapital,
        runs,
        42,
        rt.spec.risk.maxDrawdownKillPct
      );
      return {
        ok: true,
        source: "backtest",
        symbol: targetSym,
        strategyName: strat.name,
        days,
        monteCarlo,
        walkForward,
      };
    }

    const closed = rt.broker.storage.getClosedTrades();
    const monteCarlo = runMonteCarloSimulation(
      closed,
      rt.spec.risk.initialCapital,
      runs,
      42,
      rt.spec.risk.maxDrawdownKillPct
    );
    return {
      ok: true,
      source: "live",
      monteCarlo,
      walkForward: null,
    };
  }

  private async getCorrelationForProfile(profileId: string): Promise<Record<string, unknown>> {
    const rt = this.getProfileById(profileId);
    const map = new Map<string, Candle[]>();
    await Promise.allSettled(
      rt.spec.symbols.map(async (sym) => {
        const raw = await fetchRecentKlines(sym, "Min60", 240);
        const closed = getClosedCandles(raw);
        if (closed.length > 0) map.set(sym, closed);
      })
    );
    return { ok: true, ...computeCorrelationMatrix(map), updatedAt: Date.now() };
  }

  private async autoOptimizeSymbolsForProfile(
    profileId: string,
    params: { days?: number; apply?: boolean }
  ): Promise<Record<string, unknown>> {
    const rt = this.getProfileById(profileId);
    const lookbackDays = params.days === 90 ? 90 : 30;
    const strategies = listPrimaryStrategies();
    const timeframes = Array.from(new Set(strategies.map((s) => s.timeframe ?? "Min60")));
    const klineCache = new Map<string, Map<string, Candle[]>>();

    await Promise.all(
      timeframes.map(async (tf) => {
        const tfMap = new Map<string, Candle[]>();
        klineCache.set(tf, tfMap);
        const limitBars =
          tf === "Min1"
            ? 900
            : tf === "Min5"
              ? 1200
              : tf === "Min15"
                ? lookbackDays === 90
                  ? 1500
                  : 1000
                : lookbackDays === 90
                  ? 2380
                  : 940;
        await Promise.allSettled(
          rt.spec.symbols.map(async (sym) => {
            const candles = await fetchRecentKlines(sym, tf, limitBars);
            if (candles.length > 0) tfMap.set(sym, candles);
          })
        );
      })
    );

    const recommendations: Array<{
      symbol: string;
      bestStrategy: string;
      timeframe: string;
      netReturnPct: number;
      winRatePct: number;
      sortinoRatio: number;
      maxDrawdownPct: number;
      tradeCount: number;
    }> = [];
    const nextMap: Record<string, string> = { ...(rt.spec.symbolStrategies ?? {}) };

    for (const sym of rt.spec.symbols) {
      let best: (typeof recommendations)[number] | null = null;
      let bestScore = -Infinity;
      for (const strat of strategies) {
        const tf = strat.timeframe ?? "Min60";
        const candles = klineCache.get(tf)?.get(sym) ?? [];
        if (candles.length < strat.minBarsRequired) continue;
        const out = runPortfolioBacktest(
          [{ symbol: sym, candles, funding: [] }],
          strat,
          rt.spec.risk,
          sym
        );
        const m = out.metrics;
        const score = m.netReturnPct + m.sortinoRatio * 2 + (m.tradeCount >= 3 ? 5 : -20);
        if (score > bestScore) {
          bestScore = score;
          best = {
            symbol: sym,
            bestStrategy: strat.name,
            timeframe: tf,
            netReturnPct: m.netReturnPct,
            winRatePct: m.winRatePct,
            sortinoRatio: m.sortinoRatio,
            maxDrawdownPct: m.maxDrawdownPct,
            tradeCount: m.tradeCount,
          };
        }
      }
      if (best) {
        recommendations.push(best);
        nextMap[sym] = best.bestStrategy;
      }
    }

    const applied = Boolean(params.apply);
    if (applied) {
      rt.spec.symbolStrategies = nextMap;
      this.persistProfiles();
      this.logFor(rt, "ok", `Auto-Optimize aplicado em ${recommendations.length} símbolos.`);
    }

    return {
      ok: true,
      days: lookbackDays,
      applied,
      recommendations,
      symbolStrategies: applied ? rt.spec.symbolStrategies ?? {} : nextMap,
      ...(applied ? { snapshot: this.getSnapshotForProfile(profileId) } : {}),
    };
  }

  private async updateSlTpForProfile(
    profileId: string,
    symbol: string,
    patch: { stopLoss?: number; takeProfit?: number; trailingDist?: number }
  ): Promise<Record<string, unknown>> {
    const rt = this.getProfileById(profileId);
    const pos = rt.broker.updatePositionSlTp(symbol, patch);
    this.logFor(
      rt,
      "info",
      `SL/TP ajustado ${pos.symbol} ${pos.side}: SL ${fmtPrice(pos.stopLoss)} · TP ${fmtPrice(pos.takeProfit)}`,
      {
        kind: "protect",
        symbol: pos.symbol,
        side: pos.side,
        price: pos.stopLoss,
        detail: `Ajuste manual · TP ${pos.takeProfit > 0 ? fmtPrice(pos.takeProfit) : "—"}${pos.trailingDist ? ` · Trail ${fmtPrice(pos.trailingDist)}` : ""}`,
      }
    );
    await this.notifyProfile(
      rt,
      `🛡️ <b>SL/TP atualizado · ${escapeHtml(shortSym(pos.symbol))} ${pos.side}</b>\nSL: <code>${fmtPrice(pos.stopLoss)}</code> · TP: <code>${pos.takeProfit > 0 ? fmtPrice(pos.takeProfit) : "—"}</code>`,
      undefined,
      "partials"
    );
    this.emitSseSnapshot(profileId);
    return this.getSnapshotForProfile(profileId);
  }

  private async runLivePreflightForProfile(
    profileId: string,
    params: { apiKey: string; apiSecret: string }
  ): Promise<Record<string, unknown>> {
    const rt = this.getProfileById(profileId);
    const apiKey = params.apiKey.trim();
    const apiSecret = params.apiSecret.trim();

    // Never log or persist apiKey/apiSecret anywhere
    const mexc =
      apiKey && apiSecret
        ? await checkMexcFuturesReadiness(apiKey, apiSecret)
        : {
            authenticated: false,
            accountAssetsOk: false,
            usdtAvailable: 0,
            usdcAvailable: 0,
            futuresFeeTierMessage: "Skipped (API keys not supplied)",
            orderEndpointNote: "Enter your MEXC Futures API Key & Secret in Settings to verify live exchange permissions.",
            errors: ["MEXC API Key & Secret are empty in local settings."],
          };

    const stats = rt.broker.getStats();
    const risk = rt.spec.risk;

    const checks = [
      {
        id: "mexc_auth",
        status: mexc.authenticated ? "ok" : "bad",
        label: "MEXC Futures API Authentication",
        detail: mexc.authenticated
          ? `Connected · USDT Free: ${mexc.usdtAvailable.toFixed(2)}`
          : mexc.errors[0] || "Not connected",
      },
      {
        id: "paper_days",
        status: stats.daysRunning >= 30 ? "ok" : "warn",
        label: "Paper Validation Duration (30+ days)",
        detail: `${Math.floor(stats.daysRunning)} days active`,
      },
      {
        id: "trade_sample",
        status: stats.closedCount >= 20 ? "ok" : "warn",
        label: "Closed Trade Sample (20+ trades)",
        detail: `${stats.closedCount} closed trades · ${stats.winRatePct.toFixed(0)}% WR`,
      },
      {
        id: "kill_switch",
        status: risk.maxDrawdownKillPct > 0 && risk.maxDrawdownKillPct <= 25 ? "ok" : "warn",
        label: "Max Drawdown Kill-Switch",
        detail: `Armed at -${risk.maxDrawdownKillPct}%`,
      },
      {
        id: "daily_loss",
        status: (risk.dailyMaxLossPct ?? 0) > 0 ? "ok" : "warn",
        label: "Daily Max Loss Guard",
        detail:
          (risk.dailyMaxLossPct ?? 0) > 0
            ? `Armed at -${risk.dailyMaxLossPct}% / UTC day`
            : "Disabled (recommended: 3% - 5%)",
      },
      {
        id: "leverage_cap",
        status: risk.maxLeverage <= 3 ? "ok" : "warn",
        label: "Conservative Leverage Cap (<= 3x)",
        detail: `${risk.maxLeverage}x max leverage`,
      },
      {
        id: "telegram_alerts",
        status: Boolean(rt.spec.chatId) ? "ok" : "warn",
        label: "Telegram Emergency Alerts",
        detail: rt.spec.chatId ? "Linked & active" : "Not linked yet",
      },
      {
        id: "live_max_order",
        status: (risk.liveMaxOrderUsdt ?? 50) <= 200 ? "ok" : "warn",
        label: "Live Micro-Order Safety Cap",
        detail: `Max ${risk.liveMaxOrderUsdt ?? 50} USDT / ordem`,
      },
      {
        id: "execution_mode",
        status: "ok",
        label: "Order Execution Mode",
        detail:
          risk.orderExecutionMode === "maker_post_only"
            ? "Maker Post-Only (0% fee + 0 slippage em entradas/TP)"
            : `Taker Market (${(risk.takerFeeRate * 100).toFixed(3)}% fee)`,
      },
    ];

    return { ok: true, mexc, checks };
  }

  private async evaluatePriceAlertsForProfile(rt: ActiveProfileRuntime): Promise<void> {
    const alerts = rt.broker.storage.getPriceAlerts();
    if (alerts.length === 0) return;

    let changed = false;
    const now = Date.now();
    const updated = alerts.map((a) => {
      if (a.triggeredAt) return a;
      const ticker = this.latestTickers.get(a.symbol);
      const price = ticker?.lastPrice ?? 0;
      if (!Number.isFinite(price) || price <= 0) return a;

      const hit =
        (a.direction === "above" && price >= a.targetPrice) ||
        (a.direction === "below" && price <= a.targetPrice);
      if (!hit) return a;

      changed = true;
      const triggered: PriceAlert = {
        ...a,
        triggeredAt: now,
        triggeredPrice: price,
      };
      const condLabel = a.direction === "above" ? ">=" : "<=";
      this.logFor(
        rt,
        "warn",
        `Alerta de Preço ${a.symbol} ${condLabel} ${fmtPrice(a.targetPrice)} (Atual ${fmtPrice(price)})`,
        {
          kind: "risk",
          symbol: a.symbol,
          price,
          detail: a.note ? `Nota: ${a.note}` : "Alerta personalizado atingido",
        }
      );
      if (rt.spec.chatId) {
        const noteLine = a.note ? `\nNota: <i>${escapeHtml(a.note)}</i>` : "";
        void this.notifyProfile(
          rt,
          `🔔 <b>Alerta de Preço · ${escapeHtml(a.symbol.replace("_USDT", ""))}</b>\n\nCondição: <code>${condLabel} ${fmtPrice(a.targetPrice)}</code>\nPreço Atual: <b>${fmtPrice(price)}</b>${noteLine}`,
          undefined,
          "priceAlerts"
        );
      }
      return triggered;
    });

    if (changed) {
      rt.broker.storage.savePriceAlerts(updated);
    }
  }

  async getCandlesForProfile(
    profileId: string,
    symbol: string,
    limit = 72,
    timeframe = "Min60"
  ): Promise<Record<string, unknown>> {
    const rt = this.getProfileById(profileId);
    if (!ALLOWED_SYMBOL_SET.has(symbol)) throw new Error(`Símbolo não suportado: ${symbol}`);
    const tf = resolveCandleTimeframe(timeframe);
    const key = `${symbol}|${tf}|${limit}`;
    const cached = this.candleCache.get(key);
    let candles: Candle[];
    if (cached && Date.now() - cached.at < 20_000) {
      candles = cached.candles;
    } else {
      candles = await fetchRecentKlines(symbol, tf, limit);
      this.candleCache.set(key, { at: Date.now(), candles });
      if (this.candleCache.size > 100) {
        const first = this.candleCache.keys().next().value;
        if (first !== undefined) this.candleCache.delete(first);
      }
    }
    const pos = rt.broker.storage.getOpenPositions().find((p) => p.symbol === symbol);
    let openPosition: Record<string, unknown> | null = null;
    if (pos) {
      const markPrice = rt.broker.getLatestPrice(symbol) ?? pos.entryPrice;
      openPosition = {
        id: pos.id,
        symbol: pos.symbol,
        side: pos.side,
        entryTime: pos.entryTime,
        entryPrice: pos.entryPrice,
        stopLoss: pos.stopLoss,
        takeProfit: pos.takeProfit,
        quantity: pos.quantity,
        notional: pos.notional,
        leverage: pos.leverage,
        markPrice,
        unrealizedPnl: calculateUnrealizedPnl(pos.side, pos.entryPrice, markPrice, pos.quantity),
      };
    }
    const recentTrades = rt.broker.storage
      .getClosedTrades()
      .filter((t) => t.symbol === symbol)
      .slice(-20)
      .map((t) => ({
        id: t.id,
        symbol: t.symbol,
        side: t.side,
        entryTime: t.entryTime,
        exitTime: t.exitTime,
        entryPrice: t.entryPrice,
        exitPrice: t.exitPrice,
        stopLoss: t.stopLoss,
        takeProfit: t.takeProfit,
        exitReason: t.exitReason,
        pnl: t.netPnlUsdt,
      }));
    return {
      ok: true,
      symbol,
      timeframe: tf,
      candles: candles.map((c) => ({
        ts: c.timestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
      })),
      openPosition,
      recentTrades,
    };
  }

  async openManualPaperTrade(
    profileId: string,
    symbolRaw: string,
    side: "LONG" | "SHORT",
    options?: { stopLoss?: number; takeProfit?: number; riskPct?: number; leverage?: number }
  ): Promise<Record<string, unknown>> {
    const rt = this.getProfileById(profileId);
    const symbol = symbolRaw.trim().toUpperCase();
    if (!ALLOWED_SYMBOL_SET.has(symbol)) {
      throw new Error(`Ativo inválido: ${symbolRaw}`);
    }
    if (side !== "LONG" && side !== "SHORT") {
      throw new Error("Direção inválida (usa LONG ou SHORT).");
    }

    let ticker = this.latestTickers.get(symbol);
    if (!ticker) {
      ticker = await fetchLiveTicker(symbol);
      this.latestTickers.set(symbol, ticker);
    }
    rt.broker.updateTicker(ticker);

    const price = ticker.lastPrice;
    const hasCustomSl = options?.stopLoss !== undefined && Number.isFinite(options.stopLoss) && options.stopLoss > 0;
    let res: { opened: boolean; position?: import("../types.ts").Position; reason: string };
    if (hasCustomSl) {
      res = rt.broker.openCustomOrder(
        {
          symbol,
          side,
          stopLoss: options!.stopLoss!,
          takeProfit: options?.takeProfit ?? 0,
          riskPct: options?.riskPct,
          leverage: options?.leverage,
          strategy: "manual_paper",
          reason: "Ordem Manual Paper (Calculadora Terminal)",
        },
        ticker
      );
    } else {
      const slDist = price * 0.012;
      const tpDist = slDist * 2.0;
      const signal: Signal = {
        symbol,
        side,
        strategy: "manual_paper",
        reason: "Ordem Manual Paper via App PC",
        signalPrice: price,
        slDistance: slDist,
        tpDistance: tpDist,
        stopLoss: side === "LONG" ? price - slDist : price + slDist,
        takeProfit: side === "LONG" ? price + tpDist : price - tpDist,
        trailingAtrMult: 0,
        atr: slDist,
        timestamp: Date.now(),
      };
      res = rt.broker.openFromSignal(signal, ticker);
    }

    if (!res.opened || !res.position) {
      throw new Error(res.reason || "Não foi possível abrir a ordem Paper.");
    }

    this.logFor(
      rt,
      "ok",
      `Ordem Manual ${res.position.symbol} ${res.position.side} @ ${fmtPrice(res.position.entryPrice)} (${fmtMoney(res.position.marginUsed)})`,
      {
        kind: res.position.side === "LONG" ? "buy" : "sell",
        symbol: res.position.symbol,
        side: res.position.side,
        price: res.position.entryPrice,
        detail: `Investido ${fmtMoney(res.position.marginUsed)} (${res.position.leverage}x · Exp. ${fmtMoney(res.position.notional)}) · SL ${fmtPrice(res.position.stopLoss)} · TP ${fmtPrice(res.position.takeProfit)}`,
      }
    );
    const alert = formatOpenAlert(res.position, rt.spec.name);
    await this.notifyProfile(rt, alert.text, alert.keyboard, "entries");
    this.emitSseSnapshot(profileId);
    return this.getSnapshotForProfile(profileId);
  }

  /** Sends the Sunday weekly summary at most once per ISO week per linked profile. */
  private async maybeSendWeeklyReports(nowMs = Date.now()): Promise<void> {
    for (const rt of this.profilesById.values()) {
      try {
        if (!rt.spec.chatId) continue;
        const last = rt.broker.storage.getMeta("last_weekly_report_week");
        if (!shouldSendWeeklyReport(nowMs, last)) continue;
        const summary = computeWeeklySummary(
          rt.broker.storage.getClosedTrades(),
          rt.spec.risk.initialCapital,
          nowMs
        );
        const days = rt.broker.getStats().daysRunning;
        // Persist first so a send failure never causes duplicate spam.
        rt.broker.storage.setMeta("last_weekly_report_week", isoWeekKey(nowMs));
        await this.notifyProfile(rt, formatWeeklyReport(rt.spec.name, summary, days));
        const photo = this.buildPerformanceReportPhoto(rt, "weekly");
        await this.telegram.sendPhotoTo(rt.spec.chatId, photo.png, photo.caption, photo.keyboard);
      } catch (err) {
        console.error(`[WEEKLY-REPORT] ${rt.spec.id}:`, err);
      }
    }
  }

  private closePositionForProfile(profileId: string, symbol: string): Record<string, unknown> {
    const rt = this.getProfileById(profileId);
    const pos = rt.broker.storage.getOpenPositions().find((p) => p.symbol === symbol);
    if (pos) {
      const mark = rt.broker.getLatestPrice(symbol) ?? pos.entryPrice;
      const c = rt.broker.closePosition(pos, mark, "MANUAL_CLOSE");
      const alert = formatCloseAlert(c, rt.broker.getEquity(), rt.spec.name);
      void this.notifyProfile(rt, alert.text, alert.keyboard, "exits");
      this.logFor(
        rt,
        c.netPnlUsdt >= 0 ? "ok" : "warn",
        `Fecho manual ${symbol} ${pos.side} @ ${fmtPrice(c.exitPrice)}`,
        {
          kind: "close",
          symbol,
          side: pos.side,
          price: c.exitPrice,
          pnl: c.netPnlUsdt,
          detail: `Fecho Manual · Entrada ${fmtPrice(pos.entryPrice)} · Risco fechado`,
        }
      );
      this.emitSseSnapshot(profileId);
    }
    return this.getSnapshotForProfile(profileId);
  }

  private viewContextFor(rt: ActiveProfileRuntime): TelegramProfileViewContext {
    return {
      profileLabel: rt.spec.name,
      strategyName: rt.spec.strategyName,
      includeDesktopKeyButton: true,
      stats: rt.broker.getStats(),
      risk: rt.spec.risk,
      symbols: rt.spec.symbols,
      latestTickers: this.latestTickers,
      getLatestPrice: (sym) => rt.broker.getLatestPrice(sym),
      recentTrades: rt.broker.storage.getClosedTrades(8),
    };
  }

  private async notifyProfile(
    rt: ActiveProfileRuntime,
    text: string,
    keyboard?: TelegramView["keyboard"],
    category?: keyof NotificationPrefs,
    critical = false
  ): Promise<void> {
    rt.telegramMessages.push({
      id: `tg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      ts: Date.now(),
      text,
      buttons: keyboard?.map((row) =>
        row.map((b) => ({ text: b.text, action: b.callback_data }))
      ),
    });
    if (rt.telegramMessages.length > 25) {
      rt.telegramMessages.splice(0, rt.telegramMessages.length - 25);
    }
    if (!rt.spec.chatId) return;
    if (!critical) {
      const prefs = rt.broker.storage.getNotifyPrefs();
      if (category && prefs[category] === false) return;
      if (isWithinQuietHours(prefs)) return;
    }
    await this.telegram.sendMessageTo(rt.spec.chatId, text, keyboard);
  }

  private buildStatusView(rt: ActiveProfileRuntime): TelegramView {
    return buildStatusView(this.viewContextFor(rt));
  }

  private buildMarketsView(rt: ActiveProfileRuntime): TelegramView {
    return buildMarketsView(this.viewContextFor(rt));
  }

  private buildPositionsView(rt: ActiveProfileRuntime): TelegramView {
    return buildPositionsView(this.viewContextFor(rt));
  }

  private buildPnlView(rt: ActiveProfileRuntime): TelegramView {
    return buildPnlView(this.viewContextFor(rt));
  }

  private buildHistoryView(rt: ActiveProfileRuntime): TelegramView {
    return buildHistoryView(this.viewContextFor(rt));
  }

  private buildDesktopKeyView(rt: ActiveProfileRuntime): TelegramView {
    return {
      text: [
        `<b>Ligar App Windows (.exe) · ${escapeHtml(rt.spec.name)}</b>`,
        ``,
        `Cola estes 2 campos em <b>Definições → Ligação Cloud</b> no MEXC Quant:`,
        ``,
        `URL Cloud:`,
        `<code>${escapeHtml(this.cloudPublicUrl)}</code>`,
        ``,
        `Chave Pessoal (toca para copiar):`,
        `<code>${escapeHtml(rt.spec.apiToken)}</code>`,
        ``,
        `<i>Privada — dá acesso apenas ao teu perfil.</i>`,
      ].join("\n"),
      keyboard: [[{ text: "↩️ Voltar ao Estado", callback_data: "status" }]],
    };
  }

  approveNewProfile(chatId: string, displayName: string, initialCapital = 1000): ActiveProfileRuntime {
    const existing = this.profilesByChat.get(chatId);
    if (existing) return existing;
    if (this.profilesById.size >= 20) {
      throw new Error("Limite máximo de 20 perfis atingido neste servidor.");
    }

    const slug =
      displayName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_|_$/g, "") || `user_${chatId.slice(-4)}`;
    let uniqueId = `${slug}_${chatId.slice(-4)}`;
    let suffix = 2;
    while (this.profilesById.has(uniqueId) || this.profilesByUsername.has(uniqueId)) {
      uniqueId = `${slug}_${chatId.slice(-4)}_${suffix++}`;
    }

    const dbDir = path.dirname(this.baseConfig.dbPath);
    const dbPath = path.join(dbDir, `profile_${uniqueId}.db`);

    const spec: UserProfileSpec = {
      id: uniqueId,
      username: uniqueId,
      name: displayName,
      passwordHash: "",
      chatId,
      linkCode: generateLinkCode(),
      isAdmin: false,
      apiToken: generateApiToken(),
      dbPath,
      symbols: [...this.baseConfig.symbols],
      strategyName: this.baseConfig.strategyName,
      risk: {
        ...this.baseConfig.risk,
        initialCapital,
      },
    };

    const rt = this.mountProfile(spec);
    this.persistProfiles();
    this.pendingRequests.delete(chatId);
    return rt;
  }

  async runProfileCycleNow(profileId: string): Promise<void> {
    if (this.cycleInFlight) {
      await this.cycleInFlight;
      return;
    }
    const now = Date.now();
    const lastAt = this.lastProfileCycleAt.get(profileId) ?? 0;
    if (now - lastAt < 5000) return;
    this.lastProfileCycleAt.set(profileId, now);

    const rt = this.getProfileById(profileId);
    const p = this.executeCycle([rt], true);
    this.cycleInFlight = p;
    try {
      await p;
    } finally {
      if (this.cycleInFlight === p) this.cycleInFlight = null;
    }
  }

  private async handlePendingOrderResults(
    rt: ActiveProfileRuntime,
    results: ReturnType<PaperBroker["evaluatePendingOrders"]>
  ): Promise<void> {
    for (const r of results) {
      if (r.outcome === "FILLED" && r.position) {
        this.logFor(
          rt,
          "ok",
          `Ordem ${r.order.orderType} executada: ${r.position.symbol} ${r.position.side} @ ${fmtPrice(r.position.entryPrice)}`,
          {
            kind: r.position.side === "LONG" ? "buy" : "sell",
            symbol: r.position.symbol,
            side: r.position.side,
            price: r.position.entryPrice,
            detail: `Trigger ${fmtPrice(r.order.triggerPrice)} · SL ${fmtPrice(r.position.stopLoss)}`,
          }
        );
        const alert = formatOpenAlert(r.position, rt.spec.name);
        await this.notifyProfile(rt, alert.text, alert.keyboard, "entries");
      } else {
        this.logFor(
          rt,
          "warn",
          `Ordem pendente ${r.order.symbol} ${r.order.side} (${r.outcome}): ${r.reason ?? ""}`,
          { kind: "config", symbol: r.order.symbol }
        );
      }
      this.emitSseSnapshot(rt.spec.id);
    }
  }

  private async handleRiskEvalResults(
    rt: ActiveProfileRuntime,
    riskRes: ReturnType<PaperBroker["evaluateOpenPositionsAndRisk"]>
  ): Promise<void> {
    for (const ev of riskRes.partialEvents) {
      this.logFor(rt, "ok", `T1 parcial ${ev.symbol} ${ev.side} @ ${fmtPrice(ev.price)}`, {
        kind: "protect",
        symbol: ev.symbol,
        side: ev.side,
        price: ev.price,
        pnl: ev.realizedPnlUsdt,
        detail: `50% fechado · SL → breakeven ${fmtPrice(ev.newStopLoss)}`,
      });
      await this.notifyProfile(
        rt,
        `🎯 <b>T1 atingido · ${escapeHtml(ev.symbol)} ${ev.side}</b>\n50% fechado @ ${fmtPrice(ev.price)} (${ev.realizedPnlUsdt >= 0 ? "+" : ""}${ev.realizedPnlUsdt.toFixed(2)} USDT)\nStop movido para breakeven ${fmtPrice(ev.newStopLoss)}.`,
        undefined,
        "partials"
      );
    }
    for (const closed of riskRes.closedTrades) {
      rt.breakevenNotified.delete(closed.id);
      const alert = formatCloseAlert(closed, rt.broker.getEquity(), rt.spec.name);
      this.logFor(
        rt,
        closed.netPnlUsdt >= 0 ? "ok" : "warn",
        `Fecho automático ${closed.symbol} ${closed.side} @ ${fmtPrice(closed.exitPrice)}`,
        {
          kind: "close",
          symbol: closed.symbol,
          side: closed.side,
          price: closed.exitPrice,
          pnl: closed.netPnlUsdt,
          detail: `${closed.exitReason} · Entrada ${fmtPrice(closed.entryPrice)}`,
        }
      );
      await this.notifyProfile(rt, alert.text, alert.keyboard, "exits");
    }

    for (const pos of rt.broker.storage.getOpenPositions()) {
      if (rt.breakevenNotified.has(pos.id)) continue;
      const locked =
        (pos.side === "LONG" && pos.stopLoss > pos.entryPrice * 1.001) ||
        (pos.side === "SHORT" && pos.stopLoss < pos.entryPrice * 0.999);
      if (locked) {
        rt.breakevenNotified.add(pos.id);
        this.logFor(rt, "ok", `Lucro protegido em ${pos.symbol} (SL ${fmtPrice(pos.stopLoss)}).`, {
          kind: "protect",
          symbol: pos.symbol,
          side: pos.side,
          price: pos.stopLoss,
          detail: `Breakeven / Trailing Stop ativado · Entrada ${fmtPrice(pos.entryPrice)}`,
        });
        const beAlert = formatBreakevenAlert(pos);
        await this.notifyProfile(rt, beAlert.text, beAlert.keyboard, "partials");
      }
    }

    if (riskRes.killSwitchJustTriggered) {
      this.logFor(rt, "error", `KILL-SWITCH ativado (-${rt.spec.risk.maxDrawdownKillPct}%).`, {
        kind: "risk",
        detail: "Limite máximo de drawdown atingido — todas as entradas bloqueadas",
      });
      await this.notifyProfile(
        rt,
        `🚨 <b>Kill-Switch Ativado (-${rt.spec.risk.maxDrawdownKillPct}%)</b>\n\nTodas as posições do perfil ${escapeHtml(
          rt.spec.name
        )} foram fechadas e o bot foi pausado.`,
        buildMainKeyboard(this.viewContextFor(rt)),
        undefined,
        true
      );
    }
  }

  private async checkWsWatchdog(): Promise<void> {
    if (!this.running || !this.wsStream) return;
    const now = Date.now();
    if (this.wsStream.isConnected()) {
      if (this.wsWatchdogAlertSent) {
        this.wsWatchdogAlertSent = false;
        this.wsDisconnectedSince = null;
        for (const rt of this.profilesById.values()) {
          this.logFor(rt, "ok", "WebSocket MEXC restabelecido.");
          await this.notifyProfile(
            rt,
            `🟢 <b>WebSocket MEXC Restabelecido</b>\nStream em tempo real novamente operacional.`,
            undefined,
            "watchdogAlerts"
          );
        }
      } else {
        this.wsDisconnectedSince = null;
      }
      return;
    }

    if (this.wsDisconnectedSince === null) {
      this.wsDisconnectedSince = now;
      return;
    }
    if (!this.wsWatchdogAlertSent && now - this.wsDisconnectedSince >= 120_000) {
      this.wsWatchdogAlertSent = true;
      for (const rt of this.profilesById.values()) {
        this.logFor(rt, "warn", "Watchdog: WebSocket MEXC desconectado há > 2 minutos.");
        await this.notifyProfile(
          rt,
          `⚠️ <b>Watchdog · WebSocket MEXC Desconectado</b>\nSem feed em tempo real há mais de 2 minutos. Loop REST de contingência ativo.`,
          undefined,
          "watchdogAlerts"
        );
      }
    }
  }

  private async evalFastRealtimeTick(): Promise<void> {
    if (!this.running || this.fastRiskBusy) return;
    this.fastRiskBusy = true;
    try {
      await this.checkWsWatchdog();
      if (this.cycleInFlight !== null || !this.wsStream?.isConnected()) {
        return;
      }
      for (const rt of this.profilesById.values()) {
        try {
          let mutated = false;
          if (rt.broker.storage.getPriceAlerts().length > 0) {
            await this.evaluatePriceAlertsForProfile(rt);
          }
          if (rt.broker.storage.getPendingOrders(false).length > 0) {
            const pendingRes = rt.broker.evaluatePendingOrders();
            if (pendingRes.length > 0) {
              await this.handlePendingOrderResults(rt, pendingRes);
              mutated = true;
            }
          }
          if (rt.broker.storage.getOpenPositions().length > 0) {
            const riskRes = rt.broker.evaluateOpenPositionsAndRisk();
            await this.handleRiskEvalResults(rt, riskRes);
            mutated = true;
          }
          if (mutated) {
            this.emitSseSnapshot(rt.spec.id);
          }
        } catch (err) {
          console.error(`[FAST-RISK] ${rt.spec.id}:`, err);
        }
      }
    } finally {
      this.fastRiskBusy = false;
    }
  }

  async runSingleCycle(): Promise<void> {
    if (this.cycleInFlight) {
      await this.cycleInFlight;
      return;
    }
    const p = this.executeCycle(Array.from(this.profilesById.values()), false);
    this.cycleInFlight = p;
    try {
      await p;
    } finally {
      if (this.cycleInFlight === p) this.cycleInFlight = null;
    }
  }

  /** Quant Desk reports (Bull vs Bear + risk judge) for the profile's symbols or one symbol. */
  async getDeskForProfile(profileId: string, symbol: string | null): Promise<Record<string, unknown>> {
    const rt = this.getProfileById(profileId);
    const symbols = symbol ? [symbol] : rt.spec.symbols;
    for (const s of symbols) {
      if (!ALLOWED_SYMBOL_SET.has(s)) throw new Error(`Símbolo não suportado: ${s}`);
    }
    const reports: DeskReport[] = [];
    await Promise.all(
      symbols.map(async (sym) => {
        const key = `${sym}|${rt.spec.risk.feeMode}|${rt.spec.risk.takerFeeRate}`;
        const cached = this.deskCache.get(key);
        if (cached && Date.now() - cached.at < 60_000) {
          reports.push(cached.report);
          return;
        }
        try {
          const raw = await fetchRecentKlines(sym, "Min60", 250);
          const closed = getClosedCandles(raw);
          const report = evaluateQuantDesk(
            sym,
            closed,
            this.latestTickers.get(sym),
            rt.spec.risk,
            rt.broker.getEffectiveTakerFee(sym)
          );
          this.deskCache.set(key, { at: Date.now(), report });
          reports.push(report);
        } catch (err) {
          console.error(`[DESK] ${sym}:`, err);
        }
      })
    );
    reports.sort((a, b) => a.symbol.localeCompare(b.symbol));
    return { ok: true, updatedAt: Date.now(), reports };
  }

  private async refreshContractFees(): Promise<void> {
    if (Date.now() - this.lastFeeRefreshAt < 30 * 60_000) return;
    this.lastFeeRefreshAt = Date.now();
    try {
      const specs = await fetchContractSpecs([...ALLOWED_SYMBOLS]);
      for (const [sym, spec] of specs) {
        if (Number.isFinite(spec.exchangeTakerFee) && spec.exchangeTakerFee >= 0) {
          this.contractFees.set(sym, spec.exchangeTakerFee);
        }
      }
      for (const rt of this.profilesById.values()) rt.broker.updateContractFees(this.contractFees);
    } catch (err) {
      console.error("[FEES] contract spec refresh failed:", err);
    }
  }

  private async executeCycle(
    targets: ActiveProfileRuntime[],
    skipKlines: boolean
  ): Promise<void> {
    if (
      this.telegram.isEnabled() &&
      (!this.telegramBotMeta.online || Date.now() - this.lastBotInfoRefreshAt >= 5 * 60_000)
    ) {
      const info = await this.telegram.getBotInfo(!this.telegramBotMeta.online);
      if (info.online) {
        this.telegramBotMeta = info;
        this.lastBotInfoRefreshAt = Date.now();
      }
    }

    await this.refreshContractFees();
    const nowCycle = Date.now();
    this.latestMacroEvents = await getMacroCalendar(nowCycle);

    const allSymbols = new Set<string>();
    for (const rt of targets) {
      for (const s of rt.spec.symbols) allSymbols.add(s);
    }

    await Promise.allSettled(
      Array.from(allSymbols).map(async (sym) => {
        try {
          const wsTick = this.wsStream?.isConnected() ? this.wsStream.getTicker(sym) : undefined;
          const ticker =
            wsTick && Date.now() - wsTick.timestamp < 15_000 ? wsTick : await fetchLiveTicker(sym);
          this.latestTickers.set(sym, ticker);
          for (const rt of this.profilesById.values()) {
            if (rt.spec.symbols.includes(sym)) rt.broker.updateTicker(ticker);
          }
        } catch (err) {
          console.error(`[TICKER] Failed for ${sym}:`, err);
        }
      })
    );

    const intervalMsMap: Record<string, number> = {
      Min1: 60_000,
      Min5: 5 * 60_000,
      Min15: 15 * 60_000,
      Min60: 3_600_000,
    };

    const closedBarsCache = new Map<string, Candle[]>();
    const extraTfCaches = new Map<string, Map<string, Candle[]>>();
    if (!skipKlines) {
      const neededExtra = new Map<string, Set<string>>();
      for (const rt of targets) {
        for (const s of rt.spec.symbols) {
          const stratName = rt.spec.symbolStrategies?.[s] || rt.spec.strategyName;
          const tf = getStrategy(stratName).timeframe ?? "Min60";
          if (tf !== "Min60") {
            const set = neededExtra.get(tf) ?? new Set<string>();
            set.add(s);
            neededExtra.set(tf, set);
          }
        }
      }

      const extraJobs: Array<Promise<void>> = [];
      for (const [tf, syms] of neededExtra.entries()) {
        const tfMap = new Map<string, Candle[]>();
        extraTfCaches.set(tf, tfMap);
        const ms = intervalMsMap[tf] ?? 3_600_000;
        for (const sym of syms) {
          extraJobs.push(
            fetchRecentKlines(sym, tf, 200)
              .then((raw) => {
                tfMap.set(sym, getClosedCandles(raw, Date.now(), ms));
              })
              .catch((err) => {
                console.error(`[KLINES-${tf}] Failed for ${sym}:`, err);
              })
          );
        }
      }

      await Promise.allSettled([
        ...Array.from(allSymbols).map(async (sym) => {
          try {
            const raw = await fetchRecentKlines(sym, "Min60", 480);
            const closed = getClosedCandles(raw);
            closedBarsCache.set(sym, closed);
            if (closed.length > 0) {
              this.latestRegimes.set(sym, detectMarketRegime(closed));
              this.recentSparklines.set(
                sym,
                closed.slice(-24).map((c) => c.close)
              );
            }
          } catch (err) {
            console.error(`[KLINES] Failed for ${sym}:`, err);
          }
        }),
        ...extraJobs,
      ]);
    }

    const todayUtc = new Date().toISOString().slice(0, 10);
    const isMidnightHour = new Date().getUTCHours() === 0;
    const takeSnapshot = !skipKlines && Date.now() - this.lastSnapshotTime >= 15 * 60_000;

    for (const rt of targets) {
      try {
        await this.evaluatePriceAlertsForProfile(rt);
        const pendingRes = rt.broker.evaluatePendingOrders();
        if (pendingRes.length > 0) {
          await this.handlePendingOrderResults(rt, pendingRes);
        }
        const riskRes = rt.broker.evaluateOpenPositionsAndRisk();
        await this.handleRiskEvalResults(rt, riskRes);

        if (skipKlines) {
          this.emitSseSnapshot(rt.spec.id);
          continue;
        }

        const cycleNow = Date.now();
        const extremePct = rt.spec.risk.extremeFundingAlertPct ?? 0.05;
        if (extremePct > 0) {
          for (const sym of rt.spec.symbols) {
            const tkr = this.latestTickers.get(sym);
            if (!tkr) continue;
            const frPct = tkr.fundingRate * 100;
            if (Math.abs(frPct) >= extremePct) {
              const lastAt = rt.lastExtremeFundingAlertAt.get(sym) ?? 0;
              if (cycleNow - lastAt >= 8 * 3_600_000) {
                rt.lastExtremeFundingAlertAt.set(sym, cycleNow);
                const alertView = formatExtremeFundingAlert(sym, frPct, rt.spec.name);
                this.logFor(
                  rt,
                  "warn",
                  `Funding extremo em ${shortSym(sym)}: ${frPct >= 0 ? "+" : ""}${frPct.toFixed(4)}%`,
                  { kind: "risk", symbol: sym }
                );
                await this.notifyProfile(rt, alertView.text, alertView.keyboard, "fundingAlerts");
              }
            }
          }
        }

        // Regime shift notifications (if enabled in notifyPrefs)
        for (const sym of rt.spec.symbols) {
          const curReg = this.latestRegimes.get(sym);
          if (!curReg) continue;
          const prevReg = rt.lastRegimeBySymbol.get(sym);
          rt.lastRegimeBySymbol.set(sym, curReg.regime);
          if (prevReg && prevReg !== curReg.regime) {
            const lastAlert = rt.lastRegimeAlertAt.get(sym) ?? 0;
            if (cycleNow - lastAlert >= 30 * 60_000) {
              rt.lastRegimeAlertAt.set(sym, cycleNow);
              this.logFor(
                rt,
                "info",
                `Regime ${shortSym(sym)}: ${prevReg} → ${curReg.regime} (ADX ${curReg.adx.toFixed(1)})`,
                { kind: "system", symbol: sym }
              );
              await this.notifyProfile(
                rt,
                `🧭 <b>Mudança de Regime · ${escapeHtml(shortSym(sym))}</b>\n${escapeHtml(prevReg)} → <b>${escapeHtml(curReg.regime)}</b> (ADX ${curReg.adx.toFixed(1)}, ${escapeHtml(curReg.trendDir)})`,
                undefined,
                "regimeAlerts"
              );
            }
          }
        }

        // Step Shadow Arena using already-fetched Min60 closed candles (zero extra REST calls)
        const priceMap = new Map(
          Array.from(this.latestTickers.entries()).map(([k, v]) => [k, v.lastPrice])
        );
        for (const sym of rt.spec.symbols) {
          const candles60 = closedBarsCache.get(sym);
          if (candles60 && candles60.length >= 60) {
            rt.shadowArena.stepSymbol(sym, candles60, rt.spec.risk, priceMap);
          }
        }
        rt.broker.storage.setShadowArenaRaw(rt.shadowArena.serialize());

        const macroStatus = evaluateMacroBlackout(
          this.latestMacroEvents,
          cycleNow,
          rt.spec.risk.macroBlackoutMinutes ?? 30
        );
        if (
          rt.spec.risk.macroBlackoutGuard !== false &&
          macroStatus.nextEvent &&
          macroStatus.minutesToNext !== null &&
          macroStatus.minutesToNext >= 0
        ) {
          const guardMin = macroStatus.guardMinutes;
          if (
            macroStatus.minutesToNext <= guardMin + 15 &&
            macroStatus.minutesToNext > guardMin
          ) {
            const preId = rt.broker.storage.getMeta("last_macro_preblackout_id");
            if (preId !== macroStatus.nextEvent.id) {
              rt.broker.storage.setMeta("last_macro_preblackout_id", macroStatus.nextEvent.id);
              const evTime = new Date(macroStatus.nextEvent.timestamp).toISOString().slice(11, 16);
              await this.notifyProfile(
                rt,
                `⏳ <b>Pré-Blackout Macro (15m)</b>\n${escapeHtml(macroStatus.nextEvent.title)} às <b>${evTime} UTC</b> (em ${macroStatus.minutesToNext}m).\nNovas entradas serão bloqueadas em ${macroStatus.minutesToNext - guardMin}m.`,
                undefined,
                "macroAlerts"
              );
            }
          } else if (macroStatus.minutesToNext <= 65) {
            const lastAlertId = rt.broker.storage.getMeta("last_macro_alert_id");
            if (lastAlertId !== macroStatus.nextEvent.id) {
              rt.broker.storage.setMeta("last_macro_alert_id", macroStatus.nextEvent.id);
              const evTime = new Date(macroStatus.nextEvent.timestamp).toISOString().slice(11, 16);
              await this.notifyProfile(
                rt,
                `🗓️ <b>Alerta Macro (1h)</b>\n${escapeHtml(macroStatus.nextEvent.title)} às <b>${evTime} UTC</b> (em ~${macroStatus.minutesToNext}m).\nGuarda blackout ativa (±${guardMin}m).`,
                undefined,
                "macroAlerts"
              );
            }
          }
        }

        const state = rt.broker.storage.getState();
        const lastMap = { ...state.lastCandleTsJson };
        let stateDirty = false;

        for (const sym of rt.spec.symbols) {
          const stratName = rt.spec.symbolStrategies?.[sym] || rt.spec.strategyName;
          const strat = getStrategy(stratName);
          const tf = strat.timeframe ?? "Min60";
          const closedCandles =
            tf === "Min60"
              ? closedBarsCache.get(sym)
              : extraTfCaches.get(tf)?.get(sym);
          if (!closedCandles || closedCandles.length < strat.minBarsRequired) continue;

          const newest = closedCandles[closedCandles.length - 1]!;
          const prevTs = lastMap[sym] ?? 0;
          if (newest.timestamp <= prevTs) continue;

          lastMap[sym] = newest.timestamp;
          stateDirty = true;

          if (prevTs === 0) {
            this.logFor(
              rt,
              "info",
              `${sym} sincronizado (${new Date(newest.timestamp).toISOString().slice(0, 16)} UTC).`
            );
            continue;
          }

          const sigs = strat.generateSignals(sym, closedCandles, rt.spec.risk);
          const latestSig = sigs[sigs.length - 1];
          if (!latestSig) continue;

          const ticker = this.latestTickers.get(sym);
          if (!ticker) continue;
          if (rt.spec.risk.macroBlackoutGuard !== false && macroStatus.inBlackout) {
            this.logFor(rt, "info", `Sinal ${sym} bloqueado (macro): ${macroStatus.blackoutReason}`);
            continue;
          }
          const laws = evaluateTradingLaws({
            signal: latestSig,
            risk: rt.spec.risk,
            nowMs: Date.now(),
            closedTrades: rt.broker.storage.getClosedTrades(),
            livePrice: ticker.lastPrice,
            takerFee: rt.broker.getEffectiveTakerFee(sym),
          });
          this.lawsStatus.set(rt.spec.id, {
            symbol: sym,
            verdict: laws.verdict,
            allowed: laws.allowed,
            sizeMultiplier: laws.sizeMultiplier,
            reasons: laws.reasons,
            at: Date.now(),
          });
          if (!laws.allowed) {
            this.logFor(rt, "info", `Sinal ${sym} bloqueado (leis): ${laws.reasons.join(" ")}`);
            continue;
          }
          const sizeMult = laws.sizeMultiplier;
          const res = rt.broker.openFromSignal(latestSig, ticker, sizeMult);
          if (res.opened && res.position) {
            const alert = formatOpenAlert(res.position, rt.spec.name);
            this.logFor(
              rt,
              "ok",
              `Entrada ${res.position.symbol} ${res.position.side} @ ${fmtPrice(res.position.entryPrice)} (${fmtMoney(res.position.marginUsed)})`,
              {
                kind: res.position.side === "LONG" ? "buy" : "sell",
                symbol: res.position.symbol,
                side: res.position.side,
                price: res.position.entryPrice,
                detail: `Investido ${fmtMoney(res.position.marginUsed)} (${res.position.leverage}x · Exp. ${fmtMoney(res.position.notional)}) · SL ${fmtPrice(res.position.stopLoss)} · TP ${fmtPrice(res.position.takeProfit)} · ${strat.name}`,
              }
            );
            await this.notifyProfile(rt, alert.text, alert.keyboard, "entries");
          } else {
            this.logFor(rt, "info", `Sinal ${sym} ignorado: ${res.reason}`);
          }
        }

        if (stateDirty) {
          const fresh = rt.broker.storage.getState();
          fresh.lastCandleTsJson = lastMap;
          rt.broker.storage.saveState(fresh);
        }

        if (takeSnapshot) {
          const s = rt.broker.getStats();
          rt.broker.storage.recordEquitySnapshot(
            s.equity,
            s.cash,
            s.drawdownPct,
            s.openPositions.length
          );
        }

        const freshState = rt.broker.storage.getState();
        const nowDaily = Date.now();
        if (
          rt.spec.risk.dailyReportEnabled !== false &&
          shouldSendDailyReport(nowDaily, freshState.lastDailyReportDate)
        ) {
          freshState.lastDailyReportDate = utcDateKey(nowDaily);
          rt.broker.storage.saveState(freshState);
          const pnlView = this.buildPnlView(rt);
          await this.notifyProfile(
            rt,
            `📅 <b>Resumo Diário · ${utcDateKey(nowDaily)}</b>\n\n${pnlView.text}`,
            buildMainKeyboard(this.viewContextFor(rt))
          );
          if (rt.spec.chatId) {
            const photo = this.buildPerformanceReportPhoto(rt, "daily");
            await this.telegram.sendPhotoTo(rt.spec.chatId, photo.png, photo.caption, photo.keyboard);
          }
        }
        this.emitSseSnapshot(rt.spec.id);
      } catch (err) {
        console.error(`[PROFILE-CYCLE] Error on profile "${rt.spec.id}":`, err);
        this.logFor(rt, "error", `Erro no ciclo: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (takeSnapshot) this.lastSnapshotTime = Date.now();
  }

  async start(once = false): Promise<void> {
    if (this.baseConfig.mode !== "paper") {
      throw new Error(
        "Safety guard: Live execution is locked until 90-day Paper validation is completed. Set BOT_MODE=paper."
      );
    }
    console.log(`\n=== MEXC Quant Multi-Profile Bot Starting ===`);
    console.log(
      `Loaded profiles (${this.profilesByChat.size}): ${Array.from(this.profilesByChat.values())
        .map((r) => `${r.spec.name}[${r.spec.id}]`)
        .join(", ")}`
    );

    if (once) {
      await this.runSingleCycle();
      this.shutdown();
      return;
    }

    if (this.cloudApiPort > 0) {
      await this.startCloudApi();
    }

    this.running = true;
    this.telegramBotMeta = await this.telegram.getBotInfo(true);
    if (this.telegramBotMeta.online) {
      this.lastBotInfoRefreshAt = Date.now();
    }
    this.telegram.startPolling({
      isAuthorized: (chatId) => this.profilesByChat.has(chatId),
      onLinkCommand: async (chatId, code) => {
        const linked = this.linkTelegramByCode(code, chatId);
        if (linked) {
          const view = this.buildStatusView(linked);
          await this.telegram.sendMessageTo(
            chatId,
            `✅ <b>Conta ligada com sucesso!</b>\n\n${view.text}`,
            view.keyboard
          );
          return;
        }
        await this.telegram.sendMessageTo(
          chatId,
          `❌ Código inválido ou expirado. Copia o código atualizado na app <b>MEXC Quant</b> (Telegram → Ligar Telegram).`
        );
      },
      onUnknownUser: async ({ chatId, firstName, username }) => {

        const alreadyPending = this.pendingRequests.has(chatId);
        this.pendingRequests.set(chatId, { firstName, username });

        await this.telegram.sendMessageTo(
          chatId,
          [
            `👋 <b>Olá, ${escapeHtml(firstName)}!</b>`,
            ``,
            `O teu perfil pessoal ainda não foi ativado.`,
            `Já enviei o pedido de ativação ao administrador — assim que ele confirmar, recebes logo o teu painel privado aqui!`,
          ].join("\n")
        );

        if (!alreadyPending && this.adminChatId) {
          const handle = username ? ` (@${escapeHtml(username)})` : "";
          await this.telegram.sendMessageTo(
            this.adminChatId,
            [
              `👤 <b>Novo pedido de perfil</b>`,
              ``,
              `Utilizador: <b>${escapeHtml(firstName)}</b>${handle}`,
              `ID: <code>${escapeHtml(chatId)}</code>`,
              ``,
              `Queres criar um perfil Paper isolado de 1,000 USDT para ele?`,
            ].join("\n"),
            [
              [
                { text: "✅ Ativar Perfil (1,000 USDT)", callback_data: `approve:${chatId}` },
                { text: "❌ Ignorar", callback_data: `deny:${chatId}` },
              ],
            ]
          );
        }
      },
      onCustomCallback: (chatId, action) => this.handleTelegramCustomCallback(chatId, action),
      onStatus: (chatId) => this.buildStatusView(this.getProfile(chatId)),
      onMarkets: (chatId) => this.buildMarketsView(this.getProfile(chatId)),
      onPnl: (chatId) => this.buildPnlView(this.getProfile(chatId)),
      onPositions: (chatId) => this.buildPositionsView(this.getProfile(chatId)),
      onHistory: (chatId) => this.buildHistoryView(this.getProfile(chatId)),
      onChart: (chatId, target) => this.buildTelegramChart(chatId, target),
      onReport: (chatId, period) => this.buildPerformanceReportPhoto(this.getProfile(chatId), period ?? "weekly"),
      onDesk: async (chatId, sym) => {
        const rt = this.getProfile(chatId);
        const res = await this.getDeskForProfile(rt.spec.id, null);
        const reports = (res.reports as DeskReport[]) ?? [];
        const selectedSymbol =
          sym && ALLOWED_SYMBOL_SET.has(sym.trim().toUpperCase()) ? sym.trim().toUpperCase() : undefined;
        return buildDeskView(reports, { profileLabel: rt.spec.name, selectedSymbol });
      },
      onNews: async (chatId) => {
        const rt = this.getProfile(chatId);
        const openSymbols = rt.broker.storage.getOpenPositions().map((p) => p.symbol);
        const res = await getPersonalizedNews(
          {
            symbols: rt.spec.symbols,
            openSymbols,
            strategyName: rt.spec.strategyName,
            riskPerTradePct: rt.spec.risk.riskPerTradePct,
            maxLeverage: rt.spec.risk.maxLeverage,
          },
          false
        );
        return buildNewsView(res.items, { profileLabel: rt.spec.name, updatedAt: res.updatedAt });
      },
      onStrategy: (chatId) => {
        const rt = this.getProfile(chatId);
        return buildStrategyMenuView({
          ...this.viewContextFor(rt),
          strategies: listPrimaryStrategies(),
        });
      },
      onRisk: (chatId) => buildRiskMenuView(this.viewContextFor(this.getProfile(chatId))),
      onTradeMenu: (chatId) => buildTradeMenuView(this.viewContextFor(this.getProfile(chatId))),
      onAlerts: (chatId, arg) => this.handleTelegramAlerts(chatId, arg),
      onMacro: async (chatId) => {
        const rt = this.getProfile(chatId);
        this.latestMacroEvents = await getMacroCalendar(Date.now());
        const status = evaluateMacroBlackout(
          this.latestMacroEvents,
          Date.now(),
          rt.spec.risk.macroBlackoutMinutes ?? 30
        );
        return buildMacroView(status, rt.spec.name);
      },
      onNotify: (chatId) => {
        const rt = this.getProfile(chatId);
        return buildNotifyView(rt.broker.storage.getNotifyPrefs(), rt.spec.name);
      },
      onHealth: (chatId) => {
        const rt = this.getProfile(chatId);
        return buildHealthView(this.getSystemHealth(), rt.spec.name);
      },
      onExport: (chatId) => {
        const rt = this.getProfile(chatId);
        const filePath = rt.broker.storage.exportTradesCsv(`reports/${rt.spec.id}_trades.csv`);
        return { caption: `Histórico CSV · ${rt.spec.name}`, filePath };
      },
      onPause: (chatId) => {
        const rt = this.getProfile(chatId);
        rt.broker.setPaused(true);
        this.logFor(rt, "warn", "Perfil pausado via Telegram.");
        return this.buildStatusView(rt);
      },
      onResume: (chatId) => {
        const rt = this.getProfile(chatId);
        rt.broker.setPaused(false, true);
        this.logFor(rt, "ok", "Perfil retomado via Telegram.");
        return this.buildStatusView(rt);
      },
      onKillConfirm: (chatId) => {
        const rt = this.getProfile(chatId);
        return {
          text: [
            `🚨 <b>Confirmar Emergência · ${escapeHtml(rt.spec.name)}?</b>`,
            ``,
            `Isto fecha apenas as <b>tuas</b> posições abertas e bloqueia o teu perfil.`,
          ].join("\n"),
          keyboard: [
            [
              { text: "✅ Sim, Fechar Tudo", callback_data: "kill_confirm" },
              { text: "↩️ Cancelar", callback_data: "status" },
            ],
          ],
        };
      },
      onKillExecute: (chatId) => {
        const rt = this.getProfile(chatId);
        rt.broker.emergencyKillAll();
        this.logFor(rt, "error", "Kill-Switch executado via Telegram.");
        return this.buildStatusView(rt);
      },
    });

    const releaseStoreRt =
      Array.from(this.profilesById.values()).find((r) => r.spec.isAdmin) ??
      this.profilesById.values().next().value;
    if (releaseStoreRt && !this.releaseWatcher) {
      this.releaseWatcher = new ReleaseWatcher({
        loadLastTag: () => releaseStoreRt.broker.storage.getMeta("last_notified_release_tag"),
        saveLastTag: (tag) => {
          releaseStoreRt.broker.storage.setMeta("last_notified_release_tag", tag);
        },
        onNewRelease: async (htmlMessage) => {
          for (const rt of this.profilesById.values()) {
            try {
              await this.notifyProfile(rt, htmlMessage);
            } catch (err) {
              console.error(`[RELEASE-NOTIFY] ${rt.spec.id}:`, err);
            }
          }
        },
      });
      this.releaseWatcher.start();
    }

    const stop = () => {
      console.log("\nShutting down Multi-Profile Bot gracefully...");
      this.shutdown();
      process.exit(0);
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);

    if (!this.wsStream) {
      this.wsStream = new MexcWsTickerStream([...ALLOWED_SYMBOLS], {
        onTick: (ticker) => {
          this.wsLastTickAt = Date.now();
          this.latestTickers.set(ticker.symbol, ticker);
          for (const rt of this.profilesById.values()) {
            if (rt.spec.symbols.includes(ticker.symbol)) rt.broker.updateTicker(ticker);
          }
        },
        log: (msg) => console.log(msg),
      });
      this.wsStream.start();
    }
    if (!this.fastRiskTimer) {
      this.fastRiskTimer = setInterval(() => {
        void this.evalFastRealtimeTick();
      }, 2000);
      this.fastRiskTimer.unref();
    }

    while (this.running) {
      try {
        await this.runSingleCycle();
      } catch (err) {
        console.error("[MULTI-RUNNER] Unhandled error in runSingleCycle:", err);
      }
      await this.maybeSendWeeklyReports();
      this.nextCycleAt = Date.now() + this.baseConfig.heartbeatSeconds * 1000;
      await new Promise((r) => setTimeout(r, this.baseConfig.heartbeatSeconds * 1000));
    }
  }

  private buildPerformanceReportPhoto(
    rt: ActiveProfileRuntime,
    period: "daily" | "weekly" | "snapshot"
  ): TelegramPhotoResponse {
    const stats = rt.broker.getStats();
    const state = rt.broker.storage.getState();
    const allClosed = rt.broker.storage.getClosedTrades();
    const regimesObj = Object.fromEntries(this.latestRegimes);
    const data = computePerformanceReportData({
      period,
      profileName: rt.spec.name,
      strategyName: rt.spec.strategyName,
      risk: rt.spec.risk,
      equity: stats.equity,
      peakEquity: stats.peakEquity,
      drawdownPct: stats.drawdownPct,
      daysRunning: stats.daysRunning,
      startedAt: state.startedAt,
      allClosed,
      regimes: regimesObj,
    });
    const png = renderPerformanceReportPng({
      badge: data.badgeLabel,
      profileName: data.profileName,
      dateRange: data.dateRange,
      strategyName: data.strategyName,
      equity: data.equity,
      initialCapital: data.initialCapital,
      netPnlUsdt: data.netPnlUsdt,
      netReturnPct: data.netPnlPct,
      winRatePct: data.winRatePct,
      wins: data.wins,
      losses: data.losses,
      profitFactor: data.profitFactor,
      expectancyR: data.expectancyR,
      tradeCount: data.trades,
      feesPaidUsdt: data.feesPaidUsdt,
      feesSavedUsdt: data.feesSavedUsdt,
      feeModeLabel: data.feeMode,
      executionModeLabel: data.executionMode === "maker_post_only" ? "MAKER 0%" : "TAKER",
      drawdownPct: data.drawdownPct,
      maxDrawdownKillPct: rt.spec.risk.maxDrawdownKillPct,
      daysRunning: data.daysRunning,
      validationDays: data.validationDays,
      equitySeries: data.equitySeries,
      symbolBreakdown: data.symbolAttribution.map((s) => ({
        symbol: s.symbol,
        pnlUsdt: s.pnl,
        trades: s.trades,
        winRatePct: s.winRatePct,
      })),
      regimes: regimesObj,
      generatedAtMs: data.generatedAt,
    });
    const sign = data.netPnlUsdt >= 0 ? "+" : "";
    return {
      png,
      caption: `📊 <b>${escapeHtml(data.badgeLabel)} · ${escapeHtml(data.profileName)}</b>\nPnL: <b>${sign}${data.netPnlUsdt.toFixed(2)} USDT</b> (${sign}${data.netPnlPct.toFixed(2)}%) · WR: ${data.winRatePct.toFixed(0)}% · PF: ${data.profitFactor.toFixed(2)}`,
      keyboard: [
        [
          { text: "📅 Diário", callback_data: "report:daily" },
          { text: "🗓️ Semanal", callback_data: "report:weekly" },
          { text: "⬅️ Menu", callback_data: "status" },
        ],
      ],
    };
  }

  private async buildTelegramChart(
    chatId: string,
    target?: string
  ): Promise<TelegramPhotoResponse | TelegramView> {
    const rt = this.getProfile(chatId);
    const clean = target?.trim() ?? "";
    if (!clean) {
      return buildChartMenuView(this.viewContextFor(rt));
    }

    if (clean.toLowerCase() === "equity") {
      const stats = rt.broker.getStats();
      const state = rt.broker.storage.getState();
      const allClosed = rt.broker.storage.getClosedTrades();
      const series: Array<{ ts: number; equity: number }> = [
        { ts: state.startedAt, equity: rt.spec.risk.initialCapital },
      ];
      let eq = rt.spec.risk.initialCapital;
      for (const t of allClosed) {
        eq += t.netPnlUsdt;
        series.push({ ts: t.exitTime, equity: eq });
      }
      series.push({ ts: Date.now(), equity: stats.equity });
      const png = renderEquityChartPng(series, {
        profileName: rt.spec.name,
        equity: stats.equity,
        initialCapital: rt.spec.risk.initialCapital,
        drawdownPct: stats.drawdownPct,
        winRatePct: stats.winRatePct,
        closedCount: stats.closedCount,
      });
      return {
        png,
        caption: `📊 <b>Curva de Equity · ${escapeHtml(rt.spec.name)}</b>\nEquity: <b>${fmtMoney(stats.equity)} USDT</b> · DD: ${stats.drawdownPct.toFixed(1)}% · WR: ${stats.winRatePct.toFixed(0)}%`,
        keyboard: [
          [
            { text: "📈 Outros Gráficos", callback_data: "chart" },
            { text: "⬅️ Menu", callback_data: "status" },
          ],
        ],
      };
    }

    if (clean.toLowerCase() === "dd") {
      const stats = rt.broker.getStats();
      const state = rt.broker.storage.getState();
      const allClosed = rt.broker.storage.getClosedTrades();
      const ddPts: Array<{ ts: number; drawdownPct: number }> = [
        { ts: state.startedAt, drawdownPct: 0 },
      ];
      let eq = rt.spec.risk.initialCapital;
      let peak = eq;
      let maxDd = stats.drawdownPct;
      for (const t of allClosed) {
        eq += t.netPnlUsdt;
        if (eq > peak) peak = eq;
        const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 0;
        if (dd > maxDd) maxDd = dd;
        ddPts.push({ ts: t.exitTime, drawdownPct: dd });
      }
      ddPts.push({ ts: Date.now(), drawdownPct: stats.drawdownPct });
      const png = renderDrawdownChartPng(ddPts, {
        profileName: rt.spec.name,
        currentDdPct: stats.drawdownPct,
        maxDdPct: maxDd,
        throttlePct: rt.spec.risk.drawdownThrottlePct,
        killPct: rt.spec.risk.maxDrawdownKillPct,
      });
      return {
        png,
        caption: `📉 <b>Drawdown Underwater · ${escapeHtml(rt.spec.name)}</b>\nAtual: <b>-${stats.drawdownPct.toFixed(2)}%</b> · Máx: -${maxDd.toFixed(2)}%`,
        keyboard: [
          [
            { text: "📊 Equity", callback_data: "chart:equity" },
            { text: "📈 Outros Gráficos", callback_data: "chart" },
          ],
          [{ text: "⬅️ Menu", callback_data: "status" }],
        ],
      };
    }

    if (clean.toLowerCase() === "assets") {
      const allClosed = rt.broker.storage.getClosedTrades();
      const bySym = new Map<string, { pnlUsdt: number; trades: number; wins: number }>();
      let totalPnl = 0;
      for (const t of allClosed) {
        totalPnl += t.netPnlUsdt;
        const cur = bySym.get(t.symbol) ?? { pnlUsdt: 0, trades: 0, wins: 0 };
        cur.pnlUsdt += t.netPnlUsdt;
        cur.trades += 1;
        if (t.netPnlUsdt > 0) cur.wins += 1;
        bySym.set(t.symbol, cur);
      }
      const rows = Array.from(bySym.entries()).map(([symbol, r]) => ({
        symbol,
        pnlUsdt: r.pnlUsdt,
        trades: r.trades,
        winRatePct: r.trades > 0 ? (r.wins / r.trades) * 100 : 0,
      }));
      const png = renderAssetPnlChartPng(rows, {
        profileName: rt.spec.name,
        totalPnlUsdt: totalPnl,
        totalTrades: allClosed.length,
      });
      return {
        png,
        caption: `📊 <b>PnL por Ativo · ${escapeHtml(rt.spec.name)}</b>\nTotal: <b>${totalPnl >= 0 ? "+" : ""}${totalPnl.toFixed(2)} USDT</b> (${allClosed.length} trades)`,
        keyboard: [
          [
            { text: "📊 Equity", callback_data: "chart:equity" },
            { text: "📈 Outros Gráficos", callback_data: "chart" },
          ],
          [{ text: "⬅️ Menu", callback_data: "status" }],
        ],
      };
    }

    const [rawSymPart, rawTfPart] = clean.split(":");
    const sym = (rawSymPart ?? clean).toUpperCase();
    const tf = resolveCandleTimeframe(rawTfPart || "Min60");
    const tfLabel = tf === "Min15" ? "15M" : tf === "Hour4" ? "4H" : tf === "Day1" ? "1D" : "1H";
    if (!ALLOWED_SYMBOL_SET.has(sym)) {
      return buildChartMenuView(this.viewContextFor(rt));
    }
    const raw = await fetchRecentKlines(sym, tf, 120);
    const closed = getClosedCandles(raw);
    if (closed.length === 0) {
      return buildChartMenuView(this.viewContextFor(rt));
    }
    const pos = rt.broker.storage.getOpenPositions().find((p) => p.symbol === sym);
    const pendingForSym = rt.broker.storage
      .getPendingOrders(false)
      .filter((o) => o.symbol === sym)
      .map((o) => ({ side: o.side, orderType: o.orderType, price: o.triggerPrice }));
    const desk = evaluateQuantDesk(
      sym,
      closed,
      this.latestTickers.get(sym),
      rt.spec.risk,
      rt.broker.getEffectiveTakerFee(sym)
    );
    const overlays = pos
      ? {
          entry: pos.entryPrice,
          stopLoss: pos.stopLoss,
          t1: pos.t1Price && pos.t1Price > 0 ? pos.t1Price : undefined,
          takeProfit: pos.takeProfit > 0 ? pos.takeProfit : undefined,
          side: pos.side,
          regime: desk.regime,
          verdict: desk.verdict,
          timeframeLabel: tfLabel,
          pendingOrders: pendingForSym,
        }
      : {
          entry: desk.entry,
          stopLoss: desk.stopLoss,
          t1: desk.target1,
          takeProfit: desk.target2,
          regime: desk.regime,
          verdict: desk.verdict,
          timeframeLabel: tfLabel,
          pendingOrders: pendingForSym,
        };
    const png = renderCandleChartPng(sym, closed.slice(-72), overlays);
    const posNote = pos ? ` · ${pos.side} aberto @ ${fmtPrice(pos.entryPrice)}` : "";
    return {
      png,
      caption: `📈 <b>${escapeHtml(shortSym(sym))} ${tfLabel}</b> · ${fmtPrice(desk.price)} · ${escapeHtml(desk.regime)} (${escapeHtml(desk.verdict)})${posNote}`,
      keyboard: [
        [
          { text: tf === "Min15" ? "• 15m" : "15m", callback_data: `chart:${sym}:Min15` },
          { text: tf === "Min60" ? "• 1H" : "1H", callback_data: `chart:${sym}:Min60` },
          { text: tf === "Hour4" ? "• 4H" : "4H", callback_data: `chart:${sym}:Hour4` },
        ],
        [
          { text: "🧠 Quant Desk", callback_data: `desk:${sym}` },
          { text: "📈 Outros Gráficos", callback_data: "chart" },
        ],
        [{ text: "⬅️ Menu", callback_data: "status" }],
      ],
    };
  }

  private handleTelegramAlerts(chatId: string, arg?: string): TelegramView {
    const rt = this.getProfile(chatId);
    const clean = arg?.trim() ?? "";
    if (clean) {
      const m = clean.match(/^([A-Za-z0-9_]+)\s*([><]=?)\s*([0-9]+(?:\.[0-9]+)?)(?:\s+(.+))?$/);
      if (m) {
        let sym = m[1]!.toUpperCase();
        if (!sym.includes("_")) sym = `${sym}_USDT`;
        const op = m[2]!;
        const price = Number(m[3]!);
        const note = m[4]?.trim();
        if (ALLOWED_SYMBOL_SET.has(sym) && Number.isFinite(price) && price > 0) {
          this.managePriceAlertsForProfile(rt.spec.id, {
            op: "add",
            symbol: sym,
            direction: op.startsWith(">") ? "above" : "below",
            targetPrice: price,
            note,
          });
        }
      }
    }
    return buildAlertsView(
      rt.broker.storage.getPriceAlerts(),
      this.latestTickers,
      rt.spec.symbols,
      rt.spec.name
    );
  }

  private async handleTelegramCustomCallback(
    chatId: string,
    action: string
  ): Promise<{ toast?: string; view?: TelegramView; photo?: TelegramPhotoResponse } | null> {
    if (action === "desktop_key") {
      const rt = this.getProfile(chatId);
      return { toast: "Chave privada pronta", view: this.buildDesktopKeyView(rt) };
    }

    const rt = this.getProfile(chatId);

    if (action.startsWith("close_pos:")) {
      const sym = action.slice("close_pos:".length).trim().toUpperCase();
      const pos = rt.broker.storage.getOpenPositions().find((p) => p.symbol === sym);
      if (!pos) {
        return { toast: `Sem posição aberta em ${shortSym(sym)}`, view: this.buildPositionsView(rt) };
      }
      this.closePositionForProfile(rt.spec.id, sym);
      return { toast: `Posição ${shortSym(sym)} fechada`, view: this.buildPositionsView(rt) };
    }

    if (action.startsWith("be_pos:")) {
      const sym = action.slice("be_pos:".length).trim().toUpperCase();
      const pos = rt.broker.storage.getOpenPositions().find((p) => p.symbol === sym);
      if (!pos) {
        return { toast: `Sem posição aberta em ${shortSym(sym)}`, view: this.buildPositionsView(rt) };
      }
      const feeRate = pos.effectiveTakerFeeRate || rt.broker.getEffectiveTakerFee(sym);
      const buf = pos.entryPrice * feeRate * 2;
      const beSl = pos.side === "LONG" ? pos.entryPrice + buf : pos.entryPrice - buf;
      try {
        const updated = rt.broker.updatePositionSlTp(sym, { stopLoss: beSl });
        this.logFor(rt, "ok", `SL movido para Breakeven em ${shortSym(sym)} (${fmtPrice(updated.stopLoss)}).`, {
          kind: "protect",
          symbol: sym,
          side: updated.side,
          price: updated.stopLoss,
          detail: "SL→BE via Telegram",
        });
        return {
          toast: `SL ${shortSym(sym)} → Breakeven (${fmtPrice(updated.stopLoss)})`,
          view: this.buildPositionsView(rt),
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { toast: msg.slice(0, 180), view: this.buildPositionsView(rt) };
      }
    }

    if (action.startsWith("partial_pos:")) {
      const [, symRaw = "", pctRaw = "50"] = action.split(":");
      const sym = symRaw.trim().toUpperCase();
      const frac = Math.min(0.9, Math.max(0.1, Number(pctRaw) / 100));
      try {
        this.partialCloseForProfile(rt.spec.id, sym, frac, true);
        return {
          toast: `${Math.round(frac * 100)}% de ${shortSym(sym)} fechado`,
          view: this.buildPositionsView(rt),
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { toast: msg.slice(0, 180), view: this.buildPositionsView(rt) };
      }
    }

    if (action.startsWith("nudge_sl:") || action.startsWith("nudge_tp:")) {
      const isSl = action.startsWith("nudge_sl:");
      const [, symRaw = "", deltaRaw = "0"] = action.split(":");
      const sym = symRaw.trim().toUpperCase();
      const deltaPct = Number(deltaRaw) / 100;
      const pos = rt.broker.storage.getOpenPositions().find((p) => p.symbol === sym);
      if (!pos) {
        return { toast: `Sem posição aberta em ${shortSym(sym)}`, view: this.buildPositionsView(rt) };
      }
      try {
        const base = isSl ? pos.stopLoss : pos.takeProfit > 0 ? pos.takeProfit : pos.entryPrice;
        const nextVal = base * (1 + deltaPct);
        const updated = rt.broker.updatePositionSlTp(
          sym,
          isSl ? { stopLoss: nextVal } : { takeProfit: nextVal }
        );
        this.emitSseSnapshot(rt.spec.id);
        return {
          toast: `${isSl ? "SL" : "TP"} ${shortSym(sym)} → ${fmtPrice(isSl ? updated.stopLoss : updated.takeProfit)}`,
          view: this.buildPositionsView(rt),
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { toast: msg.slice(0, 180), view: this.buildPositionsView(rt) };
      }
    }

    if (action.startsWith("alert_del:")) {
      const id = action.slice("alert_del:".length).trim();
      this.managePriceAlertsForProfile(rt.spec.id, { op: "delete", id });
      return {
        toast: "Alerta removido",
        view: buildAlertsView(
          rt.broker.storage.getPriceAlerts(),
          this.latestTickers,
          rt.spec.symbols,
          rt.spec.name
        ),
      };
    }

    if (action.startsWith("alert_quick:")) {
      const [, symRaw = "", pctRaw = "2"] = action.split(":");
      const sym = symRaw.trim().toUpperCase();
      const pct = Number(pctRaw);
      const cur = rt.broker.getLatestPrice(sym) ?? this.latestTickers.get(sym)?.lastPrice;
      if (!cur || cur <= 0) {
        return {
          toast: `Sem preço ao vivo para ${shortSym(sym)}`,
          view: buildAlertsView(
            rt.broker.storage.getPriceAlerts(),
            this.latestTickers,
            rt.spec.symbols,
            rt.spec.name
          ),
        };
      }
      const target = cur * (1 + pct / 100);
      this.managePriceAlertsForProfile(rt.spec.id, {
        op: "add",
        symbol: sym,
        direction: pct >= 0 ? "above" : "below",
        targetPrice: Number(target.toPrecision(6)),
        note: `Atalho ${pct >= 0 ? "+" : ""}${pct}%`,
      });
      return {
        toast: `Alerta ${shortSym(sym)} criado`,
        view: buildAlertsView(
          rt.broker.storage.getPriceAlerts(),
          this.latestTickers,
          rt.spec.symbols,
          rt.spec.name
        ),
      };
    }

    if (action.startsWith("notify_toggle:")) {
      const key = action.slice("notify_toggle:".length).trim() as keyof NotificationPrefs;
      const cur = rt.broker.storage.getNotifyPrefs();
      if (typeof cur[key] === "boolean") {
        const next = rt.broker.storage.setNotifyPrefs({ [key]: !cur[key] });
        this.emitSseSnapshot(rt.spec.id);
        return {
          toast: "Preferência atualizada",
          view: buildNotifyView(next, rt.spec.name),
        };
      }
      return null;
    }

    if (action.startsWith("trade_open:")) {
      const [, symRaw = "", sideRaw = ""] = action.split(":");
      const sym = symRaw.trim().toUpperCase();
      const side = sideRaw.trim().toUpperCase() as "LONG" | "SHORT";
      try {
        await this.openManualPaperTrade(rt.spec.id, sym, side);
        return {
          toast: `Ordem ${side} ${shortSym(sym)} aberta`,
          view: buildTradeMenuView(this.viewContextFor(rt)),
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { toast: msg.slice(0, 180), view: buildTradeMenuView(this.viewContextFor(rt)) };
      }
    }

    if (action.startsWith("set_strategy:")) {
      const name = action.slice("set_strategy:".length).trim();
      try {
        await this.updateProfileSettingsFromApi(rt.spec.id, { strategyName: name });
        const freshRt = this.getProfile(chatId);
        return {
          toast: `Estratégia: ${name}`,
          view: buildStrategyMenuView({
            ...this.viewContextFor(freshRt),
            strategies: listPrimaryStrategies(),
          }),
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { toast: msg.slice(0, 180) };
      }
    }

    if (action.startsWith("set_risk:")) {
      const [, key = "", val = ""] = action.split(":");
      const riskPatch: Record<string, unknown> = {};
      if (key === "riskPct") riskPatch.riskPerTradePct = Number(val);
      else if (key === "lev") riskPatch.maxLeverage = Number(val);
      else if (key === "feeMode") {
        const mode = val === "conservative" ? "conservative" : "mexc_auto";
        riskPatch.feeMode = mode;
        riskPatch.takerFeeRate = mode === "conservative" ? 0.0006 : 0.0002;
        riskPatch.slippageRate = mode === "conservative" ? 0.0003 : 0.0001;
      } else if (key === "sizing") riskPatch.sizingMode = val;
      else if (key === "cooloff") riskPatch.lossStreakCoolOff = !(rt.spec.risk.lossStreakCoolOff ?? true);
      else return null;

      await this.updateProfileSettingsFromApi(rt.spec.id, { risk: riskPatch });
      const freshRt = this.getProfile(chatId);
      return {
        toast: "Risco atualizado",
        view: buildRiskMenuView(this.viewContextFor(freshRt)),
      };
    }

    if (chatId !== this.adminChatId) return null;
    if (action.startsWith("approve:")) {
      const targetId = action.slice("approve:".length);
      const req = this.pendingRequests.get(targetId);
      const displayName = req?.firstName || "Amigo";
      const newRt = this.approveNewProfile(targetId, displayName, 1000);
      const welcome = this.buildStatusView(newRt);
      await this.telegram.sendMessageTo(
        targetId,
        `🎉 <b>Perfil ativado!</b>\n\n${welcome.text}`,
        welcome.keyboard
      );
      return {
        toast: `Perfil ${displayName} criado!`,
        view: {
          text: `✅ <b>Perfil criado para ${escapeHtml(displayName)}</b>\n\nBase de dados isolada ativa (1,000 USDT). Ele já recebeu o painel privado no Telegram dele!`,
          keyboard: [[{ text: "📊 Voltar ao meu Estado", callback_data: "status" }]],
        },
      };
    }
    if (action.startsWith("deny:")) {
      const targetId = action.slice("deny:".length);
      this.pendingRequests.delete(targetId);
      return {
        toast: "Pedido ignorado",
        view: this.buildStatusView(this.getProfile(chatId)),
      };
    }
    return null;
  }

  shutdown(): void {
    this.running = false;
    if (this.fastRiskTimer) {
      clearInterval(this.fastRiskTimer);
      this.fastRiskTimer = null;
    }
    this.wsStream?.stop();
    this.wsStream = null;
    this.releaseWatcher?.stop();
    this.releaseWatcher = null;
    this.cloudApi?.stop();
    this.telegram.stop();
    for (const rt of this.profilesById.values()) {
      rt.broker.storage.close();
    }
  }
}
