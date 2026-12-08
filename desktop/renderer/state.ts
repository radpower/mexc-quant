import type {
  DesktopBacktestPayload,
  DesktopSnapshot,
  QuantWindowApi,
  UpdateState,
} from "../ipcTypes.ts";

export type TabId = "overview" | "trades" | "backtest" | "settings";
export type ThemeId = "obsidian" | "graphite" | "frost";

export const TAB_ORDER: TabId[] = ["overview", "trades", "backtest", "settings"];
export const TAB_TITLES: Record<TabId, string> = {
  overview: "Visão Geral",
  trades: "Posições & Histórico",
  backtest: "Backtest & Walk-Forward",
  settings: "Definições & API",
};

declare global {
  interface Window {
    quantApi: QuantWindowApi;
  }
}

export const api = window.quantApi;

function loadInitialTheme(): ThemeId {
  const saved = localStorage.getItem("mexc-quant-theme");
  if (saved === "obsidian" || saved === "graphite" || saved === "frost") return saved;
  return "obsidian";
}

export interface ConfirmModalSpec {
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
}

export const state = {
  mountedShell: "none" as "none" | "auth" | "app",
  activeTab: "overview" as TabId,
  authMode: "login" as "login" | "register",
  authLoading: false,
  authError: "",
  showAdvancedServer: false,
  accountPopoverOpen: false,
  theme: loadInitialTheme(),
  snapshot: null as DesktopSnapshot | null,
  updateState: {
    status: "idle",
    currentVersion: "",
    latestVersion: null,
    releaseTitle: null,
    releaseNotes: null,
    releaseUrl: null,
    assetName: null,
    downloadUrl: null,
    checksumUrl: null,
    assetSizeBytes: 0,
    progressPct: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    error: null,
    checkedAt: null,
  } as UpdateState,
  updateBannerDismissed: false,
  backtestResult: null as DesktopBacktestPayload | null,
  selectedBtStrategy: "turtle_4h_trend",
  isFetchingHistory: false,
  isRunningBacktest: false,
  isRefreshing: false,
  inFlightAction: null as string | null,
  apiCheckResultHtml: "",
  settingsDirty: false,
  confirmModal: null as ConfirmModalSpec | null,
  lastPrices: new Map<string, number>(),
};

export function resetSessionState(): void {
  state.backtestResult = null;
  state.apiCheckResultHtml = "";
  state.settingsDirty = false;
  state.confirmModal = null;
  state.lastPrices.clear();
  state.accountPopoverOpen = false;
  state.activeTab = "overview";
}
