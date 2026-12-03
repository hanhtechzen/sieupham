const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { spawn } = require('child_process');

let mainWindow = null;
let serverProcess = null;

const SERVER_PORT = Number(process.env.PORT || 3847);
const SERVER_URL = `http://127.0.0.1:${SERVER_PORT}`;

function checkServerAlive() {
  return new Promise((resolve) => {
    const req = http.get(`${SERVER_URL}/api/health`, { timeout: 1200 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitForServer(maxMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    if (await checkServerAlive()) return true;
    await new Promise((r) => setTimeout(r, 350));
  }
  return false;
}

async function ensureBackendRunning() {
  if (await checkServerAlive()) return;
  const serverPath = path.join(__dirname, '..', 'server', 'index.js');
  const bundledNode = path.join(__dirname, '..', '.tools', 'node-v22.14.0-win-x64', 'node.exe');
  const useBundled = fs.existsSync(bundledNode);

  // Installed builds: the app folder may be read-only (Program Files) and is replaced on update,
  // so settings, queues and caches live in the per-user data folder instead.
  const dataEnv = app.isPackaged && !process.env.STUDIO_DATA_DIR
    ? { STUDIO_DATA_DIR: path.join(app.getPath('userData'), 'data') }
    : {};

  serverProcess = spawn(useBundled ? bundledNode : process.execPath, [serverPath], {
    // The build ships unpacked (asar: false), so this is a real directory in both dev and installed builds.
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      ...(useBundled ? {} : { ELECTRON_RUN_AS_NODE: '1' }),
      ...dataEnv,
      PORT: String(SERVER_PORT),
    },
    windowsHide: true,
    // IPC channel lets us ask the server to persist its job queues before we close.
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  await waitForServer(15000);
}

function stopBackendGracefully(timeoutMs = 2500) {
  return new Promise((resolve) => {
    const proc = serverProcess;
    serverProcess = null;
    if (!proc || proc.exitCode !== null) return resolve();
    const force = setTimeout(() => {
      try { proc.kill(); } catch { /* ignore */ }
      resolve();
    }, timeoutMs);
    proc.once('exit', () => {
      clearTimeout(force);
      resolve();
    });
    try {
      proc.send('shutdown');
    } catch {
      clearTimeout(force);
      try { proc.kill(); } catch { /* ignore */ }
      resolve();
    }
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1120,
    minHeight: 700,
    backgroundColor: '#0b0e14',
    title: 'N3ON Studio v2.0',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadURL(SERVER_URL);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

ipcMain.handle('studio:select-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || !result.filePaths.length) return null;
  return result.filePaths[0];
});

ipcMain.handle('studio:open-path', async (_event, targetPath) => {
  if (!targetPath) return false;
  // URLs (e.g. Google OAuth consent) must open in the user's real browser.
  if (/^https?:\/\//i.test(String(targetPath))) {
    await shell.openExternal(String(targetPath));
    return true;
  }
  await shell.openPath(targetPath);
  return true;
});

app.whenReady().then(async () => {
  await ensureBackendRunning();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', async () => {
  await stopBackendGracefully();
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', (event) => {
  if (!serverProcess) return;
  event.preventDefault();
  stopBackendGracefully().then(() => app.quit());
});
