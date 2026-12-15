import fs from "node:fs";
import path from "node:path";
import type { AssetClass, BotConfig, NotificationPrefs, RiskCluster } from "./types.ts";

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  entries: true,
  exits: true,
  partials: true,
  priceAlerts: true,
  macroAlerts: true,
  fundingAlerts: true,
  regimeAlerts: false,
  watchdogAlerts: true,
  quietHoursEnabled: false,
  quietStartUtc: 23,
  quietEndUtc: 7,
};

export const ALLOWED_SYMBOLS = [
  "BTC_USDT",
  "ETH_USDT",
  "SOL_USDT",
  "XAU_USDT",
  "NAS100_USDT",
  "SPX500_USDT",
] as const;

export const DEFAULT_RISK_CONFIG = {
  initialCapital: 1000,
  riskPerTradePct: 1.0,
  maxLeverage: 3,
  maxConcurrentPositions: 3,
  maxPositionsPerCluster: 1,
  drawdownThrottlePct: 15.0,
  maxDrawdownKillPct: 20.0,
  takerFeeRate: 0.0002,
  slippageRate: 0.0001,
  defaultFundingRate8h: 0.0001,
  tradfiWeekendFilter: true,
  maxAllowedSpreadPct: 0.15,
  feeMode: "mexc_auto" as "mexc_auto" | "conservative" | "manual",
  lossStreakCoolOff: true,
  maxConsecutiveLosses: 3,
  coolOffMinutes: 45,
  symbolCooldownMinutes: 15,
  sizingMode: "fixed" as "fixed" | "vol_scaled" | "quarter_kelly",
  macroBlackoutGuard: true,
  macroBlackoutMinutes: 30,
  orderExecutionMode: "taker_market" as "taker_market" | "maker_post_only",
  liveMaxOrderUsdt: 50,
  dailyReportEnabled: true,
  timeStopHours: 0,
  extremeFundingAlertPct: 0.05,
};

const TRADFI_PREFIXES = ["XAU", "XAG", "NAS100", "SPX500", "US30", "UK100", "OIL", "EUR", "GBP", "JPY"];
const METALS_PREFIXES = ["XAU", "XAG", "GOLD("];
const INDICES_PREFIXES = ["NAS100", "SPX500", "US30", "UK100", "DE40", "JP225"];

export function classifyAsset(symbol: string): AssetClass {
  const upper = symbol.toUpperCase();
  if (upper.includes("STOCK")) return "tradfi";
  for (const prefix of TRADFI_PREFIXES) {
    if (upper.startsWith(`${prefix}_`) || upper.startsWith(`GOLD(`)) {
      return "tradfi";
    }
  }
  return "crypto";
}

export function classifyCluster(symbol: string): RiskCluster {
  const upper = symbol.toUpperCase();
  for (const p of METALS_PREFIXES) {
    if (upper.startsWith(`${p}_`) || upper.startsWith(p)) return "metals";
  }
  for (const p of INDICES_PREFIXES) {
    if (upper.startsWith(`${p}_`) || upper.includes("STOCK")) return "indices";
  }
  if (classifyAsset(upper) === "crypto") return "crypto";
  return "other";
}

function parseEnvFile(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) return {};
  const content = fs.readFileSync(filePath, "utf8");
  const env: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let val = line.slice(eqIndex + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    env[key] = val;
  }
  return env;
}

function num(val: string | undefined, fallback: number): number {
  if (val === undefined || val === "") return fallback;
  const parsed = Number(val);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function bool(val: string | undefined, fallback: boolean): boolean {
  if (val === undefined || val === "") return fallback;
  return val.toLowerCase() === "true" || val === "1";
}

export function loadConfig(envFilePath = ".env"): BotConfig {
  const resolved = path.resolve(process.cwd(), envFilePath);
  const fileEnv = parseEnvFile(resolved);
  const get = (key: string): string | undefined => process.env[key] ?? fileEnv[key];

  const symbolsRaw = get("SYMBOLS") || "BTC_USDT,ETH_USDT,XAU_USDT,NAS100_USDT";
  const symbols = symbolsRaw
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);

  const modeRaw = (get("BOT_MODE") || "paper").toLowerCase();
  const mode = modeRaw === "live" ? "live" : "paper";

  const maxLeverage = Math.min(Math.max(num(get("MAX_LEVERAGE"), 3), 1), 50);

  return {
    instanceName: get("BOT_INSTANCE_NAME") || "friend-paper",
    mode,
    symbols,
    strategyName: get("STRATEGY_NAME") || "turtle_4h_trend",
    risk: {
      initialCapital: num(get("INITIAL_CAPITAL"), DEFAULT_RISK_CONFIG.initialCapital),
      riskPerTradePct: num(get("RISK_PER_TRADE_PCT"), DEFAULT_RISK_CONFIG.riskPerTradePct),
      maxLeverage,
      maxConcurrentPositions: Math.max(
        1,
        Math.floor(num(get("MAX_CONCURRENT_POSITIONS"), DEFAULT_RISK_CONFIG.maxConcurrentPositions))
      ),
      maxPositionsPerCluster: Math.max(
        1,
        Math.floor(num(get("MAX_POSITIONS_PER_CLUSTER"), DEFAULT_RISK_CONFIG.maxPositionsPerCluster))
      ),
      drawdownThrottlePct: num(get("DRAWDOWN_THROTTLE_PCT"), DEFAULT_RISK_CONFIG.drawdownThrottlePct),
      maxDrawdownKillPct: num(get("MAX_DRAWDOWN_KILL_PCT"), DEFAULT_RISK_CONFIG.maxDrawdownKillPct),
      takerFeeRate: num(get("TAKER_FEE_RATE"), DEFAULT_RISK_CONFIG.takerFeeRate),
      slippageRate: num(get("SLIPPAGE_RATE"), DEFAULT_RISK_CONFIG.slippageRate),
      defaultFundingRate8h: num(get("DEFAULT_FUNDING_RATE_8H"), DEFAULT_RISK_CONFIG.defaultFundingRate8h),
      tradfiWeekendFilter: bool(get("TRADFI_WEEKEND_FILTER"), DEFAULT_RISK_CONFIG.tradfiWeekendFilter),
      maxAllowedSpreadPct: num(get("MAX_ALLOWED_SPREAD_PCT"), DEFAULT_RISK_CONFIG.maxAllowedSpreadPct),
      feeMode: DEFAULT_RISK_CONFIG.feeMode,
      lossStreakCoolOff: DEFAULT_RISK_CONFIG.lossStreakCoolOff,
      maxConsecutiveLosses: DEFAULT_RISK_CONFIG.maxConsecutiveLosses,
      coolOffMinutes: DEFAULT_RISK_CONFIG.coolOffMinutes,
      symbolCooldownMinutes: DEFAULT_RISK_CONFIG.symbolCooldownMinutes,
      sizingMode: DEFAULT_RISK_CONFIG.sizingMode,
      macroBlackoutGuard: bool(get("MACRO_BLACKOUT_GUARD"), DEFAULT_RISK_CONFIG.macroBlackoutGuard),
      macroBlackoutMinutes: Math.max(
        5,
        Math.floor(num(get("MACRO_BLACKOUT_MINUTES"), DEFAULT_RISK_CONFIG.macroBlackoutMinutes))
      ),
      orderExecutionMode:
        get("ORDER_EXECUTION_MODE") === "maker_post_only" ? "maker_post_only" : "taker_market",
      liveMaxOrderUsdt: Math.max(
        5,
        num(get("LIVE_MAX_ORDER_USDT"), DEFAULT_RISK_CONFIG.liveMaxOrderUsdt)
      ),
      dailyReportEnabled: bool(get("DAILY_REPORT_ENABLED"), DEFAULT_RISK_CONFIG.dailyReportEnabled),
      timeStopHours: Math.max(0, num(get("TIME_STOP_HOURS"), DEFAULT_RISK_CONFIG.timeStopHours)),
      extremeFundingAlertPct: Math.max(
        0,
        num(get("EXTREME_FUNDING_ALERT_PCT"), DEFAULT_RISK_CONFIG.extremeFundingAlertPct)
      ),
    },
    telegramBotToken: get("TELEGRAM_BOT_TOKEN") || "",
    telegramChatId: get("TELEGRAM_CHAT_ID") || "",
    heartbeatSeconds: Math.max(10, Math.floor(num(get("HEARTBEAT_SECONDS"), 30))),
    dbPath: get("DB_PATH") || "data/paper_friend.db",
    mexcApiKey: get("MEXC_API_KEY") || "",
    mexcApiSecret: get("MEXC_API_SECRET") || "",
  };
}
