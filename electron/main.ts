import path from 'node:path';

import { app, BrowserWindow, ipcMain } from 'electron';

import { StudioService } from './services/studio.js';

let mainWindow: BrowserWindow | null = null;
let studio: StudioService;

function getAppRoot(): string {
  return app.getAppPath();
}

function getBundledBrowsersPath(): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'playwright-browsers');
  }

  return path.join(getAppRoot(), 'playwright-browsers');
}

async function createWindow(): Promise<void> {
  const iconPath = path.join(getAppRoot(), 'electron', 'assets', 'electron_logo.png');
  const windowBackground = '#f2ecdf';

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1120,
    minHeight: 760,
    backgroundColor: windowBackground,
    title: 'Play with Electron',
    icon: iconPath,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    titleBarOverlay:
      process.platform === 'darwin'
        ? false
        : {
            color: windowBackground,
            symbolColor: '#334155',
            height: 36,
          },
    webPreferences: {
      preload: path.join(getAppRoot(), 'electron', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    await mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    await mainWindow.loadFile(path.join(getAppRoot(), 'dist', 'index.html'));
  }
}

app.whenReady().then(async () => {
  const iconPath = path.join(getAppRoot(), 'electron', 'assets', 'electron_logo.png');
  if (process.platform === 'darwin' && app.dock) {
    app.dock.setIcon(iconPath);
  }

  studio = new StudioService({
    appRoot: getAppRoot(),
    browsersPath: getBundledBrowsersPath(),
    dataDir: path.join(app.getPath('userData'), 'studio-data'),
    emit: (event) => {
      mainWindow?.webContents.send('studio:event', event);
    },
  });

  await studio.init();
  registerIpc();
  await createWindow();

  app.on('activate', async () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      await createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

function registerIpc(): void {
  ipcMain.handle('studio:bootstrap', () => studio.getBootstrapPayload());
  ipcMain.handle('studio:update-llm-settings', (_event, request) => studio.updateLlmSettings(request));
  ipcMain.handle('studio:update-browser-preference', (_event, request) => studio.updateBrowserPreference(request));
  ipcMain.handle('studio:create-session', () => studio.createSession());
  ipcMain.handle('studio:set-active-session', (_event, sessionId: string) => studio.setActiveSession(sessionId));
  ipcMain.handle('studio:update-session-title', (_event, request) => studio.updateSessionTitle(request));
  ipcMain.handle('studio:update-mode', (_event, request) => studio.updateMode(request));
  ipcMain.handle('studio:update-target-url', (_event, request) => studio.updateTargetUrl(request));
  ipcMain.handle('studio:send-message', (_event, request) => studio.sendMessage(request));
  ipcMain.handle('studio:open-preview', (_event, request) => studio.openPreview(request));
  ipcMain.handle('studio:start-recording', (_event, request) => studio.startRecording(request));
  ipcMain.handle('studio:stop-recording', (_event, sessionId: string) => studio.stopRecording(sessionId));
  ipcMain.handle('studio:import-recording', (_event, sessionId: string) => studio.importRecording(sessionId));
  ipcMain.handle('studio:troubleshoot-latest-failure', (_event, sessionId: string) => studio.troubleshootLatestFailure(sessionId));
  ipcMain.handle('studio:run-test', (_event, request) => studio.runTest(request));
  ipcMain.handle('studio:stop-test', (_event, sessionId: string) => studio.stopTest(sessionId));
  ipcMain.handle('studio:delete-draft', (_event, sessionId: string) => studio.deleteDraft(sessionId));
  ipcMain.handle('studio:delete-session', (_event, sessionId: string) => studio.deleteSession(sessionId));
  ipcMain.handle('studio:open-path', (_event, targetPath: string) => studio.openPath(targetPath));
}
