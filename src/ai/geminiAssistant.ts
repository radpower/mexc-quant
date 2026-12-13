import type {
  AiChatMessage,
  AiCopilotVerdict,
  AiProviderConfig,
  AiPublicConfig,
  AiSuggestedAction,
  Side,
} from "../types.ts";

export const DEFAULT_AI_CONFIG: AiProviderConfig = {
  provider: "gemini",
  mode: "analyst",
  model: "gemini-2.5-flash",
  baseUrl: "",
  apiKey: "",
};

const ALLOWED_ACTION_KINDS = new Set<AiSuggestedAction["kind"]>([
  "set_strategy",
  "set_risk",
  "open_trade",
  "close_position",
  "pause",
  "resume",
  "update_sl_tp",
]);

/** Masks API key for client/snapshot responses so raw credentials are never leaked. */
export function maskAiConfig(cfg: AiProviderConfig): AiPublicConfig {
  const key = (cfg.apiKey || "").trim();
  const masked =
    key.length >= 8
      ? `${key.slice(0, 4)}••••${key.slice(-4)}`
      : key.length > 0
        ? "••••••••"
        : "";
  return {
    provider: cfg.provider,
    mode: cfg.mode,
    model: cfg.model || (cfg.provider === "gemini" ? "gemini-2.5-flash" : "gpt-4o-mini"),
    baseUrl: cfg.baseUrl || "",
    hasApiKey: key.length > 0,
    apiKeyMasked: masked,
  };
}

function parseActionsBlock(rawText: string): {
  reply: string;
  suggestedActions: AiSuggestedAction[];
} {
  const fenceRe = /```actions\s*([\s\S]*?)```/i;
  const match = rawText.match(fenceRe);
  const cleanedReply = rawText.replace(fenceRe, "").trim();
  if (!match || !match[1]) {
    return { reply: cleanedReply, suggestedActions: [] };
  }

  try {
    const parsed: unknown = JSON.parse(match[1].trim());
    if (!Array.isArray(parsed)) {
      return { reply: cleanedReply, suggestedActions: [] };
    }
    const actions: AiSuggestedAction[] = [];
    for (let i = 0; i < parsed.length && actions.length < 3; i++) {
      const item = parsed[i] as Record<string, unknown> | null;
      if (!item || typeof item !== "object") continue;
      const kind = String(item.kind || "") as AiSuggestedAction["kind"];
      const label = String(item.label || "").trim().slice(0, 60);
      const payload =
        item.payload && typeof item.payload === "object" && !Array.isArray(item.payload)
          ? (item.payload as Record<string, unknown>)
          : {};
      if (!ALLOWED_ACTION_KINDS.has(kind) || !label) continue;
      actions.push({
        id: `ai-act-${i + 1}`,
        label,
        kind,
        payload,
      });
    }
    return { reply: cleanedReply, suggestedActions: actions };
  } catch {
    return { reply: cleanedReply, suggestedActions: [] };
  }
}

async function callProvider(
  cfg: AiProviderConfig,
  systemPrompt: string,
  messages: Array<{ role: "user" | "assistant"; content: string }>,
  timeoutMs = 15_000,
  fetchImpl: typeof fetch = fetch
): Promise<string> {
  const apiKey = (cfg.apiKey || "").trim();
  if (!apiKey) {
    throw new Error("API key not configured");
  }

  if (cfg.provider === "openai_compat") {
    const base = (cfg.baseUrl || "https://api.openai.com/v1").trim().replace(/\/+$/, "");
    const model = (cfg.model || "gpt-4o-mini").trim();
    const res = await fetchImpl(`${base}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.25,
        messages: [
          { role: "system", content: systemPrompt },
          ...messages,
        ],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      throw new Error(`OpenAI-compatible HTTP ${res.status}`);
    }
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = json.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error("Empty model response");
    return text;
  }

  // Default: Google Gemini REST API (Free tier compatible)
  const model = (cfg.model || "gemini-2.5-flash").trim();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const contents = messages.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));

  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents,
      generationConfig: { temperature: 0.25, maxOutputTokens: 1024 },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`Gemini HTTP ${res.status}`);
  }
  const json = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = json.candidates?.[0]?.content?.parts
    ?.map((p) => p.text ?? "")
    .join("")
    .trim();
  if (!text) throw new Error("Empty Gemini response");
  return text;
}

/**
 * Interactive Quant AI Assistant chat.
 * Accepts live trading context, returns concise prose plus up to 3 parsed 1-click actions.
 */
export async function chatWithQuantAi(
  cfg: AiProviderConfig,
  userMessage: string,
  history: AiChatMessage[],
  tradingContext: Record<string, unknown>,
  lang = "en",
  fetchImpl: typeof fetch = fetch
): Promise<{ reply: string; suggestedActions: AiSuggestedAction[] }> {
  const isPt = lang.toLowerCase().startsWith("pt");
  if (!cfg.apiKey?.trim()) {
    return {
      reply: isPt
        ? "Chave API de IA não configurada. Vai a IA Co-Pilot → Configurar para adicionar a tua chave gratuita do Google Gemini (aistudio.google.com)."
        : "AI API key is not configured yet. Open AI Co-Pilot → Settings to add your free Google Gemini key (aistudio.google.com).",
      suggestedActions: [],
    };
  }

  const systemPrompt = [
    `You are MEXC Quant AI Co-Pilot, an elite systematic crypto & TradFi futures analyst.`,
    `Respond in ${isPt ? "Portuguese (PT-PT)" : "English"}. Be concise, quantitative, and cite numbers from the provided context.`,
    `Never invent trades or prices not in context. Emphasize risk management (isolated margin, SL, drawdown, fees).`,
    `If you recommend concrete 1-click actions, optionally append AT THE VERY END a single fenced block \`\`\`actions ... \`\`\` containing a JSON array (max 3 items) of objects: { "label": "...", "kind": "set_strategy"|"set_risk"|"open_trade"|"close_position"|"pause"|"resume"|"update_sl_tp", "payload": {...} }.`,
    `Context snapshot (JSON):`,
    JSON.stringify(tradingContext).slice(0, 10_000),
  ].join("\n");

  const trimmedHistory = history.slice(-8).map((m) => ({
    role: m.role,
    content: m.text.slice(0, 1200),
  }));

  try {
    const raw = await callProvider(
      cfg,
      systemPrompt,
      [...trimmedHistory, { role: "user", content: userMessage.slice(0, 2000) }],
      18_000,
      fetchImpl
    );
    return parseActionsBlock(raw);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      reply: isPt
        ? `Não foi possível contactar o modelo de IA (${msg}). Tenta novamente dentro de momentos.`
        : `Could not reach AI provider (${msg}). Please try again shortly.`,
      suggestedActions: [],
    };
  }
}

export interface SignalAiEvaluationInput {
  symbol: string;
  side: Side;
  strategy: string;
  signalPrice: number;
  stopLoss: number;
  takeProfit: number;
  reason: string;
  regime?: string;
  adx?: number;
  fundingRate?: number;
  macroInBlackout?: boolean;
  equity?: number;
  drawdownPct?: number;
}

/**
 * Evaluates a candidate trade signal with the configured AI Co-Pilot (6s timeout).
 * Always fails open to `APPROVE` on missing key, network error, 429 rate-limit, or malformed JSON.
 */
export async function evaluateSignalWithAi(
  cfg: AiProviderConfig,
  input: SignalAiEvaluationInput,
  fetchImpl: typeof fetch = fetch
): Promise<AiCopilotVerdict> {
  const providerLabel = `${cfg.provider}:${cfg.model || "default"}`;
  if (!cfg.apiKey?.trim() || cfg.mode === "off" || cfg.mode === "analyst") {
    return {
      decision: "APPROVE",
      confidence: 100,
      reason: "AI gate inactive",
      provider: providerLabel,
      fallback: true,
    };
  }

  const systemPrompt = [
    `You are a strict futures risk gatekeeper.`,
    `Return ONLY valid JSON (no markdown fences) matching:`,
    `{"decision":"APPROVE"|"REDUCE_50"|"VETO","confidence":0..100,"reason":"short <=120 chars"}`,
    `Use VETO only on severe conflicts (extreme funding against side, high drawdown + counter-regime, bad R:R).`,
  ].join("\n");

  const userPrompt = `Evaluate candidate entry: ${JSON.stringify(input)}`;

  try {
    const raw = await callProvider(
      cfg,
      systemPrompt,
      [{ role: "user", content: userPrompt }],
      6_000,
      fetchImpl
    );
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : raw) as {
      decision?: string;
      confidence?: number;
      reason?: string;
    };
    const dec = String(parsed.decision || "").toUpperCase();
    const decision: AiCopilotVerdict["decision"] =
      dec === "VETO" || dec === "REDUCE_50" || dec === "APPROVE"
        ? (dec as AiCopilotVerdict["decision"])
        : "APPROVE";
    const confidence = Number.isFinite(Number(parsed.confidence))
      ? Math.max(0, Math.min(100, Math.round(Number(parsed.confidence))))
      : 60;
    const reason = String(parsed.reason || "Evaluated").trim().slice(0, 160);
    return { decision, confidence, reason, provider: providerLabel };
  } catch {
    return {
      decision: "APPROVE",
      confidence: 50,
      reason: "AI fallback (unavailable)",
      provider: providerLabel,
      fallback: true,
    };
  }
}
