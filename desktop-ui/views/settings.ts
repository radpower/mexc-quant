import { esc } from "../format.ts";
import { alertsEnabled } from "../extras.ts";
import { state } from "../state.ts";
import type { CloudSnapshot } from "../types.ts";

const SETTINGS_SYMBOLS = ["BTC_USDT", "ETH_USDT", "XAU_USDT", "NAS100_USDT"] as const;

export function renderSettingsHtml(snap: CloudSnapshot): string {
  const { config, strategies } = snap;
  const ver = state.app?.updater.currentVersion || "2.0.0";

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
          <div class="card-title">Risco &amp; Estratégia Cloud</div>
          <span class="badge badge-ok">24/7 Paper</span>
        </div>
        <div class="field-row">
          <div class="field"><label for="cfgInstance">Nome</label><input id="cfgInstance" class="input" value="${esc(snap.profileName)}" /></div>
          <div class="field"><label for="cfgStrategy">Estratégia</label><select id="cfgStrategy" class="select">${stratOpts}</select></div>
        </div>
        <div class="field-row">
          <div class="field"><label for="cfgCapital">Capital Paper (USDT)</label><input id="cfgCapital" type="number" step="50" min="100" class="input mono" value="${config.risk.initialCapital}" /></div>
          <div class="field"><label for="cfgRiskPct">Risco / Trade (%)</label><input id="cfgRiskPct" type="number" step="0.1" min="0.1" max="5" class="input mono" value="${config.risk.riskPerTradePct}" /></div>
        </div>
        <div class="field-row">
          <div class="field"><label for="cfgMaxLev">Alavancagem Máx (x)</label><input id="cfgMaxLev" type="number" min="1" max="5" step="1" class="input mono" value="${config.risk.maxLeverage}" /></div>
          <div class="field"><label for="cfgMaxPos">Posições Máx</label><input id="cfgMaxPos" type="number" min="1" max="5" step="1" class="input mono" value="${config.risk.maxConcurrentPositions}" /></div>
        </div>
        <div class="field-row">
          <div class="field"><label for="cfgThrottle">Throttle DD (%)</label><input id="cfgThrottle" type="number" step="1" min="2" max="49" class="input mono" value="${config.risk.drawdownThrottlePct}" /></div>
          <div class="field"><label for="cfgKillDd">Kill-Switch DD (%)</label><input id="cfgKillDd" type="number" step="1" min="5" max="50" class="input mono" value="${config.risk.maxDrawdownKillPct}" /></div>
        </div>
        <div class="field">
          <label>Ativos Ativos</label>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">${symChecks}</div>
        </div>
        <label class="check-row">
          <input id="cfgTradfiFilter" type="checkbox" ${config.risk.tradfiWeekendFilter ? "checked" : ""} />
          <span>Bloquear Ouro / Nasdaq ao fim de semana</span>
        </label>
        <div class="btn-row" style="margin-top:14px;">
          <button class="btn btn-primary" data-action="saveSettings">Guardar na Cloud</button>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div class="card-title">Custos, Conta &amp; Atualizações</div>
          <span id="settingsVersionBadge" class="badge mono">v${esc(ver)}</span>
        </div>
        <div class="field-row">
          <div class="field"><label for="cfgFeePct">Taxa Taker (%/lado)</label><input id="cfgFeePct" type="number" step="0.01" min="0" max="1" class="input mono" value="${(config.risk.takerFeeRate * 100).toFixed(2)}" /></div>
          <div class="field"><label for="cfgSlipPct">Slippage (%/lado)</label><input id="cfgSlipPct" type="number" step="0.01" min="0" max="1" class="input mono" value="${(config.risk.slippageRate * 100).toFixed(2)}" /></div>
        </div>
        <div class="field">
          <label for="cfgSpreadPct">Spread Máximo (%)</label>
          <input id="cfgSpreadPct" type="number" step="0.01" min="0.01" max="5" class="input mono" value="${config.risk.maxAllowedSpreadPct}" />
        </div>

        <label class="check-row" style="margin-top:14px;">
          <input id="cfgAlerts" type="checkbox" ${alertsEnabled() ? "checked" : ""} />
          <span>Alertas Sonoros &amp; Notificações Windows</span>
        </label>

        <div id="settingsUpdateStatus" class="text-muted" style="font-size:12px;margin:10px 0 12px;">
          Versão atual v${esc(ver)} · Atualizações automáticas via GitHub
        </div>

        <div class="btn-row">
          <button id="settingsCheckBtn" class="btn btn-primary" data-action="checkUpdates">Verificar Atualizações</button>
          <button id="settingsInstallBtn" class="btn btn-ok" data-action="installUpdate" hidden>Atualizar Agora</button>
          <button class="btn" data-action="exportCsv">Exportar CSV</button>
        </div>

        <div style="margin-top:18px;padding-top:14px;border-top:1px solid var(--color-line);" class="btn-row">
          <button class="btn btn-danger" data-action="askResetPaper">Reiniciar Conta Paper</button>
          <button class="btn" data-action="logout">Terminar Sessão</button>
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
    return { ok: false, error: "Throttle tem de ser inferior ao Kill-Switch." };
  }

  return {
    ok: true,
    patch: {
      instanceName: val("cfgInstance"),
      strategyName: val("cfgStrategy"),
      symbols: checkedSymbols.length > 0 ? checkedSymbols : ["BTC_USDT"],
      risk: {
        initialCapital: Math.min(1_000_000, Math.max(100, numVal("cfgCapital", 1000))),
        riskPerTradePct: Math.min(5, Math.max(0.1, numVal("cfgRiskPct", 1.0))),
        maxLeverage: Math.min(5, Math.max(1, Math.floor(numVal("cfgMaxLev", 3)))),
        maxConcurrentPositions: Math.min(5, Math.max(1, Math.floor(numVal("cfgMaxPos", 3)))),
        drawdownThrottlePct: Math.max(2, throttle),
        maxDrawdownKillPct: Math.min(50, Math.max(5, killDd)),
        takerFeeRate: Math.max(0, numVal("cfgFeePct", 0.06)) / 100,
        slippageRate: Math.max(0, numVal("cfgSlipPct", 0.03)) / 100,
        maxAllowedSpreadPct: Math.max(0.01, numVal("cfgSpreadPct", 0.15)),
        tradfiWeekendFilter: checked("cfgTradfiFilter"),
      },
    },
  };
}
