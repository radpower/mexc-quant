import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { t, type I18nKey } from "./i18n.ts";
import type {
  BacktestResponse,
  DeskReport,
  DeskResponse,
  FrontendAppState,
  NewsResponse,
  PreflightResponse,
  PublicSessionInfo,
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
  tvInterval: "60",
  tvFullscreen: false,
  dashSubTab: "overview" as "overview" | "positions",
  termSubTab: "chart" as "chart" | "desk",
  researchSubTab: "news" as "news" | "simulator" | "glossary",
  newsLoading: false,
  newsError: "",
  newsData: null as NewsResponse | null,
  newsFilter: "all",
  btSymbol: "BTC_USDT",
  btStrategy: "",
  btDays: 30 as 30 | 90,
  btLoading: false,
  btError: "",
  btResult: null as BacktestResponse | null,
  preflightLoading: false,
  preflightResult: null as PreflightResponse | null,
  deskReports: [] as DeskReport[],
  deskUpdatedAt: 0,
  deskLoading: false,
  deskError: null as string | null,
  glossaryQuery: "",
  glossaryCat: "all" as "all" | "basics" | "risk" | "indicators" | "metrics" | "strategies",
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
  state.newsData = null;
  state.newsError = "";
  state.btResult = null;
  state.btError = "";
  state.preflightResult = null;
  state.deskReports = [];
  state.deskUpdatedAt = 0;
  state.deskLoading = false;
  state.deskError = null;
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
  exportCsv: () =>
    invoke<{ ok: boolean; filePath?: string; message: string }>("bot_export_csv"),
  getUpdateState: () => invoke<UpdateState>("updater_get_state"),
  checkForUpdates: () => invoke<UpdateState>("updater_check"),
  installUpdate: () => invoke<{ ok: boolean; message: string }>("updater_install"),
  getCandles: (symbol: string, limit = 120) =>
    invoke<unknown>("bot_get_candles", { symbol, limit }),
  getNews: (refresh = false) =>
    invoke<NewsResponse>("bot_get_news", { refresh }),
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
  };
}
