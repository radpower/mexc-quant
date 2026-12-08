import { contextBridge, ipcRenderer } from "electron";

export interface WindowControlsApi {
  minimize: () => Promise<void>;
  maximize: () => Promise<void>;
  close: () => Promise<void>;
  isMaximized: () => Promise<boolean>;
}

export interface DesktopApi {
  window: WindowControlsApi;
  getSnapshot: () => Promise<unknown>;
  startBot: () => Promise<unknown>;
  pauseBot: () => Promise<unknown>;
  resumeBot: () => Promise<unknown>;
  killBot: () => Promise<unknown>;
  runCycleNow: () => Promise<unknown>;
  closeSinglePosition: (symbol: string) => Promise<unknown>;
  resetPaperAccount: () => Promise<unknown>;
  saveSettings: (patch: Record<string, unknown>) => Promise<unknown>;
  configureCloud: (
    enabled: boolean,
    url: string,
    apiToken: string
  ) => Promise<{ ok: boolean; message: string; snapshot: unknown }>;
  authLogin: (params: {
    username: string;
    password: string;
    serverUrl?: string;
  }) => Promise<{ ok: boolean; message: string; snapshot: unknown }>;
  authRegister: (params: {
    username: string;
    password: string;
    name?: string;
    initialCapital?: number;
    serverUrl?: string;
  }) => Promise<{ ok: boolean; message: string; snapshot: unknown }>;
  authLogout: () => Promise<unknown>;
  authUseLocal: () => Promise<unknown>;
  testTelegram: (token: string, chatId: string) => Promise<{ ok: boolean; message: string }>;
  checkMexcApi: (apiKey: string, apiSecret: string) => Promise<unknown>;
  fetchHistoricalData: () => Promise<{ ok: boolean; message: string; summary?: unknown }>;
  runBacktest: (strategyName: string) => Promise<unknown>;
  exportCsv: () => Promise<{ ok: boolean; filePath?: string; message: string }>;
  openDataFolder: () => Promise<void>;
  getUpdateState: () => Promise<unknown>;
  checkForUpdates: () => Promise<unknown>;
  installUpdate: () => Promise<{ ok: boolean; message: string }>;
  openReleasePage: () => Promise<void>;
  onUpdate: (cb: (payload: unknown) => void) => () => void;
  onLog: (cb: (entry: { time: string; level: string; text: string }) => void) => () => void;
  onUpdateState: (cb: (state: unknown) => void) => () => void;
}

const api: DesktopApi = {
  window: {
    minimize: () => ipcRenderer.invoke("win:minimize"),
    maximize: () => ipcRenderer.invoke("win:maximize"),
    close: () => ipcRenderer.invoke("win:close"),
    isMaximized: () => ipcRenderer.invoke("win:isMaximized"),
  },
  getSnapshot: () => ipcRenderer.invoke("bot:snapshot"),
  startBot: () => ipcRenderer.invoke("bot:start"),
  pauseBot: () => ipcRenderer.invoke("bot:pause"),
  resumeBot: () => ipcRenderer.invoke("bot:resume"),
  killBot: () => ipcRenderer.invoke("bot:kill"),
  runCycleNow: () => ipcRenderer.invoke("bot:cycleNow"),
  closeSinglePosition: (symbol) => ipcRenderer.invoke("bot:closePosition", symbol),
  resetPaperAccount: () => ipcRenderer.invoke("bot:resetPaper"),
  saveSettings: (patch) => ipcRenderer.invoke("bot:saveSettings", patch),
  configureCloud: (enabled, url, apiToken) =>
    ipcRenderer.invoke("cloud:configure", { enabled, url, apiToken }),
  authLogin: (params) => ipcRenderer.invoke("auth:login", params),
  authRegister: (params) => ipcRenderer.invoke("auth:register", params),
  authLogout: () => ipcRenderer.invoke("auth:logout"),
  authUseLocal: () => ipcRenderer.invoke("auth:useLocal"),
  testTelegram: (token, chatId) => ipcRenderer.invoke("bot:testTelegram", { token, chatId }),
  checkMexcApi: (apiKey, apiSecret) => ipcRenderer.invoke("bot:checkMexcApi", { apiKey, apiSecret }),
  fetchHistoricalData: () => ipcRenderer.invoke("research:fetchData"),
  runBacktest: (strategyName) => ipcRenderer.invoke("research:runBacktest", strategyName),
  exportCsv: () => ipcRenderer.invoke("bot:exportCsv"),
  openDataFolder: () => ipcRenderer.invoke("app:openDataFolder"),
  getUpdateState: () => ipcRenderer.invoke("updater:getState"),
  checkForUpdates: () => ipcRenderer.invoke("updater:check"),
  installUpdate: () => ipcRenderer.invoke("updater:install"),
  openReleasePage: () => ipcRenderer.invoke("updater:openReleasePage"),
  onUpdate: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload);
    ipcRenderer.on("bot:update", handler);
    return () => ipcRenderer.removeListener("bot:update", handler);
  },
  onLog: (callback) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      entry: { time: string; level: string; text: string }
    ) => callback(entry);
    ipcRenderer.on("bot:log", handler);
    return () => ipcRenderer.removeListener("bot:log", handler);
  },
  onUpdateState: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, state: unknown) => callback(state);
    ipcRenderer.on("updater:changed", handler);
    return () => ipcRenderer.removeListener("updater:changed", handler);
  },
};

contextBridge.exposeInMainWorld("quantApi", api);
