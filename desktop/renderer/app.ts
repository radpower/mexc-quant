import type { DesktopBacktestPayload, DesktopSnapshot, LogEntry } from "../engineService.ts";
import type { UpdateState } from "../updater.ts";

type TabId = "overview" | "trades" | "backtest" | "settings";
type ThemeId = "obsidian" | "graphite" | "frost";

const TAB_ORDER: TabId[] = ["overview", "trades", "backtest", "settings"];
const TAB_TITLES: Record<TabId, string> = {
  overview: "Visão Geral",
  trades: "Posições & Histórico",
  backtest: "Backtest & Walk-Forward",
  settings: "Definições & API",
};

interface QuantWindowApi {
  window: {
    minimize: () => Promise<void>;
    maximize: () => Promise<void>;
    close: () => Promise<void>;
    isMaximized: () => Promise<boolean>;
  };
  getSnapshot: () => Promise<DesktopSnapshot>;
  startBot: () => Promise<DesktopSnapshot>;
  pauseBot: () => Promise<DesktopSnapshot>;
  resumeBot: () => Promise<DesktopSnapshot>;
  killBot: () => Promise<DesktopSnapshot>;
  runCycleNow: () => Promise<DesktopSnapshot>;
  closeSinglePosition: (symbol: string) => Promise<DesktopSnapshot>;
  resetPaperAccount: () => Promise<DesktopSnapshot>;
  saveSettings: (patch: Record<string, unknown>) => Promise<DesktopSnapshot>;
  configureCloud: (
    enabled: boolean,
    url: string,
    apiToken: string
  ) => Promise<{ ok: boolean; message: string; snapshot: DesktopSnapshot }>;
  authLogin: (params: {
    username: string;
    password: string;
    serverUrl?: string;
  }) => Promise<{ ok: boolean; message: string; snapshot: DesktopSnapshot }>;
  authRegister: (params: {
    username: string;
    password: string;
    name?: string;
    initialCapital?: number;
    serverUrl?: string;
  }) => Promise<{ ok: boolean; message: string; snapshot: DesktopSnapshot }>;
  authLogout: () => Promise<DesktopSnapshot>;
  authUseLocal: () => Promise<DesktopSnapshot>;
  testTelegram: (token: string, chatId: string) => Promise<{ ok: boolean; message: string }>;
  checkMexcApi: (apiKey: string, apiSecret: string) => Promise<{
    authenticated: boolean;
    accountAssetsOk: boolean;
    usdtAvailable: number;
    usdcAvailable: number;
    futuresFeeTierMessage: string;
    orderEndpointNote: string;
    errors: string[];
  }>;
  fetchHistoricalData: () => Promise<{ ok: boolean; message: string }>;
  runBacktest: (strategyName: string) => Promise<DesktopBacktestPayload>;
  exportCsv: () => Promise<{ ok: boolean; filePath?: string; message: string }>;
  openDataFolder: () => Promise<void>;
  getUpdateState: () => Promise<UpdateState>;
  checkForUpdates: () => Promise<UpdateState>;
  installUpdate: () => Promise<{ ok: boolean; message: string }>;
  openReleasePage: () => Promise<void>;
  onUpdate: (cb: (snap: DesktopSnapshot) => void) => () => void;
  onLog: (cb: (entry: LogEntry) => void) => () => void;
  onUpdateState: (cb: (state: UpdateState) => void) => () => void;
}

declare global {
  interface Window {
    quantApi: QuantWindowApi;
  }
}

const api = window.quantApi;

let mountedShell: "none" | "auth" | "app" = "none";
let activeTab: TabId = "overview";
let authMode: "login" | "register" = "login";
let authLoading = false;
let authError = "";
let showAdvancedServer = false;
let accountPopoverOpen = false;
let theme: ThemeId = (localStorage.getItem("mexc-quant-theme") as ThemeId) || "obsidian";
let snapshot: DesktopSnapshot | null = null;
let updateState: UpdateState = {
  status: "idle",
  currentVersion: "1.2.2",
  latestVersion: null,
  releaseTitle: null,
  releaseNotes: null,
  releaseUrl: null,
  assetName: null,
  downloadUrl: null,
  assetSizeBytes: 0,
  progressPct: 0,
  downloadedBytes: 0,
  totalBytes: 0,
  error: null,
  checkedAt: null,
};
let updateBannerDismissed = false;
let backtestResult: DesktopBacktestPayload | null = null;
let selectedBtStrategy = "turtle_4h_trend";
let isFetchingHistory = false;
let isRunningBacktest = false;
let isRefreshing = false;
let apiCheckResultHtml = "";
let settingsDirty = false;
let toastTimer: number | null = null;
const lastPrices = new Map<string, number>();

let confirmModal: {
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
} | null = null;

function applyTheme(next: ThemeId): void {
  theme = next;
  localStorage.setItem("mexc-quant-theme", next);
  if (next === "obsidian") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", next);

  const popThemeBtn = document.getElementById("popThemeLabel");
  if (popThemeBtn) popThemeBtn.textContent = `Tema: ${theme.toUpperCase()} (trocar)`;
}

function showToast(msg: string): void {
  let el = document.getElementById("globalToast");
  if (!el) {
    el = document.createElement("div");
    el.id = "globalToast";
    el.className = "toast";
    document.body.appendChild(el);
  }
  el.textContent = msg;
  // Force reflow for crisp re-trigger
  void el.offsetWidth;
  el.classList.add("show");
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el?.classList.remove("show");
  }, 3400);
}

function esc(str: string): string {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtMoney(v: number, signed = false): string {
  const s = signed && v > 0 ? "+" : "";
  return `${s}${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtPrice(v: number): string {
  if (!Number.isFinite(v) || v === 0) return "—";
  if (v >= 1000) return v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (v >= 10) return v.toFixed(2);
  return v.toFixed(4);
}

function fmtPct(v: number, signed = true): string {
  const s = signed && v > 0 ? "+" : "";
  return `${s}${v.toFixed(2)}%`;
}

function fmtDate(ms: number): string {
  return new Date(ms).toISOString().replace("T", " ").slice(0, 16);
}

function fmtBytesMb(bytes: number): string {
  if (!bytes || bytes <= 0) return "0.0 MB";
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function syncUpdateUi(): void {
  // 1. Update topbar version/pill badges in both Auth and App shells
  const authVer = document.getElementById("authVersionTag");
  if (authVer) authVer.textContent = `v${updateState.currentVersion} · Cloud 24/7`;

  const topbarSlot = document.getElementById("topbarUpdateSlot");
  if (topbarSlot) {
    if (
      (updateState.status === "available" ||
        updateState.status === "downloading" ||
        updateState.status === "installing") &&
      updateState.latestVersion
    ) {
      const pillText =
        updateState.status === "downloading"
          ? `A atualizar ${updateState.progressPct}%`
          : updateState.status === "installing"
          ? "A instalar..."
          : `Atualizar v${updateState.latestVersion}`;
      topbarSlot.innerHTML = `<button class="update-pill" data-action="showUpdateBanner" title="Nova versão disponível">
        <span class="status-dot ok" style="width:6px;height:6px;"></span>
        <span>${esc(pillText)}</span>
      </button>`;
    } else {
      topbarSlot.innerHTML = "";
    }
  }

  const popVerBtn = document.getElementById("popUpdateBtn");
  if (popVerBtn) {
    popVerBtn.textContent =
      updateState.status === "checking"
        ? "A verificar atualizações..."
        : updateState.status === "available" && updateState.latestVersion
        ? `Nova versão v${updateState.latestVersion} disponível!`
        : `Verificar Atualizações (v${updateState.currentVersion})`;
  }

  const settingsVer = document.getElementById("settingsUpdateStatus");
  if (settingsVer) {
    settingsVer.textContent =
      updateState.status === "available" && updateState.latestVersion
        ? `Versão atual v${updateState.currentVersion} · Nova versão v${updateState.latestVersion} disponível`
        : updateState.status === "checking"
        ? `Versão atual v${updateState.currentVersion} · A verificar GitHub...`
        : updateState.status === "up-to-date"
        ? `Versão atual v${updateState.currentVersion} · Estás na versão mais recente`
        : `Versão atual v${updateState.currentVersion} · Atualizações automáticas via GitHub`;
  }

  // 2. Persistent floating update card (works on Login screen AND Dashboard!)
  let banner = document.getElementById("updateBanner");
  if (!banner) {
    banner = document.createElement("div");
    banner.id = "updateBanner";
    banner.className = "update-banner no-drag";
    document.body.appendChild(banner);
  }

  const shouldShow =
    !updateBannerDismissed &&
    (updateState.status === "available" ||
      updateState.status === "downloading" ||
      updateState.status === "installing" ||
      (updateState.status === "error" && Boolean(updateState.error)));

  banner.classList.toggle("open", shouldShow);
  banner.classList.toggle("is-error", updateState.status === "error");
  document.body.classList.toggle("has-update-banner", shouldShow);

  if (!shouldShow) return;

  const firstNoteLine = (updateState.releaseNotes || "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^[-*#\s]+/, "").trim())
    .find(Boolean);

  if (updateState.status === "downloading") {
    const sizeText =
      updateState.totalBytes > 0
        ? `${fmtBytesMb(updateState.downloadedBytes)} / ${fmtBytesMb(updateState.totalBytes)}`
        : fmtBytesMb(updateState.downloadedBytes);
    banner.innerHTML = `
      <div class="update-banner-head">
        <span class="badge badge-ok">A DESCARREGAR v${esc(updateState.latestVersion || "")}</span>
        <span class="mono text-ok" style="font-size:11.5px;font-weight:600;">${updateState.progressPct}%</span>
      </div>
      <div class="update-banner-title">A preparar a nova versão...</div>
      <div class="update-banner-progress">
        <div class="update-banner-meta mono">
          <span>${esc(updateState.assetName || "Instalador")}</span>
          <span>${esc(sizeText)}</span>
        </div>
        <div class="meter-track" style="margin-top:4px;">
          <div class="meter-fill" style="width:${Math.max(4, updateState.progressPct)}%"></div>
        </div>
      </div>
      <div class="update-banner-actions">
        <button class="btn btn-primary btn-sm" style="flex:1;" disabled>
          <span class="spinner"></span> A descarregar atualização...
        </button>
      </div>
    `;
    return;
  }

  if (updateState.status === "installing") {
    banner.innerHTML = `
      <div class="update-banner-head">
        <span class="badge badge-ok">A INSTALAR · 100%</span>
      </div>
      <div class="update-banner-title">A atualizar para v${esc(updateState.latestVersion || "")}</div>
      <div class="update-banner-desc">A app vai fechar e reabrir automaticamente com a nova versão dentro de segundos.</div>
      <div class="update-banner-progress">
        <div class="meter-track" style="margin-top:6px;">
          <div class="meter-fill" style="width:100%"></div>
        </div>
      </div>
    `;
    return;
  }

  if (updateState.status === "error") {
    banner.innerHTML = `
      <div class="update-banner-head">
        <span class="badge badge-bad">ATUALIZAÇÃO</span>
        <button class="win-btn" style="width:24px;height:24px;" data-action="dismissUpdate" title="Fechar">${ICONS.close}</button>
      </div>
      <div class="update-banner-title">Não foi possível atualizar agora</div>
      <div class="update-banner-desc">${esc(updateState.error || "Erro desconhecido.")}</div>
      <div class="update-banner-actions">
        <button class="btn btn-primary btn-sm" style="flex:1;" data-action="installUpdate">Tentar Novamente</button>
        <button class="btn btn-sm" data-action="openReleasePage">Abrir GitHub</button>
      </div>
    `;
    return;
  }

  banner.innerHTML = `
    <div class="update-banner-head">
      <span class="badge badge-ok">NOVA VERSÃO · v${esc(updateState.latestVersion || "")}</span>
      <button class="win-btn" style="width:24px;height:24px;" data-action="dismissUpdate" title="Mais tarde">${ICONS.close}</button>
    </div>
    <div class="update-banner-title">Atualização pronta a instalar</div>
    <div class="update-banner-desc">${esc(
      firstNoteLine ||
        `Nova versão v${updateState.latestVersion} disponível (tens v${updateState.currentVersion}). Clica para atualizar automaticamente.`
    )}</div>
    <div class="update-banner-actions">
      <button class="btn btn-primary btn-sm" style="flex:1;height:33px;" data-action="installUpdate">
        Atualizar Agora
      </button>
      <button class="btn btn-sm" style="height:33px;" data-action="dismissUpdate">Mais tarde</button>
    </div>
  `;
}

const ICONS = {
  overview: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="9" rx="2"/><rect x="14" y="3" width="7" height="5" rx="2"/><rect x="14" y="12" width="7" height="9" rx="2"/><rect x="3" y="16" width="7" height="5" rx="2"/></svg>`,
  trades: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 17l6-6 4 4 8-8"/><path d="M17 7h4v4"/></svg>`,
  backtest: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 2v7.31"/><path d="M14 9.3V1.99"/><path d="M8.5 2h7"/><path d="M14 9.3a6.5 6.5 0 1 1-4 0"/></svg>`,
  settings: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
  theme: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`,
  min: `<svg width="12" height="12" viewBox="0 0 12 12"><line x1="2" y1="6" x2="10" y2="6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`,
  max: `<svg width="12" height="12" viewBox="0 0 12 12"><rect x="2.2" y="2.2" width="7.6" height="7.6" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>`,
  close: `<svg width="12" height="12" viewBox="0 0 12 12"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`,
};

function buildEquitySvg(
  points: Array<{ timestamp: number; equity: number }>,
  baseline: number
): string {
  const width = 640;
  const height = 195;
  const padX = 12;
  const padY = 18;

  if (!points || points.length < 2) {
    return `<div style="height:195px;display:grid;place-items:center;color:var(--color-faint);font-size:12px;">Sem histórico suficiente ainda.</div>`;
  }

  const step = Math.max(1, Math.floor(points.length / 220));
  const sampled = points.filter((_, idx) => idx % step === 0 || idx === points.length - 1);
  const vals = sampled.map((p) => p.equity);
  const minVal = Math.min(...vals, baseline) * 0.995;
  const maxVal = Math.max(...vals, baseline) * 1.005;
  const span = Math.max(1, maxVal - minVal);

  const coords = sampled.map((p, i) => ({
    x: padX + (i / Math.max(1, sampled.length - 1)) * (width - padX * 2),
    y: padY + (1 - (p.equity - minVal) / span) * (height - padY * 2),
    equity: p.equity,
  }));

  const linePath = coords
    .map((c, i) => `${i === 0 ? "M" : "L"}${c.x.toFixed(1)},${c.y.toFixed(1)}`)
    .join(" ");
  const areaPath = `${linePath} L${coords[coords.length - 1]!.x.toFixed(1)},${(height - padY).toFixed(1)} L${coords[0]!.x.toFixed(1)},${(height - padY).toFixed(1)} Z`;

  const lastEq = coords[coords.length - 1]!.equity;
  const positive = lastEq >= baseline;
  const strokeColor = positive ? "var(--color-ok)" : "var(--color-bad)";
  const gradId = positive ? "eqGradOk" : "eqGradBad";
  const stopRgb = positive ? "var(--ok-rgb)" : "var(--bad-rgb)";
  const baseY = padY + (1 - (baseline - minVal) / span) * (height - padY * 2);

  const startLabel = new Date(sampled[0]!.timestamp).toISOString().slice(0, 10);
  const endLabel = new Date(sampled[sampled.length - 1]!.timestamp).toISOString().slice(0, 10);

  return `
    <svg viewBox="0 0 ${width} ${height}" style="width:100%;height:195px;display:block;">
      <defs>
        <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="rgb(${stopRgb} / 0.28)" />
          <stop offset="100%" stop-color="rgb(${stopRgb} / 0.0)" />
        </linearGradient>
      </defs>
      <line x1="${padX}" y1="${baseY.toFixed(1)}" x2="${width - padX}" y2="${baseY.toFixed(1)}"
            stroke="var(--color-line-strong)" stroke-dasharray="4 4" stroke-width="1" />
      <path d="${areaPath}" fill="url(#${gradId})" />
      <path d="${linePath}" fill="none" stroke="${strokeColor}" stroke-width="2" stroke-linejoin="round" />
      <circle cx="${coords[coords.length - 1]!.x.toFixed(1)}" cy="${coords[coords.length - 1]!.y.toFixed(1)}" r="3.5" fill="${strokeColor}" />
      <text x="${padX + 2}" y="13" fill="var(--color-faint)" font-size="10" font-family="var(--font-mono)">Max ${fmtMoney(maxVal)} USDT</text>
      <text x="${width - padX - 2}" y="13" text-anchor="end" fill="${strokeColor}" font-size="10.5" font-weight="600" font-family="var(--font-mono)">${fmtMoney(lastEq)} USDT</text>
      <text x="${padX + 2}" y="${height - 3}" fill="var(--color-faint)" font-size="10" font-family="var(--font-mono)">${startLabel}</text>
      <text x="${width - padX - 2}" y="${height - 3}" text-anchor="end" fill="var(--color-faint)" font-size="10" font-family="var(--font-mono)">${endLabel}</text>
    </svg>
  `;
}

// ============================================================================
// Persistent Auth Shell (Mounted ONCE — smooth CSS slider & collapse!)
// ============================================================================
function mountAuthShell(snap: DesktopSnapshot): void {
  const root = document.getElementById("root");
  if (!root) return;
  mountedShell = "auth";
  const defaultUrl = snap.cloud?.url || "http://35.211.75.202:8787";

  root.innerHTML = `
    <div class="auth-screen">
      <div class="auth-aura"></div>

      <header class="auth-topbar drag">
        <div class="topbar-left">
          <span class="topbar-title" style="opacity:0.88;">MEXC Quant</span>
          <span id="authVersionTag" class="topbar-sub">v${esc(updateState.currentVersion)} · Cloud 24/7</span>
        </div>
        <div class="topbar-right no-drag">
          <button class="win-btn" data-action="cycleTheme" title="Mudar Tema">${ICONS.theme}</button>
          <div class="win-controls">
            <button class="win-btn" data-win="min" title="Minimizar">${ICONS.min}</button>
            <button class="win-btn" data-win="max" title="Maximizar">${ICONS.max}</button>
            <button class="win-btn close" data-win="close" title="Fechar">${ICONS.close}</button>
          </div>
        </div>
      </header>

      <div class="auth-card no-drag">
        <div class="auth-orb">
          <img src="./logo.png" alt="MEXC Quant" />
        </div>
        <div class="auth-title">MEXC Quant</div>
        <div id="authSubtitle" class="auth-subtitle">Entra na tua conta pessoal para ver o teu dashboard 24/7</div>

        <div id="authTabs" class="auth-tabs">
          <div class="auth-tab-slider"></div>
          <button type="button" id="tabLoginBtn" class="auth-tab active" data-auth-mode="login">Entrar</button>
          <button type="button" id="tabRegBtn" class="auth-tab" data-auth-mode="register">Criar Conta</button>
        </div>

        <form id="authForm" class="auth-form">
          <div id="authErrorSlot"></div>

          <div class="field">
            <label>Username</label>
            <input id="authUsername" class="input mono" placeholder="ex: afonso ou miguel" autocomplete="username" required />
          </div>

          <div id="registerFieldsWrap" class="collapse-wrap">
            <div class="collapse-inner">
              <div class="field-row">
                <div class="field">
                  <label>Nome a mostrar</label>
                  <input id="authName" class="input" placeholder="ex: Miguel" />
                </div>
                <div class="field">
                  <label>Capital Paper (USDT)</label>
                  <input id="authCapital" type="number" step="100" min="100" class="input mono" value="1000" />
                </div>
              </div>
            </div>
          </div>

          <div class="field">
            <label id="authPassLabel">Password</label>
            <input id="authPassword" type="password" class="input" placeholder="••••••••" autocomplete="current-password" required />
          </div>

          <div id="serverFieldWrap" class="collapse-wrap">
            <div class="collapse-inner">
              <div class="field">
                <label>Servidor Cloud</label>
                <input id="authServerUrl" class="input mono" value="${esc(defaultUrl)}" />
              </div>
            </div>
          </div>

          <button id="authSubmitBtn" type="submit" class="btn btn-primary" style="width:100%;height:38px;margin-top:4px;">
            Entrar na Conta
          </button>
        </form>

        <div style="margin-top:14px;width:100%;display:flex;align-items:center;justify-content:space-between;font-size:11.5px;">
          <button id="toggleServerBtn" type="button" class="link-subtle" data-action="toggleAdvancedServer">
            Servidor Cloud
          </button>
          <button type="button" class="link-subtle" data-action="useLocalOffline">
            Modo local offline →
          </button>
        </div>
      </div>
    </div>
  `;
  syncAuthShellUi();
  syncUpdateUi();
}

function syncAuthShellUi(): void {
  const isReg = authMode === "register";
  document.getElementById("authTabs")?.classList.toggle("is-register", isReg);
  document.getElementById("tabLoginBtn")?.classList.toggle("active", !isReg);
  document.getElementById("tabRegBtn")?.classList.toggle("active", isReg);
  document.getElementById("registerFieldsWrap")?.classList.toggle("open", isReg);
  document.getElementById("serverFieldWrap")?.classList.toggle("open", showAdvancedServer);

  const sub = document.getElementById("authSubtitle");
  if (sub) {
    sub.textContent = isReg
      ? "Cria a tua conta isolada em segundos — zero configuração"
      : "Entra na tua conta pessoal para ver o teu dashboard 24/7";
  }
  const passLbl = document.getElementById("authPassLabel");
  if (passLbl) passLbl.textContent = isReg ? "Password (mín. 6 caracteres)" : "Password";

  const srvBtn = document.getElementById("toggleServerBtn");
  if (srvBtn) srvBtn.textContent = showAdvancedServer ? "Ocultar servidor" : "Servidor Cloud";

  const errSlot = document.getElementById("authErrorSlot");
  if (errSlot) errSlot.innerHTML = authError ? `<div class="auth-error">${esc(authError)}</div>` : "";

  const submitBtn = document.getElementById("authSubmitBtn") as HTMLButtonElement | null;
  if (submitBtn) {
    submitBtn.disabled = authLoading;
    submitBtn.innerHTML = authLoading
      ? `<span class="spinner"></span> A autenticar...`
      : isReg
      ? "Criar Conta &amp; Ligar 24/7"
      : "Entrar na Conta";
  }
}

// ============================================================================
// Persistent App Shell (Mounted ONCE — sliding pill & smooth tab transitions!)
// ============================================================================
function mountAppShell(snap: DesktopSnapshot): void {
  const root = document.getElementById("root");
  if (!root) return;
  mountedShell = "app";

  root.innerHTML = `
    <div class="app-shell">
      <aside class="rail drag">
        <button class="rail-logo no-drag" data-tab="overview" title="MEXC Quant">
          <img src="./logo.png" alt="MEXC Quant" />
        </button>

        <nav class="rail-tray no-drag">
          <div id="railIndicator" class="rail-indicator"></div>
          <button class="rail-btn" data-tab="overview" title="Visão Geral">${ICONS.overview}</button>
          <button class="rail-btn" data-tab="trades" title="Posições & Histórico">${ICONS.trades}</button>
          <button class="rail-btn" data-tab="backtest" title="Backtest & Walk-Forward">${ICONS.backtest}</button>
          <button class="rail-btn" data-tab="settings" title="Definições & API">${ICONS.settings}</button>
        </nav>

        <div class="rail-footer no-drag">
          <button class="rail-btn" data-action="cycleTheme" title="Mudar Tema">${ICONS.theme}</button>
          <button id="railAvatarBtn" class="avatar-btn" data-action="toggleAccountPopover" title="Conta">A</button>
          <div id="railStatusDot" class="status-dot"></div>
        </div>
      </aside>

      <div class="main-area">
        <div class="ambient-glow"></div>

        <header class="topbar drag">
          <div class="topbar-left">
            <span id="topbarTitle" class="topbar-title">Visão Geral</span>
            <span id="topbarStrategy" class="topbar-sub"></span>
          </div>

          <div class="topbar-right no-drag">
            <div id="topbarUpdateSlot"></div>
            <div class="status-pill">
              <span id="topbarDot" class="status-dot"></span>
              <span id="topbarStatus">STANDBY</span>
            </div>
            <div id="topbarEquity" class="status-pill mono">1,000.00 USDT</div>
            <div class="win-controls">
              <button class="win-btn" data-win="min" title="Minimizar">${ICONS.min}</button>
              <button class="win-btn" data-win="max" title="Maximizar">${ICONS.max}</button>
              <button class="win-btn close" data-win="close" title="Fechar">${ICONS.close}</button>
            </div>
          </div>
        </header>

        <main id="viewport" class="viewport scroll-thin"></main>
      </div>
    </div>

    <div id="accountPopover" class="account-popover no-drag"></div>
    <div id="modalBackdrop" class="modal-backdrop">
      <div id="modalCard" class="modal-card"></div>
    </div>
  `;

  syncShellChrome(snap);
  renderActiveTab(snap, true);
  syncUpdateUi();
}

function getStatusMeta(snap: DesktopSnapshot): { label: string; dotClass: string } {
  const { stats } = snap;
  const prefix = snap.source === "cloud" ? `CLOUD · ${(snap.profileName || "").toUpperCase()} · ` : "";
  if (snap.source === "cloud" && !snap.cloudConnected) {
    return { label: "CLOUD OFFLINE", dotClass: "warn" };
  }
  if (stats.killSwitch) return { label: `${prefix}KILL-SWITCH`, dotClass: "bad" };
  if (stats.paused) return { label: `${prefix}PAUSADO`, dotClass: "warn" };
  if (snap.running) {
    return {
      label: stats.throttled ? `${prefix}RISCO -50%` : `${prefix}24/7`,
      dotClass: stats.throttled ? "warn" : "ok",
    };
  }
  return { label: "STANDBY", dotClass: "" };
}

function syncShellChrome(snap: DesktopSnapshot): void {
  const tabIdx = Math.max(0, TAB_ORDER.indexOf(activeTab));
  const indicator = document.getElementById("railIndicator");
  if (indicator) {
    indicator.style.transform = `translate3d(0, ${tabIdx * 43}px, 0)`;
  }

  document.querySelectorAll<HTMLElement>(".rail-tray .rail-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === activeTab);
  });

  const titleEl = document.getElementById("topbarTitle");
  if (titleEl) titleEl.textContent = TAB_TITLES[activeTab];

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
  if (eqEl) eqEl.textContent = `${fmtMoney(snap.stats.equity)} USDT`;

  const displayName = snap.profileName || snap.config.instanceName || "A";
  const avatarBtn = document.getElementById("railAvatarBtn");
  if (avatarBtn) {
    avatarBtn.textContent = displayName.charAt(0).toUpperCase();
    avatarBtn.title = `Conta: ${displayName}`;
  }

  syncAccountPopover(snap);
}

function syncAccountPopover(snap: DesktopSnapshot): void {
  const pop = document.getElementById("accountPopover");
  if (!pop) return;
  const displayName = snap.profileName || snap.config.instanceName || "Utilizador";
  const userHandle = snap.username || snap.config.instanceName || "local";
  const isCloud = snap.source === "cloud";

  pop.innerHTML = `
    <div style="display:flex;align-items:center;gap:10px;padding-bottom:10px;border-bottom:1px solid var(--color-line);">
      <div class="avatar-btn" style="width:34px;height:34px;pointer-events:none;">${esc(displayName.charAt(0).toUpperCase())}</div>
      <div style="min-width:0;">
        <div class="brand" style="font-weight:600;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(displayName)}</div>
        <div class="mono text-faint" style="font-size:11px;">@${esc(userHandle)} · ${isCloud ? "Cloud 24/7" : "Local"}</div>
      </div>
    </div>

    ${
      isCloud && !snap.telegramLinked && snap.telegramLinkCode
        ? `<div style="margin-top:10px;padding:8px 10px;border-radius:10px;background:var(--color-panel);border:1px solid var(--color-line);">
            <div class="text-muted" style="font-size:11px;">Ligar Telegram (<span class="mono">@quantum_mexc_bot</span>):</div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:5px;">
              <span class="mono" style="font-size:12px;font-weight:600;">/link ${esc(snap.telegramLinkCode)}</span>
              <button class="btn btn-sm" data-copy="/link ${esc(snap.telegramLinkCode)}">Copiar</button>
            </div>
          </div>`
        : ""
    }

    <div style="display:flex;flex-direction:column;gap:6px;margin-top:10px;">
      <button id="popUpdateBtn" class="btn btn-sm" style="justify-content:flex-start;" data-action="checkUpdates">
        Verificar Atualizações (v${esc(updateState.currentVersion)})
      </button>
      <button id="popThemeLabel" class="btn btn-sm" style="justify-content:flex-start;" data-action="cycleTheme">
        Tema: ${theme.toUpperCase()} (trocar)
      </button>
      <button class="btn btn-danger btn-sm" style="justify-content:flex-start;" data-action="logout">
        Terminar Sessão / Mudar Conta
      </button>
    </div>
  `;
  pop.classList.toggle("open", accountPopoverOpen);
}

function syncModal(): void {
  const backdrop = document.getElementById("modalBackdrop");
  const card = document.getElementById("modalCard");
  if (!backdrop || !card) return;
  if (!confirmModal) {
    backdrop.classList.remove("open");
    return;
  }
  card.innerHTML = `
    <div class="brand" style="font-size:15px;font-weight:600;">${esc(confirmModal.title)}</div>
    <div class="text-muted" style="margin-top:8px;font-size:12.5px;line-height:1.5;">${esc(confirmModal.body)}</div>
    <div class="btn-row" style="justify-content:flex-end;margin-top:18px;">
      <button class="btn" data-action="cancelModal">Cancelar</button>
      <button class="btn ${confirmModal.danger ? "btn-danger" : "btn-primary"}" data-action="confirmModal">${esc(confirmModal.confirmLabel)}</button>
    </div>
  `;
  backdrop.classList.add("open");
}

// ============================================================================
// Tab Views + Zero-Flicker In-Place Live Patching
// ============================================================================
function buildLogsHtml(logs: LogEntry[]): string {
  if (logs.length === 0) return `<div class="text-faint">A aguardar eventos...</div>`;
  return logs
    .slice(0, 40)
    .map((l) => {
      const cls =
        l.level === "ok"
          ? "text-ok"
          : l.level === "warn"
          ? "text-warn"
          : l.level === "error"
          ? "text-bad"
          : "text-muted";
      return `<div class="log-line"><span class="log-time">${esc(l.time)}</span><span class="${cls}">${esc(l.text)}</span></div>`;
    })
    .join("");
}

function renderOverviewHtml(snap: DesktopSnapshot, animate: boolean): string {
  const { stats, config, markets, openPositionsWithMark, equitySeries, logs } = snap;
  const ddRatio = Math.min(100, (stats.drawdownPct / Math.max(1, config.risk.maxDrawdownKillPct)) * 100);
  const ddClass =
    stats.drawdownPct >= config.risk.maxDrawdownKillPct
      ? "bad"
      : stats.drawdownPct >= config.risk.drawdownThrottlePct
      ? "warn"
      : "";
  const daysPct = Math.min(100, (stats.daysRunning / 90) * 100);
  const stag = animate ? "stagger-grid" : "";

  const cloudErrorBanner =
    snap.source === "cloud" && !snap.cloudConnected && snap.cloudError
      ? `<div class="card card-danger" style="margin-bottom:14px;display:flex;align-items:center;justify-content:space-between;gap:12px;">
          <div>
            <div class="card-title text-warn">Sem ligação à Cloud 24/7 (${esc(snap.cloud.url)})</div>
            <div class="text-muted mono" style="font-size:11.5px;margin-top:3px;">${esc(snap.cloudError)}</div>
          </div>
          <button class="btn btn-sm" data-action="cycleNow">Tentar Novamente</button>
        </div>`
      : "";

  const killBanner = stats.killSwitch
    ? `<div class="card card-danger" style="margin-bottom:14px;display:flex;align-items:center;justify-content:space-between;gap:12px;">
        <div>
          <div class="card-title text-bad">KILL-SWITCH ATIVO — Limite de Drawdown (-${config.risk.maxDrawdownKillPct}%) atingido</div>
          <div class="text-muted" style="font-size:12px;margin-top:3px;">Todas as posições foram fechadas e novas entradas estão bloqueadas por segurança.</div>
        </div>
        <button class="btn btn-primary btn-sm" data-action="resume">Rever &amp; Retomar</button>
      </div>`
    : "";

  const marketCards = markets
    .map((m) => {
      lastPrices.set(m.symbol, m.lastPrice);
      const hasPos = openPositionsWithMark.find((p) => p.symbol === m.symbol);
      const spreadWarn = m.spreadPct > config.risk.maxAllowedSpreadPct * 0.7;
      const sessionBadge =
        m.assetClass === "crypto"
          ? `<span class="badge badge-ok">CRYPTO 24/7</span>`
          : m.sessionOpen
          ? `<span class="badge badge-ok">TRADFI ATIVO</span>`
          : `<span class="badge badge-warn">FIM DE SEMANA</span>`;
      return `
        <div class="card">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
            <span class="brand" style="font-weight:600;font-size:13.5px;">${esc(m.symbol)}</span>
            ${sessionBadge}
          </div>
          <div id="livePrice-${esc(m.symbol)}" class="mono" style="font-size:22px;font-weight:600;margin-top:8px;letter-spacing:-0.02em;">
            ${fmtPrice(m.lastPrice)}
          </div>
          <div class="mono" style="margin-top:8px;display:flex;justify-content:space-between;font-size:11px;color:var(--color-muted);">
            <span id="liveSpread-${esc(m.symbol)}" class="${spreadWarn ? "text-warn" : ""}">Spread ${m.spreadPct.toFixed(3)}%</span>
            <span id="liveFund-${esc(m.symbol)}">Fund ${(m.fundingRate * 100).toFixed(4)}%</span>
          </div>
          <div id="livePos-${esc(m.symbol)}" style="margin-top:9px;padding-top:8px;border-top:1px solid var(--color-line);font-size:11px;">
            ${
              hasPos
                ? `<div style="display:flex;justify-content:space-between;"><span class="badge ${hasPos.side === "LONG" ? "badge-ok" : "badge-bad"}">${hasPos.side} ${hasPos.leverage}x</span><span class="mono ${hasPos.unrealizedPnl >= 0 ? "text-ok" : "text-bad"}">${fmtMoney(hasPos.unrealizedPnl, true)} USDT</span></div>`
                : `<span class="text-faint">Sem posição aberta</span>`
            }
          </div>
        </div>
      `;
    })
    .join("");

  return `
    <div class="${animate ? "view-enter" : ""}">
      ${cloudErrorBanner}
      ${killBanner}

      <div class="grid-kpi ${stag}">
        <div class="card-tile">
          <div class="label-sm">Equity Paper</div>
          <div class="kpi-value mono"><span id="liveEquity">${fmtMoney(stats.equity)}</span> <span style="font-size:13px;color:var(--color-muted);">USDT</span></div>
          <div class="kpi-sub">
            <span id="liveProfit" class="mono ${stats.netProfitUsdt >= 0 ? "text-ok" : "text-bad"}">${fmtMoney(stats.netProfitUsdt, true)} (${fmtPct(stats.netReturnPct)})</span>
            <span id="liveCash">· Livre ${fmtMoney(stats.cash)}</span>
          </div>
        </div>

        <div class="card-tile">
          <div class="label-sm">Drawdown vs Kill-Switch</div>
          <div id="liveDd" class="kpi-value mono ${ddClass ? `text-${ddClass}` : ""}">${stats.drawdownPct.toFixed(2)}%</div>
          <div class="meter-track"><div id="liveDdFill" class="meter-fill ${ddClass}" style="width:${ddRatio.toFixed(1)}%"></div></div>
          <div class="kpi-sub">
            <span>Throttle -${config.risk.drawdownThrottlePct}%</span>
            <span>· Kill -${config.risk.maxDrawdownKillPct}%</span>
          </div>
        </div>

        <div class="card-tile">
          <div class="label-sm">Performance &amp; Taxas API</div>
          <div class="kpi-value mono"><span id="livePf">${stats.profitFactor.toFixed(2)}</span> <span style="font-size:13px;color:var(--color-muted);">PF</span></div>
          <div id="livePerfSub" class="kpi-sub mono">
            <span>WR ${stats.winRatePct.toFixed(1)}%</span>
            <span>· ${stats.closedCount} trades</span>
            <span>· Fees -${stats.totalFeesUsdt.toFixed(2)}</span>
          </div>
        </div>

        <div class="card-tile">
          <div class="label-sm">Validação 3 Meses (Paper)</div>
          <div class="kpi-value mono"><span id="liveDays">${stats.daysRunning.toFixed(1)}</span> <span style="font-size:13px;color:var(--color-muted);">/ 90 dias</span></div>
          <div class="meter-track"><div id="liveDaysFill" class="meter-fill" style="width:${daysPct.toFixed(1)}%"></div></div>
          <div id="livePosCount" class="kpi-sub">
            <span>Posições ${stats.openPositions.length}/${config.risk.maxConcurrentPositions}</span>
            <span>· Lev máx ${config.risk.maxLeverage}x</span>
          </div>
        </div>
      </div>

      <div class="grid-markets ${stag}">${marketCards}</div>

      <div class="grid-2">
        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title">Curva de Equity — Conta Paper (${esc(snap.profileName || config.instanceName)})</div>
              <div class="text-faint" style="font-size:11px;">Inclui taxas API MEXC (${(config.risk.takerFeeRate * 100).toFixed(2)}%/lado), slippage (${(config.risk.slippageRate * 100).toFixed(2)}%) e funding 8h real</div>
            </div>
            <span class="badge ${snap.telegramLinked || snap.telegramConnected ? "badge-ok" : ""}">
              ${snap.telegramLinked || snap.telegramConnected ? "Telegram Ativo" : "Telegram Offline"}
            </span>
          </div>
          <div id="liveChartBox" class="chart-box">${buildEquitySvg(equitySeries, config.risk.initialCapital)}</div>
        </div>

        <div class="card" style="display:flex;flex-direction:column;">
          <div class="card-header">
            <div class="card-title">Controlo do Bot &amp; Consola Live</div>
            <button id="btnRefreshNow" class="btn btn-sm" data-action="cycleNow" ${isRefreshing ? "disabled" : ""}>
              ${isRefreshing ? `<span class="spinner"></span>` : "Atualizar"}
            </button>
          </div>

          <div id="botControlRow" class="btn-row" style="margin-bottom:12px;">
            ${
              !snap.running
                ? `<button class="btn btn-primary" data-action="start">Iniciar Paper 24/7</button>`
                : stats.paused || stats.killSwitch
                ? `<button class="btn btn-ok" data-action="resume">Retomar Bot</button>`
                : `<button class="btn" data-action="pause">Pausar Entradas</button>`
            }
            <button class="btn btn-danger" data-action="askKill">Kill-Switch</button>
          </div>

          <div id="liveLogBox" class="log-box scroll-thin">${buildLogsHtml(logs)}</div>
        </div>
      </div>
    </div>
  `;
}

/**
 * Updates live overview values IN PLACE without tearing down DOM or replaying entrance animations.
 */
function patchLiveOverview(snap: DesktopSnapshot): void {
  const { stats, config, markets, openPositionsWithMark, equitySeries, logs } = snap;
  const eq = document.getElementById("liveEquity");
  if (!eq) {
    renderActiveTab(snap, false);
    return;
  }

  eq.textContent = fmtMoney(stats.equity);

  const prof = document.getElementById("liveProfit");
  if (prof) {
    prof.className = `mono ${stats.netProfitUsdt >= 0 ? "text-ok" : "text-bad"}`;
    prof.textContent = `${fmtMoney(stats.netProfitUsdt, true)} (${fmtPct(stats.netReturnPct)})`;
  }
  const cash = document.getElementById("liveCash");
  if (cash) cash.textContent = `· Livre ${fmtMoney(stats.cash)}`;

  const ddRatio = Math.min(100, (stats.drawdownPct / Math.max(1, config.risk.maxDrawdownKillPct)) * 100);
  const ddClass =
    stats.drawdownPct >= config.risk.maxDrawdownKillPct
      ? "bad"
      : stats.drawdownPct >= config.risk.drawdownThrottlePct
      ? "warn"
      : "";
  const ddEl = document.getElementById("liveDd");
  if (ddEl) {
    ddEl.className = `kpi-value mono ${ddClass ? `text-${ddClass}` : ""}`;
    ddEl.textContent = `${stats.drawdownPct.toFixed(2)}%`;
  }
  const ddFill = document.getElementById("liveDdFill");
  if (ddFill) {
    ddFill.className = `meter-fill ${ddClass}`;
    ddFill.style.width = `${ddRatio.toFixed(1)}%`;
  }

  const pfEl = document.getElementById("livePf");
  if (pfEl) pfEl.textContent = stats.profitFactor.toFixed(2);
  const perfSub = document.getElementById("livePerfSub");
  if (perfSub) {
    perfSub.innerHTML = `<span>WR ${stats.winRatePct.toFixed(1)}%</span><span>· ${stats.closedCount} trades</span><span>· Fees -${stats.totalFeesUsdt.toFixed(2)}</span>`;
  }

  const daysEl = document.getElementById("liveDays");
  if (daysEl) daysEl.textContent = stats.daysRunning.toFixed(1);
  const daysFill = document.getElementById("liveDaysFill");
  if (daysFill) daysFill.style.width = `${Math.min(100, (stats.daysRunning / 90) * 100).toFixed(1)}%`;
  const posCnt = document.getElementById("livePosCount");
  if (posCnt) {
    posCnt.innerHTML = `<span>Posições ${stats.openPositions.length}/${config.risk.maxConcurrentPositions}</span><span>· Lev máx ${config.risk.maxLeverage}x</span>`;
  }

  // Smooth in-place price ticks (only flash changed numbers!)
  for (const m of markets) {
    const pEl = document.getElementById(`livePrice-${m.symbol}`);
    if (pEl) {
      const prev = lastPrices.get(m.symbol) ?? m.lastPrice;
      pEl.textContent = fmtPrice(m.lastPrice);
      if (prev > 0 && m.lastPrice !== prev) {
        pEl.classList.remove("tick-up", "tick-down");
        void pEl.offsetWidth;
        pEl.classList.add(m.lastPrice > prev ? "tick-up" : "tick-down");
      }
      lastPrices.set(m.symbol, m.lastPrice);
    }
    const spEl = document.getElementById(`liveSpread-${m.symbol}`);
    if (spEl) spEl.textContent = `Spread ${m.spreadPct.toFixed(3)}%`;
    const fnEl = document.getElementById(`liveFund-${m.symbol}`);
    if (fnEl) fnEl.textContent = `Fund ${(m.fundingRate * 100).toFixed(4)}%`;

    const posSlot = document.getElementById(`livePos-${m.symbol}`);
    if (posSlot) {
      const hasPos = openPositionsWithMark.find((p) => p.symbol === m.symbol);
      posSlot.innerHTML = hasPos
        ? `<div style="display:flex;justify-content:space-between;"><span class="badge ${hasPos.side === "LONG" ? "badge-ok" : "badge-bad"}">${hasPos.side} ${hasPos.leverage}x</span><span class="mono ${hasPos.unrealizedPnl >= 0 ? "text-ok" : "text-bad"}">${fmtMoney(hasPos.unrealizedPnl, true)} USDT</span></div>`
        : `<span class="text-faint">Sem posição aberta</span>`;
    }
  }

  const chartBox = document.getElementById("liveChartBox");
  if (chartBox) chartBox.innerHTML = buildEquitySvg(equitySeries, config.risk.initialCapital);

  const logBox = document.getElementById("liveLogBox");
  if (logBox) logBox.innerHTML = buildLogsHtml(logs);

  const ctrl = document.getElementById("botControlRow");
  if (ctrl) {
    ctrl.innerHTML = `${
      !snap.running
        ? `<button class="btn btn-primary" data-action="start">Iniciar Paper 24/7</button>`
        : stats.paused || stats.killSwitch
        ? `<button class="btn btn-ok" data-action="resume">Retomar Bot</button>`
        : `<button class="btn" data-action="pause">Pausar Entradas</button>`
    }<button class="btn btn-danger" data-action="askKill">Kill-Switch</button>`;
  }
}

function renderTradesHtml(snap: DesktopSnapshot): string {
  const { openPositionsWithMark, closedTrades } = snap;
  const openRows =
    openPositionsWithMark.length === 0
      ? `<tr><td colspan="10" style="text-align:center;color:var(--color-faint);padding:20px;">Sem posições abertas neste momento. O bot avalia fechos de velas 4h automaticamente.</td></tr>`
      : openPositionsWithMark
          .map(
            (p) => `
          <tr>
            <td class="brand" style="font-weight:600;">${esc(p.symbol)}</td>
            <td><span class="badge ${p.side === "LONG" ? "badge-ok" : "badge-bad"}">${p.side}</span></td>
            <td class="mono">${p.leverage}x</td>
            <td class="mono">${fmtPrice(p.entryPrice)}</td>
            <td class="mono">${fmtPrice(p.markPrice)}</td>
            <td class="mono">${fmtPrice(p.stopLoss)} ${p.trailingDist > 0 ? `<span class="badge" style="margin-left:4px;">Trail</span>` : ""}</td>
            <td class="mono">${p.takeProfit > 0 ? fmtPrice(p.takeProfit) : "Trailing"}</td>
            <td class="mono">${fmtMoney(p.notional)}</td>
            <td class="mono ${p.unrealizedPnl >= 0 ? "text-ok" : "text-bad"}" style="font-weight:600;">${fmtMoney(p.unrealizedPnl, true)}</td>
            <td><button class="btn btn-danger btn-sm" data-close-symbol="${esc(p.symbol)}">Fechar</button></td>
          </tr>`
          )
          .join("");

  const closedRows =
    closedTrades.length === 0
      ? `<tr><td colspan="9" style="text-align:center;color:var(--color-faint);padding:20px;">Ainda sem trades fechados na conta Paper.</td></tr>`
      : closedTrades
          .map(
            (t) => `
          <tr>
            <td class="mono text-muted">${fmtDate(t.exitTime)}</td>
            <td class="brand" style="font-weight:600;">${esc(t.symbol)}</td>
            <td><span class="badge ${t.side === "LONG" ? "badge-ok" : "badge-bad"}">${t.side}</span></td>
            <td class="mono">${fmtPrice(t.entryPrice)} → ${fmtPrice(t.exitPrice)}</td>
            <td class="mono">${t.leverage}x</td>
            <td class="mono text-muted">-${t.feesUsdt.toFixed(2)} / ${(-t.fundingUsdt).toFixed(2)}</td>
            <td class="mono ${t.netPnlUsdt >= 0 ? "text-ok" : "text-bad"}" style="font-weight:600;">${fmtMoney(t.netPnlUsdt, true)}</td>
            <td class="mono ${t.rMultiple >= 0 ? "text-ok" : "text-bad"}">${t.rMultiple >= 0 ? "+" : ""}${t.rMultiple.toFixed(2)}R</td>
            <td><span class="badge">${esc(t.exitReason)}</span></td>
          </tr>`
          )
          .join("");

  return `
    <div class="view-enter">
      <div class="card" style="margin-bottom:14px;">
        <div class="card-header">
          <div>
            <div class="card-title">Posições Abertas (${openPositionsWithMark.length}/${snap.config.risk.maxConcurrentPositions})</div>
            <div class="text-faint" style="font-size:11px;">Monitorização de Stop Loss / Trailing Stop atualizada a cada ${snap.config.heartbeatSeconds}s</div>
          </div>
          <button class="btn btn-sm" data-action="cycleNow">Atualizar Preços</button>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>Ativo</th><th>Lado</th><th>Lev</th><th>Entrada</th><th>Atual</th><th>Stop Loss</th><th>Take Profit</th><th>Notional</th><th>uPnL (USDT)</th><th>Ação</th></tr>
            </thead>
            <tbody>${openRows}</tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <div class="card-title">Histórico de Trades Fechados (${closedTrades.length})</div>
            <div class="text-faint" style="font-size:11px;">Registo persistente em SQLite com taxas API MEXC + funding para auditoria e impostos</div>
          </div>
          <button class="btn btn-primary btn-sm" data-action="exportCsv">Exportar CSV</button>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>Fecho (UTC)</th><th>Ativo</th><th>Lado</th><th>Entrada → Saída</th><th>Lev</th><th>Fees / Funding</th><th>PnL Líquido</th><th>R-Mult</th><th>Motivo</th></tr>
            </thead>
            <tbody>${closedRows}</tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

function renderBacktestHtml(snap: DesktopSnapshot): string {
  const stratOptions = snap.strategies
    .map(
      (s) =>
        `<option value="${esc(s.name)}" ${s.name === selectedBtStrategy ? "selected" : ""}>${esc(
          s.name
        )}${s.name === "turtle_4h_trend" ? " (Recomendada)" : ""}</option>`
    )
    .join("");
  const activeDesc = snap.strategies.find((s) => s.name === selectedBtStrategy)?.description ?? "";
  const cacheBadges = snap.config.symbols
    .map((sym) => {
      const info = snap.cacheInfo[sym];
      return info
        ? `<span class="badge badge-ok mono">${esc(sym)}: ${info.bars}h (${info.from}..${info.to})</span>`
        : `<span class="badge badge-warn mono">${esc(sym)}: sem cache</span>`;
    })
    .join(" ");

  let resultsHtml = `
    <div class="card" style="text-align:center;padding:38px 20px;">
      <div class="brand" style="font-size:16px;font-weight:500;">Pronto para testar nos dados reais da MEXC</div>
      <div class="text-muted" style="margin-top:6px;max-width:520px;margin-inline:auto;">
        Seleciona uma estratégia acima e clica em <strong>Correr Backtest + Walk-Forward</strong> para simular 4 anos de MEXC Futures com taxas API reais (${(
          snap.config.risk.takerFeeRate * 100
        ).toFixed(2)}%/lado), slippage, funding de 8h e kill-switch de -${snap.config.risk.maxDrawdownKillPct}%.
      </div>
    </div>
  `;

  if (backtestResult) {
    const p = backtestResult.portfolioAll;
    const wf = backtestResult.walkForward;
    const foldCards = wf.folds
      .map(
        (f) => `
        <div class="card" style="padding:12px 14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <span class="label-sm">Fold ${f.fold}</span>
            <span class="badge ${f.metrics.killSwitchTriggered ? "badge-bad" : f.metrics.netReturnPct >= 0 ? "badge-ok" : "badge-warn"}">
              ${f.metrics.killSwitchTriggered ? "KILL-SWITCH" : f.metrics.netReturnPct >= 0 ? "POSITIVO" : "NEGATIVO"}
            </span>
          </div>
          <div class="mono text-faint" style="font-size:10.5px;margin-top:4px;">${f.startDate} → ${f.endDate}</div>
          <div class="brand mono ${f.metrics.netReturnPct >= 0 ? "text-ok" : "text-bad"}" style="font-size:20px;font-weight:600;margin-top:8px;">
            ${fmtPct(f.metrics.netReturnPct)}
          </div>
          <div class="mono text-muted" style="font-size:11px;margin-top:6px;">
            DD ${f.metrics.maxDrawdownPct.toFixed(1)}% · PF ${f.metrics.profitFactor.toFixed(2)} · ${f.metrics.tradeCount} trades · Fees -${f.metrics.totalFeesUsdt.toFixed(0)}
          </div>
        </div>`
      )
      .join("");

    const singleRows = backtestResult.singleAssets
      .map(
        (m) => `
        <tr>
          <td class="brand" style="font-weight:600;">${esc(m.symbolOrPortfolio)}</td>
          <td class="mono text-muted">${m.startDate}..${m.endDate}</td>
          <td class="mono">${m.tradeCount}</td>
          <td class="mono ${m.netReturnPct >= 0 ? "text-ok" : "text-bad"}" style="font-weight:600;">${fmtPct(m.netReturnPct)}</td>
          <td class="mono">${m.maxDrawdownPct.toFixed(1)}%</td>
          <td class="mono">${m.profitFactor.toFixed(2)}</td>
          <td class="mono">${m.winRatePct.toFixed(1)}%</td>
          <td class="mono">${m.sharpeRatio.toFixed(2)}</td>
          <td><span class="badge ${m.killSwitchTriggered ? "badge-bad" : "badge-ok"}">${m.killSwitchTriggered ? "KILL" : "OK"}</span></td>
          <td class="mono text-muted">${m.buyAndHoldReturnPct !== undefined ? `${fmtPct(m.buyAndHoldReturnPct)} (DD ${m.buyAndHoldMaxDdPct?.toFixed(1)}%)` : "—"}</td>
        </tr>`
      )
      .join("");

    resultsHtml = `
      <div class="grid-kpi stagger-grid">
        <div class="card-tile">
          <div class="label-sm">Retorno Portfólio (4 Anos)</div>
          <div class="kpi-value mono ${p.netReturnPct >= 0 ? "text-ok" : "text-bad"}">${fmtPct(p.netReturnPct)}</div>
          <div class="kpi-sub mono">Final ${fmtMoney(p.finalEquity)} USDT · ${p.tradeCount} trades</div>
        </div>
        <div class="card-tile">
          <div class="label-sm">Drawdown Máximo</div>
          <div class="kpi-value mono ${p.killSwitchTriggered ? "text-bad" : "text-ok"}">${p.maxDrawdownPct.toFixed(1)}%</div>
          <div class="kpi-sub">Guard: ${p.killSwitchTriggered ? "KILL-SWITCH ATIVADO" : "Seguro (< 20%)"}</div>
        </div>
        <div class="card-tile">
          <div class="label-sm">Profit Factor &amp; Sharpe</div>
          <div class="kpi-value mono">${p.profitFactor.toFixed(2)} <span style="font-size:13px;color:var(--color-muted);">PF</span></div>
          <div class="kpi-sub mono">Sharpe ${p.sharpeRatio.toFixed(2)} · WR ${p.winRatePct.toFixed(1)}%</div>
        </div>
        <div class="card-tile">
          <div class="label-sm">Walk-Forward (4 Folds)</div>
          <div class="kpi-value mono ${wf.positiveFolds >= 3 ? "text-ok" : "text-warn"}">${wf.positiveFolds} / ${wf.totalFolds}</div>
          <div class="kpi-sub mono">Pior DD Fold: ${wf.worstFoldDdPct.toFixed(1)}% · Fees -${p.totalFeesUsdt.toFixed(0)}</div>
        </div>
      </div>

      <div class="card" style="margin-bottom:14px;">
        <div class="card-header">
          <div class="card-title">Curva de Equity Histórica — ${esc(backtestResult.strategyName)} (Portfólio ${p.initialCapital} USDT)</div>
          <span class="mono text-muted" style="font-size:11px;">${p.startDate} → ${p.endDate}</span>
        </div>
        <div class="chart-box">${buildEquitySvg(backtestResult.equityCurve, p.initialCapital)}</div>
      </div>

      <div style="margin-bottom:14px;">
        <div class="label-sm" style="margin-bottom:8px;">Consistência Cronológica (4 Folds Out-of-Sample)</div>
        <div class="grid-markets stagger-grid" style="margin-bottom:0;">${foldCards}</div>
      </div>

      <div class="card">
        <div class="card-header"><div class="card-title">Desempenho por Ativo vs. Buy &amp; Hold</div></div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>Ativo</th><th>Período MEXC</th><th>Trades</th><th>Retorno</th><th>Max DD</th><th>PF</th><th>Win Rate</th><th>Sharpe</th><th>Guard</th><th>Buy &amp; Hold</th></tr>
            </thead>
            <tbody>${singleRows}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  return `
    <div class="view-enter">
      <div class="card" style="margin-bottom:14px;">
        <div style="display:flex;align-items:flex-end;justify-content:space-between;gap:12px;flex-wrap:wrap;">
          <div style="flex:1;min-width:240px;">
            <div class="label-sm" style="margin-bottom:6px;">Estratégia a Testar</div>
            <select id="btStrategySelect" class="select" style="width:100%;max-width:340px;">${stratOptions}</select>
            <div class="text-faint" style="font-size:11.5px;margin-top:6px;">${esc(activeDesc)}</div>
          </div>
          <div class="btn-row">
            <button class="btn" data-action="fetchData" ${isFetchingHistory ? "disabled" : ""}>
              ${isFetchingHistory ? `<span class="spinner"></span> A descarregar...` : "Atualizar Dados MEXC"}
            </button>
            <button class="btn btn-primary" data-action="runBacktest" ${isRunningBacktest ? "disabled" : ""}>
              ${isRunningBacktest ? `<span class="spinner"></span> A simular...` : "Correr Backtest + Walk-Forward"}
            </button>
          </div>
        </div>
        <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--color-line);display:flex;gap:6px;flex-wrap:wrap;">
          ${cacheBadges}
        </div>
      </div>
      ${resultsHtml}
    </div>
  `;
}

function renderSettingsHtml(snap: DesktopSnapshot): string {
  const { config, strategies } = snap;
  const allPossibleSymbols = ["BTC_USDT", "ETH_USDT", "XAU_USDT", "NAS100_USDT", "SPX500_USDT"];
  const symChecks = allPossibleSymbols
    .map((sym) => {
      const checked = config.symbols.includes(sym) ? "checked" : "";
      return `
        <label style="display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border-radius:8px;background:var(--color-panel);border:1px solid var(--color-line-strong);font-size:12px;cursor:pointer;">
          <input type="checkbox" class="sym-check" value="${sym}" ${checked} />
          <span class="mono">${sym}</span>
        </label>`;
    })
    .join("");
  const stratOpts = strategies
    .map((s) => `<option value="${esc(s.name)}" ${s.name === config.strategyName ? "selected" : ""}>${esc(s.name)}</option>`)
    .join("");

  return `
    <div class="view-enter">
      <div class="card-tile" style="margin-bottom:14px;">
        <div class="card-header">
          <div>
            <div class="card-title">Ligação Cloud 24/7 (Sincronizar com Google Cloud VM)</div>
            <div class="text-muted" style="font-size:11.5px;margin-top:2px;">
              Liga este dashboard diretamente ao teu perfil 24/7 na Cloud sem duplicar o bot.
            </div>
          </div>
          <span class="badge ${snap.source === "cloud" && snap.cloudConnected ? "badge-ok" : snap.source === "cloud" ? "badge-warn" : ""}">
            ${snap.source === "cloud" && snap.cloudConnected ? `CLOUD ATIVO · ${esc(snap.profileName || "")}` : snap.source === "cloud" ? "CLOUD A RECONECTAR" : "MODO LOCAL"}
          </span>
        </div>
        <div class="field-row">
          <div class="field">
            <label>URL do Servidor Cloud</label>
            <input id="cfgCloudUrl" class="input mono" placeholder="http://35.211.75.202:8787" value="${esc(snap.cloud?.url || "")}" />
          </div>
          <div class="field">
            <label>Chave Pessoal do Perfil</label>
            <input id="cfgCloudToken" type="password" class="input mono" placeholder="mq_..." value="${esc(snap.cloud?.apiToken || "")}" />
          </div>
        </div>
        <div class="btn-row">
          <button class="btn btn-primary" data-action="connectCloud">Ligar &amp; Sincronizar Cloud 24/7</button>
          ${snap.cloud?.enabled ? `<button class="btn" data-action="disconnectCloud">Voltar ao Modo Local</button>` : ""}
          <button class="btn btn-danger" data-action="logout">Terminar Sessão</button>
        </div>
      </div>

      <div class="grid-settings">
        <div class="card">
          <div class="card-header">
            <div class="card-title">Gestão de Risco &amp; Estratégia</div>
            <span class="badge badge-ok">Modo Paper (Seguro)</span>
          </div>
          <div class="field-row">
            <div class="field"><label>Nome do Perfil</label><input id="cfgInstance" class="input" value="${esc(config.instanceName)}" /></div>
            <div class="field"><label>Estratégia Ativa</label><select id="cfgStrategy" class="select">${stratOpts}</select></div>
          </div>
          <div class="field-row">
            <div class="field"><label>Capital Inicial Paper (USDT)</label><input id="cfgCapital" type="number" step="50" class="input mono" value="${config.risk.initialCapital}" /></div>
            <div class="field"><label>Risco por Trade (%)</label><input id="cfgRiskPct" type="number" step="0.1" class="input mono" value="${config.risk.riskPerTradePct}" /></div>
          </div>
          <div class="field-row">
            <div class="field"><label>Alavancagem Isolada Máx (x)</label><input id="cfgMaxLev" type="number" min="1" max="5" step="1" class="input mono" value="${config.risk.maxLeverage}" /></div>
            <div class="field"><label>Posições Simultâneas Máx</label><input id="cfgMaxPos" type="number" min="1" max="5" step="1" class="input mono" value="${config.risk.maxConcurrentPositions}" /></div>
          </div>
          <div class="field-row">
            <div class="field"><label>Reduzir Risco -50% em DD (%)</label><input id="cfgThrottle" type="number" step="1" class="input mono" value="${config.risk.drawdownThrottlePct}" /></div>
            <div class="field"><label>Kill-Switch Absoluto DD (%)</label><input id="cfgKillDd" type="number" step="1" class="input mono" value="${config.risk.maxDrawdownKillPct}" /></div>
          </div>
          <div class="field"><label>Ativos MEXC Futures (Proteção de 1 por Cesto ativa)</label><div style="display:flex;gap:8px;flex-wrap:wrap;">${symChecks}</div></div>
          <label style="display:flex;align-items:center;gap:8px;margin-top:6px;margin-bottom:14px;font-size:12px;color:var(--color-muted);cursor:pointer;">
            <input id="cfgTradfiFilter" type="checkbox" ${config.risk.tradfiWeekendFilter ? "checked" : ""} />
            Bloquear novas entradas TradFi (XAU/NAS100) ao fim de semana
          </label>
          <div class="btn-row"><button class="btn btn-primary" data-action="saveSettings">Guardar Definições</button></div>
        </div>

        <div class="card">
          <div class="card-header">
            <div class="card-title">Controlo Remoto Telegram (Sem Código)</div>
            <span class="badge ${snap.telegramLinked || snap.telegramConnected ? "badge-ok" : ""}">
              ${snap.telegramLinked || snap.telegramConnected ? "Ligado" : "Por ligar"}
            </span>
          </div>
          ${
            snap.source === "cloud"
              ? snap.telegramLinked
                ? `<div class="text-muted" style="font-size:12px;margin-bottom:14px;">
                    O teu Telegram está ligado à conta <strong>${esc(snap.profileName || "")}</strong> no <span class="mono">@quantum_mexc_bot</span>.<br/>
                    Recebes alertas automáticos de todas as compras, vendas e resumos diários no telemóvel.
                  </div>`
                : `<div class="text-muted" style="font-size:12px;margin-bottom:10px;">
                    1. Abre <span class="mono">t.me/quantum_mexc_bot</span> no telemóvel.<br/>
                    2. Envia esta mensagem exata para ligar o teu perfil:
                  </div>
                  <div style="display:flex;align-items:center;gap:8px;margin-bottom:16px;">
                    <div class="mono" style="flex:1;padding:9px 12px;border-radius:10px;background:var(--color-panel);border:1px solid var(--color-line-strong);font-size:13px;font-weight:600;letter-spacing:0.04em;">
                      /link ${esc(snap.telegramLinkCode || "------")}
                    </div>
                    <button class="btn btn-primary btn-sm" data-copy="/link ${esc(snap.telegramLinkCode || "")}">Copiar</button>
                  </div>`
              : `<div class="field"><label>Telegram Bot Token</label><input id="cfgTgToken" type="password" class="input mono" value="${esc(config.telegramBotToken)}" /></div>
                 <div class="field"><label>Telegram Chat ID</label><input id="cfgTgChat" class="input mono" value="${esc(config.telegramChatId)}" /></div>
                 <div class="btn-row" style="margin-bottom:18px;"><button class="btn" data-action="testTelegram">Testar Envio</button><button class="btn btn-primary" data-action="saveSettings">Guardar</button></div>`
          }
          <div style="border-top:1px solid var(--color-line);padding-top:14px;">
            <div class="card-title" style="margin-bottom:8px;">Custos Simulados (API MEXC Realista)</div>
            <div class="field-row">
              <div class="field"><label>Taxa Taker API (% por lado)</label><input id="cfgFeePct" type="number" step="0.01" class="input mono" value="${(config.risk.takerFeeRate * 100).toFixed(2)}" /></div>
              <div class="field"><label>Slippage (% por lado)</label><input id="cfgSlipPct" type="number" step="0.01" class="input mono" value="${(config.risk.slippageRate * 100).toFixed(2)}" /></div>
            </div>
            <div class="field-row">
              <div class="field"><label>Spread Máximo (%)</label><input id="cfgSpreadPct" type="number" step="0.01" class="input mono" value="${config.risk.maxAllowedSpreadPct}" /></div>
              <div class="field"><label>Heartbeat (seg)</label><input id="cfgHeartbeat" type="number" min="10" step="5" class="input mono" value="${config.heartbeatSeconds}" /></div>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-header"><div class="card-title">Preflight MEXC Futures API (Read-Only · Fase 3)</div><span class="badge">Opcional</span></div>
          <div class="text-muted" style="font-size:11.5px;margin-bottom:12px;">Testa se a tua Sub-conta MEXC tem permissões de Futuros ativas antes de passar a Live (nunca coloca ordens).</div>
          <div class="field"><label>MEXC API Key (Sub-conta · Withdraw OFF)</label><input id="cfgMexcKey" type="password" class="input mono" value="${esc(config.mexcApiKey)}" /></div>
          <div class="field"><label>MEXC API Secret</label><input id="cfgMexcSecret" type="password" class="input mono" value="${esc(config.mexcApiSecret)}" /></div>
          <div class="btn-row"><button class="btn" data-action="checkMexcApi">Verificar Permissões MEXC</button></div>
          <div id="apiCheckResultSlot">${apiCheckResultHtml}</div>
        </div>

        <div class="card">
          <div class="card-header">
            <div class="card-title">Dados, Atualizações &amp; Manutenção</div>
            <span class="badge mono">v${esc(updateState.currentVersion)}</span>
          </div>
          <div id="settingsUpdateStatus" class="text-muted" style="font-size:11.5px;margin-bottom:10px;">
            Versão atual v${esc(updateState.currentVersion)} · Atualizações automáticas via GitHub
          </div>
          <div class="mono" style="font-size:11px;padding:8px 10px;border-radius:10px;background:var(--color-panel);border:1px solid var(--color-line);word-break:break-all;margin-bottom:14px;">${esc(snap.dataDir)}</div>
          <div class="btn-row">
            <button class="btn btn-primary" data-action="checkUpdates">Verificar Atualizações</button>
            <button class="btn" data-action="openDataFolder">Abrir Pasta Local</button>
            <button class="btn" data-action="exportCsv">Exportar CSV</button>
            <button class="btn btn-danger" data-action="askResetPaper">Reiniciar Conta Paper</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderActiveTab(snap: DesktopSnapshot, animate = true): void {
  const vp = document.getElementById("viewport");
  if (!vp) return;
  if (activeTab === "overview") vp.innerHTML = renderOverviewHtml(snap, animate);
  else if (activeTab === "trades") vp.innerHTML = renderTradesHtml(snap);
  else if (activeTab === "backtest") vp.innerHTML = renderBacktestHtml(snap);
  else vp.innerHTML = renderSettingsHtml(snap);
}

function renderAll(forceTabRemount = false): void {
  if (!snapshot) return;
  if (!snapshot.authenticated) {
    if (mountedShell !== "auth") mountAuthShell(snapshot);
    else syncAuthShellUi();
    return;
  }

  if (mountedShell !== "app") {
    mountAppShell(snapshot);
    return;
  }

  syncShellChrome(snapshot);
  if (forceTabRemount) {
    renderActiveTab(snapshot, true);
  } else if (activeTab === "overview") {
    patchLiveOverview(snapshot);
  } else if (activeTab === "trades") {
    renderActiveTab(snapshot, false);
  } else if (activeTab === "settings" && !settingsDirty) {
    renderActiveTab(snapshot, false);
  }
}

function collectSettingsPatch(): Record<string, unknown> {
  const checkedSymbols = Array.from(document.querySelectorAll<HTMLInputElement>(".sym-check:checked")).map(
    (el) => el.value
  );
  const val = (id: string): string =>
    (document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null)?.value ?? "";
  const checked = (id: string): boolean =>
    (document.getElementById(id) as HTMLInputElement | null)?.checked ?? false;

  return {
    instanceName: val("cfgInstance"),
    strategyName: val("cfgStrategy"),
    symbols: checkedSymbols.length > 0 ? checkedSymbols : ["BTC_USDT"],
    telegramBotToken: val("cfgTgToken"),
    telegramChatId: val("cfgTgChat"),
    mexcApiKey: val("cfgMexcKey"),
    mexcApiSecret: val("cfgMexcSecret"),
    heartbeatSeconds: Number(val("cfgHeartbeat")) || 30,
    risk: {
      initialCapital: Number(val("cfgCapital")) || 1000,
      riskPerTradePct: Number(val("cfgRiskPct")) || 1.0,
      maxLeverage: Math.min(5, Math.max(1, Number(val("cfgMaxLev")) || 3)),
      maxConcurrentPositions: Math.min(5, Math.max(1, Number(val("cfgMaxPos")) || 3)),
      drawdownThrottlePct: Number(val("cfgThrottle")) || 15,
      maxDrawdownKillPct: Number(val("cfgKillDd")) || 20,
      takerFeeRate: (Number(val("cfgFeePct")) || 0.06) / 100,
      slippageRate: (Number(val("cfgSlipPct")) || 0.03) / 100,
      maxAllowedSpreadPct: Number(val("cfgSpreadPct")) || 0.15,
      tradfiWeekendFilter: checked("cfgTradfiFilter"),
    },
  };
}

// Mouse-tracking subtle spotlight on cards (Raycast / dist.zip hover sheen)
document.addEventListener("pointermove", (e) => {
  const card = (e.target as HTMLElement | null)?.closest<HTMLElement>(".card, .card-tile");
  if (!card) return;
  const r = card.getBoundingClientRect();
  card.style.setProperty("--mx", `${(e.clientX - r.left).toFixed(0)}px`);
  card.style.setProperty("--my", `${(e.clientY - r.top).toFixed(0)}px`);
});

document.addEventListener("input", (e) => {
  const target = e.target as HTMLElement;
  if (activeTab === "settings" && target.closest("#viewport")) settingsDirty = true;
});

document.addEventListener("change", (e) => {
  const target = e.target as HTMLElement;
  if (target.id === "btStrategySelect") {
    selectedBtStrategy = (target as HTMLSelectElement).value;
    if (snapshot) renderActiveTab(snapshot, false);
  }
});

document.addEventListener("submit", async (e) => {
  const form = e.target as HTMLFormElement;
  if (form.id !== "authForm") return;
  e.preventDefault();

  const username = (document.getElementById("authUsername") as HTMLInputElement)?.value.trim() ?? "";
  const password = (document.getElementById("authPassword") as HTMLInputElement)?.value ?? "";
  const serverUrl = (document.getElementById("authServerUrl") as HTMLInputElement)?.value.trim() ?? "";
  const name = (document.getElementById("authName") as HTMLInputElement)?.value.trim() ?? "";
  const capital = Number((document.getElementById("authCapital") as HTMLInputElement)?.value) || 1000;

  authLoading = true;
  authError = "";
  syncAuthShellUi();

  try {
    const res =
      authMode === "login"
        ? await api.authLogin({ username, password, serverUrl })
        : await api.authRegister({ username, password, name, initialCapital: capital, serverUrl });

    authLoading = false;
    if (!res.ok) {
      authError = res.message;
      syncAuthShellUi();
      return;
    }
    snapshot = res.snapshot;
    activeTab = "overview";
    accountPopoverOpen = false;
    showToast(res.message);
    renderAll(true);
  } catch (err) {
    authLoading = false;
    authError = String(err);
    syncAuthShellUi();
  }
});

document.addEventListener("click", async (e) => {
  const rawTarget = e.target as HTMLElement;
  if (
    accountPopoverOpen &&
    !rawTarget.closest("#accountPopover") &&
    !rawTarget.closest('[data-action="toggleAccountPopover"]')
  ) {
    accountPopoverOpen = false;
    document.getElementById("accountPopover")?.classList.remove("open");
  }

  const el = rawTarget.closest<HTMLElement>(
    "[data-tab],[data-action],[data-win],[data-close-symbol],[data-auth-mode],[data-copy]"
  );
  if (!el) return;

  const copyText = el.dataset.copy;
  if (copyText) {
    await navigator.clipboard.writeText(copyText);
    showToast(`Copiado: ${copyText}`);
    return;
  }

  const modeSwitch = el.dataset.authMode as "login" | "register" | undefined;
  if (modeSwitch) {
    authMode = modeSwitch;
    authError = "";
    syncAuthShellUi();
    return;
  }

  const winCmd = el.dataset.win;
  if (winCmd === "min") return void api.window.minimize();
  if (winCmd === "max") return void api.window.maximize();
  if (winCmd === "close") return void api.window.close();

  const tab = el.dataset.tab as TabId | undefined;
  if (tab && tab !== activeTab) {
    activeTab = tab;
    settingsDirty = false;
    renderAll(true);
    return;
  }

  const closeSym = el.dataset.closeSymbol;
  if (closeSym) {
    snapshot = await api.closeSinglePosition(closeSym);
    showToast(`Posição ${closeSym} fechada manualmente.`);
    renderAll(false);
    return;
  }

  const action = el.dataset.action;
  if (!action) return;

  try {
    if (action === "toggleAccountPopover") {
      accountPopoverOpen = !accountPopoverOpen;
      document.getElementById("accountPopover")?.classList.toggle("open", accountPopoverOpen);
    } else if (action === "toggleAdvancedServer") {
      showAdvancedServer = !showAdvancedServer;
      syncAuthShellUi();
    } else if (action === "useLocalOffline") {
      snapshot = await api.authUseLocal();
      activeTab = "overview";
      showToast("Modo local offline ativado.");
      renderAll(true);
    } else if (action === "logout") {
      accountPopoverOpen = false;
      authError = "";
      authMode = "login";
      snapshot = await api.authLogout();
      showToast("Sessão terminada.");
      renderAll(true);
    } else if (action === "cycleTheme") {
      const order: ThemeId[] = ["obsidian", "graphite", "frost"];
      const next = order[(order.indexOf(theme) + 1) % order.length]!;
      applyTheme(next);
      showToast(`Tema: ${next.toUpperCase()}`);
    } else if (action === "start") {
      snapshot = await api.startBot();
      showToast("Paper Trading 24/7 iniciado!");
      renderAll(false);
    } else if (action === "pause") {
      snapshot = await api.pauseBot();
      showToast("Entradas pausadas (Stops ativos).");
      renderAll(false);
    } else if (action === "resume") {
      snapshot = await api.resumeBot();
      showToast("Bot retomado com sucesso.");
      renderAll(false);
    } else if (action === "cycleNow") {
      isRefreshing = true;
      const btn = document.getElementById("btnRefreshNow") as HTMLButtonElement | null;
      if (btn) {
        btn.disabled = true;
        btn.innerHTML = `<span class="spinner"></span>`;
      }
      snapshot = await api.runCycleNow();
      isRefreshing = false;
      if (btn) {
        btn.disabled = false;
        btn.textContent = "Atualizar";
      }
      showToast("Preços MEXC atualizados.");
      renderAll(false);
    } else if (action === "askKill") {
      confirmModal = {
        title: "Acionar Kill-Switch de Emergência?",
        body: "Isto vai fechar imediatamente todas as posições Paper abertas ao preço atual e bloquear novas entradas até clicares em Retomar.",
        confirmLabel: "Executar Kill-Switch",
        danger: true,
        onConfirm: async () => {
          snapshot = await api.killBot();
          showToast("Kill-Switch executado.");
        },
      };
      syncModal();
    } else if (action === "askResetPaper") {
      confirmModal = {
        title: "Reiniciar Conta Paper?",
        body: "Todos os trades fechados, posições abertas e curva de equity serão apagados e o saldo volta ao Capital Inicial definido.",
        confirmLabel: "Sim, Reiniciar Conta",
        danger: true,
        onConfirm: async () => {
          snapshot = await api.resetPaperAccount();
          showToast("Conta Paper reiniciada.");
        },
      };
      syncModal();
    } else if (action === "cancelModal") {
      confirmModal = null;
      syncModal();
    } else if (action === "confirmModal" && confirmModal) {
      const fn = confirmModal.onConfirm;
      confirmModal = null;
      syncModal();
      await fn();
      renderAll(false);
    } else if (action === "connectCloud") {
      const url = (document.getElementById("cfgCloudUrl") as HTMLInputElement)?.value ?? "";
      const token = (document.getElementById("cfgCloudToken") as HTMLInputElement)?.value ?? "";
      const res = await api.configureCloud(true, url, token);
      snapshot = res.snapshot;
      settingsDirty = false;
      showToast(res.message);
      renderAll(true);
    } else if (action === "disconnectCloud") {
      const url = (document.getElementById("cfgCloudUrl") as HTMLInputElement)?.value ?? "";
      const token = (document.getElementById("cfgCloudToken") as HTMLInputElement)?.value ?? "";
      const res = await api.configureCloud(false, url, token);
      snapshot = res.snapshot;
      settingsDirty = false;
      showToast(res.message);
      renderAll(true);
    } else if (action === "saveSettings") {
      const patch = collectSettingsPatch();
      snapshot = await api.saveSettings(patch);
      settingsDirty = false;
      showToast("Definições guardadas!");
      renderAll(false);
    } else if (action === "testTelegram") {
      const token = (document.getElementById("cfgTgToken") as HTMLInputElement)?.value ?? "";
      const chatId = (document.getElementById("cfgTgChat") as HTMLInputElement)?.value ?? "";
      const res = await api.testTelegram(token, chatId);
      showToast(res.message);
    } else if (action === "checkMexcApi") {
      const key = (document.getElementById("cfgMexcKey") as HTMLInputElement)?.value ?? "";
      const sec = (document.getElementById("cfgMexcSecret") as HTMLInputElement)?.value ?? "";
      const res = await api.checkMexcApi(key, sec);
      apiCheckResultHtml = `
        <div style="margin-top:12px;padding:10px 12px;border-radius:10px;background:var(--color-panel);border:1px solid ${
          res.authenticated ? "rgb(var(--ok-rgb)/0.4)" : "rgb(var(--warn-rgb)/0.4)"
        };font-size:11.5px;">
          <div class="${res.authenticated ? "text-ok" : "text-warn"}" style="font-weight:600;">
            ${res.authenticated ? "Autenticação MEXC OK" : "Não autenticado"}
          </div>
          <div class="mono text-muted" style="margin-top:4px;">USDT livre: ${res.usdtAvailable.toFixed(2)} · USDC livre: ${res.usdcAvailable.toFixed(2)}</div>
          <div class="text-faint" style="margin-top:4px;">${esc(res.orderEndpointNote)}</div>
          ${res.errors.length ? `<div class="text-bad" style="margin-top:4px;">${esc(res.errors.join(" | "))}</div>` : ""}
        </div>`;
      const slot = document.getElementById("apiCheckResultSlot");
      if (slot) slot.innerHTML = apiCheckResultHtml;
    } else if (action === "fetchData") {
      isFetchingHistory = true;
      if (snapshot) renderActiveTab(snapshot, false);
      const res = await api.fetchHistoricalData();
      snapshot = await api.getSnapshot();
      isFetchingHistory = false;
      showToast(res.message);
      if (snapshot) renderActiveTab(snapshot, false);
    } else if (action === "runBacktest") {
      isRunningBacktest = true;
      if (snapshot) renderActiveTab(snapshot, false);
      backtestResult = await api.runBacktest(selectedBtStrategy);
      snapshot = await api.getSnapshot();
      isRunningBacktest = false;
      showToast(`Backtest [${selectedBtStrategy}] concluído!`);
      if (snapshot) renderActiveTab(snapshot, true);
    } else if (action === "exportCsv") {
      const res = await api.exportCsv();
      showToast(res.message);
    } else if (action === "openDataFolder") {
      await api.openDataFolder();
    } else if (action === "checkUpdates") {
      accountPopoverOpen = false;
      document.getElementById("accountPopover")?.classList.remove("open");
      updateBannerDismissed = false;
      showToast("A verificar atualizações no GitHub...");
      updateState = await api.checkForUpdates();
      syncUpdateUi();
      if (updateState.status === "available" && updateState.latestVersion) {
        showToast(`Nova versão v${updateState.latestVersion} encontrada!`);
      } else if (updateState.status === "up-to-date") {
        showToast(`Já tens a versão mais recente (v${updateState.currentVersion}).`);
      } else if (updateState.status === "error" && updateState.error) {
        showToast(updateState.error);
      }
    } else if (action === "installUpdate") {
      updateBannerDismissed = false;
      syncUpdateUi();
      const res = await api.installUpdate();
      if (!res.ok) showToast(res.message);
    } else if (action === "dismissUpdate") {
      updateBannerDismissed = true;
      syncUpdateUi();
    } else if (action === "showUpdateBanner") {
      updateBannerDismissed = false;
      syncUpdateUi();
    } else if (action === "openReleasePage") {
      await api.openReleasePage();
    }
  } catch (err) {
    isFetchingHistory = false;
    isRunningBacktest = false;
    isRefreshing = false;
    showToast(`Erro: ${String(err)}`);
  }
});

async function bootstrap(): Promise<void> {
  applyTheme(theme);
  const [snap, initialUpd] = await Promise.all([api.getSnapshot(), api.getUpdateState()]);
  snapshot = snap;
  updateState = initialUpd;
  selectedBtStrategy = snapshot.config.strategyName || "turtle_4h_trend";
  renderAll(true);
  syncUpdateUi();

  api.onUpdate((nextSnap) => {
    snapshot = nextSnap;
    if (!snapshot.authenticated) return;
    renderAll(false);
  });

  api.onUpdateState((nextUpd) => {
    const becameAvailable =
      nextUpd.status === "available" && updateState.status !== "available";
    updateState = nextUpd;
    if (becameAvailable) updateBannerDismissed = false;
    syncUpdateUi();
  });

  api.onLog(() => {
    if (activeTab === "overview" && snapshot && mountedShell === "app") {
      const logBox = document.getElementById("liveLogBox");
      if (logBox) logBox.innerHTML = buildLogsHtml(snapshot.logs);
    }
  });
}

void bootstrap();
