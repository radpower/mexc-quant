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

export interface TelegramPhotoResponse {
  png: Buffer;
  caption: string;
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
  /** Optional: equity or candlestick PNG chart (or menu view when no target) */
  onChart?: (
    chatId: string,
    target?: string
  ) => Promise<TelegramPhotoResponse | TelegramView> | TelegramPhotoResponse | TelegramView;
  /** Optional: Quant Desk Bull vs Bear verdict */
  onDesk?: (chatId: string, symbol?: string) => Promise<TelegramView> | TelegramView;
  /** Optional: personalized market news */
  onNews?: (chatId: string) => Promise<TelegramView> | TelegramView;
  /** Optional: strategy selection view */
  onStrategy?: (chatId: string) => Promise<TelegramView> | TelegramView;
  /** Optional: risk configuration view */
  onRisk?: (chatId: string) => Promise<TelegramView> | TelegramView;
  /** Optional: quick manual trade menu */
  onTradeMenu?: (chatId: string) => Promise<TelegramView> | TelegramView;
  /** Optional: visual executive performance report PNG or fallback view */
  onReport?: (
    chatId: string,
    period?: "daily" | "weekly"
  ) => Promise<TelegramPhotoResponse | TelegramView> | TelegramPhotoResponse | TelegramView;
  /** Optional: price alerts manager */
  onAlerts?: (chatId: string, arg?: string) => Promise<TelegramView> | TelegramView;
  /** Optional: macro calendar & blackout status */
  onMacro?: (chatId: string) => Promise<TelegramView> | TelegramView;
  /** Optional: notification preferences & quiet hours */
  onNotify?: (chatId: string) => Promise<TelegramView> | TelegramView;
  /** Optional: cloud VM & WS health telemetry */
  onHealth?: (chatId: string) => Promise<TelegramView> | TelegramView;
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
  /** Optional: handles custom callback_data (e.g. approve:<chatId>, close_pos:<SYM>) */
  onCustomCallback?: (
    chatId: string,
    action: string
  ) => Promise<{ toast?: string; view?: TelegramView; photo?: TelegramPhotoResponse } | null>;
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
      photo?: unknown[];
    };
  };
}

function isPhotoResponse(
  res: TelegramPhotoResponse | TelegramView
): res is TelegramPhotoResponse {
  return "png" in res && Buffer.isBuffer(res.png);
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
      return { online: false, username: "your_trading_bot", displayName: "MEXC Quant Bot" };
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
        username: payload.result.username || "your_trading_bot",
        displayName: payload.result.first_name || "MEXC Quant Bot",
      };
      return this.cachedBotInfo;
    } catch {
      const fallback = {
        online: false,
        username: this.cachedBotInfo?.username || "your_trading_bot",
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
          commands: [
            { command: "menu", description: "Abrir painel principal" },
            { command: "status", description: "Estado e saldo da conta" },
            { command: "chart", description: "Gráfico de equity ou velas" },
            { command: "report", description: "Relatório visual de performance (PNG)" },
            { command: "desk", description: "Quant Desk — análise Bull vs Bear" },
            { command: "positions", description: "Posições abertas e fecho rápido" },
            { command: "markets", description: "Preços e sessões" },
            { command: "alerts", description: "Alertas de preço" },
            { command: "macro", description: "Calendário macro FOMC/CPI/NFP" },
            { command: "news", description: "Notícias filtradas" },
            { command: "notify", description: "Filtros de notificação e silêncio" },
            { command: "health", description: "Saúde do servidor e WebSocket" },
            { command: "strategy", description: "Escolher estratégia" },
            { command: "risk", description: "Configurar risco e alavancagem" },
            { command: "trade", description: "Menu de trade manual" },
            { command: "pnl", description: "Resumo de performance" },
            { command: "history", description: "Últimos trades fechados" },
            { command: "export", description: "Exportar histórico CSV" },
            { command: "pause", description: "Pausar novas entradas" },
            { command: "resume", description: "Retomar entradas" },
            { command: "kill", description: "Emergência — fechar tudo" },
          ],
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

  async sendPhoto(
    pngBuffer: Buffer,
    caption: string,
    keyboard?: InlineKeyboard
  ): Promise<boolean> {
    return this.sendPhotoTo(this.defaultChatId, pngBuffer, caption, keyboard);
  }

  async sendPhotoTo(
    chatId: string,
    pngBuffer: Buffer,
    caption: string,
    keyboard?: InlineKeyboard
  ): Promise<boolean> {
    if (!this.enabled || !chatId) {
      console.log(
        `[TELEGRAM-OFFLINE -> ${chatId || "none"}] [PHOTO ${pngBuffer.length}B] ${caption.replace(/<[^>]+>/g, "")}`
      );
      return false;
    }

    const sendMultipart = async (htmlMode: boolean): Promise<Response> => {
      const form = new FormData();
      form.append("chat_id", chatId);
      const safeCaption = (htmlMode ? caption : caption.replace(/<[^>]+>/g, "")).slice(0, 1024);
      if (safeCaption) {
        form.append("caption", safeCaption);
      }
      if (htmlMode) {
        form.append("parse_mode", "HTML");
      }
      if (keyboard) {
        form.append("reply_markup", JSON.stringify({ inline_keyboard: keyboard }));
      }
      const blob = new Blob([new Uint8Array(pngBuffer)], { type: "image/png" });
      form.append("photo", blob, "chart.png");

      return fetch(`https://api.telegram.org/bot${this.token}/sendPhoto`, {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(20_000),
      });
    };

    try {
      let res = await sendMultipart(true);
      if (res.status === 400) {
        res = await sendMultipart(false);
      }
      if (!res.ok) {
        console.error(`[TELEGRAM] sendPhotoTo HTTP ${res.status}`);
        return false;
      }
      return true;
    } catch (err) {
      console.error("[TELEGRAM] sendPhotoTo error:", redactToken(err, this.token));
      return false;
    }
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
            const isPhotoMsg = Boolean(cq.message.photo && cq.message.photo.length > 0);
            await this.handleCallback(
              chatId,
              cq.id,
              cq.message.message_id,
              cq.data,
              handlers,
              isPhotoMsg
            );
            continue;
          }

          if (upd.message?.text) {
            await this.handleMessage(upd.message, handlers);
          }
        }
      } catch {
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  }

  private async handleMessage(
    msg: NonNullable<TelegramUpdate["message"]>,
    handlers: TelegramCommandHandlers
  ): Promise<void> {
    if (!msg.text) return;
    const chatId = String(msg.chat.id);
    const trimmedText = msg.text.trim();
    const linkMatch = trimmedText.match(/^\/link(?:@\S+)?\s+([A-Za-z0-9]{4,12})$/i);
    if (linkMatch && handlers.onLinkCommand) {
      await handlers.onLinkCommand(chatId, linkMatch[1]!);
      return;
    }
    if (!this.isAllowed(chatId, handlers)) {
      if (handlers.onUnknownUser) {
        await handlers.onUnknownUser({
          chatId,
          firstName: msg.from?.first_name || msg.chat.first_name || "Amigo",
          username: msg.from?.username || msg.chat.username,
          text: trimmedText,
        });
      }
      return;
    }
    const firstSpace = trimmedText.search(/\s/);
    const rawCmd = firstSpace === -1 ? trimmedText : trimmedText.slice(0, firstSpace);
    const cmd = rawCmd.split("@")[0]!.toLowerCase();
    const arg = firstSpace === -1 ? "" : trimmedText.slice(firstSpace).trim();
    await this.handleCommand(chatId, cmd, arg, handlers);
  }

  private async deliverView(
    chatId: string,
    messageId: number,
    view: TelegramView,
    isPhotoMsg: boolean
  ): Promise<void> {
    if (isPhotoMsg) {
      await this.sendMessageTo(chatId, view.text, view.keyboard);
    } else {
      await this.editMessageTo(chatId, messageId, view.text, view.keyboard);
    }
  }

  private async deliverPhotoOrView(
    chatId: string,
    messageId: number | null,
    res: TelegramPhotoResponse | TelegramView,
    isPhotoMsg = false
  ): Promise<void> {
    if (isPhotoResponse(res)) {
      await this.sendPhotoTo(chatId, res.png, res.caption, res.keyboard);
    } else if (messageId !== null) {
      await this.deliverView(chatId, messageId, res, isPhotoMsg);
    } else {
      await this.sendMessageTo(chatId, res.text, res.keyboard);
    }
  }

  private async handleCallback(
    chatId: string,
    callbackId: string,
    messageId: number,
    action: string,
    h: TelegramCommandHandlers,
    isPhotoMsg = false
  ): Promise<void> {
    if (action === "chart" || action.startsWith("chart:")) {
      const target = action.startsWith("chart:") ? action.slice("chart:".length).trim() : undefined;
      if (h.onChart) {
        await this.answerCallback(callbackId, target ? `A gerar ${target}...` : undefined);
        const res = await h.onChart(chatId, target || undefined);
        await this.deliverPhotoOrView(chatId, messageId, res, isPhotoMsg);
      } else {
        await this.answerCallback(callbackId);
        await this.deliverView(chatId, messageId, h.onStatus(chatId), isPhotoMsg);
      }
      return;
    }

    if (action === "report" || action === "report:daily" || action === "report:weekly") {
      const period =
        action === "report:daily" ? "daily" : action === "report:weekly" ? "weekly" : undefined;
      if (h.onReport) {
        await this.answerCallback(callbackId, "A gerar relatório PNG...");
        const res = await h.onReport(chatId, period);
        await this.deliverPhotoOrView(chatId, messageId, res, isPhotoMsg);
      } else {
        await this.answerCallback(callbackId);
        await this.deliverView(chatId, messageId, h.onPnl(chatId), isPhotoMsg);
      }
      return;
    }

    if (action === "desk" || action.startsWith("desk:")) {
      const sym = action.startsWith("desk:") ? action.slice("desk:".length).trim() : undefined;
      await this.answerCallback(callbackId, "Quant Desk");
      const v = h.onDesk ? await h.onDesk(chatId, sym || undefined) : h.onStatus(chatId);
      await this.deliverView(chatId, messageId, v, isPhotoMsg);
      return;
    }

    switch (action) {
      case "status": {
        await this.answerCallback(callbackId, "Atualizado");
        const v = h.onStatus(chatId);
        await this.deliverView(chatId, messageId, v, isPhotoMsg);
        break;
      }
      case "markets": {
        await this.answerCallback(callbackId, "Preços atualizados");
        const v = h.onMarkets ? h.onMarkets(chatId) : h.onStatus(chatId);
        await this.deliverView(chatId, messageId, v, isPhotoMsg);
        break;
      }
      case "positions": {
        await this.answerCallback(callbackId);
        const v = h.onPositions(chatId);
        await this.deliverView(chatId, messageId, v, isPhotoMsg);
        break;
      }
      case "pnl": {
        await this.answerCallback(callbackId);
        const v = h.onPnl(chatId);
        await this.deliverView(chatId, messageId, v, isPhotoMsg);
        break;
      }
      case "history": {
        await this.answerCallback(callbackId);
        const v = h.onHistory(chatId);
        await this.deliverView(chatId, messageId, v, isPhotoMsg);
        break;
      }
      case "export": {
        await this.answerCallback(callbackId, "A gerar CSV...");
        const exp = h.onExport(chatId);
        await this.sendDocumentTo(chatId, exp.filePath, exp.caption);
        break;
      }
      case "news": {
        await this.answerCallback(callbackId, "A carregar notícias...");
        const v = h.onNews ? await h.onNews(chatId) : h.onStatus(chatId);
        await this.deliverView(chatId, messageId, v, isPhotoMsg);
        break;
      }
      case "strategy": {
        await this.answerCallback(callbackId);
        const v = h.onStrategy ? await h.onStrategy(chatId) : h.onStatus(chatId);
        await this.deliverView(chatId, messageId, v, isPhotoMsg);
        break;
      }
      case "risk": {
        await this.answerCallback(callbackId);
        const v = h.onRisk ? await h.onRisk(chatId) : h.onStatus(chatId);
        await this.deliverView(chatId, messageId, v, isPhotoMsg);
        break;
      }
      case "trade_menu": {
        await this.answerCallback(callbackId);
        const v = h.onTradeMenu ? await h.onTradeMenu(chatId) : h.onStatus(chatId);
        await this.deliverView(chatId, messageId, v, isPhotoMsg);
        break;
      }
      case "alerts": {
        await this.answerCallback(callbackId);
        const v = h.onAlerts ? await h.onAlerts(chatId) : h.onStatus(chatId);
        await this.deliverView(chatId, messageId, v, isPhotoMsg);
        break;
      }
      case "macro": {
        await this.answerCallback(callbackId);
        const v = h.onMacro ? await h.onMacro(chatId) : h.onStatus(chatId);
        await this.deliverView(chatId, messageId, v, isPhotoMsg);
        break;
      }
      case "notify": {
        await this.answerCallback(callbackId);
        const v = h.onNotify ? await h.onNotify(chatId) : h.onStatus(chatId);
        await this.deliverView(chatId, messageId, v, isPhotoMsg);
        break;
      }
      case "health": {
        await this.answerCallback(callbackId);
        const v = h.onHealth ? await h.onHealth(chatId) : h.onStatus(chatId);
        await this.deliverView(chatId, messageId, v, isPhotoMsg);
        break;
      }
      case "pause": {
        await this.answerCallback(callbackId, "Bot pausado");
        const v = h.onPause(chatId);
        await this.deliverView(chatId, messageId, v, isPhotoMsg);
        break;
      }
      case "resume": {
        await this.answerCallback(callbackId, "Bot retomado");
        const v = h.onResume(chatId);
        await this.deliverView(chatId, messageId, v, isPhotoMsg);
        break;
      }
      case "kill_ask": {
        await this.answerCallback(callbackId);
        const v = h.onKillConfirm(chatId);
        await this.deliverView(chatId, messageId, v, isPhotoMsg);
        break;
      }
      case "kill_confirm": {
        await this.answerCallback(callbackId, "Kill-Switch executado");
        const v = h.onKillExecute(chatId);
        await this.deliverView(chatId, messageId, v, isPhotoMsg);
        break;
      }
      default: {
        if (h.onCustomCallback) {
          const custom = await h.onCustomCallback(chatId, action);
          if (custom) {
            await this.answerCallback(callbackId, custom.toast);
            if (custom.photo) {
              await this.sendPhotoTo(
                chatId,
                custom.photo.png,
                custom.photo.caption,
                custom.photo.keyboard
              );
            } else if (custom.view) {
              await this.deliverView(chatId, messageId, custom.view, isPhotoMsg);
            }
            return;
          }
        }
        await this.answerCallback(callbackId);
        break;
      }
    }
  }

  private async handleCommand(
    chatId: string,
    cmd: string,
    arg: string,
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
      case "/chart": {
        if (h.onChart) {
          const res = await h.onChart(chatId, arg || undefined);
          await this.deliverPhotoOrView(chatId, null, res);
        } else {
          const v = h.onStatus(chatId);
          await this.sendMessageTo(chatId, v.text, v.keyboard);
        }
        break;
      }
      case "/report": {
        const lower = arg.toLowerCase();
        const period =
          lower === "daily" ? "daily" : lower === "weekly" ? "weekly" : undefined;
        if (h.onReport) {
          const res = await h.onReport(chatId, period);
          await this.deliverPhotoOrView(chatId, null, res);
        } else {
          const v = h.onPnl(chatId);
          await this.sendMessageTo(chatId, v.text, v.keyboard);
        }
        break;
      }
      case "/desk": {
        const v = h.onDesk ? await h.onDesk(chatId, arg || undefined) : h.onStatus(chatId);
        await this.sendMessageTo(chatId, v.text, v.keyboard);
        break;
      }
      case "/news": {
        const v = h.onNews ? await h.onNews(chatId) : h.onStatus(chatId);
        await this.sendMessageTo(chatId, v.text, v.keyboard);
        break;
      }
      case "/strategy": {
        const v = h.onStrategy ? await h.onStrategy(chatId) : h.onStatus(chatId);
        await this.sendMessageTo(chatId, v.text, v.keyboard);
        break;
      }
      case "/risk": {
        const v = h.onRisk ? await h.onRisk(chatId) : h.onStatus(chatId);
        await this.sendMessageTo(chatId, v.text, v.keyboard);
        break;
      }
      case "/trade": {
        const v = h.onTradeMenu ? await h.onTradeMenu(chatId) : h.onStatus(chatId);
        await this.sendMessageTo(chatId, v.text, v.keyboard);
        break;
      }
      case "/alerts": {
        const v = h.onAlerts ? await h.onAlerts(chatId, arg || undefined) : h.onStatus(chatId);
        await this.sendMessageTo(chatId, v.text, v.keyboard);
        break;
      }
      case "/macro": {
        const v = h.onMacro ? await h.onMacro(chatId) : h.onStatus(chatId);
        await this.sendMessageTo(chatId, v.text, v.keyboard);
        break;
      }
      case "/notify": {
        const v = h.onNotify ? await h.onNotify(chatId) : h.onStatus(chatId);
        await this.sendMessageTo(chatId, v.text, v.keyboard);
        break;
      }
      case "/health": {
        const v = h.onHealth ? await h.onHealth(chatId) : h.onStatus(chatId);
        await this.sendMessageTo(chatId, v.text, v.keyboard);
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
