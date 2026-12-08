import { contextBridge, ipcRenderer } from "electron";
import {
  IPC_CHANNELS,
  type DesktopSnapshot,
  type LogEntry,
  type QuantWindowApi,
  type UpdateState,
} from "./ipcTypes.ts";

const api: QuantWindowApi = {
  window: {
    minimize: () => ipcRenderer.invoke(IPC_CHANNELS.WIN_MINIMIZE),
    maximize: () => ipcRenderer.invoke(IPC_CHANNELS.WIN_MAXIMIZE),
    close: () => ipcRenderer.invoke(IPC_CHANNELS.WIN_CLOSE),
    isMaximized: () => ipcRenderer.invoke(IPC_CHANNELS.WIN_IS_MAXIMIZED),
  },
  getSnapshot: () => ipcRenderer.invoke(IPC_CHANNELS.BOT_SNAPSHOT),
  startBot: () => ipcRenderer.invoke(IPC_CHANNELS.BOT_START),
  pauseBot: () => ipcRenderer.invoke(IPC_CHANNELS.BOT_PAUSE),
  resumeBot: () => ipcRenderer.invoke(IPC_CHANNELS.BOT_RESUME),
  killBot: () => ipcRenderer.invoke(IPC_CHANNELS.BOT_KILL),
  runCycleNow: () => ipcRenderer.invoke(IPC_CHANNELS.BOT_CYCLE_NOW),
  closeSinglePosition: (symbol) => ipcRenderer.invoke(IPC_CHANNELS.BOT_CLOSE_POSITION, symbol),
  resetPaperAccount: () => ipcRenderer.invoke(IPC_CHANNELS.BOT_RESET_PAPER),
  saveSettings: (patch) => ipcRenderer.invoke(IPC_CHANNELS.BOT_SAVE_SETTINGS, patch),
  configureCloud: (enabled, url, apiToken) =>
    ipcRenderer.invoke(IPC_CHANNELS.CLOUD_CONFIGURE, { enabled, url, apiToken }),
  authLogin: (params) => ipcRenderer.invoke(IPC_CHANNELS.AUTH_LOGIN, params),
  authRegister: (params) => ipcRenderer.invoke(IPC_CHANNELS.AUTH_REGISTER, params),
  authLogout: () => ipcRenderer.invoke(IPC_CHANNELS.AUTH_LOGOUT),
  authUseLocal: () => ipcRenderer.invoke(IPC_CHANNELS.AUTH_USE_LOCAL),
  testTelegram: (token, chatId) =>
    ipcRenderer.invoke(IPC_CHANNELS.BOT_TEST_TELEGRAM, { token, chatId }),
  checkMexcApi: (apiKey, apiSecret) =>
    ipcRenderer.invoke(IPC_CHANNELS.BOT_CHECK_MEXC_API, { apiKey, apiSecret }),
  fetchHistoricalData: () => ipcRenderer.invoke(IPC_CHANNELS.RESEARCH_FETCH_DATA),
  runBacktest: (strategyName) => ipcRenderer.invoke(IPC_CHANNELS.RESEARCH_RUN_BACKTEST, strategyName),
  exportCsv: () => ipcRenderer.invoke(IPC_CHANNELS.BOT_EXPORT_CSV),
  openDataFolder: () => ipcRenderer.invoke(IPC_CHANNELS.APP_OPEN_DATA_FOLDER),
  getUpdateState: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATER_GET_STATE),
  checkForUpdates: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATER_CHECK),
  installUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATER_INSTALL),
  openReleasePage: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATER_OPEN_RELEASE),
  onUpdate: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: DesktopSnapshot) =>
      callback(payload);
    ipcRenderer.on(IPC_CHANNELS.EVENT_BOT_UPDATE, handler);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.EVENT_BOT_UPDATE, handler);
  },
  onLog: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, entry: LogEntry) => callback(entry);
    ipcRenderer.on(IPC_CHANNELS.EVENT_BOT_LOG, handler);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.EVENT_BOT_LOG, handler);
  },
  onUpdateState: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, state: UpdateState) => callback(state);
    ipcRenderer.on(IPC_CHANNELS.EVENT_UPDATER_CHANGED, handler);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.EVENT_UPDATER_CHANGED, handler);
  },
};

contextBridge.exposeInMainWorld("quantApi", api);
