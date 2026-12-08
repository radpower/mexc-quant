import fs from "node:fs";
import path from "node:path";
import { classifyAsset } from "../config.ts";
import { calculateUnrealizedPnl } from "../engine/riskManager.ts";
import {
  fetchLiveTicker,
  fetchRecentKlines,
  getClosedCandles,
  type LiveTicker,
} from "../exchange/mexcPublic.ts";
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
  escapeHtml,
  TelegramController,
  type InlineKeyboard,
  type TelegramView,
} from "../telegram/bot.ts";
import type { BotConfig, ClosedTrade, Position, RiskConfig } from "../types.ts";
import { PaperBroker } from "./paperBroker.ts";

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
  risk: RiskConfig;
}

export interface MultiProfileConfigFile {
  adminChatId: string;
  profiles: UserProfileSpec[];
}

export interface ProfileLogEntry {
  time: string;
  level: "info" | "ok" | "warn" | "error";
  text: string;
}

interface ActiveProfileRuntime {
  spec: UserProfileSpec;
  broker: PaperBroker;
  breakevenNotified: Set<string>;
  logs: ProfileLogEntry[];
}

function fmtMoney(v: number, signed = false): string {
  const s = signed && v > 0 ? "+" : "";
  return `${s}${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDT`;
}

function fmtPrice(v: number): string {
  if (!Number.isFinite(v) || v === 0) return "—";
  if (v >= 1000) return v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (v >= 10) return v.toFixed(2);
  return v.toFixed(4);
}

function fmtPct(v: number, signed = true): string {
  const s = signed && v > 0 ? "+" : "";
  return `${s}${v.toFixed(2)}%`;
}

function shortSym(sym: string): string {
  return sym.replace("_USDT", "").replace("_USDC", "");
}

function exitLabel(reason: ClosedTrade["exitReason"]): string {
  switch (reason) {
    case "STOP_LOSS":
      return "Stop / Trailing";
    case "TAKE_PROFIT":
      return "Take Profit";
    case "KILL_SWITCH":
      return "Kill-Switch";
    case "MANUAL_CLOSE":
      return "Fecho Manual";
    default:
      return reason;
  }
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
  private readonly cloudApiPort: number;
  private readonly cloudPublicUrl: string;
  private cloudApi: CloudApiServer | null = null;
  private adminChatId: string;
  private running = false;
  private lastSnapshotTime = 0;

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

  private logFor(rt: ActiveProfileRuntime, level: ProfileLogEntry["level"], text: string): void {
    rt.logs.unshift({
      time: new Date().toTimeString().slice(0, 8),
      level,
      text,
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
      fileData = {
        adminChatId: this.baseConfig.telegramChatId,
        profiles: [
          {
            id: "afonso",
            username: "afonso",
            name: "Afonso",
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
    for (const t of this.latestTickers.values()) broker.updateTicker(t);
    const runtime: ActiveProfileRuntime = {
      spec,
      broker,
      breakevenNotified: new Set<string>(),
      logs: [
        {
          time: new Date().toTimeString().slice(0, 8),
          level: "ok",
          text: `Perfil Cloud ${spec.name} ativo (${spec.strategyName}).`,
        },
      ],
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

  registerAccount(params: {
    username: string;
    password: string;
    name?: string;
    initialCapital?: number;
  }): AuthResponse {
    const cleanUser = params.username.trim().toLowerCase();
    if (!/^[a-z0-9_-]{3,20}$/.test(cleanUser)) {
      return {
        ok: false,
        error: "Username deve ter 3 a 20 caracteres (apenas letras, números, - ou _).",
      };
    }
    if (!params.password || params.password.length < 6) {
      return { ok: false, error: "A password deve ter pelo menos 6 caracteres." };
    }

    const existing = this.profilesByUsername.get(cleanUser);
    if (existing) {
      // Allow claiming an existing passwordless profile (e.g. initial Afonso profile) cleanly
      if (!existing.spec.passwordHash) {
        existing.spec.passwordHash = hashPassword(params.password);
        if (params.name?.trim()) existing.spec.name = params.name.trim();
        this.persistProfiles();
        this.logFor(existing, "ok", "Password definida com sucesso na conta.");
        return {
          ok: true,
          token: existing.spec.apiToken,
          profileId: existing.spec.id,
          username: existing.spec.username,
          name: existing.spec.name,
          linkCode: existing.spec.linkCode,
          snapshot: this.getSnapshotForProfile(existing.spec.id),
        };
      }
      return {
        ok: false,
        error: `O username "${cleanUser}" já existe. Faz login ou escolhe outro.`,
      };
    }

    if (this.profilesById.size >= 20) {
      return { ok: false, error: "Limite de contas atingido neste servidor." };
    }

    const displayName =
      params.name?.trim() || cleanUser.charAt(0).toUpperCase() + cleanUser.slice(1);
    const capital =
      Number.isFinite(params.initialCapital) && (params.initialCapital ?? 0) >= 100
        ? Number(params.initialCapital)
        : 1000;
    const dbDir = path.dirname(this.baseConfig.dbPath);
    const dbPath = path.join(dbDir, `profile_${cleanUser}.db`);

    const spec: UserProfileSpec = {
      id: cleanUser,
      username: cleanUser,
      name: displayName,
      passwordHash: hashPassword(params.password),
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

  loginAccount(params: { username: string; password: string }): AuthResponse {
    const cleanUser = params.username.trim().toLowerCase();
    const rt = this.profilesByUsername.get(cleanUser);
    if (!rt) {
      return { ok: false, error: "Conta não encontrada. Verifica o username ou cria conta." };
    }
    if (!rt.spec.passwordHash) {
      return {
        ok: false,
        error: `Esta conta ainda não tem password definida. Usa "Criar Conta" com o username "${cleanUser}" para definir a tua password.`,
      };
    }
    if (!verifyPassword(params.password, rt.spec.passwordHash)) {
      return { ok: false, error: "Password incorreta." };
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
        unrealizedPnl,
        fundingPaidUsdt: p.fundingPaidUsdt,
        reason: p.reason,
      };
    });

    const closedTrades = rt.broker.storage.getClosedTrades(80);
    const state = rt.broker.storage.getState();
    const equitySeries: Array<{ timestamp: number; equity: number; drawdownPct: number }> = [
      { timestamp: state.startedAt, equity: rt.spec.risk.initialCapital, drawdownPct: 0 },
    ];
    let eq = rt.spec.risk.initialCapital;
    let peak = eq;
    for (const t of rt.broker.storage.getClosedTrades()) {
      eq += t.netPnlUsdt;
      if (eq > peak) peak = eq;
      equitySeries.push({
        timestamp: t.exitTime,
        equity: eq,
        drawdownPct: peak > 0 ? ((peak - eq) / peak) * 100 : 0,
      });
    }
    equitySeries.push({ timestamp: now, equity: stats.equity, drawdownPct: stats.drawdownPct });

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
      equitySeries,
      strategies: listPrimaryStrategies().map((s) => ({
        name: s.name,
        description: s.description,
      })),
      cacheInfo: {},
      logs: rt.logs,
      telegramConnected: this.telegram.isEnabled(),
      dataDir: `Cloud VM (${this.cloudPublicUrl})`,
    };
  }

  private updateProfileSettingsFromApi(
    profileId: string,
    patch: Record<string, unknown>
  ): Record<string, unknown> {
    const rt = this.getProfileById(profileId);
    const prevCapital = rt.spec.risk.initialCapital;

    if (typeof patch.instanceName === "string" && patch.instanceName.trim()) {
      rt.spec.name = patch.instanceName.trim();
    }
    if (typeof patch.strategyName === "string" && patch.strategyName.trim()) {
      // Validate strategy exists
      getStrategy(patch.strategyName);
      rt.spec.strategyName = patch.strategyName.trim();
    }
    if (Array.isArray(patch.symbols) && patch.symbols.length > 0) {
      rt.spec.symbols = patch.symbols.map((s) => String(s).trim().toUpperCase()).filter(Boolean);
    }
    if (patch.risk && typeof patch.risk === "object") {
      const r = patch.risk as Partial<RiskConfig>;
      rt.spec.risk = {
        ...rt.spec.risk,
        ...(Number.isFinite(Number(r.initialCapital)) ? { initialCapital: Number(r.initialCapital) } : {}),
        ...(Number.isFinite(Number(r.riskPerTradePct)) ? { riskPerTradePct: Number(r.riskPerTradePct) } : {}),
        ...(Number.isFinite(Number(r.maxLeverage))
          ? { maxLeverage: Math.min(5, Math.max(1, Number(r.maxLeverage))) }
          : {}),
        ...(Number.isFinite(Number(r.maxConcurrentPositions))
          ? { maxConcurrentPositions: Math.min(5, Math.max(1, Math.floor(Number(r.maxConcurrentPositions)))) }
          : {}),
        ...(Number.isFinite(Number(r.drawdownThrottlePct))
          ? { drawdownThrottlePct: Number(r.drawdownThrottlePct) }
          : {}),
        ...(Number.isFinite(Number(r.maxDrawdownKillPct))
          ? { maxDrawdownKillPct: Number(r.maxDrawdownKillPct) }
          : {}),
        ...(Number.isFinite(Number(r.takerFeeRate)) ? { takerFeeRate: Number(r.takerFeeRate) } : {}),
        ...(Number.isFinite(Number(r.slippageRate)) ? { slippageRate: Number(r.slippageRate) } : {}),
        ...(Number.isFinite(Number(r.maxAllowedSpreadPct))
          ? { maxAllowedSpreadPct: Number(r.maxAllowedSpreadPct) }
          : {}),
        ...(typeof r.tradfiWeekendFilter === "boolean"
          ? { tradfiWeekendFilter: r.tradfiWeekendFilter }
          : {}),
      };
    }

    this.persistProfiles();

    // Reload broker with updated risk config
    rt.broker.storage.close();
    rt.broker = new PaperBroker(this.buildProfileBotConfig(rt.spec));
    for (const t of this.latestTickers.values()) rt.broker.updateTicker(t);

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

    this.logFor(rt, "ok", "Definições atualizadas remotamente a partir do Desktop .exe.");
    return this.getSnapshotForProfile(profileId);
  }

  private resetProfileFromApi(profileId: string): Record<string, unknown> {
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
    const tmpPath = path.join(path.dirname(rt.spec.dbPath), `${rt.spec.id}_api_export.csv`);
    rt.broker.storage.exportTradesCsv(tmpPath);
    const content = fs.readFileSync(tmpPath, "utf8");
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    return content;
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
          this.logFor(rt, "warn", "Perfil pausado via Desktop .exe.");
          return this.getSnapshotForProfile(id);
        },
        resumeProfile: (id) => {
          const rt = this.getProfileById(id);
          rt.broker.setPaused(false, true);
          this.logFor(rt, "ok", "Perfil retomado via Desktop .exe.");
          return this.getSnapshotForProfile(id);
        },
        killProfile: (id) => {
          const rt = this.getProfileById(id);
          const closed = rt.broker.emergencyKillAll();
          this.logFor(rt, "error", `Kill-Switch executado via Desktop (${closed.length} fechadas).`);
          return this.getSnapshotForProfile(id);
        },
        closePositionForProfile: (id, symbol) => {
          const rt = this.getProfileById(id);
          const pos = rt.broker.storage.getOpenPositions().find((p) => p.symbol === symbol);
          if (pos) {
            const mark = rt.broker.getLatestPrice(symbol) ?? pos.entryPrice;
            const c = rt.broker.closePosition(pos, mark, "MANUAL_CLOSE");
            this.logFor(rt, c.netPnlUsdt >= 0 ? "ok" : "warn", `Fecho manual ${symbol} via Desktop.`);
          }
          return this.getSnapshotForProfile(id);
        },
        resetProfile: (id) => this.resetProfileFromApi(id),
        updateProfileSettings: (id, patch) => this.updateProfileSettingsFromApi(id, patch),
        runCycleNowForProfile: async (id) => {
          await this.runSingleCycle();
          return this.getSnapshotForProfile(id);
        },
        exportCsvStringForProfile: (id) => this.exportCsvStringForProfile(id),
      },
      this.cloudApiPort
    );
    return this.cloudApi.start();
  }

  private profileKeyboard(rt: ActiveProfileRuntime): InlineKeyboard {
    const s = rt.broker.getStats();
    const toggleBtn =
      s.paused || s.killSwitch
        ? { text: "▶️ Retomar", callback_data: "resume" }
        : { text: "⏸️ Pausar", callback_data: "pause" };

    return [
      [
        { text: "📊 Estado", callback_data: "status" },
        { text: "📡 Mercados", callback_data: "markets" },
      ],
      [
        { text: `📂 Posições (${s.openPositions.length})`, callback_data: "positions" },
        { text: "💰 Lucro", callback_data: "pnl" },
      ],
      [
        { text: "📜 Histórico", callback_data: "history" },
        { text: "📎 CSV", callback_data: "export" },
      ],
      [
        { text: "🖥️ App PC", callback_data: "desktop_key" },
        toggleBtn,
      ],
      [{ text: "🚨 Emergência", callback_data: "kill_ask" }],
    ];
  }

  private buildStatusView(rt: ActiveProfileRuntime): TelegramView {
    const s = rt.broker.getStats();
    const statusTag = s.killSwitch
      ? "🔴 Bloqueado"
      : s.paused
      ? "🟡 Pausado"
      : s.throttled
      ? "🟡 Ativo (Risco -50%)"
      : "🟢 Ativo";

    const text = [
      `<b>MEXC Quant · ${escapeHtml(rt.spec.name)}</b> · ${statusTag}`,
      ``,
      `Saldo: <b>${fmtMoney(s.equity)}</b> (${fmtPct(s.netReturnPct)})`,
      `Drawdown: <b>${s.drawdownPct.toFixed(2)}%</b> de ${rt.spec.risk.maxDrawdownKillPct}%`,
      `Posições: <b>${s.openPositions.length}</b> de ${rt.spec.risk.maxConcurrentPositions} abertas`,
      `Validação: <b>Dia ${Math.floor(s.daysRunning)}</b> de 90`,
    ].join("\n");

    return { text, keyboard: this.profileKeyboard(rt) };
  }

  private buildMarketsView(rt: ActiveProfileRuntime): TelegramView {
    const now = Date.now();
    const openSyms = new Set(rt.broker.storage.getOpenPositions().map((p) => p.symbol));

    const rows = rt.spec.symbols.map((sym) => {
      const t = this.latestTickers.get(sym);
      const sessionOk = isEntrySessionAllowed(sym, now, rt.spec.risk.tradfiWeekendFilter);
      const name = shortSym(sym).padEnd(7, " ");
      const price = t ? fmtPrice(t.lastPrice).padStart(10, " ") : "       ...";
      const mark = !sessionOk ? " (FDS)" : openSyms.has(sym) ? " ●" : "";
      return `${name} ${price}${mark}`;
    });

    const hhmm = new Date(now).toISOString().slice(11, 16);
    return {
      text: [
        `<b>Mercados · ${escapeHtml(rt.spec.name)}</b>`,
        ``,
        `<pre>${escapeHtml(rows.join("\n"))}</pre>`,
        `Atualizado às ${hhmm} UTC`,
      ].join("\n"),
      keyboard: this.profileKeyboard(rt),
    };
  }

  private buildPositionsView(rt: ActiveProfileRuntime): TelegramView {
    const positions = rt.broker.storage.getOpenPositions();
    if (positions.length === 0) {
      return {
        text: [
          `<b>Posições · ${escapeHtml(rt.spec.name)} (0 / ${rt.spec.risk.maxConcurrentPositions})</b>`,
          ``,
          `Sem posições abertas de momento.`,
          `Recebes alerta automático assim que o bot abrir um trade.`,
        ].join("\n"),
        keyboard: this.profileKeyboard(rt),
      };
    }

    const blocks = positions.map((p) => {
      const mark = rt.broker.getLatestPrice(p.symbol) ?? p.entryPrice;
      const upnl = calculateUnrealizedPnl(p.side, p.entryPrice, mark, p.quantity);
      const movePct =
        p.side === "LONG"
          ? ((mark - p.entryPrice) / p.entryPrice) * 100
          : ((p.entryPrice - mark) / p.entryPrice) * 100;
      const dot = p.side === "LONG" ? "🟢" : "🔴";
      const secured =
        (p.side === "LONG" && p.stopLoss >= p.entryPrice) ||
        (p.side === "SHORT" && p.stopLoss <= p.entryPrice);

      return [
        `${dot} <b>${escapeHtml(shortSym(p.symbol))}</b> · ${p.side} (${p.leverage}x)`,
        `${fmtPrice(p.entryPrice)} → ${fmtPrice(mark)} (${fmtPct(movePct)})`,
        `PnL: <b>${fmtMoney(upnl, true)}</b>`,
        `Stop: ${fmtPrice(p.stopLoss)}${secured ? " · 🛡️ Protegido" : " · Trailing"}`,
      ].join("\n");
    });

    return {
      text: [
        `<b>Posições · ${escapeHtml(rt.spec.name)} (${positions.length} / ${rt.spec.risk.maxConcurrentPositions})</b>`,
        ``,
        blocks.join("\n\n"),
      ].join("\n"),
      keyboard: this.profileKeyboard(rt),
    };
  }

  private buildPnlView(rt: ActiveProfileRuntime): TelegramView {
    const s = rt.broker.getStats();
    const totalFriction = s.totalFeesUsdt + s.totalFundingUsdt;
    return {
      text: [
        `<b>Performance · ${escapeHtml(rt.spec.name)}</b>`,
        ``,
        `Capital inicial: ${fmtMoney(rt.spec.risk.initialCapital)}`,
        `Saldo atual: <b>${fmtMoney(s.equity)}</b>`,
        `Lucro líquido: <b>${fmtMoney(s.netProfitUsdt, true)}</b> (${fmtPct(s.netReturnPct)})`,
        ``,
        `Trades: ${s.closedCount} (Win Rate ${s.winRatePct.toFixed(0)}%)`,
        `Profit Factor: ${s.profitFactor.toFixed(2)}`,
        `Custos (Taxas + Funding): ${fmtMoney(-totalFriction)}`,
      ].join("\n"),
      keyboard: this.profileKeyboard(rt),
    };
  }

  private buildHistoryView(rt: ActiveProfileRuntime): TelegramView {
    const recent = rt.broker.storage.getClosedTrades(8);
    if (recent.length === 0) {
      return {
        text: [`<b>Histórico · ${escapeHtml(rt.spec.name)}</b>`, ``, `Ainda sem trades fechados.`].join("\n"),
        keyboard: this.profileKeyboard(rt),
      };
    }

    const lines = recent.map((t) => {
      const icon = t.netPnlUsdt >= 0 ? "✅" : "❌";
      const dateStr = new Date(t.exitTime).toISOString().slice(5, 10);
      return `${icon} <b>${escapeHtml(shortSym(t.symbol))}</b> ${t.side} · <b>${fmtMoney(t.netPnlUsdt, true)}</b> (${dateStr})`;
    });

    return {
      text: [`<b>Últimos Trades · ${escapeHtml(rt.spec.name)}</b>`, ``, ...lines].join("\n"),
      keyboard: this.profileKeyboard(rt),
    };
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

  private formatOpenAlert(rt: ActiveProfileRuntime, p: Position): TelegramView {
    const isLong = p.side === "LONG";
    const title = isLong
      ? `🟢 <b>Compra aberta · ${escapeHtml(shortSym(p.symbol))}</b>`
      : `🔴 <b>Venda aberta · ${escapeHtml(shortSym(p.symbol))}</b>`;
    const slPct = Math.abs((p.stopLoss - p.entryPrice) / p.entryPrice) * 100;

    return {
      text: [
        `${title} <i>(${escapeHtml(rt.spec.name)})</i>`,
        ``,
        `Direção: ${p.side} (${p.leverage}x)`,
        `Entrada: <b>${fmtPrice(p.entryPrice)}</b>`,
        `Stop Loss: ${fmtPrice(p.stopLoss)} (-${slPct.toFixed(2)}%)`,
        `Tamanho: ${fmtMoney(p.notional)} · Risco ~${p.initialRiskUsdt.toFixed(0)} USDT`,
      ].join("\n"),
      keyboard: [
        [
          { text: "📂 Ver Posições", callback_data: "positions" },
          { text: "📊 Estado", callback_data: "status" },
        ],
      ],
    };
  }

  private formatCloseAlert(rt: ActiveProfileRuntime, t: ClosedTrade, newEquity: number): TelegramView {
    const icon = t.netPnlUsdt >= 0 ? "✅" : "❌";
    return {
      text: [
        `${icon} <b>Trade fechado · ${escapeHtml(shortSym(t.symbol))}</b> <i>(${escapeHtml(rt.spec.name)})</i>`,
        ``,
        `${t.side} (${t.leverage}x) · ${fmtPrice(t.entryPrice)} → ${fmtPrice(t.exitPrice)}`,
        `Resultado: <b>${fmtMoney(t.netPnlUsdt, true)}</b> (${t.rMultiple >= 0 ? "+" : ""}${t.rMultiple.toFixed(2)}R)`,
        `Motivo: ${escapeHtml(exitLabel(t.exitReason))}`,
        `Novo saldo: <b>${fmtMoney(newEquity)}</b>`,
      ].join("\n"),
      keyboard: [
        [
          { text: "📊 Estado", callback_data: "status" },
          { text: "📜 Histórico", callback_data: "history" },
        ],
      ],
    };
  }

  approveNewProfile(chatId: string, displayName: string, initialCapital = 1000): ActiveProfileRuntime {
    const existing = this.profilesByChat.get(chatId);
    if (existing) return existing;

    const slug =
      displayName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_|_$/g, "") || `user_${chatId.slice(-4)}`;
    const uniqueId = `${slug}_${chatId.slice(-4)}`;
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

  async runSingleCycle(): Promise<void> {
    const allSymbols = new Set<string>();
    for (const rt of this.profilesById.values()) {
      for (const s of rt.spec.symbols) allSymbols.add(s);
    }

    for (const sym of allSymbols) {
      try {
        const ticker = await fetchLiveTicker(sym);
        this.latestTickers.set(sym, ticker);
        for (const rt of this.profilesById.values()) {
          if (rt.spec.symbols.includes(sym)) rt.broker.updateTicker(ticker);
        }
      } catch (err) {
        console.error(`[TICKER] Failed for ${sym}:`, err);
      }
    }

    const closedBarsCache = new Map<string, Awaited<ReturnType<typeof fetchRecentKlines>>>();
    for (const sym of allSymbols) {
      try {
        const raw = await fetchRecentKlines(sym, "Min60", 480);
        closedBarsCache.set(sym, getClosedCandles(raw));
      } catch (err) {
        console.error(`[KLINES] Failed for ${sym}:`, err);
      }
    }

    const todayUtc = new Date().toISOString().slice(0, 10);
    const isMidnightHour = new Date().getUTCHours() === 0;
    const takeSnapshot = Date.now() - this.lastSnapshotTime >= 15 * 60_000;

    for (const rt of this.profilesById.values()) {
      const chatId = rt.spec.chatId;

      const riskRes = rt.broker.evaluateOpenPositionsAndRisk();
      for (const closed of riskRes.closedTrades) {
        rt.breakevenNotified.delete(closed.id);
        const alert = this.formatCloseAlert(rt, closed, rt.broker.getEquity());
        this.logFor(
          rt,
          closed.netPnlUsdt >= 0 ? "ok" : "warn",
          `FECHO ${closed.symbol} (${closed.exitReason}): ${fmtMoney(closed.netPnlUsdt, true)}`
        );
        await this.telegram.sendMessageTo(chatId, alert.text, alert.keyboard);
      }

      for (const pos of rt.broker.storage.getOpenPositions()) {
        if (rt.breakevenNotified.has(pos.id)) continue;
        const locked =
          (pos.side === "LONG" && pos.stopLoss > pos.entryPrice * 1.001) ||
          (pos.side === "SHORT" && pos.stopLoss < pos.entryPrice * 0.999);
        if (locked) {
          rt.breakevenNotified.add(pos.id);
          this.logFor(rt, "ok", `Lucro protegido em ${pos.symbol} (SL ${fmtPrice(pos.stopLoss)}).`);
          await this.telegram.sendMessageTo(
            chatId,
            [
              `🛡️ <b>Lucro protegido · ${escapeHtml(shortSym(pos.symbol))}</b>`,
              ``,
              `Stop Loss movido para <b>${fmtPrice(pos.stopLoss)}</b>`,
              `(acima da entrada em ${fmtPrice(pos.entryPrice)})`,
            ].join("\n"),
            [[{ text: "📂 Ver Posições", callback_data: "positions" }]]
          );
        }
      }

      if (riskRes.killSwitchJustTriggered) {
        this.logFor(rt, "error", `KILL-SWITCH ativado (-${rt.spec.risk.maxDrawdownKillPct}%).`);
        await this.telegram.sendMessageTo(
          chatId,
          `🚨 <b>Kill-Switch Ativado (-${rt.spec.risk.maxDrawdownKillPct}%)</b>\n\nTodas as posições do perfil ${escapeHtml(
            rt.spec.name
          )} foram fechadas e o bot foi pausado.`,
          this.profileKeyboard(rt)
        );
      }

      const strat = getStrategy(rt.spec.strategyName);
      const state = rt.broker.storage.getState();
      const lastMap = { ...state.lastCandleTsJson };
      let stateDirty = false;

      for (const sym of rt.spec.symbols) {
        const closedCandles = closedBarsCache.get(sym);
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
        const res = rt.broker.openFromSignal(latestSig, ticker);
        if (res.opened && res.position) {
          const alert = this.formatOpenAlert(rt, res.position);
          this.logFor(
            rt,
            "ok",
            `ENTRADA ${res.position.symbol} ${res.position.side} @ ${fmtPrice(res.position.entryPrice)}`
          );
          await this.telegram.sendMessageTo(chatId, alert.text, alert.keyboard);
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
      if (freshState.lastDailyReportDate !== todayUtc && isMidnightHour) {
        freshState.lastDailyReportDate = todayUtc;
        rt.broker.storage.saveState(freshState);
        const pnlView = this.buildPnlView(rt);
        await this.telegram.sendMessageTo(
          chatId,
          `📅 <b>Resumo Diário · ${todayUtc}</b>\n\n${pnlView.text}`,
          this.profileKeyboard(rt)
        );
      }
    }

    if (takeSnapshot) this.lastSnapshotTime = Date.now();
  }

  async start(once = false): Promise<void> {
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
    this.telegram.startPolling({
      isAuthorized: (chatId) => this.profilesByChat.has(chatId),
      onUnknownUser: async ({ chatId, firstName, username, text }) => {
        // Check if user sent `/link CODE` from the Desktop `.exe`
        const linkMatch = text.match(/^\/link\s+([A-Za-z0-9]{4,12})$/i);
        if (linkMatch) {
          const linked = this.linkTelegramByCode(linkMatch[1]!, chatId);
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
            `❌ Código inválido ou expirado. Copia o código atualizado na app <b>MEXC Quant</b> (Definições → Ligar Telegram).`
          );
          return;
        }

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
      onCustomCallback: async (chatId, action) => {
        if (action === "desktop_key") {
          const rt = this.getProfile(chatId);
          return { toast: "Chave privada pronta", view: this.buildDesktopKeyView(rt) };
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
      },
      onStatus: (chatId) => this.buildStatusView(this.getProfile(chatId)),
      onMarkets: (chatId) => this.buildMarketsView(this.getProfile(chatId)),
      onPnl: (chatId) => this.buildPnlView(this.getProfile(chatId)),
      onPositions: (chatId) => this.buildPositionsView(this.getProfile(chatId)),
      onHistory: (chatId) => this.buildHistoryView(this.getProfile(chatId)),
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

    for (const rt of this.profilesByChat.values()) {
      const view = this.buildStatusView(rt);
      await this.telegram.sendMessageTo(rt.spec.chatId, view.text, view.keyboard);
    }

    const stop = () => {
      console.log("\nShutting down Multi-Profile Bot gracefully...");
      this.shutdown();
      process.exit(0);
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);

    while (this.running) {
      await this.runSingleCycle();
      await new Promise((r) => setTimeout(r, this.baseConfig.heartbeatSeconds * 1000));
    }
  }

  shutdown(): void {
    this.running = false;
    this.cloudApi?.stop();
    this.telegram.stop();
    for (const rt of this.profilesByChat.values()) {
      rt.broker.storage.close();
    }
  }
}
