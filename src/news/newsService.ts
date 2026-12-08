import crypto from "node:crypto";

export type NewsCategory = "crypto" | "metals" | "indices" | "macro";
export type NewsImpact = "high" | "relevant" | "market";

export interface RawNewsItem {
  id: string;
  title: string;
  summary: string;
  url: string;
  imageUrl?: string;
  source: string;
  category: NewsCategory;
  publishedAt: number;
}

export interface NewsPlanInput {
  symbols: string[];
  openSymbols: string[];
  strategyName: string;
  riskPerTradePct: number;
  maxLeverage: number;
}

export interface ScoredNewsItem extends RawNewsItem {
  impact: NewsImpact;
  score: number;
  matchedSymbols: string[];
  openPositionMatches: string[];
  isMacro: boolean;
  reasonTag: string;
}

interface FeedDef {
  source: string;
  url: string;
  category: NewsCategory;
}

const RSS_FEEDS: FeedDef[] = [
  {
    source: "CoinDesk",
    url: "https://www.coindesk.com/arc/outboundfeeds/rss/",
    category: "crypto",
  },
  {
    source: "Cointelegraph",
    url: "https://cointelegraph.com/rss",
    category: "crypto",
  },
  {
    source: "MarketWatch",
    url: "https://feeds.marketwatch.com/marketwatch/topstories/",
    category: "macro",
  },
  {
    source: "Investing Markets",
    url: "https://www.investing.com/rss/news_285.rss",
    category: "macro",
  },
  {
    source: "Investing Commodities",
    url: "https://www.investing.com/rss/news_14.rss",
    category: "metals",
  },
  {
    source: "Investing Equities",
    url: "https://www.investing.com/rss/news_25.rss",
    category: "indices",
  },
];

const SYMBOL_RULES: Array<{ symbol: string; re: RegExp }> = [
  {
    symbol: "BTC_USDT",
    re: /\b(bitcoin|btc|satoshi|halving|ibit|microstrategy|spot bitcoin)\b/i,
  },
  {
    symbol: "ETH_USDT",
    re: /\b(ethereum|eth|ether|vitalik|layer[- ]?2|staking|defi)\b/i,
  },
  {
    symbol: "SOL_USDT",
    re: /\b(solana|sol|jupiter|phantom|raydium)\b/i,
  },
  {
    symbol: "XAU_USDT",
    re: /\b(gold|xau|bullion|precious metal|safe[- ]?haven|silver|commodity|commodities)\b/i,
  },
  {
    symbol: "NAS100_USDT",
    re: /\b(nasdaq|nas100|qqq|tech stocks|nvidia|nvda|apple|microsoft|semiconductor|big tech|ai stocks)\b/i,
  },
  {
    symbol: "SPX500_USDT",
    re: /(?:s&p\s?500|\bsp500\b|\bspx\b|\bspy\b|wall street|u\.?s\.?\s+stocks|\bequities\b|dow jones|\bearnings\b)/i,
  },
];

const MACRO_RE =
  /\b(federal reserve|the fed|fomc|powell|interest rate|rate cut|rate hike|inflation|cpi|pce|payroll|nfp|tariff|treasury yield|dollar index|dxy|recession|liquidation|volatility)\b/i;

const CACHE_TTL_MS = 8 * 60_000;
let cachedRawItems: RawNewsItem[] = [];
let cachedAt = 0;
let inFlightFetch: Promise<RawNewsItem[]> | null = null;

function decodeEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function cleanText(raw: string, maxLen: number): string {
  const decoded = decodeEntities(raw);
  const stripped = decoded
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (stripped.length <= maxLen) return stripped;
  return `${stripped.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
}

function extractTag(block: string, tagNames: string[]): string {
  for (const tag of tagNames) {
    const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i");
    const m = block.match(re);
    if (m && m[1]) return m[1].trim();
  }
  return "";
}

function extractAtomLink(block: string): string {
  const attrHref =
    block.match(/<link[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["'][^>]*\/?>/i)?.[1] ||
    block.match(/<link[^>]*href=["']([^"']+)["'][^>]*\/?>/i)?.[1];
  if (attrHref) return decodeEntities(attrHref.trim());
  return decodeEntities(extractTag(block, ["link"])).trim();
}

function sanitizeImageUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = decodeEntities(raw).trim();
  if (!cleaned.startsWith("https://") && !cleaned.startsWith("http://")) return undefined;
  if (/pixel|doubleclick|feedburner|1x1|\.gif($|\?)/i.test(cleaned)) return undefined;
  return cleaned;
}

function extractImageUrl(block: string): string | undefined {
  const mediaMatches = Array.from(block.matchAll(/<media:content\b([^>]*)>/gi));
  for (const m of mediaMatches) {
    const attrs = m[1] || "";
    const url = attrs.match(/\burl=["']([^"']+)["']/i)?.[1];
    const medium = attrs.match(/\bmedium=["']([^"']+)["']/i)?.[1];
    if (url && (!medium || medium.toLowerCase() === "image")) {
      const valid = sanitizeImageUrl(url);
      if (valid) return valid;
    }
  }

  const thumbUrl = block.match(/<media:thumbnail\b[^>]*\burl=["']([^"']+)["']/i)?.[1];
  const validThumb = sanitizeImageUrl(thumbUrl);
  if (validThumb) return validThumb;

  const encMatches = Array.from(block.matchAll(/<enclosure\b([^>]*)>/gi));
  for (const m of encMatches) {
    const attrs = m[1] || "";
    const url = attrs.match(/\burl=["']([^"']+)["']/i)?.[1];
    const encType = attrs.match(/\btype=["']([^"']+)["']/i)?.[1];
    if (url && (!encType || /image/i.test(encType))) {
      const valid = sanitizeImageUrl(url);
      if (valid) return valid;
    }
  }

  const decoded = decodeEntities(block);
  const imgUrl = decoded.match(/<img\b[^>]*\bsrc=["']([^"']+)["']/i)?.[1];
  return sanitizeImageUrl(imgUrl);
}

export function parseRssXml(
  xml: string,
  sourceName: string,
  defaultCategory: NewsCategory
): RawNewsItem[] {
  const items: RawNewsItem[] = [];
  if (!xml) return items;

  const matches = [
    ...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi),
    ...xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi),
  ];

  for (const m of matches) {
    const block = m[1] || "";
    const title = cleanText(extractTag(block, ["title"]), 180);
    if (!title) continue;

    const url = extractAtomLink(block);
    if (!url.startsWith("https://") && !url.startsWith("http://")) continue;

    const imageUrl = extractImageUrl(block);
    const rawDesc = extractTag(block, ["description", "summary", "content:encoded", "content"]);
    const summary = cleanText(rawDesc, 220);

    const dateStr = cleanText(
      extractTag(block, ["pubDate", "published", "updated", "dc:date"]),
      64
    );
    const parsedTs = dateStr ? Date.parse(dateStr) : NaN;
    const publishedAt = Number.isFinite(parsedTs) && parsedTs > 0 ? parsedTs : Date.now();

    const hash = crypto
      .createHash("sha1")
      .update(`${sourceName}|${title}|${url}`)
      .digest("hex")
      .slice(0, 12);

    items.push({
      id: `nw-${hash}`,
      title,
      summary,
      url,
      ...(imageUrl ? { imageUrl } : {}),
      source: sourceName,
      category: defaultCategory,
      publishedAt,
    });
    if (items.length >= 25) break;
  }

  return items;
}

export function scoreNewsForPlan(
  items: RawNewsItem[],
  plan: NewsPlanInput,
  nowMs = Date.now()
): ScoredNewsItem[] {
  const planSet = new Set(plan.symbols.map((s) => s.toUpperCase()));
  const openSet = new Set(plan.openSymbols.map((s) => s.toUpperCase()));
  const dedup = new Map<string, ScoredNewsItem>();

  for (const item of items) {
    const normTitle = item.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (!normTitle || dedup.has(normTitle)) continue;

    const corpus = `${item.title} ${item.summary}`;
    const matchedAll: string[] = [];
    for (const rule of SYMBOL_RULES) {
      if (rule.re.test(corpus)) {
        matchedAll.push(rule.symbol);
      }
    }

    const isMacro = MACRO_RE.test(corpus);
    const openPositionMatches = matchedAll.filter((s) => openSet.has(s));
    const planMatches = matchedAll.filter((s) => planSet.has(s));

    let score = 0;
    for (const s of matchedAll) {
      if (openSet.has(s)) score += 50;
      else if (planSet.has(s)) score += 30;
      else score += 6;
    }

    if (isMacro && planSet.size > 0) {
      score += 20;
    }

    const ageHours = Math.max(0, (nowMs - item.publishedAt) / 3_600_000);
    if (ageHours < 2) score += 12;
    else if (ageHours < 6) score += 6;
    else if (ageHours < 24) score += 2;

    const impact: NewsImpact =
      score >= 45 ? "high" : score >= 20 ? "relevant" : "market";

    const shortList = (arr: string[]) =>
      arr.map((s) => s.replace("_USDT", "").replace("_USDC", "")).join(", ");

    let reasonTag = "General market & futures watch";
    if (openPositionMatches.length > 0) {
      reasonTag = `Open position: ${shortList(openPositionMatches)}`;
    } else if (planMatches.length > 0) {
      reasonTag = `Active plan: ${shortList(planMatches)}`;
    } else if (isMacro) {
      reasonTag = "Macro catalyst (Fed / Rates / Volatility)";
    }

    dedup.set(normTitle, {
      ...item,
      impact,
      score,
      matchedSymbols: matchedAll,
      openPositionMatches,
      isMacro,
      reasonTag,
    });
  }

  const tierRank: Record<NewsImpact, number> = { high: 3, relevant: 2, market: 1 };
  return Array.from(dedup.values())
    .sort((a, b) => {
      if (tierRank[b.impact] !== tierRank[a.impact]) {
        return tierRank[b.impact] - tierRank[a.impact];
      }
      if (b.score !== a.score) return b.score - a.score;
      return b.publishedAt - a.publishedAt;
    })
    .slice(0, 40);
}

async function fetchAllFeeds(): Promise<RawNewsItem[]> {
  const results = await Promise.allSettled(
    RSS_FEEDS.map(async (feed) => {
      const res = await fetch(feed.url, {
        headers: {
          "User-Agent": "MEXC-Quant-NewsReader/3.0 (+https://github.com/radpower/mexc-quant)",
          Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml",
        },
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} from ${feed.source}`);
      const xml = await res.text();
      return parseRssXml(xml, feed.source, feed.category);
    })
  );

  const combined: RawNewsItem[] = [];
  for (const r of results) {
    if (r.status === "fulfilled") {
      combined.push(...r.value);
    }
  }
  return combined;
}

export async function getPersonalizedNews(
  plan: NewsPlanInput,
  forceRefresh = false
): Promise<{ updatedAt: number; items: ScoredNewsItem[] }> {
  const now = Date.now();
  const stale = now - cachedAt > CACHE_TTL_MS || cachedRawItems.length === 0;

  if (forceRefresh || stale) {
    if (!inFlightFetch) {
      inFlightFetch = fetchAllFeeds()
        .then((fresh) => {
          if (fresh.length > 0) {
            cachedRawItems = fresh;
            cachedAt = Date.now();
          }
          return cachedRawItems;
        })
        .finally(() => {
          inFlightFetch = null;
        });
    }
    await inFlightFetch;
  }

  return {
    updatedAt: cachedAt || now,
    items: scoreNewsForPlan(cachedRawItems, plan, now),
  };
}
