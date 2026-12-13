import { esc, fmtRelativeSeconds, shortSym } from "../format.ts";
import { t } from "../i18n.ts";
import { state } from "../state.ts";
import type { CloudSnapshot, NewsItem } from "../types.ts";

function tickerChipsHtml(
  symbols: string[],
  openSet: Set<string>,
  activeSet: Set<string>
): string {
  return symbols
    .map((s) => {
      const cls = openSet.has(s)
        ? "news-ticker open"
        : activeSet.has(s)
        ? "news-ticker plan"
        : "news-ticker";
      return `<span class="${cls} mono">${esc(shortSym(s))}</span>`;
    })
    .join("");
}

function impactTagHtml(impact: NewsItem["impact"]): string {
  if (impact === "high") {
    return `<span class="news-tag high">${esc(t("news.impact.high"))}</span>`;
  }
  if (impact === "relevant") {
    return `<span class="news-tag relevant">${esc(t("news.impact.relevant"))}</span>`;
  }
  return `<span class="news-tag market">${esc(t("news.impact.market"))}</span>`;
}

function buildPlanGuidance(item: NewsItem, stratName: string): string {
  if (item.openPositionMatches.length > 0) {
    return t("news.planImpactOpen", {
      syms: item.openPositionMatches.map((s) => `${shortSym(s)}-PERP`).join(", "),
    });
  }
  if (item.matchedSymbols.length > 0) {
    return t("news.planImpactPlan", {
      syms: item.matchedSymbols.map(shortSym).join(", "),
      strat: stratName,
    });
  }
  return t("news.planImpactMacro");
}

function buildFooterTagHtml(item: NewsItem, activeSet: Set<string>): string {
  if (item.openPositionMatches.length > 0) {
    const syms = item.openPositionMatches.map((s) => `${shortSym(s)}-PERP`).join(", ");
    return `<span class="news-foot-tag open mono"><i class="news-dot"></i>${esc(t("news.openPosTag", { syms }))}</span>`;
  }
  if (item.matchedSymbols.some((s) => activeSet.has(s))) {
    return `<span class="news-foot-tag plan mono">${esc(t("news.planTickerTag"))}</span>`;
  }
  if (item.isMacro) {
    return `<span class="news-foot-tag mono">${esc(t("news.macroTag"))}</span>`;
  }
  return `<span class="news-foot-tag mono">${esc(t("news.reason.general"))}</span>`;
}

function renderHeroCard(
  item: NewsItem,
  stratName: string,
  openSet: Set<string>,
  activeSet: Set<string>
): string {
  const catCls = `news-cat-${item.category}`;
  const mediaImg = item.imageUrl
    ? `<img class="news-cover-img" src="${esc(item.imageUrl)}" alt="" loading="eager" referrerpolicy="no-referrer" />`
    : "";
  const tickers = tickerChipsHtml(item.matchedSymbols, openSet, activeSet);

  return `
    <article class="news-hero-card ${catCls}" data-open-url="${esc(item.url)}">
      <div class="news-hero-media">
        <div class="news-ambient" aria-hidden="true"></div>
        ${mediaImg}
      </div>
      <div class="news-hero-body">
        <div class="news-card-meta-row">
          ${impactTagHtml(item.impact)}
          <span class="news-source-line mono">${esc(item.source)} · ${esc(fmtRelativeSeconds(item.publishedAt))}</span>
        </div>

        <h2 class="news-hero-title">${esc(item.title)}</h2>
        ${item.summary ? `<p class="news-hero-summary">${esc(item.summary)}</p>` : ""}

        ${tickers ? `<div class="news-tickers-row">${tickers}</div>` : ""}

        <div class="news-plan-callout">
          <div class="news-callout-head mono">
            <span class="news-callout-bolt">⚡</span>
            <span>${esc(t("news.planImpactBox", { strat: stratName.toUpperCase() }))}</span>
          </div>
          <p class="news-callout-text">${esc(buildPlanGuidance(item, stratName))}</p>
        </div>

        <div class="news-hero-foot">
          ${buildFooterTagHtml(item, activeSet)}
          <span class="news-hero-cta">${esc(t("news.readMore"))}</span>
        </div>
      </div>
    </article>
  `;
}

function renderGridCard(
  item: NewsItem,
  openSet: Set<string>,
  activeSet: Set<string>
): string {
  const catCls = `news-cat-${item.category}`;
  const mediaImg = item.imageUrl
    ? `<img class="news-cover-img" src="${esc(item.imageUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`
    : "";
  const tickers = tickerChipsHtml(item.matchedSymbols, openSet, activeSet);

  return `
    <article class="news-grid-card ${catCls}" data-open-url="${esc(item.url)}">
      <div class="news-card-media">
        <div class="news-ambient" aria-hidden="true"></div>
        ${mediaImg}
        <div class="news-media-badge">${impactTagHtml(item.impact)}</div>
      </div>
      <div class="news-card-body">
        <div class="news-card-meta-row">
          <div class="news-tickers-row">${tickers}</div>
          <span class="news-source-line mono">${esc(item.source)} · ${esc(fmtRelativeSeconds(item.publishedAt))}</span>
        </div>
        <h3 class="news-grid-title">${esc(item.title)}</h3>
        ${item.summary ? `<p class="news-grid-summary">${esc(item.summary)}</p>` : ""}
        <div class="news-grid-foot">
          ${buildFooterTagHtml(item, activeSet)}
          <span class="news-card-link">${esc(t("news.readMore"))}</span>
        </div>
      </div>
    </article>
  `;
}

function fmtCountdown(mins: number | null): string {
  if (mins === null || !Number.isFinite(mins)) return "—";
  if (mins < 60) return `${Math.max(0, Math.round(mins))}m`;
  const h = Math.floor(mins / 60);
  const m = Math.round(mins % 60);
  if (h < 24) return `${h}h ${m}m`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}

function renderMacroStripHtml(snap: CloudSnapshot): string {
  const macro = state.macroData ?? snap.macroStatus ?? null;
  const guardOn = snap.config.risk.macroBlackoutGuard ?? true;
  const guardMin = macro?.guardMinutes ?? snap.config.risk.macroBlackoutMinutes ?? 30;
  const guardBadge = guardOn
    ? `<span class="badge badge-ok mono">${esc(t("macro.blackoutOn", { min: guardMin }))}</span>`
    : `<span class="badge mono">${esc(t("macro.blackoutOff"))}</span>`;

  let bodyHtml = "";
  if (state.macroLoading && !macro) {
    bodyHtml = `<div class="text-muted" style="font-size:12px;display:flex;align-items:center;gap:8px;"><span class="spinner"></span> ${esc(t("macro.loading"))}</div>`;
  } else if (state.macroError && !macro) {
    bodyHtml = `<div class="text-bad mono" style="font-size:11.5px;">${esc(state.macroError)}</div>`;
  } else if (!macro) {
    bodyHtml = `<div class="text-muted" style="font-size:12px;">${esc(t("macro.empty"))}</div>`;
  } else {
    const blackoutBanner = macro.inBlackout
      ? `<div class="macro-blackout-alert">
          <span class="badge badge-bad">${esc(t("macro.blackoutActive"))}</span>
          <span class="mono" style="font-size:12px;">${esc(macro.blackoutReason)}</span>
        </div>`
      : "";
    const nextLine = macro.nextEvent
      ? `<span class="mono text-warn" style="font-size:11.5px;">${esc(
          t("macro.nextIn", {
            title: macro.nextEvent.title,
            time: fmtCountdown(macro.minutesToNext),
          })
        )}</span>`
      : "";
    const upcomingPills = (macro.upcoming ?? [])
      .slice(0, 6)
      .map((ev) => {
        const dt = new Date(ev.timestamp);
        const dtStr = `${dt.toISOString().slice(5, 10)} ${dt.toISOString().slice(11, 16)}`;
        const impCls = ev.impact === "HIGH" ? "badge-bad" : "badge-warn";
        const impTxt = ev.impact === "HIGH" ? "HIGH" : "MED";
        return `
          <div class="macro-ev-pill">
            <span class="badge ${impCls}" style="font-size:9.5px;padding:1px 5px;">${impTxt}</span>
            <span style="font-weight:600;font-size:11.5px;">${esc(ev.title)}</span>
            <span class="mono text-faint" style="font-size:10.5px;">${esc(dtStr)}</span>
          </div>`;
      })
      .join("");
    bodyHtml = `
      ${blackoutBanner}
      ${nextLine ? `<div style="margin-bottom:8px;">${nextLine}</div>` : ""}
      <div class="macro-ev-list">
        ${upcomingPills || `<span class="text-muted" style="font-size:12px;">${esc(t("macro.empty"))}</span>`}
      </div>`;
  }

  return `
    <div id="macroStripCard" class="card macro-strip-card ${macro?.inBlackout ? "in-blackout" : ""}">
      <div class="macro-strip-head">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="card-title" style="font-size:13px;">${esc(t("macro.title"))}</span>
          ${guardBadge}
        </div>
        <button class="btn btn-sm" data-action="refreshMacro" ${state.macroLoading ? "disabled" : ""}>
          ${state.macroLoading ? `<span class="spinner"></span>` : `↻ ${esc(t("macro.refresh"))}`}
        </button>
      </div>
      ${bodyHtml}
    </div>`;
}

export function renderNewsHtml(snap: CloudSnapshot): string {
  const data = state.newsData;
  const openSet = new Set(snap.openPositionsWithMark.map((p) => p.symbol));
  const activeSyms = snap.config.symbols;
  const activeSet = new Set(activeSyms);
  const allItems = data?.items ?? [];

  const updatedRel = data?.updatedAt ? fmtRelativeSeconds(data.updatedAt) : "";
  const syncedLabel = updatedRel ? t("news.synced", { time: updatedRel }) : "";

  const planTickersHtml = activeSyms
    .map((sym) => {
      const cls = openSet.has(sym) ? "news-ticker open" : "news-ticker plan";
      return `<span class="${cls} mono">${esc(shortSym(sym))}</span>`;
    })
    .join("");

  const highCount = allItems.filter((i) => i.impact === "high").length;
  const relCount = allItems.filter((i) => i.impact === "relevant").length;
  const openMatchedCount = allItems.filter((i) => i.openPositionMatches.length > 0).length;

  const mainFilters = [
    { id: "all", label: `${t("news.filter.all")} (${allItems.length})` },
    { id: "high", label: `• ${t("news.filter.high")} (${highCount})` },
    { id: "relevant", label: `${t("news.filter.relevant")} (${relCount})` },
  ]
    .map(
      (f) =>
        `<button class="news-filter-btn ${state.newsFilter === f.id ? "active" : ""}" data-news-filter="${esc(f.id)}">${esc(f.label)}</button>`
    )
    .join("");

  const symFilters = activeSyms
    .map(
      (s) =>
        `<button class="news-filter-btn mono ${state.newsFilter === s ? "active" : ""}" data-news-filter="${esc(s)}">${esc(shortSym(s))}</button>`
    )
    .join("");

  let bodyHtml = "";
  if (state.newsLoading && !data) {
    bodyHtml = `<div class="card"><div class="candle-loading"><span class="spinner"></span> ${esc(t("news.loading"))}</div></div>`;
  } else if (state.newsError && !data) {
    bodyHtml = `
      <div class="card card-danger" style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
        <div class="card-title text-warn">${esc(state.newsError)}</div>
        <button class="btn btn-sm btn-primary" data-action="refreshNews">${esc(t("common.refresh"))}</button>
      </div>`;
  } else {
    const filtered = allItems.filter((item) => {
      if (state.newsFilter === "all") return true;
      if (state.newsFilter === "high") return item.impact === "high";
      if (state.newsFilter === "relevant") {
        return item.impact === "high" || item.impact === "relevant";
      }
      return item.matchedSymbols.includes(state.newsFilter);
    });

    if (filtered.length === 0) {
      bodyHtml = `<div class="card"><div class="feed-empty">${esc(t("news.empty"))}</div></div>`;
    } else {
      const heroItem =
        filtered.find((i) => i.impact === "high" && Boolean(i.imageUrl)) ??
        filtered.find((i) => Boolean(i.imageUrl)) ??
        filtered[0]!;
      const gridItems = filtered.filter((i) => i.id !== heroItem.id);

      bodyHtml = `
        ${renderHeroCard(heroItem, snap.config.strategyName, openSet, activeSet)}

        ${
          gridItems.length > 0
            ? `<div class="news-section-head">
                <h3 class="news-section-title">${esc(t("news.sectionTitle"))}</h3>
                <span class="mono text-faint" style="font-size:11.5px;">${esc(t("news.showingStories", { n: gridItems.length }))}</span>
              </div>
              <div class="news-grid">
                ${gridItems.map((it) => renderGridCard(it, openSet, activeSet)).join("")}
              </div>`
            : ""
        }
      `;
    }
  }

  return `
    <div id="newsRoot" class="news-shell">
      ${renderMacroStripHtml(snap)}
      <div class="news-radar-card">
        <div class="news-radar-top">
          <div class="news-radar-left">
            <span class="news-radar-kicker mono">${esc(t("news.radarLabel"))}</span>
            <span class="news-strat-pill mono"><i class="news-dot"></i>${esc(snap.config.strategyName)}</span>
            <span class="text-faint" style="font-size:11.5px;">${esc(t("news.activePlan"))}:</span>
            <div class="news-tickers-row">${planTickersHtml}</div>
          </div>
          <div class="news-radar-right">
            ${syncedLabel ? `<span class="mono text-faint" style="font-size:11px;">${esc(syncedLabel)}</span>` : ""}
            <button class="news-refresh-btn" data-action="refreshNews" ${state.newsLoading ? "disabled" : ""}>
              ${state.newsLoading ? `<span class="spinner"></span> ${esc(t("news.refreshing"))}` : `↻ ${esc(t("common.refresh"))}`}
            </button>
          </div>
        </div>

        <div class="news-radar-bottom">
          <div class="news-filter-strip">
            ${mainFilters}
            <span class="news-filter-sep"></span>
            ${symFilters}
          </div>
          <div class="news-matched-stat mono">
            <i class="news-dot"></i>
            <span>${esc(t("news.openMatched", { n: openMatchedCount }))}</span>
          </div>
        </div>
      </div>

      ${bodyHtml}
    </div>
  `;
}

export function patchNewsInPlace(snap: CloudSnapshot): boolean {
  const root = document.getElementById("newsRoot");
  if (!root || !root.parentElement) return false;
  root.parentElement.innerHTML = renderNewsHtml(snap);
  return true;
}
