import { installChartCrosshair } from "./charts.ts";
import { closeCandleModal, isCandleModalOpen, openCandleModal } from "./chartModal.ts";
import {
  buildPaletteCommands,
  filterPaletteCommands,
  renderCommandPaletteHtml,
} from "./commandPalette.ts";
import {
  animateNumber,
  detectTradeAlerts,
  fireAlert,
  installTooltips,
  playChime,
  setAlertsEnabled,
  showToast,
  tickCountdown,
} from "./extras.ts";
import { buildCompactFeedHtml, esc, fmtMoney, fmtPrice, ICONS } from "./format.ts";
import { getLang, setLang, t, type LangId } from "./i18n.ts";
import {
  backend,
  fallbackSession,
  getTabTitle,
  resetSessionState,
  state,
  TAB_ORDER,
  type TabId,
  type ThemeId,
} from "./state.ts";
import type { CloudSnapshot } from "./types.ts";
import { syncUpdateUi } from "./updaterUi.ts";
import {
  dismissSplashOverlay,
  mountAuthShell,
  renderSplashOverlay,
  syncAuthShellUi,
} from "./views/auth.ts";
import { patchDashboardInPlace, renderDashboardHtml } from "./views/dashboard.ts";
import {
  JOURNAL_TAG_PRESETS,
  patchPositionsInPlace,
  renderPositionsHtml,
} from "./views/positions.ts";
import {
  patchBacktestCard,
  patchCompareCard,
  patchCorrelationCard,
  patchMonteCarloCard,
  patchSimulator,
  renderSimulatorHtml,
  resetSimSliders,
  simParams,
} from "./views/analytics.ts";
import {
  patchGlossaryList,
  renderGlossaryHtml,
  type GlossaryCat,
} from "./views/glossary.ts";
import { patchNewsInPlace, renderNewsHtml } from "./views/news.ts";
import {
  applyExecModeUi,
  applyFeePresetUi,
  applyPresetToSettingsForm,
  collectSettingsPatch,
  patchPreflightBox,
  renderSettingsHtml,
  syncLeverageWarningUi,
} from "./views/settings.ts";
import { patchTelegramInPlace, renderTelegramHtml } from "./views/telegram.ts";
import {
  buildCalcPreviewHtml,
  destroyBotLwChart,
  patchBotChartBox,
  patchTerminalDeskOnly,
  patchTerminalInPlace,
  renderTerminalHtml,
  replaceTradingViewIframe,
  resolveTvSymbol,
  setBotChartDragHandler,
  TV_TO_MEXC_TF,
} from "./views/tradingview.ts";

function applyTheme(next: ThemeId): void {
  state.theme = next;
  localStorage.setItem("mexc-quant-theme", next);
  if (next === "obsidian") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", next);

  const popThemeBtn = document.getElementById("popThemeLabel");
  if (popThemeBtn) popThemeBtn.textContent = t("pop.theme", { theme: state.theme.toUpperCase() });
}

function applyPrivacyMode(on: boolean): void {
  state.privacyMode = on;
  localStorage.setItem("mexc-quant-privacy", on ? "on" : "off");
  document.body.classList.toggle("privacy-mode", on);
  const btn = document.getElementById("topbarPrivacyBtn");
  if (btn) {
    btn.innerHTML = on ? ICONS.eyeOff : ICONS.eye;
    btn.title = on ? t("topbar.privacyShow") : t("topbar.privacyHide");
    btn.classList.toggle("active", on);
  }
}

async function syncMaxButtonIcon(): Promise<void> {
  try {
    const maximized = await backend.window.isMaximized();
    document.querySelectorAll<HTMLButtonElement>(".win-max-btn").forEach((btn) => {
      btn.innerHTML = maximized ? ICONS.restore : ICONS.max;
      btn.title = maximized ? t("win.restore") : t("win.max");
    });
  } catch {
    // Ignore
  }
}

function getStatusMeta(snap: CloudSnapshot): { label: string; dotClass: string } {
  const { stats } = snap;
  if (!state.app?.cloudConnected) return { label: t("status.offline"), dotClass: "warn" };
  if (stats.killSwitch) return { label: `${snap.profileName.toUpperCase()} · KILL`, dotClass: "bad" };
  if (stats.paused) return { label: `${snap.profileName.toUpperCase()} · ${t("status.paused")}`, dotClass: "warn" };
  if (stats.throttled) return { label: `${snap.profileName.toUpperCase()} · -50%`, dotClass: "warn" };
  return { label: `${snap.profileName.toUpperCase()} · 24/7`, dotClass: "ok" };
}

function mountAppShell(snap: CloudSnapshot): void {
  const root = document.getElementById("root");
  if (!root) return;
  state.mountedShell = "app";

  root.innerHTML = `
    <div class="app-shell">
      <aside class="rail" data-tauri-drag-region>
        <button class="rail-logo" data-tab="dashboard" title="MEXC Quant" aria-label="Dashboard">
          <img src="./logo.png" alt="MEXC Quant" />
        </button>

        <nav class="rail-tray" role="tablist" aria-label="${esc(t("nav.label"))}">
          <div id="railIndicator" class="rail-indicator"></div>
          <button class="rail-btn" data-tab="dashboard" title="${esc(getTabTitle("dashboard"))} (1)">${ICONS.dashboard}</button>
          <button class="rail-btn" data-tab="terminal" title="${esc(getTabTitle("terminal"))} (2)">${ICONS.terminal}</button>
          <button class="rail-btn" data-tab="research" title="${esc(getTabTitle("research"))} (3)">${ICONS.research}</button>
          <button class="rail-btn" data-tab="telegram" title="${esc(getTabTitle("telegram"))} (4)">${ICONS.telegram}</button>
          <button class="rail-btn" data-tab="settings" title="${esc(getTabTitle("settings"))} (5)">${ICONS.settings}</button>
        </nav>

        <div class="rail-footer">
          <button class="rail-btn" data-action="cycleTheme" title="${esc(t("pop.theme", { theme: state.theme.toUpperCase() }))}">${ICONS.theme}</button>
          <button id="railAvatarBtn" class="avatar-btn" data-action="toggleAccountPopover" title="${esc(t("pop.account"))}">A</button>
          <div id="railStatusDot" class="status-dot"></div>
        </div>
      </aside>

      <div class="main-area">
        <div class="ambient-glow"></div>

        <header class="topbar" data-tauri-drag-region>
          <div class="topbar-left" data-tauri-drag-region>
            <span id="topbarTitle" class="topbar-title">${esc(getTabTitle(state.activeTab))}</span>
            <span id="topbarStrategy" class="topbar-sub"></span>
          </div>

          <div class="topbar-right">
            <button type="button" class="btn btn-sm cmd-trigger-btn" data-action="openCmdPalette" title="Ctrl+K">
              <span>${esc(t("cmd.btnLabel"))}</span>
              <span class="mono cmd-kbd-mini">Ctrl+K</span>
            </button>
            <div id="topbarUpdateSlot"></div>
            <div id="topbarScan" class="scan-pill" title="${esc(t("topbar.scanTitle"))}">
              <span id="topbarWsDot" class="status-dot ok" style="display:none;width:6px;height:6px;margin-right:2px;"></span>
              <svg width="18" height="18" viewBox="0 0 20 20"><circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" stroke-opacity=".18" stroke-width="2"/><circle id="topbarScanRing" cx="10" cy="10" r="8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-dasharray="50.27" stroke-dashoffset="50.27" transform="rotate(-90 10 10)"/></svg>
              <span id="topbarScanLabel" class="mono">Scan --:--</span>
            </div>
            <div class="status-pill">
              <span id="topbarDot" class="status-dot"></span>
              <span id="topbarStatus">24/7</span>
            </div>
            <button id="topbarPrivacyBtn" class="privacy-btn" data-action="togglePrivacy" title="${esc(state.privacyMode ? t("topbar.privacyShow") : t("topbar.privacyHide"))}">
              ${state.privacyMode ? ICONS.eyeOff : ICONS.eye}
            </button>
            <div id="topbarEquity" class="status-pill mono money-val">1,000.00 USDT</div>
            <div class="win-controls">
              <button class="win-btn" data-win="min" title="${esc(t("win.min"))}">${ICONS.min}</button>
              <button class="win-btn win-max-btn" data-win="max" title="${esc(t("win.max"))}">${ICONS.max}</button>
              <button class="win-btn close" data-win="close" title="${esc(t("win.close"))}">${ICONS.close}</button>
            </div>
          </div>
        </header>

        <main id="viewport" class="viewport scroll-thin"></main>
      </div>
    </div>

    <div id="accountPopover" class="account-popover">
      <div style="display:flex;align-items:center;gap:10px;padding-bottom:10px;border-bottom:1px solid var(--color-line);">
        <div id="popAvatar" class="avatar-btn" style="width:34px;height:34px;pointer-events:none;">A</div>
        <div style="min-width:0;">
          <div id="popName" class="brand" style="font-weight:600;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;"></div>
          <div id="popMeta" class="mono text-faint" style="font-size:11px;"></div>
        </div>
      </div>
      <div id="popLinkSlot"></div>
      <div style="display:flex;flex-direction:column;gap:6px;margin-top:10px;">
        <button id="popUpdateBtn" class="btn btn-sm" style="justify-content:flex-start;" data-action="checkUpdates"></button>
        <button id="popThemeLabel" class="btn btn-sm" style="justify-content:flex-start;" data-action="cycleTheme">${esc(t("pop.theme", { theme: state.theme.toUpperCase() }))}</button>
        <button id="popLangLabel" class="btn btn-sm" style="justify-content:flex-start;" data-action="toggleLang">${esc(t("pop.lang"))}</button>
        <button class="btn btn-danger btn-sm" style="justify-content:flex-start;" data-action="logout">${esc(t("pop.logout"))}</button>
      </div>
    </div>

    <div id="modalBackdrop" class="modal-backdrop" role="dialog" aria-modal="true">
      <div id="modalCard" class="modal-card"></div>
    </div>
    <div id="cmdPaletteSlot"></div>
  `;

  syncShellChrome(snap);
  renderActiveTab(snap, "enter");
  syncUpdateUi();
  void syncMaxButtonIcon();
}

function syncAccountPopover(snap: CloudSnapshot): void {
  const pop = document.getElementById("accountPopover");
  if (!pop) return;
  const displayName = snap.profileName || snap.username || "A";

  const avatar = document.getElementById("popAvatar");
  if (avatar) avatar.textContent = displayName.charAt(0).toUpperCase();
  const nameEl = document.getElementById("popName");
  if (nameEl) nameEl.textContent = displayName;
  const metaEl = document.getElementById("popMeta");
  if (metaEl) metaEl.textContent = `@${snap.username} · Cloud 24/7`;

  const linkSlot = document.getElementById("popLinkSlot");
  if (linkSlot) {
    const code = !snap.telegramLinked && snap.telegramLinkCode ? snap.telegramLinkCode : "";
    if (linkSlot.dataset.linkCode !== code) {
      linkSlot.dataset.linkCode = code;
      linkSlot.innerHTML = code
        ? `<div style="margin-top:10px;padding:8px 10px;border-radius:10px;background:var(--color-panel);border:1px solid var(--color-line);">
            <div class="text-muted" style="font-size:11px;">${esc(t("pop.linkTg"))}</div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:5px;">
              <span class="mono selectable" style="font-size:12px;font-weight:600;">/link ${esc(code)}</span>
              <button class="btn btn-sm" data-copy="/link ${esc(code)}">${esc(t("common.copy"))}</button>
            </div>
          </div>`
        : "";
    }
  }

  pop.classList.toggle("open", state.accountPopoverOpen);
}

function syncShellChrome(snap: CloudSnapshot): void {
  const tabIdx = Math.max(0, TAB_ORDER.indexOf(state.activeTab));
  const indicator = document.getElementById("railIndicator");
  if (indicator) {
    indicator.style.transform = `translate3d(0, ${tabIdx * 43}px, 0)`;
  }

  document.querySelectorAll<HTMLElement>(".rail-tray .rail-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === state.activeTab);
  });

  const titleEl = document.getElementById("topbarTitle");
  if (titleEl) titleEl.textContent = getTabTitle(state.activeTab);

  const stratEl = document.getElementById("topbarStrategy");
  if (stratEl) stratEl.textContent = `${snap.config.strategyName} · 1h/4h`;

  const { label, dotClass } = getStatusMeta(snap);
  const statusEl = document.getElementById("topbarStatus");
  if (statusEl) statusEl.textContent = label;

  for (const dotId of ["topbarDot", "railStatusDot"]) {
    const d = document.getElementById(dotId);
    if (d) d.className = `status-dot ${dotClass}`;
  }

  const eqEl = document.getElementById("topbarEquity");
  if (eqEl) animateNumber(eqEl, snap.stats.equity, (v) => `${fmtMoney(v)} USDT`);

  const avatarBtn = document.getElementById("railAvatarBtn");
  if (avatarBtn) {
    avatarBtn.textContent = (snap.profileName || "A").charAt(0).toUpperCase();
  }

  syncAccountPopover(snap);
}

function syncModal(): void {
  const backdrop = document.getElementById("modalBackdrop");
  const card = document.getElementById("modalCard");
  if (!backdrop || !card) return;
  if (!state.confirmModal) {
    backdrop.classList.remove("open");
    return;
  }
  const m = state.confirmModal;
  const bodyHtml = m.bodyHtml
    ? m.bodyHtml
    : `<div class="text-muted" style="margin-top:8px;font-size:12.5px;line-height:1.5;">${esc(m.body)}</div>`;
  const actionsHtml = m.hideActions
    ? ""
    : `<div class="btn-row" style="justify-content:flex-end;margin-top:18px;">
        <button class="btn" data-action="cancelModal">${esc(t("common.cancel"))}</button>
        <button class="btn ${m.danger ? "btn-danger" : "btn-primary"}" data-action="confirmModal">${esc(m.confirmLabel)}</button>
      </div>`;
  card.innerHTML = `
    <div class="brand" style="font-size:15px;font-weight:600;">${esc(m.title)}</div>
    ${bodyHtml}
    ${actionsHtml}
  `;
  backdrop.classList.add("open");
}

function buildDashSubBar(snap: CloudSnapshot): string {
  const openN = snap.openPositionsWithMark.length;
  return `
    <div class="subtab-bar">
      <button class="subtab-btn ${state.dashSubTab === "overview" ? "active" : ""}" data-subtab="dash:overview">
        ${esc(t("sub.overview"))}
      </button>
      <button class="subtab-btn ${state.dashSubTab === "positions" ? "active" : ""}" data-subtab="dash:positions">
        <span>${esc(t("sub.positions"))}</span>
        <span id="dashPosSubBadge" class="subtab-count mono">${openN}</span>
      </button>
    </div>
  `;
}

function buildResearchSubBar(): string {
  return `
    <div class="subtab-bar">
      <button class="subtab-btn ${state.researchSubTab === "news" ? "active" : ""}" data-subtab="research:news">
        ${esc(t("sub.news"))}
      </button>
      <button class="subtab-btn ${state.researchSubTab === "simulator" ? "active" : ""}" data-subtab="research:simulator">
        ${esc(t("sub.simulator"))}
      </button>
      <button class="subtab-btn ${state.researchSubTab === "glossary" ? "active" : ""}" data-subtab="research:glossary">
        ${esc(t("sub.glossary"))}
      </button>
    </div>
  `;
}

function renderActiveTab(
  snap: CloudSnapshot,
  transition: "none" | "enter" | "from-right" | "from-left" = "enter"
): void {
  const vp = document.getElementById("viewport");
  if (!vp) return;
  const err = state.app?.cloudError || "";
  let inner = "";
  if (state.activeTab === "dashboard") {
    inner =
      buildDashSubBar(snap) +
      (state.dashSubTab === "positions" ? renderPositionsHtml(snap) : renderDashboardHtml(snap, err));
  } else if (state.activeTab === "terminal") {
    inner = renderTerminalHtml(snap);
  } else if (state.activeTab === "research") {
    const body =
      state.researchSubTab === "simulator"
        ? renderSimulatorHtml(snap)
        : state.researchSubTab === "glossary"
        ? renderGlossaryHtml()
        : renderNewsHtml(snap);
    inner = buildResearchSubBar() + body;
  } else if (state.activeTab === "telegram") {
    inner = renderTelegramHtml(snap);
  } else {
    inner = renderSettingsHtml(snap);
  }

  const animCls =
    transition === "from-right"
      ? "tab-from-right"
      : transition === "from-left"
      ? "tab-from-left"
      : transition === "enter"
      ? "view-enter"
      : "";

  vp.innerHTML = `<div class="${animCls}">${inner}</div>`;
  vp.scrollTop = 0;

  if (state.activeTab === "settings") {
    syncUpdateUi();
  }
  if (state.activeTab === "research" && state.researchSubTab === "simulator") {
    patchSimulator(snap);
    if (!state.corrResult && !state.corrLoading) {
      void loadCorrelationMatrix();
    }
  }
  if (
    state.activeTab === "research" &&
    state.researchSubTab === "news" &&
    !state.newsData &&
    !state.newsLoading
  ) {
    void loadNewsFeed(false);
  }
  if (
    state.activeTab === "research" &&
    state.researchSubTab === "news" &&
    !state.macroData &&
    !state.macroLoading
  ) {
    void loadMacroFeed(false);
  }
  if (
    state.activeTab === "terminal" &&
    state.termSubTab === "chart" &&
    state.tvChartMode === "bot"
  ) {
    if (!state.botChartData && !state.botChartLoading) {
      void loadBotChart();
    } else if (state.botChartData) {
      requestAnimationFrame(() => {
        if (state.app?.snapshot) patchBotChartBox(state.app.snapshot);
      });
    }
  }
  if (state.activeTab === "terminal" && state.deskReports.length === 0 && !state.deskLoading) {
    void loadDeskReports();
  }
  if (state.activeTab === "telegram") {
    requestAnimationFrame(() => {
      vp.querySelectorAll<HTMLElement>(".tg-chat-canvas").forEach((c) => {
        c.scrollTop = c.scrollHeight;
      });
    });
  }
}

async function loadNewsFeed(forceRefresh: boolean): Promise<void> {
  if (state.newsLoading) return;
  state.newsLoading = true;
  state.newsError = "";
  if (state.activeTab === "research" && state.researchSubTab === "news" && state.app?.snapshot) {
    patchNewsInPlace(state.app.snapshot);
  }
  try {
    state.newsData = await backend.getNews(forceRefresh);
  } catch (err) {
    state.newsError = err instanceof Error ? err.message : String(err);
    showToast(t("common.error", { msg: state.newsError }));
  } finally {
    state.newsLoading = false;
    if (state.activeTab === "research" && state.researchSubTab === "news" && state.app?.snapshot) {
      patchNewsInPlace(state.app.snapshot);
    }
  }
}

async function loadMacroFeed(forceRefresh: boolean): Promise<void> {
  if (state.macroLoading) return;
  state.macroLoading = true;
  state.macroError = "";
  if (state.activeTab === "research" && state.researchSubTab === "news" && state.app?.snapshot) {
    patchNewsInPlace(state.app.snapshot);
  }
  try {
    state.macroData = await backend.getMacro(forceRefresh);
  } catch (err) {
    state.macroError = err instanceof Error ? err.message : String(err);
    if (forceRefresh) showToast(t("common.error", { msg: state.macroError }));
  } finally {
    state.macroLoading = false;
    if (state.activeTab === "research" && state.researchSubTab === "news" && state.app?.snapshot) {
      patchNewsInPlace(state.app.snapshot);
    }
  }
}

let botChartReqSeq = 0;

async function loadBotChart(): Promise<void> {
  const seq = ++botChartReqSeq;
  const reqSym = state.tvSymbol;
  const tf = TV_TO_MEXC_TF[state.tvInterval] || "Min60";
  state.botChartLoading = true;
  state.botChartError = "";
  if (state.activeTab === "terminal" && state.termSubTab === "chart" && state.tvChartMode === "bot" && state.app?.snapshot) {
    patchBotChartBox(state.app.snapshot);
  }
  try {
    const res = await backend.getCandles(reqSym, 100, tf);
    if (seq === botChartReqSeq && state.tvSymbol === reqSym) {
      state.botChartData = res;
    }
  } catch (err) {
    if (seq === botChartReqSeq && state.tvSymbol === reqSym) {
      state.botChartError = err instanceof Error ? err.message : String(err);
    }
  } finally {
    if (seq === botChartReqSeq) {
      state.botChartLoading = false;
      if (state.activeTab === "terminal" && state.termSubTab === "chart" && state.tvChartMode === "bot" && state.app?.snapshot) {
        patchBotChartBox(state.app.snapshot);
      }
    }
  }
}

async function loadCorrelationMatrix(): Promise<void> {
  if (state.corrLoading) return;
  state.corrLoading = true;
  state.corrError = "";
  if (state.activeTab === "research" && state.researchSubTab === "simulator") patchCorrelationCard();
  try {
    state.corrResult = await backend.getCorrelation();
  } catch (err) {
    state.corrError = err instanceof Error ? err.message : String(err);
  } finally {
    state.corrLoading = false;
    if (state.activeTab === "research" && state.researchSubTab === "simulator") patchCorrelationCard();
  }
}

async function loadDeskReports(): Promise<void> {
  if (state.deskLoading) return;
  state.deskLoading = true;
  state.deskError = null;
  if (state.activeTab === "terminal") patchTerminalDeskOnly(state.app?.snapshot ?? undefined);
  try {
    const res = await backend.desk();
    state.deskReports = res.reports ?? [];
    state.deskUpdatedAt = res.updatedAt || Date.now();
  } catch (err) {
    state.deskError = err instanceof Error ? err.message : String(err);
    showToast(t("common.error", { msg: state.deskError }));
  } finally {
    state.deskLoading = false;
    if (state.activeTab === "terminal") patchTerminalDeskOnly(state.app?.snapshot ?? undefined);
  }
}

function renderAll(forceTabRemount = false): void {
  const appState = state.app;
  if (!appState) return;

  if (!appState.authenticated || !appState.snapshot) {
    if (state.mountedShell !== "auth") mountAuthShell();
    else syncAuthShellUi();
    syncUpdateUi();
    return;
  }

  const snap = appState.snapshot;
  if (state.mountedShell !== "app") {
    mountAppShell(snap);
    return;
  }

  syncShellChrome(snap);
  syncUpdateUi();

  if (forceTabRemount) {
    const curIdx = TAB_ORDER.indexOf(state.activeTab);
    const dir =
      curIdx > state.prevTabIdx ? "from-right" : curIdx < state.prevTabIdx ? "from-left" : "enter";
    state.prevTabIdx = curIdx;
    renderActiveTab(snap, dir);
  } else if (state.activeTab === "dashboard") {
    const subBadge = document.getElementById("dashPosSubBadge");
    if (subBadge) subBadge.textContent = String(snap.openPositionsWithMark.length);
    const ok =
      state.dashSubTab === "positions"
        ? patchPositionsInPlace(snap)
        : patchDashboardInPlace(snap, appState.cloudError);
    if (!ok) renderActiveTab(snap, "none");
  } else if (state.activeTab === "terminal") {
    if (!patchTerminalInPlace(snap)) renderActiveTab(snap, "none");
  } else if (state.activeTab === "research") {
    const ok =
      state.researchSubTab === "simulator"
        ? patchSimulator(snap)
        : state.researchSubTab === "news"
        ? patchNewsInPlace(snap)
        : Boolean(document.getElementById("glossaryList"));
    if (!ok) renderActiveTab(snap, "none");
  } else if (state.activeTab === "telegram") {
    if (!patchTelegramInPlace(snap)) renderActiveTab(snap, "none");
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(msg)), ms);
    p.then(
      (v) => {
        window.clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        window.clearTimeout(timer);
        reject(e);
      }
    );
  });
}

async function runUpdateCheck(): Promise<void> {
  if (state.updateBusy) return;
  state.accountPopoverOpen = false;
  document.getElementById("accountPopover")?.classList.remove("open");
  state.updateBannerDismissed = false;
  state.updateBusy = "check";
  if (state.app) state.app.updater = { ...state.app.updater, status: "checking", error: null };
  syncUpdateUi();
  showToast(t("upd.toast.checking"));
  try {
    const nextUpd = await withTimeout(
      backend.checkForUpdates(),
      30000,
      t("upd.toast.timeout")
    );
    if (state.app) state.app.updater = nextUpd;
    state.updateBusy = null;
    syncUpdateUi();
    if (nextUpd.status === "available" && nextUpd.latestVersion) {
      showToast(t("upd.newAvail", { ver: nextUpd.latestVersion }));
    } else if (nextUpd.status === "error") {
      showToast(nextUpd.error || t("upd.toast.timeout"));
    } else {
      showToast(
        t("upd.toast.upToDate") + (nextUpd.currentVersion ? ` (v${nextUpd.currentVersion})` : "") + "."
      );
    }
  } catch (err) {
    if (state.app) {
      state.app.updater = {
        ...state.app.updater,
        status: "error",
        error: err instanceof Error ? err.message : String(err),
      };
    }
    showToast(t("common.error", { msg: err instanceof Error ? err.message : String(err) }));
  } finally {
    state.updateBusy = null;
    syncUpdateUi();
  }
}

async function runUpdateInstall(): Promise<void> {
  if (state.updateBusy === "install") return;
  state.updateBannerDismissed = false;
  state.updateBusy = "install";
  syncUpdateUi();
  showToast(t("upd.toast.installing"));
  try {
    const res = await backend.installUpdate();
    if (!res.ok) showToast(res.message || "Update failed.");
  } catch (err) {
    showToast(t("common.error", { msg: err instanceof Error ? err.message : String(err) }));
  } finally {
    state.updateBusy = null;
    syncUpdateUi();
  }
}

function switchTab(nextTab: TabId): void {
  if (nextTab === state.activeTab) return;
  if (state.activeTab === "terminal") destroyBotLwChart();
  state.activeTab = nextTab;
  state.settingsDirty = false;
  renderAll(true);
}

function navigateTo(target: string): void {
  if (target === "positions") {
    state.dashSubTab = "positions";
    if (state.activeTab === "dashboard") {
      renderAll(true);
      return;
    }
    switchTab("dashboard");
    return;
  }
  if (target === "tradingview") {
    state.termSubTab = "chart";
    if (state.activeTab === "terminal") {
      renderAll(true);
      return;
    }
    switchTab("terminal");
    return;
  }
  if (target === "desk") {
    state.termSubTab = "desk";
    if (state.activeTab === "terminal") {
      renderAll(true);
      return;
    }
    switchTab("terminal");
    return;
  }
  if (target === "news" || target === "simulator" || target === "glossary") {
    state.researchSubTab = target;
    if (state.activeTab === "research") {
      renderAll(true);
      return;
    }
    switchTab("research");
    return;
  }
  if (TAB_ORDER.includes(target as TabId)) {
    switchTab(target as TabId);
  }
}

function switchLanguage(next: LangId): void {
  setLang(next);
  if (!state.app?.authenticated || !state.app?.snapshot) {
    mountAuthShell();
    syncUpdateUi();
  } else {
    mountAppShell(state.app.snapshot);
    applyPrivacyMode(state.privacyMode);
  }
  showToast(t("toast.lang"));
}

function openManualOrderModal(): void {
  const syms = state.app?.snapshot?.config.symbols?.length
    ? state.app.snapshot.config.symbols
    : ["BTC_USDT", "ETH_USDT", "SOL_USDT", "XAU_USDT", "NAS100_USDT", "SPX500_USDT"];
  const opts = syms.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
  state.confirmModal = {
    title: t("dash.manualModal.title"),
    body: "",
    hideActions: true,
    confirmLabel: "",
    bodyHtml: `
      <div class="text-muted" style="margin-top:8px;font-size:12.5px;line-height:1.5;">
        ${esc(t("dash.manualModal.desc"))}
      </div>
      <div class="field" style="margin-top:12px;">
        <label for="manualSym">${esc(t("dash.manualModal.asset"))}</label>
        <select id="manualSym" class="select mono">${opts}</select>
      </div>
      <div class="btn-row" style="justify-content:flex-end;margin-top:18px;gap:8px;">
        <button class="btn" data-action="cancelModal">${esc(t("common.cancel"))}</button>
        <button class="btn btn-ok" data-action="submitManualLong">${esc(t("dash.manualModal.buy"))}</button>
        <button class="btn btn-danger" data-action="submitManualShort">${esc(t("dash.manualModal.sell"))}</button>
      </div>
    `,
    onConfirm: async () => {},
  };
  syncModal();
}

installChartCrosshair();
installTooltips();
window.setInterval(tickCountdown, 1000);

setBotChartDragHandler((ev) => {
  const fieldLabel = ev.field === "stopLoss" ? t("term.slLabel") : t("term.tpLabel");
  const estStr = `${fmtMoney(ev.estPnlUsdt, true)} USDT`;
  state.confirmModal = {
    title: t("term.dragConfirmTitle", { field: fieldLabel, sym: ev.symbol }),
    body: t("term.dragConfirmBody", {
      field: fieldLabel,
      price: fmtPrice(ev.price),
      est: estStr,
    }),
    confirmLabel: t("common.save"),
    onConfirm: async () => {
      state.app = await backend.botAction("update-sl-tp", {
        symbol: ev.symbol,
        [ev.field]: ev.price,
      });
      showToast(t("term.slTpSaved", { sym: ev.symbol }));
    },
  };
  syncModal();
});

// Hide broken remote cover images gracefully (CSP-safe, no inline onerror)
document.addEventListener(
  "error",
  (ev) => {
    const img = ev.target as HTMLElement | null;
    if (img && img.tagName === "IMG" && img.classList.contains("news-cover-img")) {
      img.classList.add("is-broken");
    }
  },
  true
);

document.addEventListener("pointermove", (e) => {
  const card = (e.target as HTMLElement | null)?.closest<HTMLElement>(".gauge-card, .market-card, .hero-chart-card");
  if (!card) return;
  const r = card.getBoundingClientRect();
  card.style.setProperty("--mx", `${(e.clientX - r.left).toFixed(0)}px`);
  card.style.setProperty("--my", `${(e.clientY - r.top).toFixed(0)}px`);
});

document.addEventListener("input", (e) => {
  const target = e.target as HTMLElement;
  if (target.id === "simRisk" || target.id === "simLev") {
    if (state.app?.snapshot) patchSimulator(state.app.snapshot);
    return;
  }
  if (target.id === "cmdPaletteInput") {
    state.cmdPaletteQuery = (target as HTMLInputElement).value;
    state.cmdPaletteIndex = 0;
    syncCommandPalette(false);
    return;
  }
  if (
    target.id === "calcEntry" ||
    target.id === "calcSl" ||
    target.id === "calcTp" ||
    target.id === "calcRiskPct" ||
    target.id === "calcLev"
  ) {
    if (target.id === "calcEntry") state.calcEntry = (target as HTMLInputElement).value;
    if (target.id === "calcSl") state.calcSl = (target as HTMLInputElement).value;
    if (target.id === "calcTp") state.calcTp = (target as HTMLInputElement).value;
    if (target.id === "calcRiskPct") state.calcRiskPct = (target as HTMLInputElement).value;
    if (target.id === "calcLev") state.calcLeverage = (target as HTMLInputElement).value;
    const prevEl = document.getElementById("calcPreviewGrid");
    if (prevEl && state.app?.snapshot) {
      prevEl.innerHTML = buildCalcPreviewHtml(state.app.snapshot);
    }
    return;
  }
  if (target.id === "cfgAlerts") {
    const on = (target as HTMLInputElement).checked;
    setAlertsEnabled(on);
    if (on) playChime("open");
    showToast(on ? t("set.alertsOn") : t("set.alertsOff"));
    return;
  }
  if (target.matches("[data-glossary-search]")) {
    state.glossaryQuery = (target as HTMLInputElement).value;
    patchGlossaryList();
    return;
  }
  if (target.id === "cfgMaxLev") {
    syncLeverageWarningUi();
  }
  if (target.id === "cfgFeePct" || target.id === "cfgSlipPct") {
    applyFeePresetUi("manual", state.app?.snapshot);
  }
  if (state.activeTab === "settings" && target.closest("#viewport")) {
    state.settingsDirty = true;
  }
});

document.addEventListener("change", (e) => {
  const target = e.target as HTMLElement | null;
  if (!target) return;

  if (target instanceof HTMLSelectElement && target.dataset.histFilter) {
    const kind = target.dataset.histFilter;
    if (kind === "symbol") state.histFilterSymbol = target.value;
    else if (kind === "strategy") state.histFilterStrategy = target.value;
    else if (kind === "side") state.histFilterSide = target.value;
    else if (kind === "outcome") state.histFilterOutcome = target.value;
    else if (kind === "tag") state.histFilterTag = target.value;
    if (state.app?.snapshot) patchPositionsInPlace(state.app.snapshot);
    return;
  }

  if (target.id === "calcExpiry" && target instanceof HTMLSelectElement) {
    state.calcExpiryHours = target.value;
    return;
  }

  if (target.id === "cfgMinimizeTray" || target.id === "cfgMuteSounds") {
    const minTray = (document.getElementById("cfgMinimizeTray") as HTMLInputElement | null)?.checked;
    const muted = (document.getElementById("cfgMuteSounds") as HTMLInputElement | null)?.checked;
    void backend.setDesktopPrefs({ minimizeToTray: minTray, soundMuted: muted }).then((next) => {
      state.app = next;
    });
    return;
  }

  if (target.id === "restoreBackupFile" && target instanceof HTMLInputElement) {
    const file = target.files?.[0];
    target.value = "";
    if (!file) return;
    void file.text().then(async (txt) => {
      try {
        const parsed = JSON.parse(txt) as Record<string, unknown>;
        state.app = await backend.restoreBackup(parsed);
        showToast(t("set.restoreDone"));
        renderAll(false);
      } catch (err) {
        showToast(t("common.error", { msg: err instanceof Error ? err.message : String(err) }));
      }
    });
    return;
  }

  const inp = target instanceof HTMLInputElement ? target : null;
  if (!inp || inp.id !== "presetFileInput") return;
  const file = inp.files?.[0];
  inp.value = "";
  if (!file) return;
  void file.text().then((txt) => {
    try {
      const parsed = JSON.parse(txt) as unknown;
      if (applyPresetToSettingsForm(parsed)) {
        state.settingsDirty = true;
        showToast(t("set.presetImported"));
      } else {
        showToast(t("set.presetBad"));
      }
    } catch {
      showToast(t("set.presetBad"));
    }
  });
});

function syncCommandPalette(focusInput = true): void {
  const slot = document.getElementById("cmdPaletteSlot");
  if (!slot) return;
  if (!state.cmdPaletteOpen) {
    slot.innerHTML = "";
    return;
  }
  const activeInp = document.activeElement as HTMLInputElement | null;
  if (activeInp && activeInp.id === "cmdPaletteInput" && !focusInput) {
    const listEl = document.getElementById("cmdPaletteList");
    if (listEl) {
      const tmp = document.createElement("div");
      tmp.innerHTML = renderCommandPaletteHtml(state.app?.snapshot ?? null);
      const nextList = tmp.querySelector("#cmdPaletteList");
      if (nextList) listEl.innerHTML = nextList.innerHTML;
      return;
    }
  }
  slot.innerHTML = renderCommandPaletteHtml(state.app?.snapshot ?? null);
  if (focusInput) {
    const inp = document.getElementById("cmdPaletteInput") as HTMLInputElement | null;
    if (inp) {
      inp.focus();
      inp.select();
    }
  }
}

async function executePaletteCommand(cmdId: string): Promise<void> {
  state.cmdPaletteOpen = false;
  syncCommandPalette(false);
  const snap = state.app?.snapshot;

  if (cmdId.startsWith("nav:")) {
    const dest = cmdId.slice(4);
    if (dest === "positions" || dest === "desk" || dest === "news" || dest === "simulator" || dest === "glossary" || dest === "tradingview") {
      navigateTo(dest as "positions" | "desk" | "news" | "simulator" | "glossary" | "tradingview");
    } else {
      switchTab(dest as TabId);
    }
    return;
  }
  if (cmdId.startsWith("sym:")) {
    state.tvSymbol = cmdId.slice(4);
    state.termSubTab = "chart";
    state.botChartData = null;
    switchTab("terminal");
    return;
  }
  if (cmdId.startsWith("pos_close:") && snap) {
    const sym = cmdId.slice("pos_close:".length);
    state.app = await backend.botAction("close-position", { symbol: sym });
    showToast(t("pos.closeModal.done", { symbol: sym }));
    renderAll(false);
    return;
  }
  if (cmdId.startsWith("pos_be:") && snap) {
    const sym = cmdId.slice("pos_be:".length);
    const pos = snap.openPositionsWithMark.find((p) => p.symbol === sym);
    if (pos) {
      state.app = await backend.botAction("update-sl-tp", {
        symbol: sym,
        stopLoss: pos.entryPrice,
        takeProfit: pos.takeProfit,
      });
      showToast(t("term.slBeMoved", { sym }));
      renderAll(false);
    }
    return;
  }
  if (cmdId === "bot:pause") {
    state.app = await backend.botAction("pause");
    showToast(t("dash.toast.paused"));
    renderAll(false);
    return;
  }
  if (cmdId === "bot:resume") {
    state.app = await backend.botAction("resume");
    showToast(t("dash.toast.resumed"));
    renderAll(false);
    return;
  }
  if (cmdId === "bot:cycle") {
    state.app = await backend.botAction("cycle");
    showToast(t("dash.toast.refreshed"));
    renderAll(false);
    return;
  }
  if (cmdId === "bot:chartmode" && snap) {
    state.tvChartMode = state.tvChartMode === "tv" ? "bot" : "tv";
    if (state.tvChartMode === "tv") destroyBotLwChart();
    switchTab("terminal");
    if (state.tvChartMode === "bot") void loadBotChart();
    return;
  }
  if (cmdId === "pref:theme") {
    const order: ThemeId[] = ["obsidian", "graphite", "frost"];
    const next = order[(order.indexOf(state.theme) + 1) % order.length]!;
    applyTheme(next);
    showToast(t("toast.theme", { theme: next.toUpperCase() }));
    return;
  }
  if (cmdId === "pref:lang") {
    switchLanguage(getLang() === "en" ? "pt" : "en");
    return;
  }
  if (cmdId === "pref:privacy") {
    applyPrivacyMode(!state.privacyMode);
    showToast(state.privacyMode ? t("toast.privacyOn") : t("toast.privacyOff"));
    return;
  }
  if (cmdId === "export:csv") {
    const res = await backend.exportCsv();
    showToast(res.message);
    return;
  }
  if (cmdId === "export:backup") {
    const res = await backend.exportBackup();
    showToast(t("set.backupDone", { path: res.filePath ?? res.message }));
    return;
  }
  if (cmdId === "export:report" && snap) {
    const html = buildPrintableHtmlReport(snap);
    const res = await backend.exportReport(html);
    showToast(t("set.reportDone", { path: res.filePath ?? res.message }));
  }
}

function buildPrintableHtmlReport(snap: CloudSnapshot): string {
  const rows = snap.closedTrades
    .slice(0, 120)
    .map(
      (tr) =>
        `<tr><td>${new Date(tr.exitTime).toISOString().slice(0, 16).replace("T", " ")}</td><td>${esc(tr.symbol)}</td><td>${tr.side} ${tr.leverage}x</td><td>${tr.entryPrice.toFixed(4)} → ${tr.exitPrice.toFixed(4)}</td><td style="color:${tr.netPnlUsdt >= 0 ? "#0d8a5e" : "#c7384d"}">${tr.netPnlUsdt >= 0 ? "+" : ""}${tr.netPnlUsdt.toFixed(2)}</td><td>${tr.rMultiple.toFixed(2)}R</td><td>${esc(tr.exitReason)}</td></tr>`
    )
    .join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>MEXC Quant Performance Report</title><style>body{font-family:system-ui,-apple-system,sans-serif;max-width:960px;margin:28px auto;padding:0 18px;color:#111}h1{margin-bottom:4px}.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:18px 0}.kpi{border:1px solid #ddd;border-radius:8px;padding:12px}table{width:100%;border-collapse:collapse;font-size:12.5px}th,td{border-bottom:1px solid #eee;padding:7px 8px;text-align:left}@media print{.noprint{display:none}}</style></head><body><h1>MEXC Quant — ${esc(snap.profileName)}</h1><div style="color:#666;font-size:13px;">Strategy: ${esc(snap.config.strategyName)} · Generated ${new Date().toISOString()}</div><div class="kpis"><div class="kpi"><div>Equity</div><strong>${snap.stats.equity.toFixed(2)} USDT</strong></div><div class="kpi"><div>Net Return</div><strong>${snap.stats.netReturnPct >= 0 ? "+" : ""}${snap.stats.netReturnPct.toFixed(2)}%</strong></div><div class="kpi"><div>Win Rate</div><strong>${snap.stats.winRatePct.toFixed(1)}% (${snap.stats.closedCount})</strong></div><div class="kpi"><div>Profit Factor</div><strong>${snap.stats.profitFactor.toFixed(2)}</strong></div></div><table><thead><tr><th>Exit UTC</th><th>Symbol</th><th>Side</th><th>Entry → Exit</th><th>Net PnL</th><th>R</th><th>Reason</th></tr></thead><tbody>${rows}</tbody></table></body></html>`;
}

document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    if (!state.app?.authenticated) return;
    e.preventDefault();
    state.cmdPaletteOpen = !state.cmdPaletteOpen;
    state.cmdPaletteQuery = "";
    state.cmdPaletteIndex = 0;
    syncCommandPalette(true);
    return;
  }

  if (state.cmdPaletteOpen) {
    if (e.key === "Escape") {
      e.preventDefault();
      state.cmdPaletteOpen = false;
      syncCommandPalette(false);
      return;
    }
    const items = filterPaletteCommands(
      buildPaletteCommands(state.app?.snapshot ?? null),
      state.cmdPaletteQuery
    );
    if (e.key === "ArrowDown" && items.length > 0) {
      e.preventDefault();
      state.cmdPaletteIndex = (state.cmdPaletteIndex + 1) % items.length;
      syncCommandPalette(false);
      return;
    }
    if (e.key === "ArrowUp" && items.length > 0) {
      e.preventDefault();
      state.cmdPaletteIndex = (state.cmdPaletteIndex - 1 + items.length) % items.length;
      syncCommandPalette(false);
      return;
    }
    if (e.key === "Enter" && items.length > 0) {
      e.preventDefault();
      const chosen = items[state.cmdPaletteIndex];
      if (chosen) void executePaletteCommand(chosen.id);
      return;
    }
    return;
  }

  if (e.key === "Escape") {
    if (isCandleModalOpen()) {
      closeCandleModal();
    } else if (state.confirmModal) {
      state.confirmModal = null;
      syncModal();
    } else if (state.accountPopoverOpen) {
      state.accountPopoverOpen = false;
      document.getElementById("accountPopover")?.classList.remove("open");
    }
    return;
  }

  if (!state.app?.authenticated || !state.app?.snapshot) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (state.confirmModal || isCandleModalOpen()) return;

  const active = document.activeElement as HTMLElement | null;
  if (
    active &&
    (active.tagName === "INPUT" ||
      active.tagName === "TEXTAREA" ||
      active.tagName === "SELECT" ||
      active.isContentEditable)
  ) {
    return;
  }

  const numIdx = Number(e.key);
  if (numIdx >= 1 && numIdx <= TAB_ORDER.length) {
    const targetTab = TAB_ORDER[numIdx - 1];
    if (targetTab) {
      e.preventDefault();
      switchTab(targetTab);
    }
    return;
  }

  const k = e.key.toLowerCase();
  if (k === "h") {
    e.preventDefault();
    applyPrivacyMode(!state.privacyMode);
    showToast(state.privacyMode ? t("toast.privacyOn") : t("toast.privacyOff"));
  } else if (k === "m") {
    e.preventDefault();
    openManualOrderModal();
  } else if (k === "r") {
    e.preventDefault();
    const btn = document.getElementById("btnRefreshNow") as HTMLButtonElement | null;
    if (btn && !btn.disabled) btn.click();
  }
});

document.addEventListener("submit", async (e) => {
  const form = e.target as HTMLFormElement;
  if (form.id !== "authForm") return;
  e.preventDefault();
  if (state.authLoading) return;

  const username = (document.getElementById("authUsername") as HTMLInputElement)?.value.trim() ?? "";
  const password = (document.getElementById("authPassword") as HTMLInputElement)?.value ?? "";
  const rememberMe = (document.getElementById("authRemember") as HTMLInputElement)?.checked ?? true;
  const serverUrl = (document.getElementById("authServerUrl") as HTMLInputElement)?.value.trim() ?? "";
  const name = (document.getElementById("authName") as HTMLInputElement)?.value.trim() ?? "";
  const capital = Number((document.getElementById("authCapital") as HTMLInputElement)?.value) || 1000;

  state.authLoading = true;
  state.authError = "";
  syncAuthShellUi();

  try {
    const canCreate = state.app?.session.canCreateAccount ?? true;
    const res =
      canCreate && state.authMode === "register"
        ? await backend.register({
            username,
            password,
            name: name || undefined,
            initialCapital: capital,
            rememberMe,
            serverUrl: serverUrl || undefined,
          })
        : await backend.login({
            username,
            password,
            rememberMe,
            serverUrl: serverUrl || undefined,
          });

    resetSessionState();
    state.app = res;
    showToast(t("auth.welcome", { name: res.snapshot?.profileName || username }));
    renderAll(true);
  } catch (err) {
    state.authError = String(err);
  } finally {
    state.authLoading = false;
    if (state.mountedShell === "auth") syncAuthShellUi();
  }
});

document.addEventListener("click", async (e) => {
  const rawTarget = e.target as HTMLElement;

  if (state.confirmModal && rawTarget.id === "modalBackdrop") {
    state.confirmModal = null;
    syncModal();
    if (state.activeTab === "terminal" && state.termSubTab === "chart" && state.tvChartMode === "bot" && state.app?.snapshot) {
      patchBotChartBox(state.app.snapshot);
    }
    return;
  }

  if (
    state.accountPopoverOpen &&
    !rawTarget.closest("#accountPopover") &&
    !rawTarget.closest('[data-action="toggleAccountPopover"]')
  ) {
    state.accountPopoverOpen = false;
    document.getElementById("accountPopover")?.classList.remove("open");
  }

  const el = rawTarget.closest<HTMLElement>(
    "[data-tab],[data-subtab],[data-nav],[data-open-terminal],[data-open-terminal-pos],[data-quick-trade],[data-action],[data-win],[data-close-symbol],[data-auth-mode],[data-copy],[data-chart-symbol],[data-chart-mode],[data-tv-symbol],[data-tv-interval],[data-tg-cb],[data-feed-filter],[data-news-filter],[data-open-url],[data-bt-days],[data-compare-days],[data-apply-strategy],[data-delete-alert],[data-edit-note],[data-set-lang],[data-fee-preset],[data-exec-mode],[data-glossary-cat]"
  );
  if (!el) return;

  try {
    const copyText = el.dataset.copy;
    if (copyText) {
      await navigator.clipboard.writeText(copyText);
      showToast(t("common.copied", { text: copyText }));
      return;
    }

    const navTarget = el.dataset.nav;
    if (navTarget) {
      navigateTo(navTarget);
      return;
    }

    const openUrl = el.dataset.openUrl;
    if (openUrl) {
      await backend.openExternalUrl(openUrl);
      return;
    }

    const feePreset = el.dataset.feePreset as "mexc_auto" | "conservative" | "manual" | undefined;
    if (feePreset) {
      applyFeePresetUi(feePreset, state.app?.snapshot);
      state.settingsDirty = true;
      return;
    }

    const execMode = el.dataset.execMode as "taker_market" | "maker_post_only" | undefined;
    if (execMode) {
      applyExecModeUi(execMode);
      state.settingsDirty = true;
      return;
    }

    const glossaryCat = el.dataset.glossaryCat as ("all" | GlossaryCat) | undefined;
    if (glossaryCat) {
      state.glossaryCat = glossaryCat;
      patchGlossaryList();
      return;
    }

    const setLangVal = el.dataset.setLang as LangId | undefined;
    if (setLangVal && setLangVal !== getLang()) {
      switchLanguage(setLangVal);
      return;
    }

    const modeSwitch = el.dataset.authMode as "login" | "register" | undefined;
    if (modeSwitch) {
      state.authMode = modeSwitch;
      state.authError = "";
      syncAuthShellUi();
      return;
    }

    const winCmd = el.dataset.win;
    if (winCmd === "min") {
      await backend.window.minimize();
      return;
    }
    if (winCmd === "max") {
      await backend.window.toggleMaximize();
      await syncMaxButtonIcon();
      return;
    }
    if (winCmd === "close") {
      await backend.window.close();
      return;
    }

    const tab = el.dataset.tab as TabId | undefined;
    if (tab && tab !== state.activeTab) {
      if (state.activeTab === "settings" && state.settingsDirty) {
        state.confirmModal = {
          title: t("set.dirtyTitle"),
          body: t("set.dirtyBody"),
          confirmLabel: t("set.dirtyConfirm"),
          danger: true,
          onConfirm: async () => {
            switchTab(tab);
          },
        };
        syncModal();
        return;
      }
      switchTab(tab);
      return;
    }

    const closeSym = el.dataset.closeSymbol;
    if (closeSym) {
      state.confirmModal = {
        title: t("pos.closeModal.title", { symbol: closeSym }),
        body: t("pos.closeModal.body"),
        confirmLabel: t("pos.closeModal.confirm", { symbol: closeSym }),
        danger: true,
        onConfirm: async () => {
          state.app = await backend.botAction("close-position", { symbol: closeSym });
          showToast(t("pos.closeModal.done", { symbol: closeSym }));
        },
      };
      syncModal();
      return;
    }

    const deleteAlertId = el.dataset.deleteAlert;
    if (deleteAlertId) {
      state.app = await backend.botAction("alerts", { op: "delete", id: deleteAlertId });
      showToast(t("alerts.deleted"));
      renderAll(false);
      return;
    }

    const editTradeId = el.dataset.editNote;
    if (editTradeId && state.app?.snapshot) {
      const tr = state.app.snapshot.closedTrades.find((x) => x.id === editTradeId);
      const existingNote = state.app.snapshot.tradeNotes?.[editTradeId] ?? "";
      const existingTags = state.app.snapshot.tradeTags?.[editTradeId] ?? [];
      state.modalTags = [...existingTags];
      const symLabel = tr ? tr.symbol : editTradeId;
      const presetChips = JOURNAL_TAG_PRESETS.map(
        (tag) =>
          `<button type="button" class="filter-chip ${state.modalTags.includes(tag) ? "active" : ""}" data-modal-tag="${esc(tag)}">${esc(tag)}</button>`
      ).join("");
      const customExtras = state.modalTags
        .filter((tg) => !(JOURNAL_TAG_PRESETS as readonly string[]).includes(tg))
        .map(
          (tg) =>
            `<button type="button" class="filter-chip active" data-modal-tag="${esc(tg)}">${esc(tg)} ✕</button>`
        )
        .join("");

      state.confirmModal = {
        title: t("pos.noteModal.title", { symbol: symLabel }),
        body: "",
        hideActions: true,
        confirmLabel: "",
        bodyHtml: `
          <div class="field" style="margin-top:10px;">
            <label>${esc(t("pos.tagsLabel"))}</label>
            <div id="modalTagsWrap" style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px;">${presetChips}${customExtras}</div>
            <div style="display:flex;gap:6px;">
              <input id="customTagInput" class="input input-sm" maxlength="24" placeholder="${esc(t("pos.customTagPh"))}" />
              <button type="button" class="btn btn-sm" data-action="addCustomModalTag">+</button>
            </div>
          </div>
          <div class="field" style="margin-top:10px;">
            <label for="tradeNoteInput">${esc(t("pos.noteModal.label"))}</label>
            <textarea id="tradeNoteInput" class="input" rows="3" maxlength="280" placeholder="${esc(t("pos.noteModal.ph"))}" style="height:auto;padding:10px;resize:vertical;">${esc(existingNote)}</textarea>
          </div>
          <div class="btn-row" style="justify-content:flex-end;margin-top:16px;gap:8px;">
            <button class="btn" data-action="cancelModal">${esc(t("common.cancel"))}</button>
            ${existingNote || existingTags.length ? `<button class="btn btn-danger" data-action="clearTradeNote" data-note-id="${esc(editTradeId)}">${esc(t("common.clear"))}</button>` : ""}
            <button class="btn btn-primary" data-action="saveTradeNote" data-note-id="${esc(editTradeId)}">${esc(t("common.save"))}</button>
          </div>
        `,
        onConfirm: async () => {},
      };
      syncModal();
      return;
    }

    const modalTag = el.dataset.modalTag;
    if (modalTag) {
      const idx = state.modalTags.indexOf(modalTag);
      if (idx >= 0) state.modalTags.splice(idx, 1);
      else if (state.modalTags.length < 6) state.modalTags.push(modalTag);
      el.classList.toggle("active", state.modalTags.includes(modalTag));
      return;
    }

    const cmdId = el.dataset.cmdId;
    if (cmdId) {
      void executePaletteCommand(cmdId);
      return;
    }
    if ((e.target as HTMLElement)?.id === "cmdPaletteBackdrop") {
      state.cmdPaletteOpen = false;
      syncCommandPalette(false);
      return;
    }

    const partialRaw = el.dataset.partialClose;
    if (partialRaw) {
      const [sym, fracStr] = partialRaw.split(":");
      const frac = Number(fracStr) || 0.5;
      if (sym) {
        state.app = await backend.partialClose(sym, frac, frac >= 0.45);
        showToast(
          t("pos.partialDone", {
            pct: Math.round(frac * 100),
            sym,
            pnl: "",
          }).replace(" ()", "")
        );
        renderAll(false);
      }
      return;
    }

    const calcType = el.dataset.calcType as "MARKET" | "LIMIT" | "STOP_ENTRY" | undefined;
    if (calcType && state.app?.snapshot) {
      state.calcOrderType = calcType;
      patchTerminalInPlace(state.app.snapshot);
      return;
    }

    const calcSide = el.dataset.calcSide as "LONG" | "SHORT" | undefined;
    if (calcSide && state.app?.snapshot) {
      state.calcSide = calcSide;
      const curPrice =
        state.app.snapshot.markets.find((m) => m.symbol === state.tvSymbol)?.lastPrice ?? 0;
      const entry = Number(state.calcEntry) || curPrice;
      if (entry > 0) {
        const dist = entry * 0.012;
        state.calcSl = (calcSide === "LONG" ? entry - dist : entry + dist).toFixed(entry >= 100 ? 2 : 4);
        state.calcTp = (calcSide === "LONG" ? entry + dist * 2 : entry - dist * 2).toFixed(entry >= 100 ? 2 : 4);
      }
      patchTerminalInPlace(state.app.snapshot);
      return;
    }

    const cancelPendingId = el.dataset.cancelPending;
    if (cancelPendingId) {
      state.app = await backend.managePendingOrders({ op: "cancel", id: cancelPendingId });
      showToast(t("calc.cancelled"));
      renderAll(false);
      return;
    }

    const promoteShadow = el.dataset.promoteShadow;
    if (promoteShadow && state.app?.snapshot) {
      const cur = state.app.snapshot;
      state.app = await backend.botAction("settings", {
        instanceName: cur.profileName,
        strategyName: promoteShadow,
        symbols: cur.config.symbols,
        risk: cur.config.risk,
      });
      showToast(t("shadow.promoted", { strat: promoteShadow }));
      renderAll(false);
      return;
    }

    const chartSym = el.dataset.chartSymbol;
    if (chartSym && !el.dataset.action) {
      void openCandleModal(chartSym);
      return;
    }

    const openTermPosSym = el.dataset.openTerminalPos;
    if (openTermPosSym) {
      state.tvSymbol = openTermPosSym;
      state.termSubTab = "chart";
      state.tvChartMode = "bot";
      state.botChartData = null;
      if (state.activeTab === "terminal") renderAll(true);
      else switchTab("terminal");
      return;
    }

    const openTermSym = el.dataset.openTerminal;
    if (openTermSym) {
      state.tvSymbol = openTermSym;
      state.termSubTab = "chart";
      switchTab("terminal");
      return;
    }

    const subtab = el.dataset.subtab;
    if (subtab && state.app?.snapshot) {
      const [group, sub] = subtab.split(":");
      if (group === "dash" && (sub === "overview" || sub === "positions")) {
        state.dashSubTab = sub;
        renderActiveTab(state.app.snapshot, "enter");
      } else if (group === "term" && (sub === "chart" || sub === "desk")) {
        if (sub === "desk") destroyBotLwChart();
        state.termSubTab = sub;
        renderActiveTab(state.app.snapshot, "enter");
        if (sub === "desk" && state.deskReports.length === 0 && !state.deskLoading) {
          void loadDeskReports();
        }
      } else if (group === "research" && (sub === "news" || sub === "simulator" || sub === "glossary")) {
        state.researchSubTab = sub;
        renderActiveTab(state.app.snapshot, "enter");
      }
      return;
    }

    const quickTrade = el.dataset.quickTrade;
    if (quickTrade) {
      const [symbol, sideRaw] = quickTrade.split(":");
      const side = sideRaw === "SHORT" ? "SHORT" : "LONG";
      if (symbol) {
        state.confirmModal = {
          title: `${t("term.quickTrade")} · ${symbol}`,
          body: `${side} ${symbol}`,
          confirmLabel: side === "LONG" ? t("term.buyLong") : t("term.sellShort"),
          danger: side === "SHORT",
          onConfirm: async () => {
            state.app = await backend.botAction("open-manual", { symbol, side });
            showToast(t("dash.manualModal.opened", { side, symbol }));
          },
        };
        syncModal();
      }
      return;
    }

    const chartMode = el.dataset.chartMode as "tv" | "bot" | undefined;
    if (chartMode && chartMode !== state.tvChartMode && state.app?.snapshot) {
      if (chartMode === "tv") destroyBotLwChart();
      state.tvChartMode = chartMode;
      renderActiveTab(state.app.snapshot, "none");
      if (chartMode === "bot") void loadBotChart();
      return;
    }

    const tvSym = el.dataset.tvSymbol;
    const tvInt = el.dataset.tvInterval;
    if (tvSym || tvInt) {
      const changedSym = Boolean(tvSym && tvSym !== state.tvSymbol);
      const changedInt = Boolean(tvInt && tvInt !== state.tvInterval);
      if (tvSym) state.tvSymbol = tvSym;
      if (tvInt) {
        state.tvInterval = tvInt;
        localStorage.setItem("mexc-quant-tv-interval", tvInt);
      }
      document.querySelectorAll<HTMLElement>("[data-tv-symbol]").forEach((btn) => {
        btn.classList.toggle("btn-primary", btn.dataset.tvSymbol === state.tvSymbol);
      });
      document.querySelectorAll<HTMLElement>("[data-tv-interval]").forEach((btn) => {
        btn.classList.toggle("btn-primary", btn.dataset.tvInterval === state.tvInterval);
      });
      const badge = document.getElementById("tvActiveBadge");
      if (badge) badge.textContent = resolveTvSymbol(state.tvSymbol).tvSymbol;
      if (state.tvChartMode === "bot") {
        if (changedSym || changedInt) state.botChartData = null;
        void loadBotChart();
      } else {
        replaceTradingViewIframe(state.tvSymbol, state.tvInterval);
      }
      if (state.app?.snapshot) patchTerminalInPlace(state.app.snapshot);
      return;
    }

    const newsFilter = el.dataset.newsFilter;
    if (newsFilter && state.app?.snapshot) {
      state.newsFilter = newsFilter;
      patchNewsInPlace(state.app.snapshot);
      return;
    }

    const btDaysRaw = el.dataset.btDays;
    if (btDaysRaw) {
      state.btDays = btDaysRaw === "90" ? 90 : 30;
      document.querySelectorAll<HTMLElement>("[data-bt-days]").forEach((b) => {
        b.classList.toggle("active", b.dataset.btDays === String(state.btDays));
      });
      return;
    }

    const cmpDaysRaw = el.dataset.compareDays;
    if (cmpDaysRaw) {
      state.compareDays = cmpDaysRaw === "90" ? 90 : 30;
      document.querySelectorAll<HTMLElement>("[data-compare-days]").forEach((b) => {
        b.classList.toggle("active", b.dataset.compareDays === String(state.compareDays));
      });
      return;
    }

    const applyStrat = el.dataset.applyStrategy;
    if (applyStrat && state.app?.snapshot) {
      const cur = state.app.snapshot;
      state.confirmModal = {
        title: t("bt.confirmStratTitle", { strat: applyStrat }),
        body: t("bt.confirmStratBody", { strat: applyStrat, count: cur.config.symbols.length }),
        confirmLabel: t("common.apply"),
        onConfirm: async () => {
          state.app = await backend.botAction("settings", {
            instanceName: cur.profileName,
            strategyName: applyStrat,
            symbols: cur.config.symbols,
            risk: cur.config.risk,
          });
          showToast(t("cmp.applied", { strat: applyStrat }));
        },
      };
      syncModal();
      return;
    }

    const feedFilter = el.dataset.feedFilter as "all" | "trades" | "system" | undefined;
    if (feedFilter) {
      state.feedFilter = feedFilter;
      document.querySelectorAll<HTMLElement>("[data-feed-filter]").forEach((b) => {
        b.classList.toggle("active", b.dataset.feedFilter === feedFilter);
      });
      const feed = document.getElementById("liveFeedBox");
      if (feed && state.app?.snapshot) {
        feed.innerHTML = buildCompactFeedHtml(state.app.snapshot.logs, feedFilter);
      }
      return;
    }

    const tgCb = el.dataset.tgCb;
    if (tgCb) {
      if (tgCb === "positions" || tgCb === "pnl" || tgCb === "history") {
        navigateTo("positions");
      } else if (tgCb === "markets" || tgCb === "chart") {
        navigateTo("tradingview");
      } else if (tgCb === "desk") {
        navigateTo("desk");
      } else if (tgCb === "news") {
        navigateTo("news");
      } else if (tgCb === "desktop_key") {
        navigateTo("settings");
      } else if (tgCb === "status") {
        state.app = await backend.botAction("cycle");
        showToast(t("dash.toast.refreshed"));
        renderAll(false);
      } else if (tgCb === "pause") {
        state.app = await backend.botAction("pause");
        showToast(t("dash.toast.paused"));
        renderAll(false);
      } else if (tgCb === "resume") {
        state.app = await backend.botAction("resume");
        showToast(t("dash.toast.resumed"));
        renderAll(false);
      } else if (tgCb === "export") {
        const res = await backend.exportCsv();
        showToast(res.message);
      } else if (tgCb === "kill_ask" || tgCb === "kill_confirm") {
        state.confirmModal = {
          title: t("dash.killModal.title"),
          body: t("dash.killModal.body"),
          confirmLabel: t("dash.killModal.confirm"),
          danger: true,
          onConfirm: async () => {
            state.app = await backend.botAction("kill");
            showToast(t("dash.killModal.done"));
          },
        };
        syncModal();
      } else {
        showToast(t("dash.toast.refreshed"));
      }
      return;
    }

    const action = el.dataset.action;
    if (!action) return;

    if (action === "openCmdPalette") {
      state.cmdPaletteOpen = true;
      state.cmdPaletteQuery = "";
      state.cmdPaletteIndex = 0;
      syncCommandPalette(true);
      return;
    }
    if (action === "addCustomModalTag") {
      const inp = document.getElementById("customTagInput") as HTMLInputElement | null;
      const val = inp?.value.trim().slice(0, 24) ?? "";
      if (val && !state.modalTags.includes(val) && state.modalTags.length < 6) {
        state.modalTags.push(val);
        const wrap = document.getElementById("modalTagsWrap");
        if (wrap) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "filter-chip active";
          btn.dataset.modalTag = val;
          btn.textContent = `${val} ✕`;
          wrap.appendChild(btn);
        }
        if (inp) inp.value = "";
      }
      return;
    }
    if (action === "toggleLang") {
      switchLanguage(getLang() === "en" ? "pt" : "en");
      return;
    }
    if (action === "togglePrivacy") {
      applyPrivacyMode(!state.privacyMode);
      showToast(state.privacyMode ? t("toast.privacyOn") : t("toast.privacyOff"));
      return;
    }
    if (action === "refreshNews") {
      await loadNewsFeed(true);
      return;
    }
    if (action === "refreshMacro") {
      await loadMacroFeed(true);
      return;
    }
    if (action === "refreshDesk") {
      await loadDeskReports();
      return;
    }
    if (action === "toggleTvFullscreen") {
      state.tvFullscreen = !state.tvFullscreen;
      const ws = document.getElementById("terminalWorkspace");
      if (ws) ws.classList.toggle("is-fullscreen", state.tvFullscreen);
      const btn = document.getElementById("tvFullscreenBtn");
      if (btn) {
        btn.innerHTML = state.tvFullscreen ? ICONS.collapse : ICONS.expand;
        btn.title = state.tvFullscreen ? t("term.exitFullscreen") : t("term.fullscreen");
      }
      return;
    }
    if (action === "checkUpdates") {
      await runUpdateCheck();
      return;
    }
    if (action === "installUpdate") {
      await runUpdateInstall();
      return;
    }
    if (action === "applySim") {
      const p = simParams();
      const cur = state.app?.snapshot;
      if (!p || !cur) return;
      state.confirmModal = {
        title: t("sim.confirmTitle"),
        body: t("sim.confirmBody", { risk: p.riskPerTradePct.toFixed(1), lev: p.maxLeverage }),
        confirmLabel: t("common.apply"),
        onConfirm: async () => {
          state.app = await backend.botAction("settings", {
            instanceName: cur.profileName,
            strategyName: cur.config.strategyName,
            symbols: cur.config.symbols,
            risk: { ...cur.config.risk, ...p },
          });
          showToast(t("sim.applied"));
        },
      };
      syncModal();
      return;
    }
    if (action === "resetSim") {
      if (state.app?.snapshot) resetSimSliders(state.app.snapshot);
      return;
    }

    if (action === "toggleAccountPopover") {
      state.accountPopoverOpen = !state.accountPopoverOpen;
      document.getElementById("accountPopover")?.classList.toggle("open", state.accountPopoverOpen);
      return;
    }
    if (action === "toggleAdvancedServer") {
      state.showAdvancedServer = !state.showAdvancedServer;
      syncAuthShellUi();
      return;
    }
    if (action === "cycleTheme") {
      const order: ThemeId[] = ["obsidian", "graphite", "frost"];
      const next = order[(order.indexOf(state.theme) + 1) % order.length]!;
      applyTheme(next);
      showToast(t("toast.theme", { theme: next.toUpperCase() }));
      return;
    }
    if (action === "dismissUpdate") {
      state.updateBannerDismissed = true;
      syncUpdateUi();
      return;
    }
    if (action === "showUpdateBanner") {
      state.updateBannerDismissed = false;
      syncUpdateUi();
      return;
    }
    if (action === "cancelModal") {
      state.confirmModal = null;
      syncModal();
      if (state.activeTab === "terminal" && state.termSubTab === "chart" && state.tvChartMode === "bot" && state.app?.snapshot) {
        patchBotChartBox(state.app.snapshot);
      }
      return;
    }
    if (action === "triggerImportPreset") {
      (document.getElementById("presetFileInput") as HTMLInputElement | null)?.click();
      return;
    }
    if (action === "exportPreset") {
      const collected = collectSettingsPatch();
      if (!collected.ok || !collected.patch) {
        showToast(collected.error || "Check inputs.");
        return;
      }
      const preset = {
        version: "3.6.0",
        strategyName: collected.patch.strategyName,
        symbols: collected.patch.symbols,
        symbolStrategies: collected.patch.symbolStrategies,
        risk: collected.patch.risk,
      };
      const blob = new Blob([JSON.stringify(preset, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "mexc-quant-preset.json";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast(t("set.presetExported"));
      return;
    }

    if (state.inFlightAction) return;
    state.inFlightAction = action;

    try {
      if (action === "openTelegram") {
        const user = state.app?.snapshot?.telegramBot?.username || "your_trading_bot";
        await backend.openExternalUrl(`https://t.me/${user}`);
      } else if (action === "logout") {
        resetSessionState();
        state.authError = "";
        state.authMode = "login";
        state.app = await backend.logout();
        showToast(t("toast.loggedOut"));
        renderAll(true);
      } else if (action === "pause") {
        state.app = await backend.botAction("pause");
        showToast(t("dash.toast.paused"));
        renderAll(false);
      } else if (action === "resume") {
        state.app = await backend.botAction("resume");
        showToast(t("dash.toast.resumed"));
        renderAll(false);
      } else if (action === "cycleNow") {
        state.isRefreshing = true;
        const btns = document.querySelectorAll<HTMLButtonElement>('[data-action="cycleNow"]');
        btns.forEach((b) => {
          b.disabled = true;
          b.dataset.prevHtml = b.innerHTML;
          b.innerHTML = `<span class="spinner"></span>`;
        });
        try {
          state.app = await backend.botAction("cycle");
          showToast(t("dash.toast.refreshed"));
          renderAll(false);
        } finally {
          state.isRefreshing = false;
          btns.forEach((b) => {
            b.disabled = false;
            if (b.dataset.prevHtml) b.innerHTML = b.dataset.prevHtml;
          });
        }
      } else if (action === "openManualModal") {
        openManualOrderModal();
      } else if (action === "submitManualLong" || action === "submitManualShort") {
        const side = action === "submitManualLong" ? "LONG" : "SHORT";
        const symbol = (document.getElementById("manualSym") as HTMLSelectElement | null)?.value || "BTC_USDT";
        state.confirmModal = null;
        syncModal();
        state.app = await backend.botAction("open-manual", { symbol, side });
        showToast(t("dash.manualModal.opened", { side, symbol }));
        renderAll(false);
      } else if (action === "addPriceAlert") {
        const symbol = (document.getElementById("alertSymbol") as HTMLSelectElement | null)?.value || "BTC_USDT";
        const direction = (document.getElementById("alertDir") as HTMLSelectElement | null)?.value || "above";
        const targetPrice = Number((document.getElementById("alertPrice") as HTMLInputElement | null)?.value);
        const note = (document.getElementById("alertNote") as HTMLInputElement | null)?.value.trim() || "";
        if (!Number.isFinite(targetPrice) || targetPrice <= 0) {
          showToast(t("alerts.invalidPrice"));
          return;
        }
        state.app = await backend.botAction("alerts", {
          op: "add",
          symbol,
          direction,
          targetPrice,
          note,
        });
        const priceEl = document.getElementById("alertPrice") as HTMLInputElement | null;
        const noteEl = document.getElementById("alertNote") as HTMLInputElement | null;
        if (priceEl) priceEl.value = "";
        if (noteEl) noteEl.value = "";
        showToast(t("alerts.added"));
        renderAll(false);
      } else if (action === "addTerminalAlert") {
        const direction = (document.getElementById("termAlertDir") as HTMLSelectElement | null)?.value || "above";
        const targetPrice = Number((document.getElementById("termAlertPrice") as HTMLInputElement | null)?.value);
        if (!Number.isFinite(targetPrice) || targetPrice <= 0) {
          showToast(t("alerts.invalidPrice"));
          return;
        }
        state.app = await backend.botAction("alerts", {
          op: "add",
          symbol: state.tvSymbol,
          direction,
          targetPrice,
          note: "",
        });
        const priceEl = document.getElementById("termAlertPrice") as HTMLInputElement | null;
        if (priceEl) priceEl.value = "";
        showToast(t("alerts.added"));
        renderAll(false);
      } else if (action === "saveTradeNote" || action === "clearTradeNote") {
        const tradeId = el.dataset.noteId || "";
        const note =
          action === "clearTradeNote"
            ? ""
            : (document.getElementById("tradeNoteInput") as HTMLTextAreaElement | null)?.value ?? "";
        const tags = action === "clearTradeNote" ? [] : [...state.modalTags];
        state.confirmModal = null;
        syncModal();
        state.app = await backend.botAction("trade-note", { tradeId, note, tags });
        showToast(t("pos.noteModal.saved"));
        renderAll(false);
      } else if (action === "saveTerminalSlTp" && state.app?.snapshot) {
        const sl = Number((document.getElementById("termEditSl") as HTMLInputElement | null)?.value);
        const tp = Number((document.getElementById("termEditTp") as HTMLInputElement | null)?.value);
        const trailEl = document.getElementById("termEditTrail") as HTMLInputElement | null;
        const trailingDist = trailEl ? Number(trailEl.value) : undefined;
        if (!Number.isFinite(sl) || sl <= 0 || !Number.isFinite(tp) || tp < 0) {
          showToast(t("term.invalidSlTp"));
          return;
        }
        state.app = await backend.botAction("update-sl-tp", {
          symbol: state.tvSymbol,
          stopLoss: sl,
          takeProfit: tp,
          ...(trailingDist !== undefined && Number.isFinite(trailingDist) && trailingDist >= 0
            ? { trailingDist }
            : {}),
        });
        showToast(t("term.slTpSaved", { sym: state.tvSymbol }));
        renderAll(false);
      } else if (action === "submitCalcOrder" && state.app?.snapshot) {
        const sym = state.tvSymbol;
        const side = state.calcSide;
        const sl = Number((document.getElementById("calcSl") as HTMLInputElement | null)?.value ?? state.calcSl);
        const tp = Number((document.getElementById("calcTp") as HTMLInputElement | null)?.value ?? state.calcTp) || 0;
        const riskPct = Number((document.getElementById("calcRiskPct") as HTMLInputElement | null)?.value ?? state.calcRiskPct);
        const lev = Number((document.getElementById("calcLev") as HTMLInputElement | null)?.value ?? state.calcLeverage);
        if (state.calcOrderType === "MARKET") {
          state.app = await backend.botAction("open-manual", {
            symbol: sym,
            side,
            stopLoss: sl,
            takeProfit: tp,
            riskPct,
            leverage: lev,
          });
          showToast(t("dash.manualModal.opened", { side, symbol: sym }));
        } else {
          const triggerPrice = Number(
            (document.getElementById("calcEntry") as HTMLInputElement | null)?.value ?? state.calcEntry
          );
          const expiryHours = Number(
            (document.getElementById("calcExpiry") as HTMLSelectElement | null)?.value ?? state.calcExpiryHours
          );
          state.app = await backend.managePendingOrders({
            op: "add",
            symbol: sym,
            side,
            orderType: state.calcOrderType,
            triggerPrice,
            stopLoss: sl,
            takeProfit: tp,
            riskPct,
            leverage: lev,
            expiryHours,
          });
          showToast(t("calc.placed", { type: state.calcOrderType, sym }));
        }
        renderAll(false);
      } else if (action === "saveNotifyPrefs" && state.app?.snapshot) {
        const cur = state.app.snapshot;
        const notifyPatch: Record<string, unknown> = {};
        document.querySelectorAll<HTMLInputElement>(".notify-pref-chk").forEach((chk) => {
          const k = chk.dataset.notifyKey;
          if (k) notifyPatch[k] = chk.checked;
        });
        notifyPatch.quietHoursEnabled =
          (document.getElementById("cfgQuietEnabled") as HTMLInputElement | null)?.checked ?? false;
        notifyPatch.quietStartUtc = Number(
          (document.getElementById("cfgQuietStart") as HTMLInputElement | null)?.value ?? 23
        );
        notifyPatch.quietEndUtc = Number(
          (document.getElementById("cfgQuietEnd") as HTMLInputElement | null)?.value ?? 7
        );
        state.app = await backend.botAction("settings", {
          instanceName: cur.profileName,
          strategyName: cur.config.strategyName,
          symbols: cur.config.symbols,
          risk: cur.config.risk,
          notifyPrefs: notifyPatch,
        });
        showToast(t("set.notifySaved"));
        renderAll(false);
      } else if (action === "exportBackup") {
        const res = await backend.exportBackup();
        showToast(t("set.backupDone", { path: res.filePath ?? res.message }));
      } else if (action === "restoreBackup") {
        (document.getElementById("restoreBackupFile") as HTMLInputElement | null)?.click();
      } else if (action === "exportHtmlReport" && state.app?.snapshot) {
        const html = buildPrintableHtmlReport(state.app.snapshot);
        const res = await backend.exportReport(html);
        showToast(t("set.reportDone", { path: res.filePath ?? res.message }));
      } else if (action === "moveTerminalSlBe" && state.app?.snapshot) {
        const pos = state.app.snapshot.openPositionsWithMark.find(
          (p) => p.symbol === state.tvSymbol
        );
        if (!pos) return;
        state.app = await backend.botAction("update-sl-tp", {
          symbol: state.tvSymbol,
          stopLoss: pos.entryPrice,
          takeProfit: pos.takeProfit,
        });
        showToast(t("term.slBeMoved", { sym: state.tvSymbol }));
        renderAll(false);
      } else if (action === "runCompareStrategies" && state.app?.snapshot) {
        state.compareLoading = true;
        state.compareError = "";
        patchCompareCard(state.app.snapshot);
        try {
          state.compareResult = await backend.compareStrategies(state.compareDays);
        } catch (err) {
          state.compareError = err instanceof Error ? err.message : String(err);
        } finally {
          state.compareLoading = false;
          if (state.app?.snapshot) patchCompareCard(state.app.snapshot);
        }
      } else if (action === "autoOptimizeSymbols" && state.app?.snapshot) {
        state.optLoading = true;
        state.optError = "";
        patchCompareCard(state.app.snapshot);
        try {
          state.optResult = await backend.autoOptimizeSymbols(state.compareDays, false);
        } catch (err) {
          state.optError = err instanceof Error ? err.message : String(err);
        } finally {
          state.optLoading = false;
          if (state.app?.snapshot) patchCompareCard(state.app.snapshot);
        }
      } else if (action === "applyAutoOptimize" && state.optResult && state.app?.snapshot) {
        const count = state.optResult.recommendations.length;
        state.confirmModal = {
          title: t("cmp.autoOpt"),
          body: `${t("cmp.applyAll", { count })} (${state.optResult.days}D)`,
          confirmLabel: t("common.apply"),
          onConfirm: async () => {
            await backend.autoOptimizeSymbols(state.compareDays, true);
            state.app = await backend.getAppState();
            showToast(t("cmp.appliedAll"));
          },
        };
        syncModal();
      } else if (action === "runMonteCarlo" && state.app?.snapshot) {
        state.mcLoading = true;
        state.mcError = "";
        patchMonteCarloCard(state.app.snapshot);
        try {
          const payload = state.btResult
            ? {
                symbol: state.btResult.symbol,
                strategyName: state.btResult.strategyName,
                days: state.btResult.days,
              }
            : {};
          state.mcResult = await backend.runMonteCarlo(payload);
        } catch (err) {
          state.mcError = err instanceof Error ? err.message : String(err);
        } finally {
          state.mcLoading = false;
          if (state.app?.snapshot) patchMonteCarloCard(state.app.snapshot);
        }
      } else if (action === "loadCorrelation") {
        await loadCorrelationMatrix();
      } else if (action === "runBacktest" && state.app?.snapshot) {
        const stratEl = document.getElementById("btStrategy") as HTMLSelectElement | null;
        const symEl = document.getElementById("btSymbol") as HTMLSelectElement | null;
        state.btStrategy = stratEl?.value || state.app.snapshot.config.strategyName;
        state.btSymbol = symEl?.value || state.app.snapshot.config.symbols[0] || "BTC_USDT";
        state.btLoading = true;
        state.btError = "";
        patchBacktestCard(state.app.snapshot);
        try {
          state.btResult = await backend.runBacktest({
            symbol: state.btSymbol,
            strategyName: state.btStrategy,
            days: state.btDays,
          });
        } catch (err) {
          state.btError = err instanceof Error ? err.message : String(err);
        } finally {
          state.btLoading = false;
          if (state.app?.snapshot) patchBacktestCard(state.app.snapshot);
        }
      } else if (action === "applyBtStrategy" && state.btResult && state.app?.snapshot) {
        const cur = state.app.snapshot;
        const strat = state.btResult.strategyName;
        state.confirmModal = {
          title: t("bt.confirmStratTitle", { strat }),
          body: t("bt.confirmStratBody", { strat, count: cur.config.symbols.length }),
          confirmLabel: t("common.apply"),
          onConfirm: async () => {
            state.app = await backend.botAction("settings", {
              instanceName: cur.profileName,
              strategyName: strat,
              symbols: cur.config.symbols,
              risk: cur.config.risk,
            });
            showToast(t("bt.stratApplied", { strat }));
          },
        };
        syncModal();
      } else if (action === "runPreflight") {
        const keyInput = document.getElementById("cfgMexcKey") as HTMLInputElement | null;
        const secInput = document.getElementById("cfgMexcSecret") as HTMLInputElement | null;
        const apiKey = keyInput?.value.trim() ?? localStorage.getItem("mexc-quant-mexc-api-key") ?? "";
        const apiSecret =
          secInput?.value.trim() ?? localStorage.getItem("mexc-quant-mexc-api-secret") ?? "";
        state.preflightLoading = true;
        patchPreflightBox();
        try {
          state.preflightResult = await backend.preflightLive({ apiKey, apiSecret });
        } finally {
          state.preflightLoading = false;
          patchPreflightBox();
        }
      } else if (action === "askKill") {
        state.confirmModal = {
          title: t("dash.killModal.title"),
          body: t("dash.killModal.body"),
          confirmLabel: t("dash.killModal.confirm"),
          danger: true,
          onConfirm: async () => {
            state.app = await backend.botAction("kill");
            showToast(t("dash.killModal.done"));
          },
        };
        syncModal();
      } else if (action === "askResetPaper") {
        state.confirmModal = {
          title: t("set.resetModal.title"),
          body: t("set.resetModal.body"),
          confirmLabel: t("set.resetModal.confirm"),
          danger: true,
          onConfirm: async () => {
            state.app = await backend.botAction("reset");
            showToast(t("set.resetModal.done"));
          },
        };
        syncModal();
      } else if (action === "confirmModal" && state.confirmModal) {
        const fn = state.confirmModal.onConfirm;
        state.confirmModal = null;
        syncModal();
        await fn();
        renderAll(false);
      } else if (action === "saveSettings") {
        const collected = collectSettingsPatch();
        if (!collected.ok || !collected.patch) {
          showToast(collected.error || "Check inputs.");
          return;
        }
        state.app = await backend.botAction("settings", collected.patch);
        state.settingsDirty = false;
        showToast(t("set.savedCloud"));
        renderAll(false);
      } else if (action === "saveLocalApis") {
        const keyVal = (document.getElementById("cfgMexcKey") as HTMLInputElement | null)?.value.trim() ?? "";
        const secVal = (document.getElementById("cfgMexcSecret") as HTMLInputElement | null)?.value.trim() ?? "";
        if (keyVal) localStorage.setItem("mexc-quant-mexc-api-key", keyVal);
        else localStorage.removeItem("mexc-quant-mexc-api-key");
        if (secVal) localStorage.setItem("mexc-quant-mexc-api-secret", secVal);
        else localStorage.removeItem("mexc-quant-mexc-api-secret");
        state.settingsDirty = false;
        showToast(t("set.savedLocalKeys"));
      } else if (action === "exportCsv") {
        const res = await backend.exportCsv();
        showToast(res.message);
      } else if (action === "openReleasePage") {
        const url = state.app?.updater.releaseUrl || "https://github.com/radpower/mexc-quant/releases";
        await backend.openExternalUrl(url);
      }
    } finally {
      state.inFlightAction = null;
    }
  } catch (err) {
    showToast(t("common.error", { msg: err instanceof Error ? err.message : String(err) }));
  }
});

window.addEventListener("resize", () => {
  void syncMaxButtonIcon();
});

async function bootstrap(): Promise<void> {
  setLang(getLang());
  applyTheme(state.theme);
  applyPrivacyMode(state.privacyMode);
  renderSplashOverlay();
  const minSplashDelay = new Promise((r) => setTimeout(r, 1350));

  try {
    state.app = await backend.getAppState();
  } catch {
    state.app = {
      authenticated: false,
      session: fallbackSession(),
      cloudConnected: false,
      cloudError: "",
      snapshot: null,
      updater: {
        status: "idle",
        currentVersion: "3.0.0",
        latestVersion: null,
        releaseTitle: null,
        releaseNotes: null,
        releaseUrl: null,
        assetName: null,
        downloadUrl: null,
        checksumUrl: null,
        assetSizeBytes: 0,
        progressPct: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        error: null,
        checkedAt: null,
      },
    };
  }

  renderAll(true);
  syncUpdateUi();
  state.prevSnap = state.app?.snapshot ?? null;
  state.lastSnapshotAt = Date.now();

  await backend.onBotUpdate((next) => {
    const wasAuth = state.app?.authenticated ?? false;
    const prevSnap = state.prevSnap;
    state.app = next;
    state.lastSnapshotAt = Date.now();
    if (next.snapshot) {
      detectTradeAlerts(prevSnap, next.snapshot);
      state.prevSnap = next.snapshot;
    }
    if (!next.authenticated) {
      if (wasAuth) {
        resetSessionState();
        showToast(t("toast.sessionExpired"));
      }
      renderAll(true);
      return;
    }
    renderAll(false);
  });

  await backend.onNavTab((tab) => {
    if (!state.app?.authenticated) return;
    if (tab === "positions" || tab === "desk" || tab === "news" || tab === "simulator" || tab === "glossary" || tab === "tradingview") {
      navigateTo(tab);
    } else if (TAB_ORDER.includes(tab as TabId)) {
      switchTab(tab as TabId);
    }
  });

  await backend.onUpdateState((nextUpd) => {
    if (state.app) {
      const becameAvailable =
        nextUpd.status === "available" && state.app.updater.status !== "available";
      state.app.updater = nextUpd;
      if (becameAvailable) {
        state.updateBannerDismissed = false;
        fireAlert(
          t("notif.newVer"),
          t("notif.newVerBody", { ver: nextUpd.latestVersion ?? "" }),
          "update"
        );
      }
      syncUpdateUi();
    }
  });

  await minSplashDelay;
  state.splashDone = true;
  dismissSplashOverlay();
}

void bootstrap();
