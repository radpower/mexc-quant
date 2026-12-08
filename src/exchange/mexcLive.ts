import crypto from "node:crypto";

const MEXC_CONTRACT_BASE = "https://contract.mexc.com";

export interface MexcPreflightResult {
  authenticated: boolean;
  accountAssetsOk: boolean;
  usdtAvailable: number;
  usdcAvailable: number;
  futuresFeeTierMessage: string;
  orderEndpointNote: string;
  errors: string[];
}

function buildSignature(
  apiKey: string,
  apiSecret: string,
  timestampMs: string,
  paramString: string
): string {
  const target = `${apiKey}${timestampMs}${paramString}`;
  return crypto.createHmac("sha256", apiSecret).update(target).digest("hex");
}

async function signedGet<T>(
  apiKey: string,
  apiSecret: string,
  endpointPath: string,
  params: Record<string, string> = {}
): Promise<{ ok: boolean; code: number; message?: string; data?: T }> {
  const timestamp = String(Date.now());
  const sortedKeys = Object.keys(params).sort();
  const paramString = sortedKeys.map((k) => `${k}=${encodeURIComponent(params[k] ?? "")}`).join("&");
  const signature = buildSignature(apiKey, apiSecret, timestamp, paramString);
  const url = `${MEXC_CONTRACT_BASE}${endpointPath}${paramString ? `?${paramString}` : ""}`;

  const res = await fetch(url, {
    method: "GET",
    headers: {
      ApiKey: apiKey,
      "Request-Time": timestamp,
      Signature: signature,
      "Content-Type": "application/json",
    },
    signal: AbortSignal.timeout(15_000),
  });

  const payload = (await res.json()) as {
    success?: boolean;
    code?: number;
    message?: string;
    data?: T;
  };

  return {
    ok: Boolean(payload.success),
    code: Number(payload.code ?? res.status),
    message: payload.message,
    data: payload.data,
  };
}

/**
 * Non-destructive preflight check to confirm whether a MEXC account / sub-account
 * has valid Futures API credentials, IP whitelist, and open positions access.
 * Does NOT place any orders.
 */
export async function checkMexcFuturesReadiness(
  apiKey: string,
  apiSecret: string
): Promise<MexcPreflightResult> {
  const errors: string[] = [];
  let authenticated = false;
  let accountAssetsOk = false;
  let usdtAvailable = 0;
  let usdcAvailable = 0;
  let futuresFeeTierMessage = "Unknown";

  if (!apiKey || !apiSecret) {
    return {
      authenticated: false,
      accountAssetsOk: false,
      usdtAvailable: 0,
      usdcAvailable: 0,
      futuresFeeTierMessage: "Skipped (missing MEXC_API_KEY / MEXC_API_SECRET)",
      orderEndpointNote: "Set keys in .env when ready to verify Phase 3 Live access.",
      errors: ["MEXC_API_KEY and MEXC_API_SECRET are empty in .env"],
    };
  }

  try {
    const assetsRes = await signedGet<Array<Record<string, unknown>>>(
      apiKey,
      apiSecret,
      "/api/v1/private/account/assets"
    );
    if (assetsRes.ok && Array.isArray(assetsRes.data)) {
      authenticated = true;
      accountAssetsOk = true;
      for (const item of assetsRes.data) {
        const currency = String(item.currency ?? "").toUpperCase();
        if (currency === "USDT") usdtAvailable = Number(item.availableBalance ?? 0);
        if (currency === "USDC") usdcAvailable = Number(item.availableBalance ?? 0);
      }
    } else {
      errors.push(
        `Assets endpoint failed (code ${assetsRes.code}): ${assetsRes.message ?? "unknown"}`
      );
    }
  } catch (err) {
    errors.push(`Network error calling assets endpoint: ${String(err)}`);
  }

  try {
    const feeRes = await signedGet<Record<string, unknown>>(
      apiKey,
      apiSecret,
      "/api/v1/private/account/tiered_fee_rate/v2",
      { symbol: "BTC_USDT" }
    );
    if (feeRes.ok && feeRes.data) {
      futuresFeeTierMessage = JSON.stringify(feeRes.data);
    } else {
      futuresFeeTierMessage = `Fee query returned code ${feeRes.code}: ${feeRes.message ?? "n/a"}`;
    }
  } catch (err) {
    futuresFeeTierMessage = `Fee query error: ${String(err)}`;
  }

  const orderEndpointNote = authenticated
    ? "Read access verified! Before going live after 3 months of paper trading, test a minimal 1-contract order on a sub-account to confirm MEXC does not return error 604 (futures API maintenance) or 511 (permission denied)."
    : "Fix authentication/IP whitelist/KYC permissions on MEXC API Management first.";

  return {
    authenticated,
    accountAssetsOk,
    usdtAvailable,
    usdcAvailable,
    futuresFeeTierMessage,
    orderEndpointNote,
    errors,
  };
}
