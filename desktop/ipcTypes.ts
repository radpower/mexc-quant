import type { WalkForwardReport } from "../src/engine/walkForward.ts";
import type { PaperStats } from "../src/paper/paperBroker.ts";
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

export interface CloudLinkConfig {
  enabled: boolean;
  url: string;
  apiToken: string;
  username?: string;
}

export interface OpenPositionWithMark {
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
  openPositionsWithMark: OpenPositionWithMark[];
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

export interface MexcApiCheckResult {
  authenticated: boolean;
  accountAssetsOk: boolean;
  usdtAvailable: number;
  usdcAvailable: number;
  futuresFeeTierMessage: string;
  orderEndpointNote: string;
  errors: string[];
}

export type UpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "up-to-date"
  | "downloading"
  | "installing"
  | "error";

export interface UpdateState {
  status: UpdateStatus;
  currentVersion: string;
  latestVersion: string | null;
  releaseTitle: string | null;
  releaseNotes: string | null;
  releaseUrl: string | null;
  assetName: string | null;
  downloadUrl: string | null;
  checksumUrl?: string | null;
  assetSizeBytes: number;
  progressPct: number;
  downloadedBytes: number;
  totalBytes: number;
  error: string | null;
  checkedAt: number | null;
}

export const IPC_CHANNELS = {
  WIN_MINIMIZE: "win:minimize",
  WIN_MAXIMIZE: "win:maximize",
  WIN_IS_MAXIMIZED: "win:isMaximized",
  WIN_CLOSE: "win:close",
  BOT_SNAPSHOT: "bot:snapshot",
  BOT_START: "bot:start",
  BOT_PAUSE: "bot:pause",
  BOT_RESUME: "bot:resume",
  BOT_KILL: "bot:kill",
  BOT_CYCLE_NOW: "bot:cycleNow",
  BOT_CLOSE_POSITION: "bot:closePosition",
  BOT_RESET_PAPER: "bot:resetPaper",
  BOT_SAVE_SETTINGS: "bot:saveSettings",
  CLOUD_CONFIGURE: "cloud:configure",
  AUTH_LOGIN: "auth:login",
  AUTH_REGISTER: "auth:register",
  AUTH_LOGOUT: "auth:logout",
  AUTH_USE_LOCAL: "auth:useLocal",
  BOT_TEST_TELEGRAM: "bot:testTelegram",
  BOT_CHECK_MEXC_API: "bot:checkMexcApi",
  RESEARCH_FETCH_DATA: "research:fetchData",
  RESEARCH_RUN_BACKTEST: "research:runBacktest",
  BOT_EXPORT_CSV: "bot:exportCsv",
  APP_OPEN_DATA_FOLDER: "app:openDataFolder",
  UPDATER_GET_STATE: "updater:getState",
  UPDATER_CHECK: "updater:check",
  UPDATER_INSTALL: "updater:install",
  UPDATER_OPEN_RELEASE: "updater:openReleasePage",
  EVENT_BOT_UPDATE: "bot:update",
  EVENT_BOT_LOG: "bot:log",
  EVENT_UPDATER_CHANGED: "updater:changed",
} as const;

export interface WindowControlsApi {
  minimize: () => Promise<void>;
  maximize: () => Promise<void>;
  close: () => Promise<void>;
  isMaximized: () => Promise<boolean>;
}

export interface QuantWindowApi {
  window: WindowControlsApi;
  getSnapshot: () => Promise<DesktopSnapshot>;
  startBot: () => Promise<DesktopSnapshot>;
  pauseBot: () => Promise<DesktopSnapshot>;
  resumeBot: () => Promise<DesktopSnapshot>;
  killBot: () => Promise<DesktopSnapshot>;
  runCycleNow: () => Promise<DesktopSnapshot>;
  closeSinglePosition: (symbol: string) => Promise<DesktopSnapshot>;
  resetPaperAccount: () => Promise<DesktopSnapshot>;
  saveSettings: (patch: Record<string, unknown>) => Promise<DesktopSnapshot>;
  configureCloud: (
    enabled: boolean,
    url: string,
    apiToken: string
  ) => Promise<{ ok: boolean; message: string; snapshot: DesktopSnapshot }>;
  authLogin: (params: {
    username: string;
    password: string;
    serverUrl?: string;
  }) => Promise<{ ok: boolean; message: string; snapshot: DesktopSnapshot }>;
  authRegister: (params: {
    username: string;
    password: string;
    name?: string;
    initialCapital?: number;
    serverUrl?: string;
  }) => Promise<{ ok: boolean; message: string; snapshot: DesktopSnapshot }>;
  authLogout: () => Promise<DesktopSnapshot>;
  authUseLocal: () => Promise<DesktopSnapshot>;
  testTelegram: (token: string, chatId: string) => Promise<{ ok: boolean; message: string }>;
  checkMexcApi: (apiKey: string, apiSecret: string) => Promise<MexcApiCheckResult>;
  fetchHistoricalData: () => Promise<{
    ok: boolean;
    message: string;
    summary?: Record<string, { bars: number; from: string; to: string }>;
  }>;
  runBacktest: (strategyName: string) => Promise<DesktopBacktestPayload>;
  exportCsv: () => Promise<{ ok: boolean; filePath?: string; message: string }>;
  openDataFolder: () => Promise<void>;
  getUpdateState: () => Promise<UpdateState>;
  checkForUpdates: () => Promise<UpdateState>;
  installUpdate: () => Promise<{ ok: boolean; message: string }>;
  openReleasePage: () => Promise<void>;
  onUpdate: (callback: (payload: DesktopSnapshot) => void) => () => void;
  onLog: (callback: (entry: LogEntry) => void) => () => void;
  onUpdateState: (callback: (state: UpdateState) => void) => () => void;
}
