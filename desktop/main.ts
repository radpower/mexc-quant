import fs from "node:fs";
import path from "node:path";
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, shell, Tray } from "electron";
import { DesktopEngineService } from "./engineService.ts";
import { DesktopUpdater, GITHUB_REPO_URL } from "./updater.ts";

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let engine: DesktopEngineService | null = null;
let updater: DesktopUpdater | null = null;
let isQuitting = false;

const isSmokeMode = process.argv.includes("--smoke-screenshot");
const isPreviewUpdateMode = process.argv.includes("--preview-update");
const smokeArgIdx = process.argv.indexOf("--smoke-screenshot");
const smokeOutputPath =
  smokeArgIdx >= 0 && process.argv[smokeArgIdx + 1] ? process.argv[smokeArgIdx + 1]! : "";

function resolveAssetPath(...segments: string[]): string {
  // Works both in development (`dist-desktop/`) and packaged ASAR (`resources/app.asar/dist-desktop/`)
  const base = app.isPackaged ? path.join(process.resourcesPath, "app.asar") : process.cwd();
  const candidate = path.join(base, ...segments);
  if (fs.existsSync(candidate)) return candidate;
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
    // Fallback to Electron's app.getVersion()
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

  const rebuildMenu = () => {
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
          mainWindow?.show();
          mainWindow?.focus();
        },
      },
      {
        label: snap?.running && !snap.stats.paused ? "Pausar Entradas" : "Iniciar / Retomar Bot",
        click: () => {
          if (!engine) return;
          const cur = engine.getSnapshot();
          if (cur.running && !cur.stats.paused) engine.pause();
          else engine.resume();
          rebuildMenu();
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
    tray?.setContextMenu(menu);
  };

  rebuildMenu();
  tray.on("double-click", () => {
    mainWindow?.show();
    mainWindow?.focus();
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
      sandbox: false,
    },
  });

  mainWindow.once("ready-to-show", () => {
    mainWindow?.show();
    if (isSmokeMode && smokeOutputPath && mainWindow) {
      setTimeout(async () => {
        try {
          if (!mainWindow) return;
          const img = await mainWindow.webContents.capturePage();
          fs.mkdirSync(path.dirname(smokeOutputPath), { recursive: true });
          fs.writeFileSync(smokeOutputPath, img.toPNG());
          console.log("SMOKE_SCREENSHOT_SAVED:", smokeOutputPath);
        } finally {
          isQuitting = true;
          app.quit();
        }
      }, 3200);
    }
  });

  mainWindow.on("close", (event) => {
    const snap = engine?.getSnapshot();
    if (!isQuitting && snap?.source !== "cloud" && snap?.running) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  void mainWindow.loadFile(indexPath);
}

function registerIpcHandlers(): void {
  ipcMain.handle("win:minimize", () => mainWindow?.minimize());
  ipcMain.handle("win:maximize", () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.handle("win:isMaximized", () => mainWindow?.isMaximized() ?? false);
  ipcMain.handle("win:close", () => {
    const snap = engine?.getSnapshot();
    if (snap?.source !== "cloud" && snap?.running && !isSmokeMode) {
      mainWindow?.hide();
    } else {
      isQuitting = true;
      app.quit();
    }
  });

  ipcMain.handle("bot:snapshot", () => engine!.getSnapshot());
  ipcMain.handle("bot:start", () => engine!.start());
  ipcMain.handle("bot:pause", () => engine!.pause());
  ipcMain.handle("bot:resume", () => engine!.resume());
  ipcMain.handle("bot:kill", () => engine!.killAll());
  ipcMain.handle("bot:cycleNow", () => engine!.runCycleNow());
  ipcMain.handle("bot:closePosition", (_e, symbol: string) => engine!.closeSinglePosition(symbol));
  ipcMain.handle("bot:resetPaper", () => engine!.resetPaperAccount());
  ipcMain.handle("bot:saveSettings", (_e, patch: Record<string, unknown>) =>
    engine!.saveSettings(patch as Parameters<DesktopEngineService["saveSettings"]>[0])
  );
  ipcMain.handle(
    "cloud:configure",
    (_e, arg: { enabled: boolean; url: string; apiToken: string }) =>
      engine!.testAndSaveCloud(arg.enabled, arg.url, arg.apiToken)
  );
  ipcMain.handle(
    "auth:login",
    (_e, arg: { username: string; password: string; serverUrl?: string }) =>
      engine!.loginAccount(arg)
  );
  ipcMain.handle(
    "auth:register",
    (
      _e,
      arg: {
        username: string;
        password: string;
        name?: string;
        initialCapital?: number;
        serverUrl?: string;
      }
    ) => engine!.registerAccount(arg)
  );
  ipcMain.handle("auth:logout", () => engine!.logoutAccount());
  ipcMain.handle("auth:useLocal", () => engine!.enterLocalOfflineMode());
  ipcMain.handle("bot:testTelegram", (_e, arg: { token: string; chatId: string }) =>
    engine!.testTelegram(arg.token, arg.chatId)
  );
  ipcMain.handle("bot:checkMexcApi", (_e, arg: { apiKey: string; apiSecret: string }) =>
    engine!.checkMexcApi(arg.apiKey, arg.apiSecret)
  );
  ipcMain.handle("research:fetchData", () => engine!.fetchHistoricalData());
  ipcMain.handle("research:runBacktest", (_e, strategyName: string) =>
    engine!.runBacktest(strategyName)
  );

  ipcMain.handle("bot:exportCsv", async () => {
    if (!mainWindow || !engine) return { ok: false, message: "Aplicação não inicializada." };
    const snap = engine.getSnapshot();
    const res = await dialog.showSaveDialog(mainWindow, {
      title: "Exportar Histórico de Trades (CSV)",
      defaultPath: `${snap.config.instanceName}_trades_${new Date().toISOString().slice(0, 10)}.csv`,
      filters: [{ name: "CSV", extensions: ["csv"] }],
    });
    if (res.canceled || !res.filePath) {
      return { ok: false, message: "Exportação cancelada." };
    }
    const saved = await engine.exportCsvToPath(res.filePath);
    return { ok: true, filePath: saved, message: `CSV exportado para ${saved}` };
  });

  ipcMain.handle("app:openDataFolder", async () => {
    if (engine) await shell.openPath(engine.userDataDir);
  });

  ipcMain.handle("updater:getState", () => updater!.getState());
  ipcMain.handle("updater:check", () => updater!.checkForUpdates({ silent: false }));
  ipcMain.handle("updater:install", () =>
    updater!.downloadAndInstall({
      isPackaged: app.isPackaged,
      execPath: process.execPath,
      onQuitForInstall: () => {
        isQuitting = true;
        app.quit();
      },
    })
  );
  ipcMain.handle("updater:openReleasePage", async () => {
    const targetUrl = updater?.getState().releaseUrl || `${GITHUB_REPO_URL}/releases`;
    await shell.openExternal(targetUrl);
  });
}

const singleLock = app.requestSingleInstanceLock();
if (!singleLock && !isSmokeMode) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    const userDataDir = path.join(app.getPath("userData"), "mexc-quant-data");
    const devFallbackCache = app.isPackaged ? undefined : path.join(process.cwd(), "data");

    engine = new DesktopEngineService(userDataDir, devFallbackCache);
    engine.setCallbacks(
      (snap) => mainWindow?.webContents.send("bot:update", snap),
      (entry) => mainWindow?.webContents.send("bot:log", entry)
    );

    updater = new DesktopUpdater(readAppVersion(), (updateState) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("updater:changed", updateState);
      }
    });

    registerIpcHandlers();
    createTray();
    createWindow();

    if (isPreviewUpdateMode) {
      updater.setPreviewAvailableState("1.3.0");
    } else if (!isSmokeMode) {
      updater.startAutoCheck();
    }

    // Immediately pull live MEXC prices on launch so market cards populate right away
    void engine.runCycleNow();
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
