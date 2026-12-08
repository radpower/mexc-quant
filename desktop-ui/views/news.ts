import { esc, fmtRelativeSeconds, shortSym } from "../format.ts";
import { t } from "../i18n.ts";
import { state } from "../state.ts";
import type { CloudSnapshot, NewsItem } from "../types.ts";

function buildReasonText(item: NewsItem): string {
  if (item.openPositionMatches.length > 0) {
    return t("news.reason.open", {
      syms: item.openPositionMatches.map(shortSym).join(", "),
    });
  }
  if (item.matchedSymbols.length > 0) {
    return t("news.reason.plan", {
      syms: item.matchedSymbols.map(shortSym).join(", "),
    });
  }
  if (item.isMacro) return t("news.reason.macro");
  return t("news.reason.general");
}

function impactBadgeHtml(impact: NewsItem["impact"]): string {
  if (impact === "high") {
    return `<span class="news-impact high">${esc(t("news.impact.high"))}</span>`;
  }
  if (impact === "relevant") {
    return `<span class="news-impact relevant">${esc(t("news.impact.relevant"))}</span>`;
  }
  return `<span class="news-impact market">${esc(t("news.impact.market"))}</span>`;
}

export function renderNewsHtml(snap: CloudSnapshot): string {
  const data = state.newsData;
  const openSet = new Set(snap.openPositionsWithMark.map((p) => p.symbol));
  const activeSyms = snap.config.symbols;
  const updatedStr = data?.updatedAt ? fmtRelativeSeconds(data.updatedAt) : "";

  const planSymsHtml = activeSyms
    .map((sym) => {
      const isOpen = openSet.has(sym);
      return `<span class="badge mono ${isOpen ? "badge-ok" : ""}">${esc(shortSym(sym))}${isOpen ? " ●" : ""}</span>`;
    })
    .join("");

  const filterChips = [
    { id: "all", label: t("news.filter.all") },
    { id: "high", label: t("news.filter.high") },
    { id: "relevant", label: t("news.filter.relevant") },
    ...activeSyms.map((s) => ({ id: s, label: shortSym(s) })),
  ]
    .map(
      (f) =>
        `<button class="filter-chip ${state.newsFilter === f.id ? "active" : ""}" data-news-filter="${esc(f.id)}">${esc(f.label)}</button>`
    )
    .join("");

  let bodyHtml = "";
  if (state.newsLoading && !data) {
    bodyHtml = `<div class="card"><div class="candle-loading"><span class="spinner"></span> ${esc(t("news.loading"))}</div></div>`;
  } else if (state.newsError && !data) {
    bodyHtml = `
      <div class="card card-danger" style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
        <div>
          <div class="card-title text-warn">${esc(state.newsError)}</div>
        </div>
        <button class="btn btn-sm btn-primary" data-action="refreshNews">${esc(t("common.refresh"))}</button>
      </div>`;
  } else {
    const items = (data?.items ?? []).filter((item) => {
      if (state.newsFilter === "all") return true;
      if (state.newsFilter === "high") return item.impact === "high";
      if (state.newsFilter === "relevant") {
        return item.impact === "high" || item.impact === "relevant";
      }
      return item.matchedSymbols.includes(state.newsFilter);
    });

    if (items.length === 0) {
      bodyHtml = `<div class="card"><div class="feed-empty">${esc(t("news.empty"))}</div></div>`;
    } else {
      bodyHtml = `
        <div class="news-list">
          ${items
            .map((item) => {
              const symPills = item.matchedSymbols
                .map((s) => {
                  const isOpen = openSet.has(s);
                  const inPlan = activeSyms.includes(s);
                  const cls = isOpen ? "badge-ok" : inPlan ? "badge-warn" : "";
                  return `<span class="badge mono ${cls}">${esc(shortSym(s))}</span>`;
                })
                .join("");

              return `
                <article class="card news-card ${item.impact === "high" ? "news-card-high" : ""}">
                  <div class="news-card-top">
                    <div class="news-meta-left">
                      ${impactBadgeHtml(item.impact)}
                      <span class="news-source">${esc(item.source)}</span>
                      <span class="mono text-faint" style="font-size:11px;">${esc(fmtRelativeSeconds(item.publishedAt))}</span>
                    </div>
                    <div class="news-meta-syms">${symPills}</div>
                  </div>
                  <h3 class="news-title">${esc(item.title)}</h3>
                  ${
                    item.summary
                      ? `<p class="news-summary text-muted">${esc(item.summary)}</p>`
                      : ""
                  }
                  <div class="news-card-foot">
                    <span class="news-reason mono">${esc(buildReasonText(item))}</span>
                    <button class="btn btn-sm" data-open-url="${esc(item.url)}">${esc(t("news.readMore"))}</button>
                  </div>
                </article>`;
            })
            .join("")}
        </div>`;
    }
  }

  return `
    <div id="newsRoot">
      <div class="card news-banner" style="margin-bottom:14px;">
        <div class="card-header" style="margin-bottom:8px;">
          <div>
            <div class="card-title">${esc(t("news.planTitle"))}</div>
            <div class="text-muted" style="font-size:12px;margin-top:3px;">${esc(t("news.planDesc"))}</div>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
            ${updatedStr ? `<span class="mono text-faint" style="font-size:11px;">${esc(t("news.updated", { time: updatedStr }))}</span>` : ""}
            <button class="btn btn-sm btn-primary" data-action="refreshNews" ${state.newsLoading ? "disabled" : ""}>
              ${state.newsLoading ? `<span class="spinner"></span> ${esc(t("news.refreshing"))}` : esc(t("news.refresh"))}
            </button>
          </div>
        </div>
        <div class="news-plan-row">
          <div class="news-plan-chips">
            <span class="label-sm" style="margin-right:4px;">${esc(t("news.activePlan"))}:</span>
            <span class="badge mono">${esc(snap.config.strategyName)}</span>
            ${planSymsHtml}
          </div>
          <div class="feed-filters">${filterChips}</div>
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
