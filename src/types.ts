export type Side = "LONG" | "SHORT";

export type AssetClass = "crypto" | "tradfi";

export type RiskCluster = "crypto" | "indices" | "metals" | "other";

export interface Candle {
  /** Candle open timestamp in milliseconds (UTC) */
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface FundingRateRecord {
  timestamp: number;
  fundingRate: number;
}

export interface ContractSpec {
  symbol: string;
  assetClass: AssetClass;
  contractSize: number;
  priceUnit: number;
  volUnit: number;
  minVol: number;
  maxLeverage: number;
  exchangeMakerFee: number;
  exchangeTakerFee: number;
}

export interface Signal {
  symbol: string;
  side: Side;
  strategy: string;
  reason: string;
  /** Signal candle close price */
  signalPrice: number;
  /** Stop loss distance in price units (e.g. k * ATR) */
  slDistance: number;
  /** Take profit distance in price units (e.g. R * slDistance) */
  tpDistance: number;
  /** Suggested stop loss price based on signal candle close */
  stopLoss: number;
  /** Suggested take profit price based on signal candle close (0 = uncapped trailing stop) */
  takeProfit: number;
  /** Optional ATR multiplier for Chandelier trailing stop (when set, trails SL with trend) */
  trailingAtrMult?: number;
  /** ATR value at signal bar */
  atr: number;
  /** Signal bar timestamp (ms) */
  timestamp: number;
}

export interface Position {
  id: string;
  symbol: string;
  side: Side;
  strategy: string;
  entryTime: number;
  entryPrice: number;
  /** Position quantity in base units (e.g. BTC, ETH, XAU oz) */
  quantity: number;
  /** Notional value at entry in USDT */
  notional: number;
  /** Isolated margin allocated in USDT */
  marginUsed: number;
  /** Effective leverage applied (<= maxLeverage) */
  leverage: number;
  stopLoss: number;
  takeProfit: number;
  /** Optional Chandelier trailing distance in price units (0 = disabled) */
  trailingDist?: number;
  t1Price?: number;
  t1Hit?: boolean;
  originalQuantity?: number;
  partialRealizedPnlUsdt?: number;
  effectiveTakerFeeRate?: number;
  mfePrice?: number;
  maePrice?: number;
  mfeR?: number;
  maeR?: number;
  liquidationPrice?: number;
  /** Best favorable price seen since entry (for trailing stop) */
  bestPrice?: number;
  initialRiskUsdt: number;
  entryFeeUsdt: number;
  fundingPaidUsdt: number;
  lastFundingTime: number;
  reason: string;
}

export interface ClosedTrade {
  id: string;
  symbol: string;
  side: Side;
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
  exitReason: "STOP_LOSS" | "TAKE_PROFIT" | "SIGNAL_EXIT" | "KILL_SWITCH" | "MANUAL_CLOSE" | "TIME_STOP" | "END_OF_DATA";
  grossPnlUsdt: number;
  feesUsdt: number;
  fundingUsdt: number;
  netPnlUsdt: number;
  rMultiple: number;
  returnOnEquityPct: number;
  mfeR?: number;
  maeR?: number;
}

export interface RiskConfig {
  initialCapital: number;
  riskPerTradePct: number;
  maxLeverage: number;
  maxConcurrentPositions: number;
  /** Max simultaneous open positions allowed in the same correlated cluster (e.g. 1 = never hold BTC+ETH or NAS100+SPX500 together) */
  maxPositionsPerCluster?: number;
  drawdownThrottlePct: number;
  maxDrawdownKillPct: number;
  /** Optional daily max loss percentage (0 = disabled); blocks new entries for the rest of the UTC day once reached */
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
}

export type AiProviderType = "gemini" | "openai_compat";
export type AiCopilotMode = "off" | "analyst" | "veto_and_size" | "autopilot";

export interface AiProviderConfig {
  provider: AiProviderType;
  mode: AiCopilotMode;
  model: string;
  baseUrl?: string;
  apiKey: string;
}

export interface AiPublicConfig {
  provider: AiProviderType;
  mode: AiCopilotMode;
  model: string;
  baseUrl?: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
}

export interface AiSuggestedAction {
  id: string;
  label: string;
  kind: "set_strategy" | "set_risk" | "open_trade" | "close_position" | "pause" | "resume" | "update_sl_tp";
  payload: Record<string, unknown>;
}

export interface AiChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  timestamp: number;
  suggestedActions?: AiSuggestedAction[];
}

export interface AiCopilotVerdict {
  decision: "APPROVE" | "REDUCE_50" | "VETO";
  confidence: number;
  reason: string;
  provider: string;
  fallback?: boolean;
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
  inSample: BacktestMetrics;
  outOfSample: BacktestMetrics;
  robustnessRatio: number;
  verdict: "PASS" | "WARN" | "FAIL";
}

export interface CorrelationMatrixResult {
  symbols: string[];
  matrix: number[][];
  highPairs: Array<{ a: string; b: string; corr: number }>;
  barsUsed: number;
}

export interface MacroEvent {
  id: string;
  title: string;
  country: "US";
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

export type MarketRegime = "TRENDING" | "RANGING" | "HIGH_VOL";
export type DeskVerdict = "GO" | "GO_SMALLER" | "NO_GO";

export interface DeskReport {
  symbol: string;
  updatedAt: number;
  price: number;
  regime: MarketRegime;
  adx: number;
  trendDir: "UP" | "DOWN" | "FLAT";
  verdict: DeskVerdict;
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

export interface TradingLawCheckResult {
  allowed: boolean;
  /** Position size multiplier in (0, 1]; 1.0 = full size. Never above 1. */
  sizeMultiplier: number;
  verdict: DeskVerdict;
  reasons: string[];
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

export interface BotConfig {
  instanceName: string;
  mode: "paper" | "live";
  symbols: string[];
  strategyName: string;
  risk: RiskConfig;
  telegramBotToken: string;
  telegramChatId: string;
  heartbeatSeconds: number;
  dbPath: string;
  mexcApiKey: string;
  mexcApiSecret: string;
}

export interface BacktestMetrics {
  symbolOrPortfolio: string;
  strategy: string;
  startDate: string;
  endDate: string;
  barsCount: number;
  initialCapital: number;
  finalEquity: number;
  netProfitUsdt: number;
  netReturnPct: number;
  cagrPct: number;
  maxDrawdownPct: number;
  maxDrawdownUsdt: number;
  tradeCount: number;
  winCount: number;
  lossCount: number;
  winRatePct: number;
  sortinoRatio: number;
  qualityChecklist?: Array<{ id: string; label: string; status: "pass" | "warn" | "fail"; detail: string }>;
  profitFactor: number;
  expectancyR: number;
  avgWinR: number;
  avgLossR: number;
  sharpeRatio: number;
  calmarRatio: number;
  totalFeesUsdt: number;
  totalFundingUsdt: number;
  killSwitchTriggered: boolean;
  buyAndHoldReturnPct?: number;
  buyAndHoldMaxDdPct?: number;
}
