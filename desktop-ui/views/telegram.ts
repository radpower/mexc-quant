import { esc } from "../format.ts";
import type { CloudSnapshot, TelegramChatMessage } from "../types.ts";

function formatTelegramHtml(raw: string): string {
  return esc(raw)
    .replace(/&lt;b&gt;([\s\S]*?)&lt;\/b&gt;/gi, "<b>$1</b>")
    .replace(/&lt;strong&gt;([\s\S]*?)&lt;\/strong&gt;/gi, "<b>$1</b>")
    .replace(/&lt;i&gt;([\s\S]*?)&lt;\/i&gt;/gi, "<i>$1</i>")
    .replace(/&lt;em&gt;([\s\S]*?)&lt;\/em&gt;/gi, "<i>$1</i>")
    .replace(/&lt;code&gt;([\s\S]*?)&lt;\/code&gt;/gi, "<code>$1</code>")
    .replace(/\r?\n/g, "<br>");
}

function fmtMsgTime(ts: number): string {
  const d = new Date(ts || Date.now());
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function stripTags(raw: string): string {
  return raw.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

export function computeTelegramFeedKey(snap: CloudSnapshot): string {
  const bot = snap.telegramBot;
  const msgs = snap.telegramMessages ?? [];
  return JSON.stringify({
    on: bot?.online ?? snap.telegramConnected,
    lk: bot?.linked ?? snap.telegramLinked,
    dn: bot?.displayName ?? "",
    un: bot?.username ?? "",
    msgs: msgs.map((m) => [m.id, m.text, m.buttons]),
  });
}

function renderMessageBubble(msg: TelegramChatMessage, botName: string): string {
  const kbd =
    msg.buttons && msg.buttons.length
      ? `<div class="tg-kbd">
          ${msg.buttons
            .map(
              (row) =>
                `<div class="tg-kbd-row">${row
                  .map(
                    (b) =>
                      `<button type="button" class="tg-kbd-btn" data-tg-cb="${esc(b.action)}">${esc(b.text)}</button>`
                  )
                  .join("")}</div>`
            )
            .join("")}
        </div>`
      : "";

  return `
    <div class="tg-msg-group">
      <div class="tg-bubble">
        <svg class="tg-bubble-tail" viewBox="0 0 11 20" width="11" height="20" aria-hidden="true">
          <path d="M11 20H0c3.8-1.4 5.9-5.2 6.4-11L6.6 0H11v20z" fill="currentColor" />
        </svg>
        <div class="tg-bubble-author">${esc(botName)}</div>
        <div class="tg-bubble-text">${formatTelegramHtml(msg.text)}</div>
        <div class="tg-bubble-time">${fmtMsgTime(msg.ts)}</div>
      </div>
      ${kbd}
    </div>
  `;
}

export function buildTelegramChatFeedHtml(snap: CloudSnapshot): string {
  const botName = snap.telegramBot?.displayName || "Quantum BOT";
  const list = snap.telegramMessages ?? [];

  const bubbles = list.length
    ? list.map((m) => renderMessageBubble(m, botName)).join("")
    : `<div class="tg-msg-group">
        <div class="tg-bubble">
          <div class="tg-bubble-author">${esc(botName)}</div>
          <div class="tg-bubble-text">Ligado 24/7 à tua conta <b>${esc(snap.profileName)}</b>. Assim que abrir ou fechar uma posição vais ver aqui os alertas exatamente como no Telegram.</div>
          <div class="tg-bubble-time">${fmtMsgTime(Date.now())}</div>
        </div>
      </div>`;

  return `
    <div class="tg-chat-canvas scroll-thin">
      <div class="tg-date-pill">Hoje</div>
      ${bubbles}
    </div>
  `;
}

export function renderTelegramHtml(snap: CloudSnapshot): string {
  const bot = snap.telegramBot ?? {
    online: snap.telegramConnected,
    username: "your_trading_bot",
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
  const feedKey = computeTelegramFeedKey(snap);
  const lastMsg = (snap.telegramMessages ?? []).at(-1);
  const preview = lastMsg ? stripTags(lastMsg.text).slice(0, 48) : "Alertas em direto ativos";

  if (!bot.linked) {
    return `
      <div id="tgPageRoot" data-tg-key="${esc(feedKey)}">
        <div class="card tg-hero-card">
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
            </div>
          </div>
          <button class="btn btn-primary" data-action="openTelegram">Abrir @${esc(bot.username)}</button>
        </div>

        <div class="card" style="margin-top:14px;">
          <div class="card-header" style="margin-bottom:8px;">
            <div class="card-title">Ligar o teu Telegram em 10 segundos</div>
            <span class="badge badge-warn">Por ligar</span>
          </div>
          <div class="text-muted" style="font-size:13px;margin-bottom:14px;">
            Abre <span class="mono">@${esc(bot.username)}</span> no Telegram e envia este código único para sincronizar mensagens e alertas:
          </div>
          <div style="display:flex;align-items:center;gap:10px;max-width:460px;">
            <div class="mono selectable" style="flex:1;padding:11px 14px;border-radius:10px;background:var(--color-panel);border:1px solid var(--color-line-strong);font-size:14.5px;font-weight:600;letter-spacing:0.05em;">
              /link ${esc(snap.telegramLinkCode || "------")}
            </div>
            <button class="btn btn-primary" data-copy="/link ${esc(snap.telegramLinkCode || "")}">Copiar Código</button>
          </div>
        </div>
      </div>
    `;
  }

  return `
    <div id="tgPageRoot" class="card tg-desktop-layout" data-tg-key="${esc(feedKey)}">
      <aside class="tg-sidebar">
        <div class="tg-side-search mono">Telegram · Espelho 24/7</div>

        <div class="tg-chat-row active">
          <div class="tg-avatar-wrap" style="width:46px;height:46px;flex-shrink:0;">
            <img src="./logo.png" alt="${esc(bot.displayName)}" />
            <span class="status-dot ${dotCls} tg-avatar-dot"></span>
          </div>
          <div class="tg-chat-row-meta">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
              <span class="tg-chat-row-name">${esc(bot.displayName)}</span>
              <span class="mono" style="font-size:10.5px;color:#6ab2f2;">${fmtMsgTime(lastMsg?.ts || Date.now())}</span>
            </div>
            <div class="tg-chat-row-prev">${esc(preview)}…</div>
          </div>
        </div>

        <div class="tg-side-section">
          <div class="tg-side-label">Atalhos do Bot</div>
          <button class="tg-cmd-item" data-tg-cb="status"><span class="mono">/status</span><span>Atualizar Painel</span></button>
          <button class="tg-cmd-item" data-tg-cb="positions"><span class="mono">/positions</span><span>Posições Abertas</span></button>
          <button class="tg-cmd-item" data-tg-cb="markets"><span class="mono">/markets</span><span>Gráficos Live</span></button>
          <button class="tg-cmd-item" data-tg-cb="pnl"><span class="mono">/pnl</span><span>Lucro &amp; Estatísticas</span></button>
          <button class="tg-cmd-item" data-tg-cb="export"><span class="mono">/export</span><span>Exportar CSV</span></button>
        </div>

        <div class="tg-side-foot">
          <div class="text-faint" style="font-size:11px;">Perfil: <strong style="color:#eef4fa;">${esc(snap.profileName)}</strong></div>
          <button class="btn btn-sm btn-primary" style="width:100%;margin-top:8px;" data-action="openTelegram">Abrir no Telegram</button>
        </div>
      </aside>

      <div class="tg-main-pane">
        <div class="tg-win-topbar">
          <div style="display:flex;align-items:center;gap:11px;">
            <img src="./logo.png" alt="${esc(bot.displayName)}" style="width:34px;height:34px;border-radius:999px;" />
            <div>
              <div style="font-size:14.5px;font-weight:600;line-height:1.15;">${esc(bot.displayName)}</div>
              <div style="font-size:12px;color:#6ab2f2;">@${esc(bot.username)} · ${bot.online ? "online em direto" : "offline"}</div>
            </div>
          </div>
          <span class="badge ${badgeCls}">${statusLabel}</span>
        </div>

        ${buildTelegramChatFeedHtml(snap)}

        <div class="tg-footer-bar">
          <span class="text-faint" style="font-size:12px;">Clica nos botões das mensagens ou nos comandos ao lado para controlar o bot</span>
          <div class="btn-row">
            <button class="btn btn-sm" data-tg-cb="status">Atualizar</button>
            <button class="btn btn-sm" data-action="openTelegram">Abrir App Telegram</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

export function patchTelegramInPlace(snap: CloudSnapshot): boolean {
  const el = document.getElementById("tgPageRoot");
  if (!el) return false;
  const nextKey = computeTelegramFeedKey(snap);
  if (el.dataset.tgKey === nextKey) return true;
  const vp = el.parentElement;
  if (!vp) return false;
  vp.innerHTML = renderTelegramHtml(snap);
  const canvas = vp.querySelector<HTMLElement>(".tg-chat-canvas");
  if (canvas) requestAnimationFrame(() => { canvas.scrollTop = canvas.scrollHeight; });
  return true;
}
