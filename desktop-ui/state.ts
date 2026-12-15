import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { t, type I18nKey } from "./i18n.ts";
import type {
  AutoOptimizeResponse,
  BacktestResponse,
  CorrelationMatrixResult,
  DeskReport,
  DeskResponse,
  FrontendAppState,
  MacroStatus,
  MonteCarloResponse,
  NewsResponse,
  PreflightResponse,
  PublicSessionInfo,
  StrategyCompareResponse,
  UpdateState,
} from "./types.ts";

export type TabId = "dashboard" | "terminal" | "research" | "telegram" | "settings";
export type ThemeId = "obsidian" | "graphite" | "frost";

export const TAB_ORDER: TabId[] = [
  "dashboard",
  "terminal",
  "research",
  "telegram",
  "settings",
];

const TAB_TITLE_KEYS: Record<TabId, I18nKey> = {
  dashboard: "tab.dashboard",
  terminal: "tab.terminal",
  research: "tab.research",
  telegram: "tab.telegram",
  settings: "tab.settings",
};

export function getTabTitle(tab: TabId): string {
  return t(TAB_TITLE_KEYS[tab]);
}

function loadInitialTheme(): ThemeId {
  const saved = localStorage.getItem("mexc-quant-theme");
  if (saved === "obsidian" || saved === "graphite" || saved === "frost") return saved;
  return "obsidian";
}

const VALID_TV_INTERVALS = new Set(["1", "5", "15", "60", "240", "D"]);

function loadInitialTvInterval(): string {
  const saved = localStorage.getItem("mexc-quant-tv-interval");
  if (saved && VALID_TV_INTERVALS.has(saved)) return saved;
  return "60";
}

export const state = {
  splashDone: false,
  mountedShell: "none" as "none" | "auth" | "app",
  activeTab: "dashboard" as TabId,
  prevTabIdx: 0,
  authMode: "login" as "login" | "register",
  authLoading: false,
  authError: "",
  showAdvancedServer: false,
  accountPopoverOpen: false,
  theme: loadInitialTheme(),
  privacyMode: localStorage.getItem("mexc-quant-privacy") === "on",
  app: null as FrontendAppState | null,
  updateBannerDismissed: false,
  updateBusy: null as "check" | "install" | null,
  lastSnapshotAt: 0,
  prevSnap: null as import("./types.ts").CloudSnapshot | null,
  isRefreshing: false,
  inFlightAction: null as string | null,
  settingsDirty: false,
  confirmModal: null as {
    title: string;
    body: string;
    bodyHtml?: string;
    confirmLabel: string;
    hideActions?: boolean;
    danger?: boolean;
    onConfirm: () => Promise<void>;
  } | null,
  lastPrices: new Map<string, number>(),
  feedFilter: "all" as "all" | "trades" | "system",
  tvSymbol: "BTC_USDT",
  tvInterval: loadInitialTvInterval(),
  tvFullscreen: false,
  tvChartMode: "tv" as "tv" | "bot",
  botChartData: null as unknown | null,
  botChartLoading: false,
  botChartError: "",
  dashSubTab: "overview" as "overview" | "positions",
  termSubTab: "chart" as "chart" | "desk",
  researchSubTab: "news" as "news" | "simulator" | "glossary",
  newsLoading: false,
  newsError: "",
  newsData: null as NewsResponse | null,
  newsFilter: "all",
  macroData: null as MacroStatus | null,
  macroLoading: false,
  macroError: "",
  btSymbol: "BTC_USDT",
  btStrategy: "",
  btDays: 30 as 30 | 90,
  btLoading: false,
  btError: "",
  btResult: null as BacktestResponse | null,
  compareDays: 30 as 30 | 90,
  compareLoading: false,
  compareError: "",
  compareResult: null as StrategyCompareResponse | null,
  preflightLoading: false,
  preflightResult: null as PreflightResponse | null,
  deskReports: [] as DeskReport[],
  deskUpdatedAt: 0,
  deskLoading: false,
  deskError: null as string | null,
  glossaryQuery: "",
  glossaryCat: "all" as "all" | "basics" | "risk" | "indicators" | "metrics" | "strategies",
  mcLoading: false,
  mcError: "",
  mcResult: null as MonteCarloResponse | null,
  corrLoading: false,
  corrError: "",
  corrResult: null as CorrelationMatrixResult | null,
  optLoading: false,
  optError: "",
  optResult: null as AutoOptimizeResponse | null,
  cmdPaletteOpen: false,
  cmdPaletteQuery: "",
  cmdPaletteIndex: 0,
  histFilterSymbol: "ALL",
  histFilterStrategy: "ALL",
  histFilterSide: "ALL",
  histFilterTag: "ALL",
  histFilterOutcome: "ALL",
  calcOrderType: "MARKET" as "MARKET" | "LIMIT" | "STOP_ENTRY",
  calcSide: "LONG" as "LONG" | "SHORT",
  calcSymbol: "",
  calcEntry: "",
  calcSl: "",
  calcTp: "",
  calcRiskPct: "",
  calcLeverage: "",
  calcExpiryHours: "24",
  modalTags: [] as string[],
};

export function resetSessionState(): void {
  state.settingsDirty = false;
  state.confirmModal = null;
  state.lastPrices.clear();
  state.prevSnap = null;
  state.accountPopoverOpen = false;
  state.activeTab = "dashboard";
  state.prevTabIdx = 0;
  state.dashSubTab = "overview";
  state.termSubTab = "chart";
  state.researchSubTab = "news";
  state.tvFullscreen = false;
  state.tvChartMode = "tv";
  state.botChartData = null;
  state.botChartLoading = false;
  state.botChartError = "";
  state.newsData = null;
  state.newsError = "";
  state.macroData = null;
  state.macroLoading = false;
  state.macroError = "";
  state.btResult = null;
  state.btError = "";
  state.compareResult = null;
  state.compareLoading = false;
  state.compareError = "";
  state.preflightResult = null;
  state.deskReports = [];
  state.deskUpdatedAt = 0;
  state.deskLoading = false;
  state.deskError = null;
  state.mcLoading = false;
  state.mcError = "";
  state.mcResult = null;
  state.corrLoading = false;
  state.corrError = "";
  state.corrResult = null;
  state.optLoading = false;
  state.optError = "";
  state.optResult = null;
  state.cmdPaletteOpen = false;
  state.cmdPaletteQuery = "";
  state.cmdPaletteIndex = 0;
  state.histFilterSymbol = "ALL";
  state.histFilterStrategy = "ALL";
  state.histFilterSide = "ALL";
  state.histFilterTag = "ALL";
  state.histFilterOutcome = "ALL";
  state.calcSymbol = "";
  state.modalTags = [];
}

const win = getCurrentWindow();

export const backend = {
  window: {
    minimize: () => win.minimize(),
    toggleMaximize: () => win.toggleMaximize(),
    isMaximized: () => win.isMaximized(),
    close: () => win.close(),
  },
  getAppState: () => invoke<FrontendAppState>("get_app_state"),
  login: (params: {
    username: string;
    password: string;
    rememberMe: boolean;
    serverUrl?: string;
  }) => invoke<FrontendAppState>("auth_login", params),
  register: (params: {
    username: string;
    password: string;
    name?: string;
    initialCapital?: number;
    rememberMe: boolean;
    serverUrl?: string;
  }) => invoke<FrontendAppState>("auth_register", params),
  logout: () => invoke<FrontendAppState>("auth_logout"),
  botAction: (action: string, payload?: unknown) =>
    invoke<FrontendAppState>("bot_action", { action, payload }),
  partialClose: (symbol: string, fraction: number, moveSlToBe = false) =>
    invoke<FrontendAppState>("bot_action", {
      action: "partial-close",
      payload: { symbol, fraction, moveSlToBe },
    }),
  managePendingOrders: (payload: Record<string, unknown>) =>
    invoke<FrontendAppState>("bot_action", { action: "pending-orders", payload }),
  restoreBackup: (bundle: Record<string, unknown>) =>
    invoke<FrontendAppState>("bot_action", { action: "restore", payload: bundle }),
  setDesktopPrefs: (prefs: { minimizeToTray?: boolean; soundMuted?: boolean }) =>
    invoke<FrontendAppState>("set_desktop_prefs", {
      minimizeToTray: prefs.minimizeToTray,
      soundMuted: prefs.soundMuted,
    }),
  exportCsv: () =>
    invoke<{ ok: boolean; filePath?: string; message: string }>("bot_export_csv"),
  exportBackup: () =>
    invoke<{ ok: boolean; filePath?: string; message: string }>("bot_export_backup"),
  exportReport: (html: string) =>
    invoke<{ ok: boolean; filePath?: string; message: string }>("bot_export_report", { html }),
  getUpdateState: () => invoke<UpdateState>("updater_get_state"),
  checkForUpdates: () => invoke<UpdateState>("updater_check"),
  installUpdate: () => invoke<{ ok: boolean; message: string }>("updater_install"),
  getCandles: (symbol: string, limit = 120, timeframe?: string) =>
    invoke<unknown>("bot_get_candles", timeframe ? { symbol, limit, timeframe } : { symbol, limit }),
  getNews: (refresh = false) =>
    invoke<NewsResponse>("bot_get_news", { refresh }),
  getMacro: (refresh = false) =>
    invoke<MacroStatus & { ok?: boolean }>("bot_get_macro", { refresh }),
  compareStrategies: (days: 30 | 90) =>
    invoke<StrategyCompareResponse>("bot_compare_strategies", { days }),
  runMonteCarlo: (payload?: Record<string, unknown>) =>
    invoke<MonteCarloResponse>("bot_monte_carlo", { payload }),
  getCorrelation: () =>
    invoke<CorrelationMatrixResult & { ok?: boolean }>("bot_get_correlation"),
  autoOptimizeSymbols: (days: 30 | 90, apply: boolean) =>
    invoke<AutoOptimizeResponse>("bot_auto_optimize_symbols", { days, apply }),
  desk: async (symbol?: string): Promise<DeskResponse> => {
    try {
      return await invoke<DeskResponse>("bot_get_desk", symbol ? { symbol } : {});
    } catch (err) {
      const msg = String(err || "");
      const base = state.app?.session.serverUrl;
      if (base && /unknown|not found|command/i.test(msg)) {
        const qs = symbol ? `?symbol=${encodeURIComponent(symbol)}` : "";
        const res = await fetch(`${base.replace(/\/+$/, "")}/api/v1/desk${qs}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as DeskResponse;
      }
      throw err;
    }
  },
  runBacktest: (params: { symbol: string; strategyName: string; days: number }) =>
    invoke<BacktestResponse>("bot_run_backtest", {
      symbol: params.symbol,
      strategyName: params.strategyName,
      days: params.days,
    }),
  preflightLive: (params: { apiKey: string; apiSecret: string }) =>
    invoke<PreflightResponse>("bot_preflight_live", {
      apiKey: params.apiKey,
      apiSecret: params.apiSecret,
    }),
  notifyNative: (title: string, body: string) =>
    invoke<void>("notify_native", { title, body }),
  openExternalUrl: (url: string) => invoke<void>("open_external_url", { url }),
  onBotUpdate: (cb: (s: FrontendAppState) => void): Promise<UnlistenFn> =>
    listen<FrontendAppState>("bot:update", (ev) => cb(ev.payload)),
  onNavTab: (cb: (tab: string) => void): Promise<UnlistenFn> =>
    listen<string>("nav:tab", (ev) => cb(ev.payload)),
  onUpdateState: async (cb: (u: UpdateState) => void): Promise<UnlistenFn> => {
    const a = await listen<UpdateState>("updater:changed", (ev) => cb(ev.payload));
    const b = await listen<UpdateState>("updater-changed", (ev) => cb(ev.payload));
    return () => {
      a();
      b();
    };
  },
};

export function fallbackSession(): PublicSessionInfo {
  return {
    hasAccountOnDevice: false,
    canCreateAccount: true,
    rememberMe: true,
    serverUrl: "http://127.0.0.1:8787",
    username: "",
    minimizeToTray: false,
    soundMuted: false,
  };
}
