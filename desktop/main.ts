import fs from "node:fs";
import path from "node:path";
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, safeStorage, shell, Tray } from "electron";
import { DesktopEngineService } from "./engineService.ts";
import { IPC_CHANNELS } from "./ipcTypes.ts";
import { DesktopUpdater, GITHUB_REPO_URL } from "./updater.ts";

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let rebuildTrayMenu: (() => void) | null = null;
let engine: DesktopEngineService | null = null;
let updater: DesktopUpdater | null = null;
let isQuitting = false;

const isSmokeMode = process.argv.includes("--smoke-screenshot");
const isPreviewUpdateMode = process.argv.includes("--preview-update");
const smokeArgIdx = process.argv.indexOf("--smoke-screenshot");
const smokeOutputPath =
  smokeArgIdx >= 0 && process.argv[smokeArgIdx + 1] ? process.argv[smokeArgIdx + 1]! : "";

function resolveAssetPath(...segments: string[]): string {
  return path.join(app.getAppPath(), ...segments);
}

function readAppVersion(): string {
  try {
    const pkgPath = resolveAssetPath("package.json");
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: string };
      if (pkg.version) return pkg.version;
    }
  } catch {
    // Fallback to Electron app version
  }
  return app.getVersion();
}

function createTray(): void {
  if (isSmokeMode) return;
  const iconPath = resolveAssetPath("build", "icon.png");
  const icon = fs.existsSync(iconPath)
    ? nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 })
    : nativeImage.createEmpty();

  tray = new Tray(icon);
  tray.setToolTip("MEXC Quant — Paper Trading Bot");

  rebuildTrayMenu = () => {
    if (!tray || tray.isDestroyed()) return;
    const snap = engine?.getSnapshot();
    const stateText = snap?.stats.killSwitch
      ? "Estado: KILL-SWITCH (-20%)"
      : snap?.stats.paused
      ? "Estado: Pausado"
      : snap?.running
      ? `Ativo · ${snap.stats.equity.toFixed(2)} USDT`
      : "Standby";

    const menu = Menu.buildFromTemplate([
      { label: stateText, enabled: false },
      { type: "separator" },
      {
        label: "Abrir Dashboard",
        click: () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.show();
            mainWindow.focus();
          } else {
            createWindow();
          }
        },
      },
      {
        label: snap?.running && !snap.stats.paused ? "Pausar Entradas" : "Iniciar / Retomar Bot",
        click: () => {
          if (!engine) return;
          const cur = engine.getSnapshot();
          const op = cur.running && !cur.stats.paused ? engine.pause() : engine.resume();
          void op
            .then(() => rebuildTrayMenu?.())
            .catch((err) => console.error("[TRAY] Action error:", err));
        },
      },
      { type: "separator" },
      {
        label: "Sair Completamente",
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]);
    tray.setContextMenu(menu);
  };

  rebuildTrayMenu();
  tray.on("double-click", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    } else {
      createWindow();
    }
  });
}

function createWindow(): void {
  const iconPath = resolveAssetPath("build", "icon.png");
  const preloadPath = path.join(__dirname, "preload.cjs");
  const indexPath = path.join(__dirname, "renderer", "index.html");

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 660,
    frame: false,
    backgroundColor: "#000000",
    show: false,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith("file://")) {
      event.preventDefault();
    }
  });

  mainWindow.once("ready-to-show", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.show();
    if (isSmokeMode && smokeOutputPath) {
      setTimeout(() => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        void mainWindow.webContents
          .capturePage()
          .then((img) => {
            fs.mkdirSync(path.dirname(smokeOutputPath), { recursive: true });
            fs.writeFileSync(smokeOutputPath, img.toPNG());
            console.log("SMOKE_SCREENSHOT_SAVED:", smokeOutputPath);
          })
          .catch((err) => console.error("Smoke capture failed:", err))
          .finally(() => {
            isQuitting = true;
            app.quit();
          });
      }, 3200);
    }
  });

  mainWindow.on("close", (event) => {
    const snap = engine?.getSnapshot();
    if (!isQuitting && snap?.source !== "cloud" && snap?.running) {
      event.preventDefault();
      mainWindow?.hide();
    } else {
      isQuitting = true;
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  void mainWindow.loadFile(indexPath);
}

function registerIpcHandlers(): void {
  const win = () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null);

  ipcMain.handle(IPC_CHANNELS.WIN_MINIMIZE, () => win()?.minimize());
  ipcMain.handle(IPC_CHANNELS.WIN_MAXIMIZE, () => {
    const w = win();
    if (!w) return;
    if (w.isMaximized()) w.unmaximize();
    else w.maximize();
  });
  ipcMain.handle(IPC_CHANNELS.WIN_IS_MAXIMIZED, () => win()?.isMaximized() ?? false);
  ipcMain.handle(IPC_CHANNELS.WIN_CLOSE, () => {
    const w = win();
    const snap = engine?.getSnapshot();
    if (snap?.source !== "cloud" && snap?.running && !isSmokeMode) {
      w?.hide();
    } else {
      isQuitting = true;
      app.quit();
    }
  });

  ipcMain.handle(IPC_CHANNELS.BOT_SNAPSHOT, () => engine!.getSnapshot());
  ipcMain.handle(IPC_CHANNELS.BOT_START, () => engine!.start());
  ipcMain.handle(IPC_CHANNELS.BOT_PAUSE, () => engine!.pause());
  ipcMain.handle(IPC_CHANNELS.BOT_RESUME, () => engine!.resume());
  ipcMain.handle(IPC_CHANNELS.BOT_KILL, () => engine!.killAll());
  ipcMain.handle(IPC_CHANNELS.BOT_CYCLE_NOW, () => engine!.runCycleNow());
  ipcMain.handle(IPC_CHANNELS.BOT_CLOSE_POSITION, (_e, symbol: string) => {
    if (typeof symbol !== "string" || !symbol.trim()) {
      throw new Error("Invalid symbol");
    }
    return engine!.closeSinglePosition(symbol.trim().toUpperCase());
  });
  ipcMain.handle(IPC_CHANNELS.BOT_RESET_PAPER, () => engine!.resetPaperAccount());
  ipcMain.handle(IPC_CHANNELS.BOT_SAVE_SETTINGS, (_e, patch: Record<string, unknown>) =>
    engine!.saveSettings((patch ?? {}) as Parameters<DesktopEngineService["saveSettings"]>[0])
  );
  ipcMain.handle(
    IPC_CHANNELS.CLOUD_CONFIGURE,
    (_e, arg: { enabled: boolean; url: string; apiToken: string }) =>
      engine!.testAndSaveCloud(Boolean(arg?.enabled), String(arg?.url ?? ""), String(arg?.apiToken ?? ""))
  );
  ipcMain.handle(
    IPC_CHANNELS.AUTH_LOGIN,
    (_e, arg: { username: string; password: string; serverUrl?: string }) =>
      engine!.loginAccount({
        username: String(arg?.username ?? ""),
        password: String(arg?.password ?? ""),
        serverUrl: arg?.serverUrl ? String(arg.serverUrl) : undefined,
      })
  );
  ipcMain.handle(
    IPC_CHANNELS.AUTH_REGISTER,
    (
      _e,
      arg: {
        username: string;
        password: string;
        name?: string;
        initialCapital?: number;
        serverUrl?: string;
      }
    ) =>
      engine!.registerAccount({
        username: String(arg?.username ?? ""),
        password: String(arg?.password ?? ""),
        name: arg?.name ? String(arg.name) : undefined,
        initialCapital: arg?.initialCapital !== undefined ? Number(arg.initialCapital) : undefined,
        serverUrl: arg?.serverUrl ? String(arg.serverUrl) : undefined,
      })
  );
  ipcMain.handle(IPC_CHANNELS.AUTH_LOGOUT, () => engine!.logoutAccount());
  ipcMain.handle(IPC_CHANNELS.AUTH_USE_LOCAL, () => engine!.enterLocalOfflineMode());
  ipcMain.handle(IPC_CHANNELS.BOT_TEST_TELEGRAM, (_e, arg: { token: string; chatId: string }) =>
    engine!.testTelegram(String(arg?.token ?? ""), String(arg?.chatId ?? ""))
  );
  ipcMain.handle(
    IPC_CHANNELS.BOT_CHECK_MEXC_API,
    (_e, arg: { apiKey: string; apiSecret: string }) =>
      engine!.checkMexcApi(String(arg?.apiKey ?? ""), String(arg?.apiSecret ?? ""))
  );
  ipcMain.handle(IPC_CHANNELS.RESEARCH_FETCH_DATA, () => engine!.fetchHistoricalData());
  ipcMain.handle(IPC_CHANNELS.RESEARCH_RUN_BACKTEST, (_e, strategyName: string) =>
    engine!.runBacktest(String(strategyName || "turtle_4h_trend"))
  );

  ipcMain.handle(IPC_CHANNELS.BOT_EXPORT_CSV, async () => {
    const w = win();
    if (!w || !engine) return { ok: false, message: "Aplicação não inicializada." };
    try {
      const snap = engine.getSnapshot();
      const safeName = (snap.config.instanceName || "mexc-quant").replace(/[^a-zA-Z0-9_-]/g, "_");
      const res = await dialog.showSaveDialog(w, {
        title: "Exportar Histórico de Trades (CSV)",
        defaultPath: `${safeName}_trades_${new Date().toISOString().slice(0, 10)}.csv`,
        filters: [{ name: "CSV", extensions: ["csv"] }],
      });
      if (res.canceled || !res.filePath) {
        return { ok: false, message: "Exportação cancelada." };
      }
      const saved = await engine.exportCsvToPath(res.filePath);
      return { ok: true, filePath: saved, message: `CSV exportado para ${saved}` };
    } catch (err) {
      return { ok: false, message: `Erro ao exportar CSV: ${err instanceof Error ? err.message : String(err)}` };
    }
  });

  ipcMain.handle(IPC_CHANNELS.APP_OPEN_DATA_FOLDER, async () => {
    if (engine) await shell.openPath(engine.userDataDir);
  });

  ipcMain.handle(IPC_CHANNELS.UPDATER_GET_STATE, () => updater!.getState());
  ipcMain.handle(IPC_CHANNELS.UPDATER_CHECK, () => updater!.checkForUpdates({ silent: false }));
  ipcMain.handle(IPC_CHANNELS.UPDATER_INSTALL, () =>
    updater!.downloadAndInstall({
      isPackaged: app.isPackaged,
      execPath: process.execPath,
      onQuitForInstall: () => {
        isQuitting = true;
        app.quit();
      },
    })
  );
  ipcMain.handle(IPC_CHANNELS.UPDATER_OPEN_RELEASE, async () => {
    const targetUrl = updater?.getState().releaseUrl || `${GITHUB_REPO_URL}/releases`;
    if (targetUrl.startsWith("https://")) {
      await shell.openExternal(targetUrl);
    }
  });
}

const singleLock = app.requestSingleInstanceLock();
if (!singleLock && !isSmokeMode) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    } else {
      createWindow();
    }
  });

  app
    .whenReady()
    .then(() => {
      const userDataDir = path.join(app.getPath("userData"), "mexc-quant-data");
      const devFallbackCache = app.isPackaged ? undefined : path.join(process.cwd(), "data");

      const secretCodec = safeStorage.isEncryptionAvailable()
        ? {
            encrypt: (plain: string) => safeStorage.encryptString(plain).toString("base64"),
            decrypt: (cipherB64: string) =>
              safeStorage.decryptString(Buffer.from(cipherB64, "base64")),
          }
        : undefined;

      engine = new DesktopEngineService(userDataDir, devFallbackCache, secretCodec);
      engine.setCallbacks(
        (snap) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(IPC_CHANNELS.EVENT_BOT_UPDATE, snap);
          }
          rebuildTrayMenu?.();
        },
        (entry) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(IPC_CHANNELS.EVENT_BOT_LOG, entry);
          }
        }
      );

      updater = new DesktopUpdater(readAppVersion(), (updateState) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(IPC_CHANNELS.EVENT_UPDATER_CHANGED, updateState);
        }
      });

      registerIpcHandlers();
      createTray();
      createWindow();

      if (isPreviewUpdateMode) {
        updater.setPreviewAvailableState("1.9.0");
      } else if (!isSmokeMode) {
        updater.startAutoCheck();
      }

      // Only pull initial MEXC tickers locally when not in Cloud mode (Cloud mode polls remotely)
      const initial = engine.getSnapshot();
      if (initial.source !== "cloud") {
        void engine.runCycleNow().catch((err) => console.error("[INIT] runCycleNow error:", err));
      }
    })
    .catch((err) => {
      console.error("[MAIN] Startup error:", err);
      isQuitting = true;
      app.quit();
    });

  app.on("before-quit", () => {
    isQuitting = true;
    updater?.stopAutoCheck();
    engine?.shutdown();
  });

  app.on("window-all-closed", () => {
    if (isQuitting) app.quit();
  });
}
