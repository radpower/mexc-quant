import { esc } from "../format.ts";
import { getLang, t } from "../i18n.ts";
import { state } from "../state.ts";
import type { AiChatMessage, AiSuggestedAction, CloudSnapshot } from "../types.ts";

const actionStore = new Map<string, AiSuggestedAction>();

export function lookupAiAction(id: string): AiSuggestedAction | undefined {
  return actionStore.get(id);
}

function formatMessageText(raw: string): string {
  // Escape HTML first, then lightly format bold **...** and newlines
  return esc(raw)
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/`([^`]+)`/g, `<code class="mono">$1</code>`)
    .replace(/\r?\n/g, "<br>");
}

function renderMessageBubble(msg: AiChatMessage): string {
  const isUser = msg.role === "user";
  const ts = msg.timestamp ? new Date(msg.timestamp).toISOString().slice(11, 16) : "";
  const actionsHtml =
    !isUser && msg.suggestedActions && msg.suggestedActions.length > 0
      ? `<div class="ai-actions-row">
          ${msg.suggestedActions
            .slice(0, 3)
            .map((act, idx) => {
              const key = act.id || `${msg.id}-${idx}`;
              actionStore.set(key, act);
              return `<button type="button" class="btn btn-sm btn-ok ai-act-btn" data-ai-action-id="${esc(key)}">⚡ ${esc(act.label)}</button>`;
            })
            .join("")}
        </div>`
      : "";

  return `
    <div class="ai-msg ${isUser ? "user" : "assistant"}">
      <div class="ai-bubble">
        <div class="ai-bubble-meta mono">
          <span>${isUser ? "YOU" : "AI QUANT"}</span>
          ${ts ? `<span>${esc(ts)}</span>` : ""}
        </div>
        <div class="ai-bubble-body">${formatMessageText(msg.text)}</div>
        ${actionsHtml}
      </div>
    </div>`;
}

function buildAiInnerHtml(snap: CloudSnapshot): string {
  actionStore.clear();
  const cfg = snap.aiConfig;
  const provLabel = cfg?.provider === "gemini" ? "Gemini Free AI" : "AI Co-Pilot";
  const modelLabel = cfg?.model || "gemini-2.5-flash";
  const modeLabel = cfg?.mode || "analyst";
  const hasKey = Boolean(cfg?.hasApiKey);

  const keySlot = hasKey
    ? `<span class="badge badge-ok mono">${esc(t("ai.ready"))} · ${esc(cfg?.apiKeyMasked || "••••")}</span>`
    : `<button type="button" class="btn btn-sm btn-primary" data-nav="settings">${esc(t("ai.configureKey"))}</button>`;

  const msgs = state.aiDraftMessages ?? snap.aiChatHistory ?? [];
  const messagesHtml =
    msgs.length === 0
      ? `<div class="ai-empty">
          <div class="brand" style="font-weight:600;font-size:14px;">${esc(t("ai.title"))}</div>
          <p class="text-muted" style="font-size:12.5px;max-width:520px;line-height:1.5;margin:6px auto 0;">
            ${esc(t("ai.welcome"))}
          </p>
        </div>`
      : msgs.map(renderMessageBubble).join("");

  const thinkingHtml = state.aiLoading
    ? `<div class="ai-msg assistant"><div class="ai-bubble"><div class="candle-loading" style="min-height:36px;"><span class="spinner"></span> ${esc(t("ai.thinking"))}</div></div></div>`
    : "";

  const errHtml = state.aiError
    ? `<div class="text-bad mono" style="font-size:11.5px;padding:6px 10px;">${esc(state.aiError)}</div>`
    : "";

  const starters = [t("ai.q1"), t("ai.q2"), t("ai.q3"), t("ai.q4")];
  const startersHtml = starters
    .map(
      (q) =>
        `<button type="button" class="filter-chip" data-ai-prompt="${esc(q)}" ${state.aiLoading ? "disabled" : ""}>${esc(q)}</button>`
    )
    .join("");

  return `
    <div class="card ai-shell-card">
      <div class="ai-head">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <div class="card-title">${esc(provLabel)}</div>
          <span class="badge mono">${esc(modelLabel)} · ${esc(modeLabel)}</span>
          ${keySlot}
        </div>
        <div class="btn-row">
          <button type="button" class="btn btn-sm btn-primary" data-action="runAiReview" ${state.aiLoading ? "disabled" : ""}>
            ${esc(t("ai.autopsyBtn"))}
          </button>
          <button type="button" class="btn btn-sm" data-action="clearAiChat" ${state.aiLoading ? "disabled" : ""}>
            ${esc(t("ai.clear"))}
          </button>
        </div>
      </div>

      <div class="ai-starters">
        ${startersHtml}
      </div>

      <div id="aiMessagesBox" class="ai-messages scroll-thin">
        ${messagesHtml}
        ${thinkingHtml}
        ${errHtml}
      </div>

      <div class="ai-composer">
        <textarea
          id="aiChatInput"
          class="input ai-input"
          rows="2"
          maxlength="1200"
          placeholder="${esc(t("ai.placeholder"))}"
          ${state.aiLoading ? "disabled" : ""}
        ></textarea>
        <button type="button" class="btn btn-primary" style="height:44px;padding:0 18px;" data-action="sendAiChat" ${state.aiLoading ? "disabled" : ""}>
          ${state.aiLoading ? `<span class="spinner"></span>` : esc(t("ai.send"))}
        </button>
      </div>
    </div>
  `;
}

export function renderAiChatHtml(snap: CloudSnapshot): string {
  return `<div id="aiChatRoot" data-lang="${esc(getLang())}">${buildAiInnerHtml(snap)}</div>`;
}

export function patchAiChatInPlace(snap: CloudSnapshot): boolean {
  const root = document.getElementById("aiChatRoot");
  if (!root) return false;
  const input = document.getElementById("aiChatInput") as HTMLTextAreaElement | null;
  if (input && document.activeElement === input) {
    // Only update message feed + header state without stealing focus from textarea
    const msgBox = document.getElementById("aiMessagesBox");
    if (msgBox) {
      const tmp = document.createElement("div");
      tmp.innerHTML = buildAiInnerHtml(snap);
      const nextMsgs = tmp.querySelector("#aiMessagesBox");
      if (nextMsgs && msgBox.innerHTML !== nextMsgs.innerHTML) {
        msgBox.innerHTML = nextMsgs.innerHTML;
        msgBox.scrollTop = msgBox.scrollHeight;
      }
    }
    return true;
  }
  const prevVal = input?.value ?? "";
  root.innerHTML = buildAiInnerHtml(snap);
  const nextInput = document.getElementById("aiChatInput") as HTMLTextAreaElement | null;
  if (nextInput && prevVal) nextInput.value = prevVal;
  const msgBox = document.getElementById("aiMessagesBox");
  if (msgBox) msgBox.scrollTop = msgBox.scrollHeight;
  return true;
}
