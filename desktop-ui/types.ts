export interface LogEntry {
  time: string;
  ts?: number;
  level: "info" | "ok" | "warn" | "error";
  kind?: "buy" | "sell" | "close" | "protect" | "system" | "config" | "risk";
  symbol?: string;
  side?: "LONG" | "SHORT";
  price?: number;
  pnl?: number;
  detail?: string;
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
  sparkline?: number[];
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

export interface ClosedTrade {
  id: string;
  symbol: string;
  side: "LONG" | "SHORT";
  strategy: string;
  entryTime: number;
  exitTime: number;
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  notional: number;
  marginUsed: number;
  leverage: number;
  stopLoss: number;
  takeProfit: number;
  exitReason: string;
  grossPnlUsdt: number;
  feesUsdt: number;
  fundingUsdt: number;
  netPnlUsdt: number;
  rMultiple: number;
  returnOnEquityPct: number;
}

export interface PaperStats {
  equity: number;
  cash: number;
  peakEquity: number;
  drawdownPct: number;
  throttled: boolean;
  paused: boolean;
  killSwitch: boolean;
  closedCount: number;
  winRatePct: number;
  profitFactor: number;
  netProfitUsdt: number;
  netReturnPct: number;
  totalFeesUsdt: number;
  totalFundingUsdt: number;
  daysRunning: number;
}

export interface TelegramBotMeta {
  online: boolean;
  username: string;
  displayName: string;
  linked: boolean;
}

export interface CloudSnapshot {
  source: "cloud";
  profileId: string;
  username: string;
  profileName: string;
  telegramLinkCode: string;
  telegramLinked: boolean;
  telegramConnected: boolean;
  telegramBot?: TelegramBotMeta;
  config: {
    instanceName: string;
    mode: "paper" | "live";
    symbols: string[];
    strategyName: string;
    heartbeatSeconds: number;
    risk: {
      initialCapital: number;
      riskPerTradePct: number;
      maxLeverage: number;
      maxConcurrentPositions: number;
      maxPositionsPerCluster?: number;
      drawdownThrottlePct: number;
      maxDrawdownKillPct: number;
      takerFeeRate: number;
      slippageRate: number;
      defaultFundingRate8h: number;
      tradfiWeekendFilter: boolean;
      maxAllowedSpreadPct: number;
    };
  };
  stats: PaperStats;
  markets: MarketCardSnapshot[];
  openPositionsWithMark: OpenPositionWithMark[];
  closedTrades: ClosedTrade[];
  equitySeries: Array<{ timestamp: number; equity: number; drawdownPct: number }>;
  strategies: Array<{ name: string; description: string }>;
  logs: LogEntry[];
  dataDir: string;
  dailyPnl?: Array<{ date: string; pnl: number; trades: number }>;
  nextCycleAt?: number;
  cycleSeconds?: number;
  telegramMessages?: TelegramChatMessage[];
}

export interface TelegramChatMessage {
  id: string;
  ts: number;
  text: string;
  buttons?: Array<Array<{ text: string; action: string }>>;
}

export interface PublicSessionInfo {
  hasAccountOnDevice: boolean;
  canCreateAccount: boolean;
  rememberMe: boolean;
  serverUrl: string;
  username: string;
}

export interface UpdateState {
  status: "idle" | "checking" | "available" | "up-to-date" | "downloading" | "installing" | "error";
  currentVersion: string;
  latestVersion: string | null;
  releaseTitle: string | null;
  releaseNotes: string | null;
  releaseUrl: string | null;
  assetName: string | null;
  downloadUrl: string | null;
  checksumUrl: string | null;
  assetSizeBytes: number;
  progressPct: number;
  downloadedBytes: number;
  totalBytes: number;
  error: string | null;
  checkedAt: number | null;
}

export interface FrontendAppState {
  authenticated: boolean;
  session: PublicSessionInfo;
  cloudConnected: boolean;
  cloudError: string;
  snapshot: CloudSnapshot | null;
  updater: UpdateState;
}
