import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ALLOWED_SYMBOLS, classifyAsset } from "../config.ts";
import { runPortfolioBacktest } from "../engine/backtester.ts";
import { computeTradeAutopsy } from "../engine/autopsy.ts";
import { computeCorrelationMatrix } from "../engine/correlation.ts";
import { runMonteCarloSimulation, runWalkForwardSplit } from "../engine/monteCarlo.ts";
import { calculateUnrealizedPnl, computeLiquidationPrice } from "../engine/riskManager.ts";
import {
  chatWithQuantAi,
  DEFAULT_AI_CONFIG,
  evaluateSignalWithAi,
  maskAiConfig,
} from "../ai/geminiAssistant.ts";
import { checkMexcFuturesReadiness } from "../exchange/mexcLive.ts";
import {
  fetchLiveTicker,
  fetchContractSpecs,
  fetchRecentKlines,
  getClosedCandles,
  type LiveTicker,
} from "../exchange/mexcPublic.ts";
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
  renderCandleChartPng,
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
  AiChatMessage,
  AiCopilotMode,
  AiProviderConfig,
  AiProviderType,
  BotConfig,
  Candle,
  DeskReport,
  MacroEvent,
  PriceAlert,
  RiskConfig,
  Signal,
  StrategyCompareRow,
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
  buildChartMenuView,
  buildDeskView,
  buildHistoryView,
  buildMainKeyboard,
  buildMarketsView,
  buildNewsView,
  buildPnlView,
  buildPositionsView,
  buildRiskMenuView,
  buildStatusView,
  buildStrategyMenuView,
  buildTradeMenuView,
  fmtMoney,
  fmtPrice,
  formatAiVetoAlert,
  formatBreakevenAlert,
  formatCloseAlert,
  formatExtremeFundingAlert,
  formatOpenAlert,
  shortSym,
  type TelegramProfileViewContext,
} from "./telegramViews.ts";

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
  aiConfig?: AiProviderConfig;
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
  breakevenNotified: Set<string>;
  logs: ProfileLogEntry[];
  telegramMessages: TelegramChatRecord[];
  aiChatHistory: AiChatMessage[];
  lastExtremeFundingAlertAt: Map<string, number>;
}

const ALLOWED_SYMBOL_SET = new Set<string>(ALLOWED_SYMBOLS);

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

    const runtime: ActiveProfileRuntime = {
      spec,
      broker,
      breakevenNotified: new Set<string>(),
      logs: seededLogs.slice(0, 100),
      telegramMessages: [],
      aiChatHistory: [],
      lastExtremeFundingAlertAt: new Map<string, number>(),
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
      aiConfig: maskAiConfig(rt.spec.aiConfig ?? DEFAULT_AI_CONFIG),
      aiChatHistory: rt.aiChatHistory.slice(-24),
      autopsy: computeTradeAutopsy(allClosed),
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
    for (const t of this.latestTickers.values()) rt.broker.updateTicker(t);
    this.logFor(rt, "warn", `Conta Paper reiniciada (${rt.spec.risk.initialCapital} USDT) via Desktop .exe.`);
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
          return this.getSnapshotForProfile(id);
        },
        killProfile: (id) => {
          const rt = this.getProfileById(id);
          const closed = rt.broker.emergencyKillAll();
          void this.notifyProfile(
            rt,
            `🚨 <b>Kill-Switch executado</b> (App PC) — ${closed.length} posição(ões) fechadas, bot em pausa.`
          );
          const pnlSum = closed.reduce((acc, c) => acc + c.netPnlUsdt, 0);
          this.logFor(rt, "error", `Kill-Switch executado via App PC (${closed.length} fechadas).`, {
            kind: "risk",
            ...(closed.length > 0 ? { pnl: pnlSum } : {}),
            detail: closed.length > 0 ? "Todas as posições liquidadas ao mercado" : "Sem posições abertas",
          });
          return this.getSnapshotForProfile(id);
        },
        closePositionForProfile: (id, symbol) => this.closePositionForProfile(id, symbol),
        openManualTradeForProfile: (id, symbol, side) => this.openManualPaperTrade(id, symbol, side),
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
        setTradeNoteForProfile: (id, tradeId, note) =>
          this.setTradeNoteForProfile(id, tradeId, note),
        runBacktestForProfile: (id, params) => this.runBacktestForProfile(id, params),
        runBacktestCompareForProfile: (id, days) => this.runBacktestCompareForProfile(id, days),
        getMacroForProfile: (id, refresh) => this.getMacroForProfile(id, refresh),
        updateSlTpForProfile: (id, symbol, patch) => this.updateSlTpForProfile(id, symbol, patch),
        runLivePreflightForProfile: (id, params) =>
          this.runLivePreflightForProfile(id, params),
        aiChatForProfile: (id, message, lang) => this.aiChatForProfile(id, message, lang),
        aiReviewForProfile: (id, lang) => this.aiReviewForProfile(id, lang),
        aiClearForProfile: (id) => this.aiClearForProfile(id),
        aiConfigForProfile: (id, patch) => this.aiConfigForProfile(id, patch),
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
    note: string
  ): Record<string, unknown> {
    const rt = this.getProfileById(profileId);
    rt.broker.storage.setTradeNote(tradeId, note);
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

  private buildAiTradingContext(rt: ActiveProfileRuntime): Record<string, unknown> {
    const stats = rt.broker.getStats();
    const closed = rt.broker.storage.getClosedTrades();
    return {
      profileName: rt.spec.name,
      strategyName: rt.spec.strategyName,
      symbolStrategies: rt.spec.symbolStrategies ?? {},
      symbols: rt.spec.symbols,
      risk: rt.spec.risk,
      stats: {
        equity: stats.equity,
        cash: stats.cash,
        drawdownPct: stats.drawdownPct,
        closedCount: stats.closedCount,
        winRatePct: stats.winRatePct,
        profitFactor: stats.profitFactor,
        netReturnPct: stats.netReturnPct,
        paused: stats.paused,
        killSwitch: stats.killSwitch,
      },
      openPositions: stats.openPositions.map((p) => ({
        symbol: p.symbol,
        side: p.side,
        strategy: p.strategy,
        entryPrice: p.entryPrice,
        markPrice: rt.broker.getLatestPrice(p.symbol) ?? p.entryPrice,
        stopLoss: p.stopLoss,
        takeProfit: p.takeProfit,
        t1Hit: p.t1Hit,
        leverage: p.leverage,
        mfeR: p.mfeR ?? 0,
        maeR: p.maeR ?? 0,
      })),
      recentClosedTrades: closed.slice(-15).map((t) => ({
        symbol: t.symbol,
        side: t.side,
        strategy: t.strategy,
        exitReason: t.exitReason,
        netPnlUsdt: t.netPnlUsdt,
        rMultiple: t.rMultiple,
        mfeR: t.mfeR ?? 0,
        maeR: t.maeR ?? 0,
      })),
      autopsy: computeTradeAutopsy(closed),
      regimes: Object.fromEntries(this.latestRegimes),
      macroStatus: evaluateMacroBlackout(
        this.latestMacroEvents,
        Date.now(),
        rt.spec.risk.macroBlackoutMinutes ?? 30
      ),
    };
  }

  private async aiChatForProfile(
    profileId: string,
    message: string,
    lang = "en"
  ): Promise<Record<string, unknown>> {
    const rt = this.getProfileById(profileId);
    const cfg = rt.spec.aiConfig ?? DEFAULT_AI_CONFIG;
    const userMsg: AiChatMessage = {
      id: `u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      role: "user",
      text: message,
      timestamp: Date.now(),
    };
    const res = await chatWithQuantAi(
      cfg,
      message,
      rt.aiChatHistory,
      this.buildAiTradingContext(rt),
      lang
    );
    const assistantMsg: AiChatMessage = {
      id: `a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      role: "assistant",
      text: res.reply,
      timestamp: Date.now(),
      suggestedActions: res.suggestedActions,
    };
    rt.aiChatHistory.push(userMsg, assistantMsg);
    if (rt.aiChatHistory.length > 24) {
      rt.aiChatHistory.splice(0, rt.aiChatHistory.length - 24);
    }
    return {
      ok: true,
      reply: res.reply,
      suggestedActions: res.suggestedActions,
      history: rt.aiChatHistory,
      aiChatHistory: rt.aiChatHistory,
    };
  }

  private async aiReviewForProfile(
    profileId: string,
    lang = "en"
  ): Promise<Record<string, unknown>> {
    const isPt = lang.toLowerCase().startsWith("pt");
    const prompt = isPt
      ? "Faz uma autópsia quantitativa completa à minha conta, posições abertas, MFE/MAE, taxas e regime atual. Dá 3 recomendações acionáveis."
      : "Run a complete quantitative autopsy of my account, open positions, MFE/MAE capture, fees, and current market regimes. Give 3 actionable recommendations.";
    return this.aiChatForProfile(profileId, prompt, lang);
  }

  private aiClearForProfile(profileId: string): Record<string, unknown> {
    const rt = this.getProfileById(profileId);
    rt.aiChatHistory = [];
    return { ok: true, history: [], aiChatHistory: [] };
  }

  private aiConfigForProfile(
    profileId: string,
    patch: Record<string, unknown>
  ): Record<string, unknown> {
    const rt = this.getProfileById(profileId);
    const prev = rt.spec.aiConfig ?? { ...DEFAULT_AI_CONFIG };
    const provider: AiProviderType =
      patch.provider === "openai_compat" || patch.provider === "gemini"
        ? patch.provider
        : prev.provider;
    const mode: AiCopilotMode =
      patch.mode === "off" ||
      patch.mode === "analyst" ||
      patch.mode === "veto_and_size" ||
      patch.mode === "autopilot"
        ? patch.mode
        : prev.mode;
    const model =
      typeof patch.model === "string" && patch.model.trim()
        ? patch.model.trim().slice(0, 80)
        : prev.model;
    const baseUrl =
      typeof patch.baseUrl === "string" ? patch.baseUrl.trim().slice(0, 200) : prev.baseUrl ?? "";
    let apiKey = prev.apiKey;
    if (patch.clearKey === true || patch.clearApiKey === true) {
      apiKey = "";
    } else if (typeof patch.apiKey === "string") {
      const trimmed = patch.apiKey.trim();
      if (trimmed === "__CLEAR__") apiKey = "";
      else if (trimmed.length > 0) apiKey = trimmed.slice(0, 300);
    }

    rt.spec.aiConfig = { provider, mode, model, baseUrl, apiKey };
    this.persistProfiles();
    this.logFor(rt, "info", `IA Co-Pilot configurado (${provider} · ${mode}).`);
    const snapshot = this.getSnapshotForProfile(profileId);
    return {
      ok: true,
      aiConfig: maskAiConfig(rt.spec.aiConfig),
      snapshot,
    };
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
    patch: { stopLoss?: number; takeProfit?: number }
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
        detail: `Ajuste manual · TP ${pos.takeProfit > 0 ? fmtPrice(pos.takeProfit) : "—"}`,
      }
    );
    await this.notifyProfile(
      rt,
      `🛡️ <b>SL/TP atualizado · ${escapeHtml(shortSym(pos.symbol))} ${pos.side}</b>\nSL: <code>${fmtPrice(pos.stopLoss)}</code> · TP: <code>${pos.takeProfit > 0 ? fmtPrice(pos.takeProfit) : "—"}</code>`
    );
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
          `🔔 <b>Alerta de Preço · ${escapeHtml(a.symbol.replace("_USDT", ""))}</b>\n\nCondição: <code>${condLabel} ${fmtPrice(a.targetPrice)}</code>\nPreço Atual: <b>${fmtPrice(price)}</b>${noteLine}`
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
    const allowedTf = ["Min5", "Min15", "Min30", "Min60", "Hour4", "Day1"];
    const tf = allowedTf.includes(timeframe) ? timeframe : "Min60";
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
    side: "LONG" | "SHORT"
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

    const res = rt.broker.openFromSignal(signal, ticker);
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
    await this.notifyProfile(rt, alert.text, alert.keyboard);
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
      void this.notifyProfile(rt, alert.text, alert.keyboard);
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

  private async notifyProfile(rt: ActiveProfileRuntime, text: string, keyboard?: TelegramView["keyboard"]): Promise<void> {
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
          const ticker = await fetchLiveTicker(sym);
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
        const riskRes = rt.broker.evaluateOpenPositionsAndRisk();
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
            `🎯 <b>T1 atingido · ${escapeHtml(ev.symbol)} ${ev.side}</b>\n50% fechado @ ${fmtPrice(ev.price)} (${ev.realizedPnlUsdt >= 0 ? "+" : ""}${ev.realizedPnlUsdt.toFixed(2)} USDT)\nStop movido para breakeven ${fmtPrice(ev.newStopLoss)}.`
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
          await this.notifyProfile(rt, alert.text, alert.keyboard);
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
            await this.notifyProfile(rt, beAlert.text, beAlert.keyboard);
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
            buildMainKeyboard(this.viewContextFor(rt))
          );
        }

        if (skipKlines) continue;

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
                await this.notifyProfile(rt, alertView.text, alertView.keyboard);
              }
            }
          }
        }

        const macroStatus = evaluateMacroBlackout(
          this.latestMacroEvents,
          cycleNow,
          rt.spec.risk.macroBlackoutMinutes ?? 30
        );
        if (
          rt.spec.risk.macroBlackoutGuard !== false &&
          macroStatus.nextEvent &&
          macroStatus.minutesToNext !== null &&
          macroStatus.minutesToNext >= 0 &&
          macroStatus.minutesToNext <= 65
        ) {
          const lastAlertId = rt.broker.storage.getMeta("last_macro_alert_id");
          if (lastAlertId !== macroStatus.nextEvent.id) {
            rt.broker.storage.setMeta("last_macro_alert_id", macroStatus.nextEvent.id);
            const evTime = new Date(macroStatus.nextEvent.timestamp).toISOString().slice(11, 16);
            await this.notifyProfile(
              rt,
              `🗓️ <b>Alerta Macro (1h)</b>\n${escapeHtml(macroStatus.nextEvent.title)} às <b>${evTime} UTC</b> (em ~${macroStatus.minutesToNext}m).\nGuarda blackout ativa (±${macroStatus.guardMinutes}m).`
            );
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
          let sizeMult = laws.sizeMultiplier;
          const aiCfg = rt.spec.aiConfig;
          if (aiCfg?.apiKey?.trim() && (aiCfg.mode === "veto_and_size" || aiCfg.mode === "autopilot")) {
            const regimeInfo = this.latestRegimes.get(sym);
            const statsNow = rt.broker.getStats();
            const verdict = await evaluateSignalWithAi(aiCfg, {
              symbol: sym,
              side: latestSig.side,
              strategy: strat.name,
              signalPrice: latestSig.signalPrice,
              stopLoss: latestSig.stopLoss,
              takeProfit: latestSig.takeProfit,
              reason: latestSig.reason,
              regime: regimeInfo?.regime,
              adx: regimeInfo?.adx,
              fundingRate: ticker.fundingRate,
              macroInBlackout: macroStatus.inBlackout,
              equity: statsNow.equity,
              drawdownPct: statsNow.drawdownPct,
            });
            if (verdict.decision === "VETO") {
              this.logFor(rt, "warn", `Sinal ${sym} vetado pela IA (${verdict.provider}): ${verdict.reason}`, {
                kind: "risk",
                symbol: sym,
                side: latestSig.side,
              });
              const vetoView = formatAiVetoAlert(sym, latestSig.side, verdict, rt.spec.name);
              await this.notifyProfile(rt, vetoView.text, vetoView.keyboard);
              continue;
            }
            if (verdict.decision === "REDUCE_50") {
              sizeMult *= 0.5;
              this.logFor(rt, "info", `IA reduziu tamanho ${sym} em 50%: ${verdict.reason}`);
            }
          }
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
            await this.notifyProfile(rt, alert.text, alert.keyboard);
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
      onAiChat: async (chatId, prompt) => {
        const rt = this.getProfile(chatId);
        const isReview = prompt === "__AUTO_REVIEW__";
        const res = isReview
          ? await this.aiReviewForProfile(rt.spec.id, "pt")
          : await this.aiChatForProfile(rt.spec.id, prompt, "pt");
        const reply = String(res.reply || "");
        return {
          text: `<b>🤖 IA Quant Analista · ${escapeHtml(rt.spec.name)}</b>\n\n${escapeHtml(reply.slice(0, 3500))}`,
          keyboard: [
            [
              { text: "🧠 Nova Autópsia IA", callback_data: "ai_review" },
              { text: "⬅️ Menu", callback_data: "status" },
            ],
          ],
        };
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

    const sym = clean.toUpperCase();
    if (!ALLOWED_SYMBOL_SET.has(sym)) {
      return buildChartMenuView(this.viewContextFor(rt));
    }
    const raw = await fetchRecentKlines(sym, "Min60", 120);
    const closed = getClosedCandles(raw);
    if (closed.length === 0) {
      return buildChartMenuView(this.viewContextFor(rt));
    }
    const pos = rt.broker.storage.getOpenPositions().find((p) => p.symbol === sym);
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
        }
      : {
          entry: desk.entry,
          stopLoss: desk.stopLoss,
          t1: desk.target1,
          takeProfit: desk.target2,
          regime: desk.regime,
          verdict: desk.verdict,
        };
    const png = renderCandleChartPng(sym, closed.slice(-72), overlays);
    const posNote = pos ? ` · ${pos.side} aberto @ ${fmtPrice(pos.entryPrice)}` : "";
    return {
      png,
      caption: `📈 <b>${escapeHtml(shortSym(sym))} 1H</b> · ${fmtPrice(desk.price)} · ${escapeHtml(desk.regime)} (${escapeHtml(desk.verdict)})${posNote}`,
      keyboard: [
        [
          { text: "🧠 Quant Desk", callback_data: `desk:${sym}` },
          { text: "📈 Outros Gráficos", callback_data: "chart" },
        ],
        [{ text: "⬅️ Menu", callback_data: "status" }],
      ],
    };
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
    this.releaseWatcher?.stop();
    this.releaseWatcher = null;
    this.cloudApi?.stop();
    this.telegram.stop();
    for (const rt of this.profilesById.values()) {
      rt.broker.storage.close();
    }
  }
}
