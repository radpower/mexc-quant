import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DEFAULT_RISK_CONFIG } from "../src/config.ts";
import { MultiProfileRunner } from "../src/paper/multiRunner.ts";
import type { BotConfig } from "../src/types.ts";

test("already-linked chatId can re-link to a second profile via /link CODE", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mexc-relink-test-"));
  const cfg: BotConfig = {
    instanceName: "admin",
    mode: "paper",
    symbols: ["BTC_USDT"],
    strategyName: "turtle_4h_trend",
    risk: DEFAULT_RISK_CONFIG,
    telegramBotToken: "",
    telegramChatId: "111111",
    heartbeatSeconds: 30,
    dbPath: path.join(tmpDir, "admin.db"),
    mexcApiKey: "",
    mexcApiSecret: "",
  };
  const runner = new MultiProfileRunner(cfg, path.join(tmpDir, "profiles.json"), { cloudApiPort: 0 });
  try {
    const a = await runner.registerAccount({ username: "user_alpha", password: "passwordAAA1" });
    const b = await runner.registerAccount({ username: "user_beta", password: "passwordBBB1" });
    assert.ok(a.linkCode && b.linkCode);
    const first = runner.linkTelegramByCode(a.linkCode!, "42");
    assert.equal(first?.spec.id, "user_alpha");
    const second = runner.linkTelegramByCode(b.linkCode!, "42");
    assert.equal(second?.spec.id, "user_beta");
    assert.equal(second?.spec.chatId, "42");
    assert.equal(first?.spec.chatId, "");
  } finally {
    runner.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
