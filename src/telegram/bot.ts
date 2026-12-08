import fs from "node:fs";
import path from "node:path";

export interface InlineButton {
  text: string;
  callback_data: string;
}

export type InlineKeyboard = InlineButton[][];

export interface TelegramView {
  text: string;
  keyboard?: InlineKeyboard;
}

export interface TelegramCommandHandlers {
  onStatus: (chatId: string) => TelegramView;
  onPnl: (chatId: string) => TelegramView;
  onPositions: (chatId: string) => TelegramView;
  onMarkets?: (chatId: string) => TelegramView;
  onHistory: (chatId: string) => TelegramView;
  onExport: (chatId: string) => { caption: string; filePath: string };
  onPause: (chatId: string) => TelegramView;
  onResume: (chatId: string) => TelegramView;
  onKillConfirm: (chatId: string) => TelegramView;
  onKillExecute: (chatId: string) => TelegramView;
  /** Optional: custom authorization check for multi-profile mode */
  isAuthorized?: (chatId: string) => boolean;
  /** Optional: handles `/link <CODE>` from any user (including already-linked accounts) */
  onLinkCommand?: (chatId: string, code: string) => Promise<void> | void;
  /** Optional: called when an unrecognized user sends any message */
  onUnknownUser?: (info: {
    chatId: string;
    firstName: string;
    username?: string;
    text: string;
  }) => Promise<void>;
  /** Optional: handles custom callback_data (e.g. approve:<chatId>) */
  onCustomCallback?: (
    chatId: string,
    action: string
  ) => Promise<{ toast?: string; view?: TelegramView } | null>;
}

interface TelegramUpdate {
  update_id: number;
  message?: {
    chat: { id: number; first_name?: string; username?: string };
    from?: { first_name?: string; username?: string };
    text?: string;
  };
  callback_query?: {
    id: string;
    data?: string;
    message?: {
      message_id: number;
      chat: { id: number };
    };
  };
}

export function escapeHtml(str: string): string {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function redactToken(msg: unknown, token: string): string {
  const s = msg instanceof Error ? msg.message : String(msg);
  return token ? s.replaceAll(token, "[REDACTED]") : s;
}

/**
 * Zero-dependency Telegram Bot API controller supporting both single-user and
 * multi-profile isolated accounts on a single bot token.
 */
export class TelegramController {
  private readonly token: string;
  private readonly defaultChatId: string;
  private readonly enabled: boolean;
  private offset = 0;
  private running = false;
  private pollAbort: AbortController | null = null;
  private cachedBotInfo: { online: boolean; username: string; displayName: string } | null = null;

  constructor(token: string, defaultChatId: string) {
    this.token = token.trim();
    this.defaultChatId = defaultChatId.trim();
    this.enabled = Boolean(this.token && this.defaultChatId);
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  async getBotInfo(forceRefresh = false): Promise<{
    online: boolean;
    username: string;
    displayName: string;
  }> {
    if (!this.token) {
      return { online: false, username: "quantum_mexc_bot", displayName: "MEXC Quant Bot" };
    }
    if (this.cachedBotInfo && !forceRefresh && this.cachedBotInfo.online) {
      return this.cachedBotInfo;
    }
    try {
      const res = await fetch(`https://api.telegram.org/bot${this.token}/getMe`, {
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = (await res.json()) as {
        ok: boolean;
        result?: { username?: string; first_name?: string };
      };
      if (!payload.ok || !payload.result) throw new Error("Invalid getMe response");
      this.cachedBotInfo = {
        online: true,
        username: payload.result.username || "quantum_mexc_bot",
        displayName: payload.result.first_name || "MEXC Quant Bot",
      };
      return this.cachedBotInfo;
    } catch {
      const fallback = {
        online: false,
        username: this.cachedBotInfo?.username || "quantum_mexc_bot",
        displayName: this.cachedBotInfo?.displayName || "MEXC Quant Bot",
      };
      this.cachedBotInfo = fallback;
      return fallback;
    }
  }

  async registerCommandsMenu(): Promise<void> {
    if (!this.enabled) return;
    try {
      await fetch(`https://api.telegram.org/bot${this.token}/setMyCommands`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          commands: [{ command: "menu", description: "Abrir painel com botões" }],
        }),
        signal: AbortSignal.timeout(12_000),
      });
    } catch {
      // Non-fatal
    }
  }

  async sendMessage(text: string, keyboard?: InlineKeyboard): Promise<void> {
    return this.sendMessageTo(this.defaultChatId, text, keyboard);
  }

  async sendMessageTo(chatId: string, text: string, keyboard?: InlineKeyboard): Promise<void> {
    if (!this.enabled || !chatId) {
      console.log(`[TELEGRAM-OFFLINE -> ${chatId || "none"}]\n${text.replace(/<[^>]+>/g, "")}\n`);
      return;
    }
    try {
      const body: Record<string, unknown> = {
        chat_id: chatId,
        text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      };
      if (keyboard) {
        body.reply_markup = { inline_keyboard: keyboard };
      }

      const res = await fetch(`https://api.telegram.org/bot${this.token}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status === 400) {
        await fetch(`https://api.telegram.org/bot${this.token}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: chatId,
            text: text.replace(/<[^>]+>/g, ""),
            disable_web_page_preview: true,
            ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}),
          }),
          signal: AbortSignal.timeout(15_000),
        });
      }
    } catch (err) {
      console.error("[TELEGRAM] sendMessageTo error:", redactToken(err, this.token));
    }
  }

  async editMessageTo(
    chatId: string,
    messageId: number,
    text: string,
    keyboard?: InlineKeyboard
  ): Promise<void> {
    if (!this.enabled || !chatId) return;
    try {
      const body: Record<string, unknown> = {
        chat_id: chatId,
        message_id: messageId,
        text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      };
      if (keyboard) {
        body.reply_markup = { inline_keyboard: keyboard };
      }
      const res = await fetch(`https://api.telegram.org/bot${this.token}/editMessageText`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        const errText = await res.text();
        if (!errText.includes("message is not modified")) {
          await this.sendMessageTo(chatId, text, keyboard);
        }
      }
    } catch {
      await this.sendMessageTo(chatId, text, keyboard);
    }
  }

  private async answerCallback(callbackQueryId: string, text?: string): Promise<void> {
    if (!this.enabled) return;
    try {
      await fetch(`https://api.telegram.org/bot${this.token}/answerCallbackQuery`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          callback_query_id: callbackQueryId,
          ...(text ? { text } : {}),
        }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      // Non-fatal
    }
  }

  async sendDocument(filePath: string, caption: string): Promise<void> {
    return this.sendDocumentTo(this.defaultChatId, filePath, caption);
  }

  async sendDocumentTo(chatId: string, filePath: string, caption: string): Promise<void> {
    if (!this.enabled || !chatId) {
      console.log(`[TELEGRAM-OFFLINE -> ${chatId}] Export ready: ${filePath} (${caption})`);
      return;
    }
    try {
      const form = new FormData();
      form.append("chat_id", chatId);
      form.append("caption", caption);
      const data = await fs.promises.readFile(filePath);
      const blob = new Blob([data], { type: "text/csv" });
      form.append("document", blob, path.basename(filePath));

      const res = await fetch(`https://api.telegram.org/bot${this.token}/sendDocument`, {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) {
        console.error(`[TELEGRAM] sendDocumentTo HTTP ${res.status}`);
      }
    } catch (err) {
      console.error("[TELEGRAM] sendDocumentTo error:", redactToken(err, this.token));
    }
  }

  startPolling(handlers: TelegramCommandHandlers): void {
    if (!this.enabled || this.running) return;
    this.running = true;
    void this.registerCommandsMenu();
    void this.pollLoop(handlers);
  }

  stop(): void {
    this.running = false;
    this.pollAbort?.abort();
    this.pollAbort = null;
  }

  private isAllowed(chatId: string, h: TelegramCommandHandlers): boolean {
    if (h.isAuthorized) return h.isAuthorized(chatId);
    return chatId === this.defaultChatId;
  }

  private async pollLoop(handlers: TelegramCommandHandlers): Promise<void> {
    while (this.running) {
      try {
        const allowed = encodeURIComponent(JSON.stringify(["message", "callback_query"]));
        const url = `https://api.telegram.org/bot${this.token}/getUpdates?timeout=25&offset=${this.offset}&allowed_updates=${allowed}`;
        this.pollAbort = new AbortController();
        const timeoutSignal = AbortSignal.timeout(35_000);
        const signal = AbortSignal.any([this.pollAbort.signal, timeoutSignal]);
        const res = await fetch(url, { signal });
        if (!res.ok) {
          await new Promise((r) => setTimeout(r, 3000));
          continue;
        }
        const payload = (await res.json()) as { ok: boolean; result?: TelegramUpdate[] };
        if (!payload.ok || !Array.isArray(payload.result)) continue;

        for (const upd of payload.result) {
          this.offset = upd.update_id + 1;

          if (upd.callback_query) {
            const cq = upd.callback_query;
            const chatId = String(cq.message?.chat?.id ?? "");
            if (!cq.data || !cq.message) continue;
            if (!this.isAllowed(chatId, handlers)) {
              await this.answerCallback(cq.id, "Sem permissão");
              continue;
            }
            await this.handleCallback(chatId, cq.id, cq.message.message_id, cq.data, handlers);
            continue;
          }

          if (upd.message?.text) {
            const chatId = String(upd.message.chat.id);
            const trimmedText = upd.message.text.trim();
            const linkMatch = trimmedText.match(/^\/link(?:@\S+)?\s+([A-Za-z0-9]{4,12})$/i);
            if (linkMatch && handlers.onLinkCommand) {
              await handlers.onLinkCommand(chatId, linkMatch[1]!);
              continue;
            }
            if (!this.isAllowed(chatId, handlers)) {
              if (handlers.onUnknownUser) {
                await handlers.onUnknownUser({
                  chatId,
                  firstName:
                    upd.message.from?.first_name || upd.message.chat.first_name || "Amigo",
                  username: upd.message.from?.username || upd.message.chat.username,
                  text: trimmedText,
                });
              }
              continue;
            }
            const cmd = trimmedText.split(/\s+/)[0]!.split("@")[0]!.toLowerCase();
            await this.handleCommand(chatId, cmd, handlers);
          }
        }
      } catch {
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  }

  private async handleCallback(
    chatId: string,
    callbackId: string,
    messageId: number,
    action: string,
    h: TelegramCommandHandlers
  ): Promise<void> {
    if (h.onCustomCallback) {
      const custom = await h.onCustomCallback(chatId, action);
      if (custom) {
        await this.answerCallback(callbackId, custom.toast);
        if (custom.view) {
          await this.editMessageTo(chatId, messageId, custom.view.text, custom.view.keyboard);
        }
        return;
      }
    }

    switch (action) {
      case "status": {
        await this.answerCallback(callbackId, "Atualizado");
        const v = h.onStatus(chatId);
        await this.editMessageTo(chatId, messageId, v.text, v.keyboard);
        break;
      }
      case "markets": {
        await this.answerCallback(callbackId, "Preços atualizados");
        const v = h.onMarkets ? h.onMarkets(chatId) : h.onStatus(chatId);
        await this.editMessageTo(chatId, messageId, v.text, v.keyboard);
        break;
      }
      case "positions": {
        await this.answerCallback(callbackId);
        const v = h.onPositions(chatId);
        await this.editMessageTo(chatId, messageId, v.text, v.keyboard);
        break;
      }
      case "pnl": {
        await this.answerCallback(callbackId);
        const v = h.onPnl(chatId);
        await this.editMessageTo(chatId, messageId, v.text, v.keyboard);
        break;
      }
      case "history": {
        await this.answerCallback(callbackId);
        const v = h.onHistory(chatId);
        await this.editMessageTo(chatId, messageId, v.text, v.keyboard);
        break;
      }
      case "export": {
        await this.answerCallback(callbackId, "A gerar CSV...");
        const exp = h.onExport(chatId);
        await this.sendDocumentTo(chatId, exp.filePath, exp.caption);
        break;
      }
      case "pause": {
        await this.answerCallback(callbackId, "Bot pausado");
        const v = h.onPause(chatId);
        await this.editMessageTo(chatId, messageId, v.text, v.keyboard);
        break;
      }
      case "resume": {
        await this.answerCallback(callbackId, "Bot retomado");
        const v = h.onResume(chatId);
        await this.editMessageTo(chatId, messageId, v.text, v.keyboard);
        break;
      }
      case "kill_ask": {
        await this.answerCallback(callbackId);
        const v = h.onKillConfirm(chatId);
        await this.editMessageTo(chatId, messageId, v.text, v.keyboard);
        break;
      }
      case "kill_confirm": {
        await this.answerCallback(callbackId, "Kill-Switch executado");
        const v = h.onKillExecute(chatId);
        await this.editMessageTo(chatId, messageId, v.text, v.keyboard);
        break;
      }
      default:
        await this.answerCallback(callbackId);
        break;
    }
  }

  private async handleCommand(
    chatId: string,
    cmd: string,
    h: TelegramCommandHandlers
  ): Promise<void> {
    switch (cmd) {
      case "/markets": {
        const v = h.onMarkets ? h.onMarkets(chatId) : h.onStatus(chatId);
        await this.sendMessageTo(chatId, v.text, v.keyboard);
        break;
      }
      case "/positions": {
        const v = h.onPositions(chatId);
        await this.sendMessageTo(chatId, v.text, v.keyboard);
        break;
      }
      case "/pnl": {
        const v = h.onPnl(chatId);
        await this.sendMessageTo(chatId, v.text, v.keyboard);
        break;
      }
      case "/history": {
        const v = h.onHistory(chatId);
        await this.sendMessageTo(chatId, v.text, v.keyboard);
        break;
      }
      case "/export": {
        const exp = h.onExport(chatId);
        await this.sendDocumentTo(chatId, exp.filePath, exp.caption);
        break;
      }
      case "/pause": {
        const v = h.onPause(chatId);
        await this.sendMessageTo(chatId, v.text, v.keyboard);
        break;
      }
      case "/resume": {
        const v = h.onResume(chatId);
        await this.sendMessageTo(chatId, v.text, v.keyboard);
        break;
      }
      case "/kill": {
        const v = h.onKillConfirm(chatId);
        await this.sendMessageTo(chatId, v.text, v.keyboard);
        break;
      }
      default: {
        const v = h.onStatus(chatId);
        await this.sendMessageTo(chatId, v.text, v.keyboard);
        break;
      }
    }
  }
}
