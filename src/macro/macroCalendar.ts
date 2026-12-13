import type { MacroEvent, MacroStatus } from "../types.ts";

const CACHE_TTL_MS = 30 * 60_000;
const FF_FEED_URL = "https://nfs.faireconomy.media/ff_calendar_thisweek.json";

let cachedLive: { fetchedAt: number; events: MacroEvent[] } | null = null;

function adjustToBusinessDayUtc(year: number, month0: number, day: number): Date {
  const d = new Date(Date.UTC(year, month0, day));
  const dow = d.getUTCDay();
  if (dow === 6) d.setUTCDate(d.getUTCDate() + 2); // Sat -> Mon
  else if (dow === 0) d.setUTCDate(d.getUTCDate() + 1); // Sun -> Mon
  return d;
}

function nthWeekdayOfMonthUtc(year: number, month0: number, weekday: number, nth: number): Date {
  const first = new Date(Date.UTC(year, month0, 1));
  const offset = (weekday - first.getUTCDay() + 7) % 7;
  return new Date(Date.UTC(year, month0, 1 + offset + (nth - 1) * 7));
}

function lastWeekdayOfMonthUtc(year: number, month0: number, weekday: number): Date {
  const lastDay = new Date(Date.UTC(year, month0 + 1, 0));
  const diff = (lastDay.getUTCDay() - weekday + 7) % 7;
  return new Date(Date.UTC(year, month0 + 1, lastDay.getUTCDate() - diff));
}

function withUtcTime(base: Date, hour: number, minute: number): number {
  return Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate(), hour, minute, 0, 0);
}

/** Deterministic high-impact US macro schedule (NFP, CPI, PPI, PCE, FOMC) for current & next UTC month. */
export function buildDeterministicMacroSchedule(nowMs = Date.now()): MacroEvent[] {
  const base = new Date(nowMs);
  const events: MacroEvent[] = [];

  for (let mOffset = 0; mOffset <= 1; mOffset++) {
    const ref = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + mOffset, 1));
    const y = ref.getUTCFullYear();
    const m = ref.getUTCMonth();
    const ym = `${y}-${String(m + 1).padStart(2, "0")}`;

    // NFP: 1st Friday 13:30 UTC
    const nfpTs = withUtcTime(nthWeekdayOfMonthUtc(y, m, 5, 1), 13, 30);
    events.push({
      id: `nfp-${ym}`,
      title: "US Non-Farm Payrolls (NFP)",
      country: "US",
      impact: "HIGH",
      timestamp: nfpTs,
      source: "schedule",
    });

    // CPI: ~13th 13:30 UTC (business day adjusted)
    const cpiDate = adjustToBusinessDayUtc(y, m, 13);
    events.push({
      id: `cpi-${ym}`,
      title: "US CPI Inflation (YoY / MoM)",
      country: "US",
      impact: "HIGH",
      timestamp: withUtcTime(cpiDate, 13, 30),
      source: "schedule",
    });

    // PPI: ~14th 13:30 UTC (next business day if same as CPI or weekend)
    let ppiDate = adjustToBusinessDayUtc(y, m, 14);
    if (ppiDate.getUTCDate() <= cpiDate.getUTCDate()) {
      ppiDate = adjustToBusinessDayUtc(y, m, cpiDate.getUTCDate() + 1);
    }
    events.push({
      id: `ppi-${ym}`,
      title: "US Producer Price Index (PPI)",
      country: "US",
      impact: "HIGH",
      timestamp: withUtcTime(ppiDate, 13, 30),
      source: "schedule",
    });

    // FOMC: 3rd Wednesday 19:00 UTC
    events.push({
      id: `fomc-${ym}`,
      title: "FOMC Rate Decision & Statement",
      country: "US",
      impact: "HIGH",
      timestamp: withUtcTime(nthWeekdayOfMonthUtc(y, m, 3, 3), 19, 0),
      source: "schedule",
    });

    // Core PCE: last Friday 13:30 UTC
    events.push({
      id: `pce-${ym}`,
      title: "US Core PCE Price Index",
      country: "US",
      impact: "HIGH",
      timestamp: withUtcTime(lastWeekdayOfMonthUtc(y, m, 5), 13, 30),
      source: "schedule",
    });
  }

  return events.sort((a, b) => a.timestamp - b.timestamp);
}

interface FeedItem {
  title?: unknown;
  country?: unknown;
  date?: unknown;
  impact?: unknown;
}

async function fetchLiveMacroFeed(
  fetchImpl: typeof fetch = fetch
): Promise<MacroEvent[]> {
  try {
    const res = await fetchImpl(FF_FEED_URL, {
      headers: { "User-Agent": "mexc-quant-bot/3.3", Accept: "application/json" },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return [];
    const data: unknown = await res.json();
    if (!Array.isArray(data)) return [];
    const out: MacroEvent[] = [];
    for (const raw of data as FeedItem[]) {
      const country = String(raw.country ?? "").toUpperCase();
      const impact = String(raw.impact ?? "").toUpperCase();
      const title = String(raw.title ?? "").trim();
      const ts = Date.parse(String(raw.date ?? ""));
      if (country !== "USD" || impact !== "HIGH" || !title || !Number.isFinite(ts)) continue;
      out.push({
        id: `live-${ts}-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 28)}`,
        title,
        country: "US",
        impact: "HIGH",
        timestamp: ts,
        source: "live",
      });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Returns sorted HIGH-impact US macro events combining deterministic schedule
 * and cached live economic feed (5s timeout, 30m cache, resilient fallback).
 */
export async function getMacroCalendar(
  nowMs = Date.now(),
  forceRefresh = false,
  fetchImpl?: typeof fetch
): Promise<MacroEvent[]> {
  const deterministic = buildDeterministicMacroSchedule(nowMs);
  let liveEvents: MacroEvent[] = [];

  if (!forceRefresh && cachedLive && nowMs - cachedLive.fetchedAt < CACHE_TTL_MS) {
    liveEvents = cachedLive.events;
  } else {
    liveEvents = await fetchLiveMacroFeed(fetchImpl);
    cachedLive = { fetchedAt: nowMs, events: liveEvents };
  }

  // Merge: keep live events and deterministic schedule items not duplicated within 12h of same type
  const merged: MacroEvent[] = [...liveEvents];
  for (const det of deterministic) {
    const detKey = det.id.split("-")[0] ?? "";
    const dup = liveEvents.some(
      (lv) =>
        Math.abs(lv.timestamp - det.timestamp) < 12 * 3_600_000 &&
        (detKey === "" || lv.title.toLowerCase().includes(detKey))
    );
    if (!dup) merged.push(det);
  }

  return merged.sort((a, b) => a.timestamp - b.timestamp);
}

/** Evaluates whether `nowMs` falls within `±guardMinutes` of any HIGH-impact macro release. */
export function evaluateMacroBlackout(
  events: MacroEvent[],
  nowMs = Date.now(),
  guardMinutes = 30
): MacroStatus {
  const safeGuard = Math.max(1, Math.min(180, guardMinutes));
  const guardMs = safeGuard * 60_000;
  const sorted = [...events].sort((a, b) => a.timestamp - b.timestamp);

  const activeEvent =
    sorted.find((e) => Math.abs(e.timestamp - nowMs) <= guardMs) ?? null;
  const upcoming = sorted.filter((e) => e.timestamp >= nowMs - guardMs).slice(0, 10);
  const nextEvent = sorted.find((e) => e.timestamp >= nowMs) ?? activeEvent;
  const minutesToNext = nextEvent ? Math.round((nextEvent.timestamp - nowMs) / 60_000) : null;

  return {
    inBlackout: Boolean(activeEvent),
    blackoutReason: activeEvent
      ? `Blackout Macro: ${activeEvent.title} (±${safeGuard}m)`
      : "",
    guardMinutes: safeGuard,
    activeEvent,
    nextEvent,
    minutesToNext,
    upcoming,
    updatedAt: nowMs,
  };
}
