import { esc, exitLabel, fmtDate, fmtMoney, fmtPrice, shortSym } from "../format.ts";
import { getLang, t } from "../i18n.ts";
import { state } from "../state.ts";
import { buildPnlCalendarHtml, patchPnlCalendar } from "./analytics.ts";
import type { ClosedTrade, CloudSnapshot } from "../types.ts";

const ALL_SYMBOLS = ["BTC_USDT", "ETH_USDT", "SOL_USDT", "XAU_USDT", "NAS100_USDT", "SPX500_USDT"];
export const JOURNAL_TAG_PRESETS = [
  "A+ Setup",
  "Trend Clean",
  "News Spike",
  "Early Exit",
  "Manual",
  "Revenge/FOMO",
  "Bad Fill",
] as const;

function buildEdgeAttributionHtml(snap: CloudSnapshot): string {
  const ea = snap.edgeAttribution;
  if (!ea || ea.sampleSize === 0) {
    return `
      <div class="card" id="edgeAttributionCard" style="margin-bottom:14px;">
        <div class="card-header">
          <div class="card-title">${esc(t("edge.title"))}</div>
          <span class="badge mono">0 trades</span>
        </div>
        <div class="feed-empty" style="padding:14px 8px;">${esc(t("edge.empty"))}</div>
      </div>`;
  }

  const sessCards = ea.bySession
    .map(
      (b) => `
      <div class="sim-stat">
        <div class="label-sm">${esc(b.label)}</div>
        <div class="mono sim-val ${b.netPnlUsdt >= 0 ? "text-ok" : "text-bad"}">${fmtMoney(b.netPnlUsdt, true)}</div>
        <div class="mono text-faint" style="font-size:10.5px;">${b.trades}T · ${b.winRatePct.toFixed(0)}% WR · ${b.avgR >= 0 ? "+" : ""}${b.avgR.toFixed(2)}R</div>
      </div>`
    )
    .join("");

  const maxDowAbs = Math.max(0.01, ...ea.byDayOfWeek.map((d) => Math.abs(d.netPnlUsdt)));
  const dowRows = ea.byDayOfWeek
    .map((d) => {
      const w = d.trades > 0 ? Math.max(6, Math.round((Math.abs(d.netPnlUsdt) / maxDowAbs) * 100)) : 0;
      return `
        <div class="edge-dow-row mono">
          <span class="edge-dow-lbl">${esc(d.label)}</span>
          <div class="asset-bar-track" style="flex:1;"><div class="asset-bar-fill ${d.netPnlUsdt >= 0 ? "ok" : "bad"}" style="width:${w}%"></div></div>
          <span class="edge-dow-val ${d.netPnlUsdt >= 0 ? "text-ok" : "text-bad"}">${d.trades > 0 ? fmtMoney(d.netPnlUsdt, true) : "—"}</span>
        </div>`;
    })
    .join("");

  const maxHrAbs = Math.max(0.01, ...ea.byHourUtc.map((h) => Math.abs(h.netPnlUsdt)));
  const hourCells = ea.byHourUtc
    .map((h) => {
      let style = "";
      if (h.trades > 0) {
        const alpha = (0.22 + 0.78 * Math.min(1, Math.abs(h.netPnlUsdt) / maxHrAbs)).toFixed(2);
        style =
          h.netPnlUsdt >= 0
            ? `background:rgb(46 204 150 / ${alpha})`
            : `background:rgb(240 90 100 / ${alpha})`;
      }
      const tip = `<b>${String(h.hour).padStart(2, "0")}:00 UTC</b><br>${fmtMoney(h.netPnlUsdt, true)} USDT<br>${h.trades}T · ${h.winRatePct.toFixed(0)}% WR`;
      return `<div class="edge-hr-cell mono" style="${style}" data-tip="${esc(tip)}">${String(h.hour).padStart(2, "0")}</div>`;
    })
    .join("");

  const stratRows = ea.byStrategy
    .slice(0, 6)
    .map(
      (s) => `
      <tr>
        <td class="mono">${esc(s.label)}</td>
        <td class="mono">${s.trades}</td>
        <td class="mono">${s.winRatePct.toFixed(0)}%</td>
        <td class="mono">${s.profitFactor.toFixed(2)}</td>
        <td class="mono ${s.netPnlUsdt >= 0 ? "text-ok" : "text-bad"}">${fmtMoney(s.netPnlUsdt, true)}</td>
      </tr>`
    )
    .join("");

  const tagPills =
    ea.byTag.length === 0
      ? `<span class="text-faint" style="font-size:11px;">—</span>`
      : ea.byTag
          .map(
            (tg) =>
              `<span class="badge mono ${tg.netPnlUsdt >= 0 ? "badge-ok" : "badge-bad"}">${esc(tg.label)} (${tg.trades} · ${tg.winRatePct.toFixed(0)}% WR · ${fmtMoney(tg.netPnlUsdt, true)})</span>`
          )
          .join("");

  return `
    <div class="card" id="edgeAttributionCard" style="margin-bottom:14px;">
      <div class="card-header">
        <div class="card-title">${esc(t("edge.title"))}</div>
        <span class="badge badge-ok mono">${ea.sampleSize} trades</span>
      </div>
      <div class="label-sm" style="margin-bottom:6px;">${esc(t("edge.sessions"))}</div>
      <div class="sim-stats" style="margin-top:0;margin-bottom:12px;">${sessCards}</div>
      <div class="edge-split-grid">
        <div>
          <div class="label-sm" style="margin-bottom:6px;">${esc(t("edge.days"))}</div>
          <div class="edge-dow-list">${dowRows}</div>
        </div>
        <div>
          <div class="label-sm" style="margin-bottom:6px;">${esc(t("edge.hours"))}</div>
          <div class="edge-hr-grid">${hourCells}</div>
        </div>
      </div>
      <div class="edge-split-grid" style="margin-top:12px;">
        <div class="table-wrap">
          <div class="label-sm" style="margin-bottom:6px;">${esc(t("edge.strategies"))}</div>
          <table class="data-table">
            <thead><tr><th>Strategy</th><th>#</th><th>WR</th><th>PF</th><th>PnL</th></tr></thead>
            <tbody>${stratRows}</tbody>
          </table>
        </div>
        <div>
          <div class="label-sm" style="margin-bottom:6px;">${esc(t("edge.tags"))}</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">${tagPills}</div>
        </div>
      </div>
    </div>`;
}

function fmtFunding(v: number): string {
  const val = Math.abs(v) < 0.005 ? 0 : -v;
  return `${val > 0 ? "+" : ""}${val.toFixed(2)}`;
}

function buildAutopsyCardHtml(snap: CloudSnapshot): string {
  const au = snap.autopsy;
  if (!au || au.sampleSize === 0) {
    return `
      <div class="card" id="tradeAutopsyCard" style="margin-bottom:14px;">
        <div class="card-header">
          <div class="card-title">${esc(t("autopsy.title"))}</div>
          <span class="badge mono">0 trades</span>
        </div>
        <div class="feed-empty" style="padding:14px 8px;">${esc(t("autopsy.empty"))}</div>
      </div>`;
  }
  const lang = getLang();
  const insights = (lang === "pt" ? au.insights.pt : au.insights.en) ?? [];
  const kpi = (label: string, val: string, cls = ""): string =>
    `<div class="sim-stat"><div class="label-sm">${esc(label)}</div><div class="mono sim-val ${cls}">${esc(val)}</div></div>`;
  const bullets = insights.map((s) => `<li>${esc(s)}</li>`).join("");

  return `
    <div class="card" id="tradeAutopsyCard" style="margin-bottom:14px;">
      <div class="card-header">
        <div class="card-title">${esc(t("autopsy.title"))}</div>
        <span class="badge badge-ok mono">${au.sampleSize} trades</span>
      </div>
      <div class="sim-stats" style="margin-top:0;">
        ${kpi(t("autopsy.avgMfe"), `+${au.avgMfeR.toFixed(2)}R`, "text-ok")}
        ${kpi(t("autopsy.avgMae"), `-${Math.abs(au.avgMaeR).toFixed(2)}R`, "text-bad")}
        ${kpi(t("autopsy.capture"), `${au.captureEfficiencyPct.toFixed(0)}%`, au.captureEfficiencyPct >= 50 ? "text-ok" : "text-warn")}
        ${kpi(t("autopsy.greenLosses"), `${au.lossesThatWereGreenPct.toFixed(0)}%`, au.lossesThatWereGreenPct >= 30 ? "text-bad" : "")}
        ${kpi(t("autopsy.hold"), `${au.avgHoldHours.toFixed(1)}h`)}
      </div>
      ${bullets ? `<ul class="autopsy-insights">${bullets}</ul>` : ""}
    </div>`;
}

function buildAssetAnalyticsHtml(snap: CloudSnapshot): string {
  const trades = snap.closedTrades;
  if (trades.length === 0) {
    return `
      <div class="card" id="assetAnalyticsCard" style="margin-bottom:14px;">
        <div class="card-header">
          <div class="card-title">${esc(t("asset.title"))}</div>
        </div>
        <div class="feed-empty" style="padding:18px 8px;">${esc(t("asset.noTrades"))}</div>
      </div>`;
  }

  const bySym = new Map<string, { pnl: number; count: number; wins: number }>();
  const byHour = new Map<number, { pnl: number; count: number }>();
  let winStreak = 0;
  let lossStreak = 0;
  let curWin = 0;
  let curLoss = 0;
  let sumR = 0;

  const chrono = trades.slice().sort((a, b) => a.exitTime - b.exitTime);
  for (const tr of chrono) {
    const s = bySym.get(tr.symbol) ?? { pnl: 0, count: 0, wins: 0 };
    s.pnl += tr.netPnlUsdt;
    s.count += 1;
    if (tr.netPnlUsdt >= 0) s.wins += 1;
    bySym.set(tr.symbol, s);

    const hr = new Date(tr.entryTime).getUTCHours();
    const hRec = byHour.get(hr) ?? { pnl: 0, count: 0 };
    hRec.pnl += tr.netPnlUsdt;
    hRec.count += 1;
    byHour.set(hr, hRec);

    sumR += tr.rMultiple;
    if (tr.netPnlUsdt >= 0) {
      curWin += 1;
      curLoss = 0;
      if (curWin > winStreak) winStreak = curWin;
    } else {
      curLoss += 1;
      curWin = 0;
      if (curLoss > lossStreak) lossStreak = curLoss;
    }
  }

  let bestHour = 0;
  let bestHourPnl = -Infinity;
  for (const [hr, rec] of byHour.entries()) {
    if (rec.pnl > bestHourPnl) {
      bestHourPnl = rec.pnl;
      bestHour = hr;
    }
  }

  const rows = Array.from(bySym.entries()).sort((a, b) => b[1].pnl - a[1].pnl);
  const maxAbs = Math.max(0.01, ...rows.map(([, r]) => Math.abs(r.pnl)));
  const barsHtml = rows
    .map(([sym, r]) => {
      const pct = Math.max(6, Math.round((Math.abs(r.pnl) / maxAbs) * 100));
      const wr = r.count > 0 ? Math.round((r.wins / r.count) * 100) : 0;
      const cls = r.pnl >= 0 ? "ok" : "bad";
      return `
        <div class="asset-bar-row">
          <div class="asset-bar-head">
            <span class="brand" style="font-weight:600;">${esc(shortSym(sym))}</span>
            <span class="mono text-muted" style="font-size:11px;">${esc(t("asset.trades", { n: r.count, wr }))}</span>
            <span class="mono money-val ${r.pnl >= 0 ? "text-ok" : "text-bad"}" style="font-weight:600;margin-left:auto;">${fmtMoney(r.pnl, true)} USDT</span>
          </div>
          <div class="asset-bar-track">
            <div class="asset-bar-fill ${cls}" style="width:${pct}%"></div>
          </div>
        </div>`;
    })
    .join("");

  const avgR = trades.length > 0 ? sumR / trades.length : 0;

  return `
    <div class="card" id="assetAnalyticsCard" style="margin-bottom:14px;">
      <div class="card-header">
        <div class="card-title">${esc(t("asset.title"))}</div>
        <span class="badge mono">${trades.length} trades</span>
      </div>
      <div class="asset-analytics-grid">
        <div class="asset-bars-col">${barsHtml}</div>
        <div class="asset-kpis-col">
          <div class="sim-stat">
            <div class="label-sm">${esc(t("asset.bestHour"))}</div>
            <div class="mono sim-val text-ok">${String(bestHour).padStart(2, "0")}:00 UTC</div>
          </div>
          <div class="sim-stat">
            <div class="label-sm">${esc(t("asset.avgR"))}</div>
            <div class="mono sim-val ${avgR >= 0 ? "text-ok" : "text-bad"}">${avgR >= 0 ? "+" : ""}${avgR.toFixed(2)}R</div>
          </div>
          <div class="sim-stat">
            <div class="label-sm">${esc(t("asset.winStreak"))}</div>
            <div class="mono sim-val text-ok">${winStreak}</div>
          </div>
          <div class="sim-stat">
            <div class="label-sm">${esc(t("asset.lossStreak"))}</div>
            <div class="mono sim-val text-bad">${lossStreak}</div>
          </div>
        </div>
      </div>
    </div>
  `;
}

function buildPriceAlertsHtml(snap: CloudSnapshot): string {
  const alerts = snap.priceAlerts ?? [];
  const activeCount = alerts.filter((a) => !a.triggeredAt).length;
  const priceMap = new Map(snap.markets.map((m) => [m.symbol, m.lastPrice]));
  const syms = snap.config.symbols.length ? snap.config.symbols : ALL_SYMBOLS;

  const optsHtml = syms
    .map((s) => `<option value="${esc(s)}">${esc(shortSym(s))}</option>`)
    .join("");

  const listHtml =
    alerts.length === 0
      ? `<div class="feed-empty" style="padding:14px 6px;">${esc(t("alerts.empty"))}</div>`
      : `<div class="alerts-list">
          ${alerts
            .map((a) => {
              const curPrice = priceMap.get(a.symbol) ?? 0;
              const condOp = a.direction === "above" ? ">=" : "<=";
              let statusHtml = "";
              if (a.triggeredAt) {
                statusHtml = `<span class="badge badge-warn">${esc(t("alerts.triggered", { price: fmtPrice(a.triggeredPrice ?? a.targetPrice) }))}</span>`;
              } else if (curPrice > 0) {
                const distPct = ((a.targetPrice - curPrice) / curPrice) * 100;
                const sign = distPct >= 0 ? "+" : "";
                statusHtml = `<span class="badge mono">${esc(t("alerts.away", { pct: `${sign}${distPct.toFixed(2)}%` }))}</span>`;
              }
              return `
                <div class="alert-row">
                  <div class="alert-row-main">
                    <span class="brand" style="font-weight:600;">${esc(shortSym(a.symbol))}</span>
                    <span class="mono badge ${a.direction === "above" ? "badge-ok" : "badge-bad"}">${condOp} ${fmtPrice(a.targetPrice)}</span>
                    ${a.note ? `<span class="text-muted" style="font-size:12px;">${esc(a.note)}</span>` : ""}
                  </div>
                  <div class="alert-row-right">
                    ${statusHtml}
                    <button class="btn btn-sm btn-danger" data-delete-alert="${esc(a.id)}" title="${esc(t("common.delete"))}">✕</button>
                  </div>
                </div>`;
            })
            .join("")}
        </div>`;

  return `
    <div class="card" id="priceAlertsCard" style="margin-bottom:14px;">
      <div class="card-header">
        <div class="card-title">${esc(t("alerts.title"))}</div>
        <span class="badge badge-ok mono">${esc(t("alerts.badge", { n: activeCount }))}</span>
      </div>
      <div class="alert-form-grid">
        <div class="field">
          <label for="alertSymbol">${esc(t("alerts.asset"))}</label>
          <select id="alertSymbol" class="select mono">${optsHtml}</select>
        </div>
        <div class="field">
          <label for="alertDir">${esc(t("alerts.condition"))}</label>
          <select id="alertDir" class="select">
            <option value="above">${esc(t("alerts.above"))}</option>
            <option value="below">${esc(t("alerts.below"))}</option>
          </select>
        </div>
        <div class="field">
          <label for="alertPrice">${esc(t("alerts.target"))}</label>
          <input id="alertPrice" type="number" step="any" min="0" class="input mono" placeholder="0.00" />
        </div>
        <div class="field">
          <label for="alertNote">${esc(t("alerts.note"))}</label>
          <input id="alertNote" class="input" placeholder="${esc(t("alerts.notePh"))}" maxlength="120" />
        </div>
        <button class="btn btn-primary" style="height:36px;" data-action="addPriceAlert">${esc(t("alerts.add"))}</button>
      </div>
      <div id="priceAlertsList" style="margin-top:12px;">${listHtml}</div>
    </div>
  `;
}

function buildOpenRows(snap: CloudSnapshot): string {
  const list = snap.openPositionsWithMark;
  if (list.length === 0) {
    return `<tr><td colspan="10" style="text-align:center;color:var(--color-faint);padding:24px;">${esc(t("pos.noneOpen"))}</td></tr>`;
  }
  return list
    .map((p) => {
      const liq =
        p.liquidationPrice && p.liquidationPrice > 0
          ? fmtPrice(p.liquidationPrice)
          : "—";
      const mfe = (p.mfeR ?? 0).toFixed(2);
      const mae = Math.abs(p.maeR ?? 0).toFixed(2);
      return `
      <tr>
        <td class="brand" style="font-weight:600;">${esc(p.symbol)}</td>
        <td><span class="badge ${p.side === "LONG" ? "badge-ok" : "badge-bad"}">${p.side} ${p.leverage}x</span></td>
        <td class="mono">${fmtPrice(p.entryPrice)}</td>
        <td class="mono">${fmtPrice(p.markPrice)}</td>
        <td class="mono">${fmtPrice(p.stopLoss)}</td>
        <td class="mono">${p.takeProfit > 0 ? fmtPrice(p.takeProfit) : "Trailing"}</td>
        <td class="mono text-bad">
          <div>${liq}</div>
          <div class="text-faint" style="font-size:10px;">+${mfe}R / -${mae}R</div>
        </td>
        <td class="mono money-val"><div>${fmtMoney(p.marginUsed)} USDT</div><div class="text-faint" style="font-size:10.5px;">Exp. ${fmtMoney(p.notional)}</div></td>
        <td class="mono money-val ${p.unrealizedPnl >= 0 ? "text-ok" : "text-bad"}" style="font-weight:600;">${fmtMoney(p.unrealizedPnl, true)}</td>
        <td style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          <button class="btn btn-sm" data-open-terminal-pos="${esc(p.symbol)}">${esc(t("term.openChart"))}</button>
          <button class="btn btn-sm" data-partial-close="${esc(p.symbol)}:0.5">50%</button>
          <button class="btn btn-danger btn-sm" data-close-symbol="${esc(p.symbol)}">${esc(t("pos.closeBtn"))}</button>
        </td>
      </tr>`;
    })
    .join("");
}

export function filterClosedTrades(snap: CloudSnapshot): ClosedTrade[] {
  const tagsMap = snap.tradeTags ?? {};
  return snap.closedTrades.filter((tr) => {
    if (state.histFilterSymbol !== "ALL" && tr.symbol !== state.histFilterSymbol) return false;
    if (state.histFilterStrategy !== "ALL" && tr.strategy !== state.histFilterStrategy) return false;
    if (state.histFilterSide !== "ALL" && tr.side !== state.histFilterSide) return false;
    if (state.histFilterOutcome === "WIN" && tr.netPnlUsdt < 0) return false;
    if (state.histFilterOutcome === "LOSS" && tr.netPnlUsdt >= 0) return false;
    if (state.histFilterTag !== "ALL") {
      const trTags = tagsMap[tr.id] ?? [];
      if (!trTags.includes(state.histFilterTag)) return false;
    }
    return true;
  });
}

function buildHistoryFilterBarHtml(snap: CloudSnapshot): string {
  const syms = Array.from(new Set(snap.closedTrades.map((t) => t.symbol))).sort();
  const strats = Array.from(new Set(snap.closedTrades.map((t) => t.strategy))).sort();
  const tags = Array.from(
    new Set(Object.values(snap.tradeTags ?? {}).flat())
  ).sort();

  const opt = (val: string, label: string, cur: string) =>
    `<option value="${esc(val)}" ${val === cur ? "selected" : ""}>${esc(label)}</option>`;

  return `
    <div id="historyFilterBar" class="hist-filter-bar">
      <select id="histFilterSymbol" class="select select-sm mono" data-hist-filter="symbol">
        ${opt("ALL", `${t("pos.col.asset")}: ${t("pos.filterAll")}`, state.histFilterSymbol)}
        ${syms.map((s) => opt(s, shortSym(s), state.histFilterSymbol)).join("")}
      </select>
      <select id="histFilterStrategy" class="select select-sm mono" data-hist-filter="strategy">
        ${opt("ALL", `Strategy: ${t("pos.filterAll")}`, state.histFilterStrategy)}
        ${strats.map((s) => opt(s, s, state.histFilterStrategy)).join("")}
      </select>
      <select id="histFilterSide" class="select select-sm" data-hist-filter="side">
        ${opt("ALL", `${t("pos.col.side")}: ${t("pos.filterAll")}`, state.histFilterSide)}
        ${opt("LONG", "LONG", state.histFilterSide)}
        ${opt("SHORT", "SHORT", state.histFilterSide)}
      </select>
      <select id="histFilterOutcome" class="select select-sm" data-hist-filter="outcome">
        ${opt("ALL", `PnL: ${t("pos.filterAll")}`, state.histFilterOutcome)}
        ${opt("WIN", t("pos.filterWin"), state.histFilterOutcome)}
        ${opt("LOSS", t("pos.filterLoss"), state.histFilterOutcome)}
      </select>
      <select id="histFilterTag" class="select select-sm" data-hist-filter="tag">
        ${opt("ALL", `Tag: ${t("pos.filterAll")}`, state.histFilterTag)}
        ${tags.map((tg) => opt(tg, tg, state.histFilterTag)).join("")}
      </select>
    </div>`;
}

function buildClosedRows(snap: CloudSnapshot): string {
  const list = filterClosedTrades(snap);
  const notes = snap.tradeNotes ?? {};
  const tagsMap = snap.tradeTags ?? {};
  if (list.length === 0) {
    return `<tr><td colspan="9" style="text-align:center;color:var(--color-faint);padding:24px;">${esc(t("pos.noneClosed"))}</td></tr>`;
  }
  return list
    .map((tr) => {
      const note = notes[tr.id] ?? "";
      const trTags = tagsMap[tr.id] ?? [];
      const tagHtml = trTags
        .map((tg) => `<span class="badge mono" style="font-size:10px;padding:1px 5px;">${esc(tg)}</span>`)
        .join("");
      const noteBtn = note
        ? `<button class="note-pill" data-edit-note="${esc(tr.id)}" title="${esc(note)}">${esc(note.slice(0, 22))}${note.length > 22 ? "…" : ""}</button>`
        : `<button class="btn btn-sm" data-edit-note="${esc(tr.id)}">${esc(t("pos.noteAdd"))}</button>`;
      return `
      <tr>
        <td class="mono text-muted">${fmtDate(tr.exitTime)}</td>
        <td class="brand" style="font-weight:600;">${esc(tr.symbol)}</td>
        <td><span class="badge ${tr.side === "LONG" ? "badge-ok" : "badge-bad"}">${tr.side} ${tr.leverage}x</span></td>
        <td class="mono">${fmtPrice(tr.entryPrice)} → ${fmtPrice(tr.exitPrice)}</td>
        <td class="mono money-val text-muted">-${tr.feesUsdt.toFixed(2)} / ${fmtFunding(tr.fundingUsdt)}</td>
        <td class="mono money-val ${tr.netPnlUsdt >= 0 ? "text-ok" : "text-bad"}" style="font-weight:600;">${fmtMoney(tr.netPnlUsdt, true)}</td>
        <td class="mono ${tr.rMultiple >= 0 ? "text-ok" : "text-bad"}">${tr.rMultiple >= 0 ? "+" : ""}${tr.rMultiple.toFixed(2)}R</td>
        <td><span class="badge">${esc(exitLabel(tr.exitReason))}</span></td>
        <td><div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center;">${tagHtml}${noteBtn}</div></td>
      </tr>`;
    })
    .join("");
}

function renderPositionsInner(snap: CloudSnapshot): string {
  const filteredCount = filterClosedTrades(snap).length;
  return `
    ${buildEdgeAttributionHtml(snap)}
    ${buildAutopsyCardHtml(snap)}
    ${buildAssetAnalyticsHtml(snap)}
    ${buildPriceAlertsHtml(snap)}

    <div class="card" style="margin-bottom:14px;">
      <div class="card-header">
        <div id="openPosTitle" class="card-title">${esc(t("pos.openTitle", { open: snap.openPositionsWithMark.length, max: snap.config.risk.maxConcurrentPositions }))}</div>
        <button class="btn btn-sm" data-action="cycleNow" ${state.isRefreshing ? "disabled" : ""}>${esc(t("pos.refreshPrices"))}</button>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr><th>${esc(t("pos.col.asset"))}</th><th>${esc(t("pos.col.side"))}</th><th>${esc(t("pos.col.entry"))}</th><th>${esc(t("pos.col.mark"))}</th><th>${esc(t("pos.col.sl"))}</th><th>${esc(t("pos.col.tp"))}</th><th>${esc(t("pos.col.liq"))}</th><th>${esc(t("pos.col.notional"))}</th><th>${esc(t("pos.col.upnl"))}</th><th>${esc(t("pos.col.action"))}</th></tr>
          </thead>
          <tbody id="openPositionsBody">${buildOpenRows(snap)}</tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div id="closedTradesTitle" class="card-title">${esc(t("pos.historyTitle", { count: filteredCount }))}</div>
        <button class="btn btn-primary btn-sm" data-action="exportCsv">${esc(t("pos.exportCsv"))}</button>
      </div>
      ${buildHistoryFilterBarHtml(snap)}
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr><th>${esc(t("pos.col.exitTime"))}</th><th>${esc(t("pos.col.asset"))}</th><th>${esc(t("pos.col.side"))}</th><th>${esc(t("pos.col.entryExit"))}</th><th>${esc(t("pos.col.feesFund"))}</th><th>${esc(t("pos.col.netPnl"))}</th><th>${esc(t("pos.col.rMult"))}</th><th>${esc(t("pos.col.reason"))}</th><th>${esc(t("pos.col.journal"))}</th></tr>
          </thead>
          <tbody id="closedTradesBody">${buildClosedRows(snap)}</tbody>
        </table>
      </div>
    </div>
  `;
}

export function patchPositionsInPlace(snap: CloudSnapshot): boolean {
  const openTitle = document.getElementById("openPosTitle");
  const openBody = document.getElementById("openPositionsBody");
  const closedTitle = document.getElementById("closedTradesTitle");
  const closedBody = document.getElementById("closedTradesBody");
  const assetCard = document.getElementById("assetAnalyticsCard");
  const alertsListEl = document.getElementById("priceAlertsList");
  if (!openTitle || !openBody || !closedTitle || !closedBody) return false;

  openTitle.textContent = t("pos.openTitle", {
    open: snap.openPositionsWithMark.length,
    max: snap.config.risk.maxConcurrentPositions,
  });
  openBody.innerHTML = buildOpenRows(snap);
  closedTitle.textContent = t("pos.historyTitle", { count: filterClosedTrades(snap).length });
  closedBody.innerHTML = buildClosedRows(snap);
  patchPnlCalendar(snap);

  const edgeCard = document.getElementById("edgeAttributionCard");
  if (edgeCard) {
    const tmp = document.createElement("div");
    tmp.innerHTML = buildEdgeAttributionHtml(snap);
    if (tmp.firstElementChild) edgeCard.replaceWith(tmp.firstElementChild);
  }
  if (assetCard) {
    const tmp = document.createElement("div");
    tmp.innerHTML = buildAssetAnalyticsHtml(snap);
    if (tmp.firstElementChild) assetCard.replaceWith(tmp.firstElementChild);
  }
  const autopsyCard = document.getElementById("tradeAutopsyCard");
  if (autopsyCard) {
    const tmp = document.createElement("div");
    tmp.innerHTML = buildAutopsyCardHtml(snap);
    if (tmp.firstElementChild) autopsyCard.replaceWith(tmp.firstElementChild);
  }
  if (alertsListEl) {
    const tmp = document.createElement("div");
    tmp.innerHTML = buildPriceAlertsHtml(snap);
    const nextList = tmp.querySelector("#priceAlertsList");
    if (nextList) alertsListEl.innerHTML = nextList.innerHTML;
  }
  return true;
}

export function renderPositionsHtml(snap: CloudSnapshot): string {
  return buildPnlCalendarHtml(snap) + renderPositionsInner(snap);
}
