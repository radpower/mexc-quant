import { esc } from "../format.ts";
import type { CloudSnapshot } from "../types.ts";

export function renderTelegramHtml(snap: CloudSnapshot): string {
  const bot = snap.telegramBot ?? {
    online: snap.telegramConnected,
    username: "quantum_mexc_bot",
    displayName: "MEXC Quant Bot",
    linked: snap.telegramLinked,
  };
  const dotCls = bot.online ? "ok" : "bad";
  const statusLabel =
    bot.online && bot.linked
      ? "Ativo &amp; Ligado"
      : bot.online
      ? "Bot Online · Aguarda ligação"
      : "Bot Offline";
  const badgeCls = bot.online && bot.linked ? "badge-ok" : bot.online ? "badge-warn" : "badge-bad";

  return `
    <div id="tgHeroCard" class="card tg-hero-card">
      <div class="tg-hero-left">
        <div class="tg-hero-avatar">
          <img src="./logo.png" alt="${esc(bot.displayName)}" />
          <span class="status-dot ${dotCls} tg-hero-dot"></span>
        </div>
        <div>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <span class="brand" style="font-size:20px;font-weight:600;letter-spacing:-0.02em;">${esc(bot.displayName)}</span>
            <span class="badge ${badgeCls}">${statusLabel}</span>
          </div>
          <div class="mono text-muted" style="font-size:13px;margin-top:3px;">@${esc(bot.username)}</div>
          <div class="text-faint" style="font-size:12px;margin-top:6px;">
            Perfil Cloud: <strong style="color:var(--color-fg);">${esc(snap.profileName)}</strong> (@${esc(snap.username)})
          </div>
        </div>
      </div>

      <div class="btn-row">
        <button class="btn btn-primary" data-action="openTelegram">Abrir @${esc(bot.username)}</button>
      </div>
    </div>

    ${
      bot.linked
        ? `<div class="card" style="margin-top:14px;">
            <div class="card-header" style="margin-bottom:10px;">
              <div class="card-title">Alertas Automáticos Ativos</div>
              <span class="badge badge-ok">Sincronizado 24/7</span>
            </div>
            <div class="tg-features-grid">
              <div class="tg-feature-pill"><span class="status-dot ok"></span> Abertura de compras &amp; vendas</div>
              <div class="tg-feature-pill"><span class="status-dot ok"></span> Stop Loss movido para lucro</div>
              <div class="tg-feature-pill"><span class="status-dot ok"></span> Fechos, Kill-Switch &amp; CSV</div>
              <div class="tg-feature-pill"><span class="status-dot ok"></span> Botões rápidos no telemóvel</div>
            </div>
          </div>`
        : `<div class="card" style="margin-top:14px;">
            <div class="card-header" style="margin-bottom:8px;">
              <div class="card-title">Ligar o teu Telegram em 10 segundos</div>
              <span class="badge badge-warn">Por ligar</span>
            </div>
            <div class="text-muted" style="font-size:12.5px;margin-bottom:12px;">
              Abre <span class="mono">@${esc(bot.username)}</span> no Telegram e envia este código único:
            </div>
            <div style="display:flex;align-items:center;gap:10px;max-width:420px;">
              <div class="mono selectable" style="flex:1;padding:10px 14px;border-radius:10px;background:var(--color-panel);border:1px solid var(--color-line-strong);font-size:14px;font-weight:600;letter-spacing:0.05em;">
                /link ${esc(snap.telegramLinkCode || "------")}
              </div>
              <button class="btn btn-primary" data-copy="/link ${esc(snap.telegramLinkCode || "")}">Copiar Código</button>
            </div>
          </div>`
    }
  `;
}

export function patchTelegramInPlace(snap: CloudSnapshot): boolean {
  const el = document.getElementById("tgHeroCard");
  if (!el) return false;
  const vp = el.parentElement;
  if (!vp) return false;
  vp.innerHTML = renderTelegramHtml(snap);
  return true;
}
