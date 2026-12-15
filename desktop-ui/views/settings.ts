import { esc, shortSym } from "../format.ts";
import { alertsEnabled } from "../extras.ts";
import { getLang, t } from "../i18n.ts";
import { state } from "../state.ts";
import type { CloudSnapshot } from "../types.ts";

function buildLevWarnHtml(lev: number): { cls: string; text: string } | null {
  if (lev > 15) return { cls: "lev-warn bad", text: t("set.levWarnRed") };
  if (lev > 5) return { cls: "lev-warn warn", text: t("set.levWarnAmber") };
  return null;
}

export function syncLeverageWarningUi(): void {
  const inp = document.getElementById("cfgMaxLev") as HTMLInputElement | null;
  const badge = document.getElementById("cfgLevWarn");
  if (!inp || !badge) return;
  const lev = Number(inp.value) || 1;
  const warn = buildLevWarnHtml(lev);
  if (!warn) {
    badge.className = "lev-warn";
    badge.textContent = "";
    badge.hidden = true;
  } else {
    badge.className = warn.cls;
    badge.textContent = warn.text;
    badge.hidden = false;
  }
}

export function applyFeePresetUi(
  mode: "mexc_auto" | "conservative" | "manual",
  snap?: CloudSnapshot | null
): void {
  const modeInp = document.getElementById("cfgFeeMode") as HTMLInputElement | null;
  if (modeInp) modeInp.value = mode;
  document.querySelectorAll<HTMLElement>("[data-fee-preset]").forEach((b) => {
    b.classList.toggle("active", b.dataset.feePreset === mode);
  });
  const feeInp = document.getElementById("cfgFeePct") as HTMLInputElement | null;
  const slipInp = document.getElementById("cfgSlipPct") as HTMLInputElement | null;
  if (mode === "mexc_auto") {
    const vals = Object.values(snap?.contractFees ?? {}).filter((v) => Number.isFinite(v) && v >= 0);
    const avgFee = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0.0002;
    if (feeInp) feeInp.value = (avgFee * 100).toFixed(2);
    if (slipInp) slipInp.value = "0.01";
  } else if (mode === "conservative") {
    if (feeInp) feeInp.value = "0.06";
    if (slipInp) slipInp.value = "0.03";
  }
}

export function applyExecModeUi(mode: "taker_market" | "maker_post_only"): void {
  const inp = document.getElementById("cfgExecMode") as HTMLInputElement | null;
  if (inp) inp.value = mode;
  document.querySelectorAll<HTMLElement>("[data-exec-mode]").forEach((b) => {
    b.classList.toggle("active", b.dataset.execMode === mode);
  });
}

const SETTINGS_SYMBOLS = ["BTC_USDT", "ETH_USDT", "SOL_USDT", "XAU_USDT", "NAS100_USDT", "SPX500_USDT"] as const;

function buildPreflightSectionHtml(): string {
  const pf = state.preflightResult;
  const checksHtml = state.preflightLoading
    ? `<div class="candle-loading" style="padding:14px 0;"><span class="spinner"></span> ${esc(t("set.runningPreflight"))}</div>`
    : pf
    ? `<div class="preflight-grid">
        ${pf.checks
          .map(
            (c) => `
            <div class="preflight-item ${c.status}">
              <span class="status-dot ${c.status}"></span>
              <div style="min-width:0;flex:1;">
                <div style="font-size:12px;font-weight:600;">${esc(c.label)}</div>
                <div class="mono text-muted" style="font-size:11px;overflow:hidden;text-overflow:ellipsis;">${esc(c.detail)}</div>
              </div>
            </div>`
          )
          .join("")}
      </div>`
    : `<div class="text-muted" style="font-size:12px;padding:8px 0;">${esc(t("set.preflightEmpty"))}</div>`;

  return `
    <div id="preflightBox" style="margin-top:16px;padding-top:14px;border-top:1px solid var(--color-line);">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
        <div class="card-title" style="font-size:13px;">${esc(t("set.preflightTitle"))}</div>
        <button class="btn btn-sm btn-primary" data-action="runPreflight" ${state.preflightLoading ? "disabled" : ""}>
          ${state.preflightLoading ? `<span class="spinner"></span> ${esc(t("set.runningPreflight"))}` : esc(t("set.runPreflight"))}
        </button>
      </div>
      ${checksHtml}
    </div>
  `;
}

export function patchPreflightBox(): void {
  const el = document.getElementById("preflightBox");
  if (!el) return;
  const tmp = document.createElement("div");
  tmp.innerHTML = buildPreflightSectionHtml();
  if (tmp.firstElementChild) el.replaceWith(tmp.firstElementChild);
}

export function renderSettingsHtml(snap: CloudSnapshot): string {
  const { config, strategies } = snap;
  const ver = state.app?.updater.currentVersion || "3.0.0";
  const serverUrl = state.app?.session.serverUrl || "http://127.0.0.1:8787";
  const cloudOk = state.app?.cloudConnected ?? false;
  const tg = snap.telegramBot;
  const savedMexcKey = localStorage.getItem("mexc-quant-mexc-api-key") || "";
  const savedMexcSecret = localStorage.getItem("mexc-quant-mexc-api-secret") || "";
  const feeMode = config.risk.feeMode ?? "mexc_auto";
  const sizingMode = config.risk.sizingMode ?? "fixed";
  const lossCoolOff = config.risk.lossStreakCoolOff ?? true;
  const coolOffMin = config.risk.coolOffMinutes ?? 45;
  const symCooldownMin = config.risk.symbolCooldownMinutes ?? 15;
  const maxCluster = config.risk.maxPositionsPerCluster ?? 1;
  const execMode = config.risk.orderExecutionMode ?? "taker_market";
  const liveCap = config.risk.liveMaxOrderUsdt ?? 50;
  const macroGuard = config.risk.macroBlackoutGuard ?? true;
  const macroMin = config.risk.macroBlackoutMinutes ?? 30;
  const dailyReport = config.risk.dailyReportEnabled ?? true;
  const timeStopHours = config.risk.timeStopHours ?? 0;
  const extremeFundingPct = config.risk.extremeFundingAlertPct ?? 0.05;
  const levWarn = buildLevWarnHtml(config.risk.maxLeverage);
  const symStratMap = snap.symbolStrategies ?? {};

  const contractEntries = Object.entries(snap.contractFees ?? {});
  const liveFeeBadges = contractEntries.length
    ? contractEntries
        .map(
          ([sym, fee]) =>
            `<span class="badge mono">${esc(shortSym(sym))} ${(fee * 100).toFixed(2)}%</span>`
        )
        .join("")
    : `<span class="text-faint" style="font-size:11px;">${esc(t("set.liveFeesNone"))}</span>`;

  const lang = getLang();

  const tgBadge =
    tg?.online && tg?.linked
      ? `<span class="badge badge-ok">${esc(t("tg.status.on"))}</span>`
      : tg?.online
      ? `<span class="badge badge-warn">${esc(t("tg.status.wait"))}</span>`
      : `<span class="badge badge-bad">${esc(t("tg.status.off"))}</span>`;

  const symChecks = SETTINGS_SYMBOLS.map((sym) => {
    const checked = config.symbols.includes(sym) ? "checked" : "";
    return `
      <label class="sym-chip">
        <input type="checkbox" class="sym-check" value="${sym}" ${checked} />
        <span class="mono">${sym}</span>
      </label>`;
  }).join("");

  const stratOpts = strategies
    .map(
      (s) =>
        `<option value="${esc(s.name)}" ${s.name === config.strategyName ? "selected" : ""}>${esc(
          s.name
        )}</option>`
    )
    .join("");

  return `
    <div id="settingsRoot" class="grid-settings">
      <div class="card">
        <div class="card-header">
          <div class="card-title">${esc(t("set.riskTitle"))}</div>
          <span class="badge badge-ok">24/7 Paper</span>
        </div>
        <div class="field-row">
          <div class="field"><label for="cfgInstance">${esc(t("set.profileName"))}</label><input id="cfgInstance" class="input" value="${esc(snap.profileName)}" /></div>
          <div class="field"><label for="cfgStrategy">${esc(t("set.strategy"))}</label><select id="cfgStrategy" class="select">${stratOpts}</select></div>
        </div>
        <div class="field-row">
          <div class="field"><label for="cfgCapital">${esc(t("set.capital"))}</label><input id="cfgCapital" type="number" step="50" min="100" class="input mono" value="${config.risk.initialCapital}" /></div>
          <div class="field"><label for="cfgRiskPct">${esc(t("set.riskTrade"))}</label><input id="cfgRiskPct" type="number" step="0.1" min="0.1" max="5" class="input mono" value="${config.risk.riskPerTradePct}" /></div>
        </div>
        <div class="field-row">
          <div class="field">
            <label for="cfgMaxLev">${esc(t("set.maxLev"))}</label>
            <input id="cfgMaxLev" type="number" min="1" max="50" step="1" class="input mono" value="${config.risk.maxLeverage}" />
            <div id="cfgLevWarn" class="${levWarn ? levWarn.cls : "lev-warn"}" ${levWarn ? "" : "hidden"}>${levWarn ? esc(levWarn.text) : ""}</div>
          </div>
          <div class="field"><label for="cfgMaxPos">${esc(t("set.maxPos"))}</label><input id="cfgMaxPos" type="number" min="1" max="12" step="1" class="input mono" value="${config.risk.maxConcurrentPositions}" /></div>
        </div>
        <div class="field-row">
          <div class="field"><label for="cfgMaxCluster">${esc(t("set.maxCluster"))}</label><input id="cfgMaxCluster" type="number" min="1" max="6" step="1" class="input mono" value="${maxCluster}" /></div>
          <div class="field">
            <label for="cfgSizingMode">${esc(t("set.sizingMode"))}</label>
            <select id="cfgSizingMode" class="select">
              <option value="fixed" ${sizingMode === "fixed" ? "selected" : ""}>${esc(t("set.sizing.fixed"))}</option>
              <option value="vol_scaled" ${sizingMode === "vol_scaled" ? "selected" : ""}>${esc(t("set.sizing.vol_scaled"))}</option>
              <option value="quarter_kelly" ${sizingMode === "quarter_kelly" ? "selected" : ""}>${esc(t("set.sizing.quarter_kelly"))}</option>
            </select>
          </div>
        </div>
        <div class="field-row">
          <div class="field"><label for="cfgThrottle">${esc(t("set.throttle"))}</label><input id="cfgThrottle" type="number" step="1" min="2" max="49" class="input mono" value="${config.risk.drawdownThrottlePct}" /></div>
          <div class="field"><label for="cfgKillDd">${esc(t("set.killDd"))}</label><input id="cfgKillDd" type="number" step="1" min="5" max="50" class="input mono" value="${config.risk.maxDrawdownKillPct}" /></div>
        </div>
        <div class="field-row">
          <div class="field">
            <label for="cfgDailyMaxLoss">${esc(t("set.dailyLoss"))} <span class="text-faint">(${esc(t("set.dailyLossHint"))})</span></label>
            <input id="cfgDailyMaxLoss" type="number" step="0.5" min="0" max="25" class="input mono" value="${config.risk.dailyMaxLossPct ?? 0}" />
          </div>
          <div class="field">
            <label for="cfgCoolOffMin">${esc(t("set.coolOffMin"))}</label>
            <input id="cfgCoolOffMin" type="number" min="5" max="240" step="5" class="input mono" value="${coolOffMin}" />
          </div>
        </div>
        <div class="field-row">
          <div class="field">
            <label for="cfgSymCooldownMin">${esc(t("set.symCooldownMin"))}</label>
            <input id="cfgSymCooldownMin" type="number" min="0" max="180" step="5" class="input mono" value="${symCooldownMin}" />
          </div>
          <div class="field" style="justify-content:flex-end;">
            <label class="check-row" style="margin-top:8px;">
              <input id="cfgLossCoolOff" type="checkbox" ${lossCoolOff ? "checked" : ""} />
              <span>${esc(t("set.lossCoolOff"))}</span>
            </label>
          </div>
        </div>
        <div class="field-row">
          <div class="field">
            <label for="cfgMacroMin">${esc(t("set.macroMin"))}</label>
            <input id="cfgMacroMin" type="number" min="5" max="120" step="5" class="input mono" value="${macroMin}" />
          </div>
          <div class="field">
            <label for="cfgLiveCap">${esc(t("set.liveCap"))}</label>
            <input id="cfgLiveCap" type="number" min="10" max="5000" step="10" class="input mono" value="${liveCap}" />
          </div>
        </div>
        <div class="field-row">
          <div class="field">
            <label for="cfgTimeStop">${esc(t("set.timeStop"))}</label>
            <input id="cfgTimeStop" type="number" min="0" max="168" step="1" class="input mono" value="${timeStopHours}" />
          </div>
          <div class="field">
            <label for="cfgFundingAlert">${esc(t("set.fundingAlert"))}</label>
            <input id="cfgFundingAlert" type="number" min="0" max="2" step="0.01" class="input mono" value="${extremeFundingPct}" />
          </div>
        </div>
        <label class="check-row">
          <input id="cfgMacroGuard" type="checkbox" ${macroGuard ? "checked" : ""} />
          <span>${esc(t("set.macroGuard"))}</span>
        </label>
        <label class="check-row">
          <input id="cfgDailyReport" type="checkbox" ${dailyReport ? "checked" : ""} />
          <span>${esc(t("set.dailyReport"))}</span>
        </label>
        <div class="field">
          <label>${esc(t("set.activeAssets"))}</label>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">${symChecks}</div>
        </div>
        <div class="field" style="margin-top:6px;">
          <label>${esc(t("set.symMatrixTitle"))} <span class="text-faint">(${esc(t("set.symMatrixDesc"))})</span></label>
          <div class="sym-matrix-grid">
            ${SETTINGS_SYMBOLS.map((sym) => {
              const curOv = symStratMap[sym] || "";
              const opts = [
                `<option value="">${esc(t("set.inheritGlobal"))}</option>`,
                ...strategies.map(
                  (s) =>
                    `<option value="${esc(s.name)}" ${s.name === curOv ? "selected" : ""}>${esc(s.name)}</option>`
                ),
              ].join("");
              return `
                <div class="sym-matrix-item">
                  <label for="cfgSymStrat-${esc(sym)}" class="mono">${esc(shortSym(sym))}</label>
                  <select id="cfgSymStrat-${esc(sym)}" class="select select-sm mono">${opts}</select>
                </div>`;
            }).join("")}
          </div>
          <div class="text-muted" style="font-size:11px;margin-top:5px;">${esc(t("set.symMatrixHint"))}</div>
        </div>
        <label class="check-row">
          <input id="cfgTradfiFilter" type="checkbox" ${config.risk.tradfiWeekendFilter ? "checked" : ""} />
          <span>${esc(t("set.tradfiFilter"))}</span>
        </label>
        <div class="btn-row" style="margin-top:14px;flex-wrap:wrap;">
          <button class="btn btn-primary" data-action="saveSettings">${esc(t("set.saveCloud"))}</button>
          <button type="button" class="btn" data-action="exportPreset">${esc(t("set.presetExport"))}</button>
          <button type="button" class="btn" data-action="triggerImportPreset">${esc(t("set.presetImport"))}</button>
          <input id="presetFileInput" type="file" accept=".json,application/json" hidden />
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div class="card-title">${esc(t("set.costsTitle"))}</div>
          <span id="settingsVersionBadge" class="badge mono">v${esc(ver)}</span>
        </div>
        <div class="field" style="margin-bottom:10px;">
          <label>${esc(t("set.execModeLabel"))}</label>
          <input id="cfgExecMode" type="hidden" value="${esc(execMode)}" />
          <div class="feed-filters">
            <button type="button" class="filter-chip ${execMode === "taker_market" ? "active" : ""}" data-exec-mode="taker_market">${esc(t("set.exec.taker_market"))}</button>
            <button type="button" class="filter-chip ${execMode === "maker_post_only" ? "active" : ""}" data-exec-mode="maker_post_only">${esc(t("set.exec.maker_post_only"))}</button>
          </div>
        </div>
        <div class="field" style="margin-bottom:10px;">
          <label>${esc(t("set.feePresetLabel"))}</label>
          <input id="cfgFeeMode" type="hidden" value="${esc(feeMode)}" />
          <div id="feePresetRow" class="feed-filters">
            <button type="button" class="filter-chip ${feeMode === "mexc_auto" ? "active" : ""}" data-fee-preset="mexc_auto">${esc(t("set.feePreset.mexc_auto"))}</button>
            <button type="button" class="filter-chip ${feeMode === "conservative" ? "active" : ""}" data-fee-preset="conservative">${esc(t("set.feePreset.conservative"))}</button>
            <button type="button" class="filter-chip ${feeMode === "manual" ? "active" : ""}" data-fee-preset="manual">${esc(t("set.feePreset.manual"))}</button>
          </div>
          <div class="fee-live-row">${liveFeeBadges}</div>
        </div>
        <div class="field-row">
          <div class="field"><label for="cfgFeePct">${esc(t("set.takerFee"))}</label><input id="cfgFeePct" type="number" step="0.01" min="0" max="1" class="input mono" value="${(config.risk.takerFeeRate * 100).toFixed(2)}" /></div>
          <div class="field"><label for="cfgSlipPct">${esc(t("set.slippage"))}</label><input id="cfgSlipPct" type="number" step="0.01" min="0" max="1" class="input mono" value="${(config.risk.slippageRate * 100).toFixed(2)}" /></div>
        </div>
        <div class="field">
          <label for="cfgSpreadPct">${esc(t("set.spread"))}</label>
          <input id="cfgSpreadPct" type="number" step="0.01" min="0.01" max="5" class="input mono" value="${config.risk.maxAllowedSpreadPct}" />
        </div>

        <div class="field" style="margin-top:12px;">
          <label>${esc(t("set.langLabel"))}</label>
          <div class="feed-filters">
            <button type="button" class="filter-chip ${lang === "en" ? "active" : ""}" data-set-lang="en">English (Default)</button>
            <button type="button" class="filter-chip ${lang === "pt" ? "active" : ""}" data-set-lang="pt">Português (PT-PT)</button>
          </div>
        </div>

        <label class="check-row" style="margin-top:14px;">
          <input id="cfgAlerts" type="checkbox" ${alertsEnabled() ? "checked" : ""} />
          <span>${esc(t("set.alertsToggle"))}</span>
        </label>

        <div id="settingsUpdateStatus" class="text-muted" style="font-size:12px;margin:10px 0 12px;">
          ${esc(t("upd.st.idle", { cur: `v${ver}` }))}
        </div>

        <div class="btn-row">
          <button id="settingsCheckBtn" class="btn btn-primary" data-action="checkUpdates">${esc(t("set.checkUpdates"))}</button>
          <button id="settingsInstallBtn" class="btn btn-ok" data-action="installUpdate" hidden>${esc(t("set.installNow"))}</button>
          <button class="btn" data-action="exportCsv">${esc(t("pos.exportCsv"))}</button>
        </div>

        <div style="margin-top:18px;padding-top:14px;border-top:1px solid var(--color-line);" class="btn-row">
          <button class="btn btn-danger" data-action="askResetPaper">${esc(t("set.resetPaper"))}</button>
          <button class="btn" data-action="logout">${esc(t("pop.logout"))}</button>
        </div>
      </div>

      <div class="card" style="grid-column:1 / -1;">
        <div class="card-header">
          <div class="card-title">${esc(t("set.apisTitle"))}</div>
          <span class="badge ${cloudOk ? "badge-ok" : "badge-warn"}">${
    cloudOk ? esc(t("set.cloudConnected")) : esc(t("set.cloudReconnecting"))
  }</span>
        </div>

        <div class="field-row">
          <div class="field">
            <label>${esc(t("set.cloudServer"))}</label>
            <div class="mono" style="padding:9px 12px;border-radius:10px;background:var(--color-panel);border:1px solid var(--color-line);font-size:12px;display:flex;align-items:center;gap:8px;">
              <span class="status-dot ${cloudOk ? "ok" : "warn"}"></span>
              <span class="selectable" style="overflow:hidden;text-overflow:ellipsis;">${esc(serverUrl)}</span>
            </div>
          </div>
          <div class="field">
            <label>${esc(t("set.tgApi"))}</label>
            <div style="padding:7px 12px;border-radius:10px;background:var(--color-panel);border:1px solid var(--color-line);display:flex;align-items:center;justify-content:space-between;gap:8px;">
              <span class="mono" style="font-size:12px;">@${esc(tg?.username || "your_trading_bot")}</span>
              <div style="display:flex;align-items:center;gap:8px;">
                ${tgBadge}
                <button class="btn btn-sm" data-tab="telegram">${esc(t("common.open"))}</button>
              </div>
            </div>
          </div>
        </div>

        <div class="field-row" style="margin-top:4px;">
          <div class="field">
            <label for="cfgMexcKey">${esc(t("set.mexcKeyLabel"))} <span class="text-faint">${esc(t("set.mexcOptional"))}</span></label>
            <input id="cfgMexcKey" class="input mono" placeholder="mx0vgl..." value="${esc(savedMexcKey)}" autocomplete="off" />
          </div>
          <div class="field">
            <label for="cfgMexcSecret">${esc(t("set.mexcSecretLabel"))}</label>
            <input id="cfgMexcSecret" type="password" class="input mono" placeholder="••••••••••••" value="${esc(savedMexcSecret)}" autocomplete="off" />
          </div>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-top:8px;">
          <span class="text-muted" style="font-size:12px;">
            ${esc(t("set.mexcLocalNote"))}
          </span>
          <button class="btn btn-sm" data-action="saveLocalApis">${esc(t("set.saveLocalKeys"))}</button>
        </div>

        ${buildPreflightSectionHtml()}
      </div>

      <div class="card">
        <div class="card-header">
          <div class="card-title">${esc(t("set.notifyTitle"))}</div>
        </div>
        <div class="notify-grid">
          ${(
            [
              ["entries", "set.notify.entries"],
              ["exits", "set.notify.exits"],
              ["partials", "set.notify.partials"],
              ["priceAlerts", "set.notify.priceAlerts"],
              ["macroAlerts", "set.notify.macroAlerts"],
              ["fundingAlerts", "set.notify.fundingAlerts"],
              ["regimeAlerts", "set.notify.regimeAlerts"],
              ["watchdogAlerts", "set.notify.watchdogAlerts"],
            ] as const
          )
            .map(([k, lblKey]) => {
              const on = snap.notifyPrefs ? snap.notifyPrefs[k] : k !== "regimeAlerts";
              return `
                <label class="check-row" style="margin-top:2px;">
                  <input type="checkbox" class="notify-pref-chk" data-notify-key="${k}" ${on ? "checked" : ""} />
                  <span>${esc(t(lblKey))}</span>
                </label>`;
            })
            .join("")}
        </div>
        <div class="field-row" style="margin-top:10px;align-items:end;">
          <label class="check-row" style="margin-top:0;">
            <input id="cfgQuietEnabled" type="checkbox" ${snap.notifyPrefs?.quietHoursEnabled ? "checked" : ""} />
            <span>${esc(t("set.notify.quietHours"))}</span>
          </label>
          <div class="field"><label for="cfgQuietStart">${esc(t("set.notify.quietStart"))}</label><input id="cfgQuietStart" type="number" min="0" max="23" class="input input-sm mono" value="${snap.notifyPrefs?.quietStartUtc ?? 23}" /></div>
          <div class="field"><label for="cfgQuietEnd">${esc(t("set.notify.quietEnd"))}</label><input id="cfgQuietEnd" type="number" min="0" max="23" class="input input-sm mono" value="${snap.notifyPrefs?.quietEndUtc ?? 7}" /></div>
        </div>
        <div style="margin-top:10px;display:flex;justify-content:flex-end;">
          <button type="button" class="btn btn-sm btn-primary" data-action="saveNotifyPrefs">${esc(t("common.save"))}</button>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div class="card-title">${esc(t("set.opsTitle"))}</div>
          ${
            snap.systemHealth
              ? `<span class="badge ${snap.systemHealth.wsConnected ? "badge-ok" : "badge-warn"} mono">${
                  snap.systemHealth.wsConnected
                    ? esc(t("set.healthOk", { ram: snap.systemHealth.memRssMb.toFixed(0), ver: snap.systemHealth.version }))
                    : esc(t("set.healthWarn", { up: Math.floor(snap.systemHealth.uptimeSec / 60), ram: snap.systemHealth.memRssMb.toFixed(0) }))
                }</span>`
              : ""
          }
        </div>
        <label class="check-row">
          <input id="cfgMinimizeTray" type="checkbox" ${state.app?.session.minimizeToTray ? "checked" : ""} />
          <span>${esc(t("set.minimizeTray"))}</span>
        </label>
        <label class="check-row">
          <input id="cfgMuteSounds" type="checkbox" ${state.app?.session.soundMuted ? "checked" : ""} />
          <span>${esc(t("set.muteSounds"))}</span>
        </label>
        <div class="btn-row" style="margin-top:12px;">
          <button type="button" class="btn btn-sm" data-action="exportBackup">${esc(t("set.exportBackup"))}</button>
          <button type="button" class="btn btn-sm" data-action="restoreBackup">${esc(t("set.restoreBackup"))}</button>
          <button type="button" class="btn btn-sm btn-primary" data-action="exportHtmlReport">${esc(t("set.exportHtmlReport"))}</button>
          <input id="restoreBackupFile" type="file" accept="application/json,.json" hidden />
        </div>
      </div>
    </div>
  `;
}

export function collectSettingsPatch(): {
  ok: boolean;
  error?: string;
  patch?: Record<string, unknown>;
} {
  const checkedSymbols = Array.from(
    document.querySelectorAll<HTMLInputElement>(".sym-check:checked")
  ).map((el) => el.value);

  const val = (id: string): string =>
    (document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null)?.value ?? "";
  const numVal = (id: string, fallback: number): number => {
    const raw = val(id).trim();
    if (raw === "") return fallback;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  };
  const checked = (id: string): boolean =>
    (document.getElementById(id) as HTMLInputElement | null)?.checked ?? false;

  const throttle = numVal("cfgThrottle", 15);
  const killDd = numVal("cfgKillDd", 20);
  if (throttle >= killDd) {
    return { ok: false, error: t("set.badThrottle") };
  }

  const symbolStrategies: Record<string, string> = {};
  for (const sym of SETTINGS_SYMBOLS) {
    const ov = val(`cfgSymStrat-${sym}`).trim();
    if (ov) symbolStrategies[sym] = ov;
  }

  return {
    ok: true,
    patch: {
      instanceName: val("cfgInstance"),
      strategyName: val("cfgStrategy"),
      symbols: checkedSymbols.length > 0 ? checkedSymbols : ["BTC_USDT"],
      symbolStrategies,
      risk: {
        initialCapital: Math.min(1_000_000, Math.max(100, numVal("cfgCapital", 1000))),
        riskPerTradePct: Math.min(5, Math.max(0.1, numVal("cfgRiskPct", 1.0))),
        maxLeverage: Math.min(50, Math.max(1, Math.floor(numVal("cfgMaxLev", 3)))),
        maxConcurrentPositions: Math.min(12, Math.max(1, Math.floor(numVal("cfgMaxPos", 3)))),
        maxPositionsPerCluster: Math.min(6, Math.max(1, Math.floor(numVal("cfgMaxCluster", 1)))),
        drawdownThrottlePct: Math.max(2, throttle),
        maxDrawdownKillPct: Math.min(50, Math.max(5, killDd)),
        dailyMaxLossPct: Math.min(25, Math.max(0, numVal("cfgDailyMaxLoss", 0))),
        takerFeeRate: Math.max(0, numVal("cfgFeePct", 0.02)) / 100,
        slippageRate: Math.max(0, numVal("cfgSlipPct", 0.01)) / 100,
        maxAllowedSpreadPct: Math.max(0.01, numVal("cfgSpreadPct", 0.15)),
        tradfiWeekendFilter: checked("cfgTradfiFilter"),
        feeMode: (val("cfgFeeMode") as "mexc_auto" | "conservative" | "manual") || "mexc_auto",
        sizingMode: (val("cfgSizingMode") as "fixed" | "vol_scaled" | "quarter_kelly") || "fixed",
        lossStreakCoolOff: checked("cfgLossCoolOff"),
        coolOffMinutes: Math.min(240, Math.max(5, Math.floor(numVal("cfgCoolOffMin", 45)))),
        symbolCooldownMinutes: Math.min(180, Math.max(0, Math.floor(numVal("cfgSymCooldownMin", 15)))),
        orderExecutionMode:
          (val("cfgExecMode") as "taker_market" | "maker_post_only") || "taker_market",
        liveMaxOrderUsdt: Math.min(5000, Math.max(10, numVal("cfgLiveCap", 50))),
        macroBlackoutGuard: checked("cfgMacroGuard"),
        macroBlackoutMinutes: Math.min(120, Math.max(5, Math.floor(numVal("cfgMacroMin", 30)))),
        dailyReportEnabled: checked("cfgDailyReport"),
        timeStopHours: Math.min(168, Math.max(0, Math.floor(numVal("cfgTimeStop", 0)))),
        extremeFundingAlertPct: Math.min(2, Math.max(0, numVal("cfgFundingAlert", 0.05))),
      },
    },
  };
}

export function applyPresetToSettingsForm(raw: unknown): boolean {
  if (!raw || typeof raw !== "object") return false;
  const obj = raw as Record<string, unknown>;
  const risk = (obj.risk && typeof obj.risk === "object" ? obj.risk : obj) as Record<string, unknown>;
  const setVal = (id: string, v: unknown): void => {
    const el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null;
    if (el && v !== undefined && v !== null) el.value = String(v);
  };
  const setChk = (id: string, v: unknown): void => {
    const el = document.getElementById(id) as HTMLInputElement | null;
    if (el && typeof v === "boolean") el.checked = v;
  };
  if (typeof obj.strategyName === "string") setVal("cfgStrategy", obj.strategyName);
  if (Array.isArray(obj.symbols)) {
    const set = new Set(obj.symbols.map(String));
    document.querySelectorAll<HTMLInputElement>(".sym-check").forEach((el) => {
      el.checked = set.has(el.value);
    });
  }
  if (obj.symbolStrategies && typeof obj.symbolStrategies === "object") {
    const ss = obj.symbolStrategies as Record<string, string>;
    for (const sym of SETTINGS_SYMBOLS) setVal(`cfgSymStrat-${sym}`, ss[sym] ?? "");
  }
  if (risk.riskPerTradePct !== undefined) setVal("cfgRiskPct", risk.riskPerTradePct);
  if (risk.maxLeverage !== undefined) setVal("cfgMaxLev", risk.maxLeverage);
  if (risk.maxConcurrentPositions !== undefined) setVal("cfgMaxPos", risk.maxConcurrentPositions);
  if (risk.maxPositionsPerCluster !== undefined) setVal("cfgMaxCluster", risk.maxPositionsPerCluster);
  if (risk.drawdownThrottlePct !== undefined) setVal("cfgThrottle", risk.drawdownThrottlePct);
  if (risk.maxDrawdownKillPct !== undefined) setVal("cfgKillDd", risk.maxDrawdownKillPct);
  if (risk.dailyMaxLossPct !== undefined) setVal("cfgDailyMaxLoss", risk.dailyMaxLossPct);
  if (risk.maxAllowedSpreadPct !== undefined) setVal("cfgSpreadPct", risk.maxAllowedSpreadPct);
  if (typeof risk.sizingMode === "string") setVal("cfgSizingMode", risk.sizingMode);
  if (typeof risk.feeMode === "string") {
    applyFeePresetUi(
      (risk.feeMode as "mexc_auto" | "conservative" | "manual") || "mexc_auto",
      state.app?.snapshot
    );
  }
  if (typeof risk.orderExecutionMode === "string") {
    applyExecModeUi(
      risk.orderExecutionMode === "maker_post_only" ? "maker_post_only" : "taker_market"
    );
  }
  setChk("cfgTradfiFilter", risk.tradfiWeekendFilter);
  setChk("cfgLossCoolOff", risk.lossStreakCoolOff);
  setChk("cfgMacroGuard", risk.macroBlackoutGuard);
  setChk("cfgDailyReport", risk.dailyReportEnabled);
  if (risk.coolOffMinutes !== undefined) setVal("cfgCoolOffMin", risk.coolOffMinutes);
  if (risk.symbolCooldownMinutes !== undefined) setVal("cfgSymCooldownMin", risk.symbolCooldownMinutes);
  if (risk.macroBlackoutMinutes !== undefined) setVal("cfgMacroMin", risk.macroBlackoutMinutes);
  if (risk.timeStopHours !== undefined) setVal("cfgTimeStop", risk.timeStopHours);
  if (risk.extremeFundingAlertPct !== undefined) setVal("cfgFundingAlert", risk.extremeFundingAlertPct);
  syncLeverageWarningUi();
  return true;
}
