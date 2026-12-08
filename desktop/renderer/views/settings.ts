import type { DesktopSnapshot } from "../../ipcTypes.ts";
import { esc } from "../format.ts";
import { state } from "../state.ts";

const SETTINGS_SYMBOLS = ["BTC_USDT", "ETH_USDT", "XAU_USDT", "NAS100_USDT"] as const;

export function renderSettingsHtml(snap: DesktopSnapshot, animate = true): string {
  const { config, strategies } = snap;
  const isCloud = snap.source === "cloud";
  const symChecks = SETTINGS_SYMBOLS.map((sym) => {
    const checked = config.symbols.includes(sym) ? "checked" : "";
    return `
      <label style="display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border-radius:8px;background:var(--color-panel);border:1px solid var(--color-line-strong);font-size:12px;cursor:pointer;">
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
  const scopeBadge = isCloud ? "Aplica-se à Cloud 24/7" : "Aplica-se ao PC Local";

  return `
    <div class="${animate ? "view-enter" : ""}">
      <div class="card-tile" style="margin-bottom:14px;">
        <div class="card-header">
          <div>
            <div class="card-title">Ligação Cloud 24/7 (Sincronizar com Google Cloud VM)</div>
            <div class="text-muted" style="font-size:11.5px;margin-top:2px;">
              Liga este dashboard diretamente ao teu perfil 24/7 na Cloud sem duplicar o bot.
            </div>
          </div>
          <span id="settingsCloudBadge" class="badge ${
            isCloud && snap.cloudConnected ? "badge-ok" : isCloud ? "badge-warn" : ""
          }">
            ${
              isCloud && snap.cloudConnected
                ? `CLOUD ATIVO · ${esc(snap.profileName || "")}`
                : isCloud
                ? "CLOUD A RECONECTAR"
                : "MODO LOCAL"
            }
          </span>
        </div>
        <div class="field-row">
          <div class="field">
            <label for="cfgCloudUrl">URL do Servidor Cloud</label>
            <input id="cfgCloudUrl" class="input mono" placeholder="http://..." value="${esc(snap.cloud?.url || "")}" />
          </div>
          <div class="field">
            <label for="cfgCloudToken">Chave Pessoal do Perfil</label>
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
            <span class="badge badge-ok">${scopeBadge}</span>
          </div>
          <div class="field-row">
            <div class="field"><label for="cfgInstance">Nome do Perfil</label><input id="cfgInstance" class="input" value="${esc(config.instanceName)}" /></div>
            <div class="field"><label for="cfgStrategy">Estratégia Ativa</label><select id="cfgStrategy" class="select">${stratOpts}</select></div>
          </div>
          <div class="field-row">
            <div class="field"><label for="cfgCapital">Capital Inicial Paper (USDT)</label><input id="cfgCapital" type="number" step="50" min="100" class="input mono" value="${config.risk.initialCapital}" /></div>
            <div class="field"><label for="cfgRiskPct">Risco por Trade (%)</label><input id="cfgRiskPct" type="number" step="0.1" min="0.1" max="5" class="input mono" value="${config.risk.riskPerTradePct}" /></div>
          </div>
          <div class="field-row">
            <div class="field"><label for="cfgMaxLev">Alavancagem Isolada Máx (x)</label><input id="cfgMaxLev" type="number" min="1" max="5" step="1" class="input mono" value="${config.risk.maxLeverage}" /></div>
            <div class="field"><label for="cfgMaxPos">Posições Simultâneas Máx</label><input id="cfgMaxPos" type="number" min="1" max="5" step="1" class="input mono" value="${config.risk.maxConcurrentPositions}" /></div>
          </div>
          <div class="field-row">
            <div class="field"><label for="cfgThrottle">Reduzir Risco -50% em DD (%)</label><input id="cfgThrottle" type="number" step="1" min="2" max="49" class="input mono" value="${config.risk.drawdownThrottlePct}" /></div>
            <div class="field"><label for="cfgKillDd">Kill-Switch Absoluto DD (%)</label><input id="cfgKillDd" type="number" step="1" min="5" max="50" class="input mono" value="${config.risk.maxDrawdownKillPct}" /></div>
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
            <span id="settingsTgBadge" class="badge ${snap.telegramLinked || snap.telegramConnected ? "badge-ok" : ""}">
              ${snap.telegramLinked || snap.telegramConnected ? "Ligado" : "Por ligar"}
            </span>
          </div>
          ${
            isCloud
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
                    <div class="mono selectable" style="flex:1;padding:9px 12px;border-radius:10px;background:var(--color-panel);border:1px solid var(--color-line-strong);font-size:13px;font-weight:600;letter-spacing:0.04em;">
                      /link ${esc(snap.telegramLinkCode || "------")}
                    </div>
                    ${
                      snap.telegramLinkCode
                        ? `<button class="btn btn-primary btn-sm" data-copy="/link ${esc(snap.telegramLinkCode)}">Copiar</button>`
                        : ""
                    }
                  </div>`
              : `<div class="field"><label for="cfgTgToken">Telegram Bot Token (Local)</label><input id="cfgTgToken" type="password" class="input mono" value="${esc(config.telegramBotToken)}" /></div>
                 <div class="field"><label for="cfgTgChat">Telegram Chat ID (Local)</label><input id="cfgTgChat" class="input mono" value="${esc(config.telegramChatId)}" /></div>
                 <div class="btn-row" style="margin-bottom:18px;"><button class="btn" data-action="testTelegram">Testar Envio</button><button class="btn btn-primary" data-action="saveSettings">Guardar</button></div>`
          }
          <div style="border-top:1px solid var(--color-line);padding-top:14px;">
            <div class="card-title" style="margin-bottom:8px;">Custos Simulados (API MEXC Realista)</div>
            <div class="field-row">
              <div class="field"><label for="cfgFeePct">Taxa Taker API (% por lado)</label><input id="cfgFeePct" type="number" step="0.01" min="0" max="1" class="input mono" value="${(config.risk.takerFeeRate * 100).toFixed(2)}" /></div>
              <div class="field"><label for="cfgSlipPct">Slippage (% por lado)</label><input id="cfgSlipPct" type="number" step="0.01" min="0" max="1" class="input mono" value="${(config.risk.slippageRate * 100).toFixed(2)}" /></div>
            </div>
            <div class="field-row">
              <div class="field"><label for="cfgSpreadPct">Spread Máximo (%)</label><input id="cfgSpreadPct" type="number" step="0.01" min="0.01" max="5" class="input mono" value="${config.risk.maxAllowedSpreadPct}" /></div>
              <div class="field"><label for="cfgHeartbeat">Heartbeat Local (seg)</label><input id="cfgHeartbeat" type="number" min="10" max="300" step="5" class="input mono" value="${config.heartbeatSeconds}" /></div>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-header"><div class="card-title">Preflight MEXC Futures API (Read-Only · Local PC)</div><span class="badge">Opcional</span></div>
          <div class="text-muted" style="font-size:11.5px;margin-bottom:12px;">Testa localmente se a tua Sub-conta MEXC tem permissões de Futuros ativas antes de passar a Live (nunca coloca ordens).</div>
          <div class="field"><label for="cfgMexcKey">MEXC API Key (Sub-conta · Withdraw OFF)</label><input id="cfgMexcKey" type="password" class="input mono" value="${esc(config.mexcApiKey)}" /></div>
          <div class="field"><label for="cfgMexcSecret">MEXC API Secret</label><input id="cfgMexcSecret" type="password" class="input mono" value="${esc(config.mexcApiSecret)}" /></div>
          <div class="btn-row"><button class="btn" data-action="checkMexcApi">Verificar Permissões MEXC</button></div>
          <div id="apiCheckResultSlot">${state.apiCheckResultHtml}</div>
        </div>

        <div class="card">
          <div class="card-header">
            <div class="card-title">Dados, Atualizações &amp; Manutenção</div>
            <span id="settingsVersionBadge" class="badge mono">${
              state.updateState.currentVersion ? `v${esc(state.updateState.currentVersion)}` : "v..."
            }</span>
          </div>
          <div id="settingsUpdateStatus" class="text-muted" style="font-size:11.5px;margin-bottom:10px;">
            Atualizações automáticas via GitHub
          </div>
          <div class="mono selectable" style="font-size:11px;padding:8px 10px;border-radius:10px;background:var(--color-panel);border:1px solid var(--color-line);word-break:break-all;margin-bottom:14px;">${esc(snap.dataDir)}</div>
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

export function patchSettingsView(snap: DesktopSnapshot): void {
  const isCloud = snap.source === "cloud";
  const cloudBadge = document.getElementById("settingsCloudBadge");
  if (cloudBadge) {
    cloudBadge.className = `badge ${
      isCloud && snap.cloudConnected ? "badge-ok" : isCloud ? "badge-warn" : ""
    }`;
    cloudBadge.textContent =
      isCloud && snap.cloudConnected
        ? `CLOUD ATIVO · ${snap.profileName || ""}`
        : isCloud
        ? "CLOUD A RECONECTAR"
        : "MODO LOCAL";
  }
  const tgBadge = document.getElementById("settingsTgBadge");
  if (tgBadge) {
    const active = snap.telegramLinked || snap.telegramConnected;
    tgBadge.className = `badge ${active ? "badge-ok" : ""}`;
    tgBadge.textContent = active ? "Ligado" : "Por ligar";
  }
}

export function collectSettingsPatch(): { ok: boolean; error?: string; patch?: Record<string, unknown> } {
  const checkedSymbols = Array.from(
    document.querySelectorAll<HTMLInputElement>(".sym-check:checked")
  ).map((el) => el.value);

  const hasEl = (id: string) => document.getElementById(id) !== null;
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
    return {
      ok: false,
      error: "O limite de redução (-50% risco) tem de ser menor que o Kill-Switch.",
    };
  }

  const patch: Record<string, unknown> = {
    instanceName: val("cfgInstance"),
    strategyName: val("cfgStrategy"),
    symbols: checkedSymbols.length > 0 ? checkedSymbols : ["BTC_USDT"],
    mexcApiKey: val("cfgMexcKey"),
    mexcApiSecret: val("cfgMexcSecret"),
    heartbeatSeconds: Math.min(300, Math.max(10, numVal("cfgHeartbeat", 30))),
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
  };

  if (hasEl("cfgTgToken")) {
    patch.telegramBotToken = val("cfgTgToken");
    patch.telegramChatId = val("cfgTgChat");
  }

  return { ok: true, patch };
}
