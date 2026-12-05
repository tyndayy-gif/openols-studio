const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const net = require('net');
const { spawn } = require('child_process');

let mainWindow = null;
let backendProcess = null;
let activeBackendPort = 18765;

function checkOpenOlsReady(port) {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${port}/api/health`, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        resolve(false);
        return;
      }
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        raw += chunk;
      });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(raw);
          resolve(Boolean(parsed && typeof parsed.engine === 'string' && parsed.engine.includes('OpenOLS')));
        } catch {
          resolve(false);
        }
      });
    });
    req.on('error', () => resolve(false));
    req.setTimeout(900, () => {
      req.destroy();
      resolve(false);
    });
  });
}

function isTcpPortFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => {
      srv.close(() => resolve(true));
    });
    srv.listen(port, '127.0.0.1');
  });
}

function findEphemeralFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 18765;
      srv.close(() => resolve(port));
    });
  });
}

async function ensureBackendStarted() {
  if (await checkOpenOlsReady(activeBackendPort)) {
    return activeBackendPort;
  }

  if (!(await isTcpPortFree(activeBackendPort))) {
    activeBackendPort = await findEphemeralFreePort();
  }

  const packagedBackendExe = path.join(
    process.resourcesPath || '',
    'backend',
    'openols_backend',
    'openols_backend.exe'
  );
  const localBuiltBackendExe = path.resolve(
    __dirname,
    '..',
    '..',
    'backend',
    'dist',
    'openols_backend',
    'openols_backend.exe'
  );

  if (fs.existsSync(packagedBackendExe)) {
    backendProcess = spawn(
      packagedBackendExe,
      ['--host', '127.0.0.1', '--port', String(activeBackendPort)],
      {
        cwd: path.dirname(packagedBackendExe),
        stdio: 'ignore',
        windowsHide: true,
      }
    );
  } else if (fs.existsSync(localBuiltBackendExe)) {
    backendProcess = spawn(
      localBuiltBackendExe,
      ['--host', '127.0.0.1', '--port', String(activeBackendPort)],
      {
        cwd: path.dirname(localBuiltBackendExe),
        stdio: 'ignore',
        windowsHide: true,
      }
    );
  } else {
    const backendDir = path.resolve(__dirname, '..', '..', 'backend');
    const venvPythonWin = path.join(backendDir, '.venv', 'Scripts', 'python.exe');
    const pythonExe = fs.existsSync(venvPythonWin) ? venvPythonWin : 'python';

    backendProcess = spawn(
      pythonExe,
      ['-m', 'uvicorn', 'openols.main:app', '--host', '127.0.0.1', '--port', String(activeBackendPort)],
      {
        cwd: backendDir,
        env: { ...process.env, PYTHONPATH: backendDir },
        stdio: 'ignore',
        windowsHide: true,
      }
    );
  }

  for (let attempt = 0; attempt < 50; attempt++) {
    if (await checkOpenOlsReady(activeBackendPort)) {
      return activeBackendPort;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return activeBackendPort;
}

async function createWindow() {
  const port = await ensureBackendStarted();

  mainWindow = new BrowserWindow({
    width: 1580,
    height: 940,
    minWidth: 1180,
    minHeight: 720,
    backgroundColor: '#0b0f17',
    title: 'OpenOLS Studio — Universal ECU Calibration Suite',
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  const devUrl = `http://127.0.0.1:5173/?apiPort=${port}`;
  const distIndex = path.join(__dirname, '..', 'dist', 'index.html');

  const isDevReachable = await new Promise((resolve) => {
    const req = http.get('http://127.0.0.1:5173', (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(500, () => {
      req.destroy();
      resolve(false);
    });
  });

  if (isDevReachable) {
    await mainWindow.loadURL(devUrl);
  } else if (fs.existsSync(distIndex)) {
    await mainWindow.loadFile(distIndex, { query: { apiPort: String(port) } });
  } else {
    await mainWindow.loadURL(devUrl);
  }
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (backendProcess) {
    backendProcess.kill();
    backendProcess = null;
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  if (backendProcess) {
    backendProcess.kill();
    backendProcess = null;
  }
});
