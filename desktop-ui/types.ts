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
  t1Price?: number;
  t1Hit?: boolean;
  liquidationPrice?: number;
  mfeR?: number;
  maeR?: number;
  unrealizedPnl: number;
  fundingPaidUsdt: number;
  reason: string;
}

export type OpenPosition = OpenPositionWithMark;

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
  mfeR?: number;
  maeR?: number;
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
      dailyMaxLossPct?: number;
      takerFeeRate: number;
      slippageRate: number;
      defaultFundingRate8h: number;
      tradfiWeekendFilter: boolean;
      maxAllowedSpreadPct: number;
      feeMode?: "mexc_auto" | "conservative" | "manual";
      lossStreakCoolOff?: boolean;
      maxConsecutiveLosses?: number;
      coolOffMinutes?: number;
      symbolCooldownMinutes?: number;
      sizingMode?: "fixed" | "vol_scaled" | "quarter_kelly";
      macroBlackoutGuard?: boolean;
      macroBlackoutMinutes?: number;
      orderExecutionMode?: "taker_market" | "maker_post_only";
      liveMaxOrderUsdt?: number;
      dailyReportEnabled?: boolean;
      timeStopHours?: number;
      extremeFundingAlertPct?: number;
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
  priceAlerts?: PriceAlert[];
  tradeNotes?: Record<string, string>;
  contractFees?: Record<string, number>;
  regimes?: Record<
    string,
    { regime: string; adx: number; atrPct?: number; trendDir: string; summary?: string }
  >;
  lawsStatus?: {
    symbol: string;
    verdict: string;
    allowed: boolean;
    sizeMultiplier: number;
    reasons: string[];
    at: number;
  } | null;
  macroStatus?: MacroStatus | null;
  symbolStrategies?: Record<string, string>;
  realtimeWs?: boolean;
  autopsy?: TradeAutopsySummary;
  pendingOrders?: PendingOrder[];
  tradeTags?: Record<string, string[]>;
  notifyPrefs?: NotificationPrefs;
  shadowArena?: ShadowStrategySnapshot[];
  edgeAttribution?: EdgeAttribution;
  systemHealth?: SystemHealthInfo;
}

export interface PendingOrder {
  id: string;
  symbol: string;
  side: "LONG" | "SHORT";
  orderType: "LIMIT" | "STOP_ENTRY";
  triggerPrice: number;
  stopLoss: number;
  takeProfit: number;
  riskPct?: number;
  leverage?: number;
  note?: string;
  createdAt: number;
  expiresAt?: number;
  status: "OPEN" | "FILLED" | "CANCELLED" | "EXPIRED";
  filledAt?: number;
  filledPrice?: number;
  cancelReason?: string;
}

export interface NotificationPrefs {
  entries: boolean;
  exits: boolean;
  partials: boolean;
  priceAlerts: boolean;
  macroAlerts: boolean;
  fundingAlerts: boolean;
  regimeAlerts: boolean;
  watchdogAlerts: boolean;
  quietHoursEnabled: boolean;
  quietStartUtc: number;
  quietEndUtc: number;
}

export interface ShadowStrategySnapshot {
  strategyName: string;
  equity: number;
  initialCapital: number;
  netReturnPct: number;
  maxDrawdownPct: number;
  tradeCount: number;
  winCount: number;
  winRatePct: number;
  openPositionsCount: number;
  lastUpdatedAt: number;
}

export interface EdgeAttributionBucket {
  key: string;
  label: string;
  trades: number;
  wins: number;
  winRatePct: number;
  netPnlUsdt: number;
  avgR: number;
  profitFactor: number;
}

export interface EdgeAttribution {
  sampleSize: number;
  bySession: EdgeAttributionBucket[];
  byDayOfWeek: EdgeAttributionBucket[];
  byHourUtc: Array<{ hour: number; trades: number; netPnlUsdt: number; winRatePct: number }>;
  byStrategy: EdgeAttributionBucket[];
  byTag: EdgeAttributionBucket[];
}

export interface SystemHealthInfo {
  ok: boolean;
  version: string;
  uptimeSec: number;
  wsConnected: boolean;
  wsLastTickAgoSec: number | null;
  memRssMb: number;
  activeProfiles: number;
}

export interface TradeAutopsySummary {
  sampleSize: number;
  avgMfeR: number;
  avgMaeR: number;
  captureEfficiencyPct: number;
  lossesThatWereGreenPct: number;
  avgHoldHours: number;
  insights: {
    en: string[];
    pt: string[];
  };
}

export interface MonteCarloResult {
  runs: number;
  sampleSize: number;
  initialCapital: number;
  p5ReturnPct: number;
  medianReturnPct: number;
  p95ReturnPct: number;
  p95MaxDdPct: number;
  probPositivePct: number;
  probKillSwitchPct: number;
  percentileCurves: {
    p5: number[];
    median: number[];
    p95: number[];
  };
}

export interface WalkForwardResult {
  splitRatio: number;
  inSample: BacktestResponse["metrics"];
  outOfSample: BacktestResponse["metrics"];
  robustnessRatio: number;
  verdict: "PASS" | "WARN" | "FAIL";
}

export interface MonteCarloResponse {
  ok: boolean;
  source: "live" | "backtest";
  monteCarlo: MonteCarloResult;
  walkForward: WalkForwardResult | null;
}

export interface CorrelationMatrixResult {
  symbols: string[];
  matrix: number[][];
  highPairs: Array<{ a: string; b: string; corr: number }>;
  barsUsed: number;
}

export interface AutoOptimizeRecommendation {
  symbol: string;
  bestStrategy: string;
  timeframe: string;
  netReturnPct: number;
  winRatePct: number;
  sortinoRatio: number;
  maxDrawdownPct: number;
  tradeCount: number;
}

export interface AutoOptimizeResponse {
  ok: boolean;
  days: number;
  applied: boolean;
  recommendations: AutoOptimizeRecommendation[];
  symbolStrategies: Record<string, string>;
}

export interface MacroEvent {
  id: string;
  title: string;
  country: "US" | string;
  impact: "HIGH" | "MEDIUM";
  timestamp: number;
  source: "schedule" | "live";
}

export interface MacroStatus {
  inBlackout: boolean;
  blackoutReason: string;
  guardMinutes: number;
  activeEvent: MacroEvent | null;
  nextEvent: MacroEvent | null;
  minutesToNext: number | null;
  upcoming: MacroEvent[];
  updatedAt: number;
}

export interface StrategyCompareRow {
  strategyName: string;
  timeframe: string;
  description: string;
  netReturnPct: number;
  winRatePct: number;
  profitFactor: number;
  sharpeRatio: number;
  sortinoRatio: number;
  maxDrawdownPct: number;
  tradeCount: number;
  expectancyR: number;
}

export interface StrategyCompareResponse {
  ok: boolean;
  days: number;
  symbols: string[];
  rows: StrategyCompareRow[];
  generatedAt: number;
}

export interface DeskReport {
  symbol: string;
  updatedAt: number;
  price: number;
  regime: "TRENDING" | "RANGING" | "HIGH_VOL" | string;
  adx: number;
  trendDir: "UP" | "DOWN" | "FLAT" | string;
  verdict: "GO" | "GO_SMALLER" | "NO_GO";
  confidence: number;
  entry: number;
  stopLoss: number;
  target1: number;
  target2: number;
  rrRatio: number;
  bullPoints: string[];
  bearPoints: string[];
  judgeNote: string;
}

export interface DeskResponse {
  ok: boolean;
  updatedAt: number;
  reports: DeskReport[];
}

export interface PriceAlert {
  id: string;
  symbol: string;
  direction: "above" | "below";
  targetPrice: number;
  note?: string;
  createdAt: number;
  triggeredAt?: number;
  triggeredPrice?: number;
}

export interface NewsItem {
  id: string;
  title: string;
  summary: string;
  url: string;
  imageUrl?: string;
  source: string;
  category: "crypto" | "metals" | "indices" | "macro";
  publishedAt: number;
  impact: "high" | "relevant" | "market";
  score: number;
  matchedSymbols: string[];
  openPositionMatches: string[];
  isMacro: boolean;
  reasonTag: string;
}

export interface NewsResponse {
  ok: boolean;
  updatedAt: number;
  planSummary: {
    strategyName: string;
    symbols: string[];
    openSymbols: string[];
  };
  items: NewsItem[];
}

export interface BacktestResponse {
  ok: boolean;
  symbol: string;
  strategyName: string;
  interval: string;
  days: number;
  metrics: {
    symbolOrPortfolio: string;
    strategy: string;
    startDate: string;
    endDate: string;
    barsCount: number;
    initialCapital: number;
    finalEquity: number;
    netProfitUsdt: number;
    netReturnPct: number;
    maxDrawdownPct: number;
    tradeCount: number;
    winRatePct: number;
    profitFactor: number;
    sortinoRatio?: number;
    sharpeRatio?: number;
    calmarRatio?: number;
    expectancyR?: number;
    qualityChecklist?: Array<{
      id: string;
      label: string;
      status: "pass" | "warn" | "fail";
      detail: string;
    }>;
    buyAndHoldReturnPct?: number;
  };
  equityCurve: Array<{ timestamp: number; equity: number; drawdownPct: number }>;
}

export interface PreflightResponse {
  ok: boolean;
  mexc: {
    authenticated: boolean;
    accountAssetsOk: boolean;
    usdtAvailable: number;
    usdcAvailable: number;
    futuresFeeTierMessage: string;
    orderEndpointNote: string;
    errors: string[];
  };
  checks: Array<{
    id: string;
    status: "ok" | "warn" | "bad";
    label: string;
    detail: string;
  }>;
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
  minimizeToTray?: boolean;
  soundMuted?: boolean;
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
  sseConnected?: boolean;
  cloudError: string;
  snapshot: CloudSnapshot | null;
  updater: UpdateState;
}
