const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  shell,
  ipcMain,
  nativeImage,
  utilityProcess,
} = require("electron");
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");

const PORT = Number(process.env.PORT || 3847);
const APP_ORIGIN = `http://127.0.0.1:${PORT}`;
const PROTOCOL = "playlist-sync";
const DAILY_HOUR_UTC = 4;

let mainWindow = null;
let tray = null;
let nextProcess = null;
let quitting = false;
let dailyTimer = null;
let localhostProxy = null;

function userData(...parts) {
  return path.join(app.getPath("userData"), ...parts);
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

function loadOrCreateSecrets() {
  const file = userData("secrets.json");
  const existing = readJson(file, null);
  if (existing?.TOKEN_ENCRYPTION_KEY && existing?.SESSION_SECRET) return existing;
  const secrets = {
    TOKEN_ENCRYPTION_KEY: crypto.randomBytes(32).toString("hex"),
    SESSION_SECRET: crypto.randomBytes(32).toString("hex"),
    CRON_SECRET: crypto.randomBytes(32).toString("hex"),
  };
  writeJson(file, secrets);
  return secrets;
}

function desktopEnv() {
  const secrets = loadOrCreateSecrets();
  const packaged = app.isPackaged;
  return {
    ...process.env,
    NODE_ENV: packaged ? "production" : process.env.NODE_ENV || "development",
    DESKTOP_APP: "1",
    DISABLE_APP_PIN: "1",
    PORT: String(PORT),
    HOSTNAME: "127.0.0.1",
    APP_URL: APP_ORIGIN,
    TIDAL_REDIRECT_URI: `http://localhost:${PORT}/api/auth/tidal/callback`,
    PLAYLIST_SYNC_DATA_DIR: userData("data"),
    PLAYLIST_SYNC_MIGRATIONS_DIR: packaged
      ? path.join(process.resourcesPath, "drizzle")
      : path.join(__dirname, "..", "drizzle"),
    TOKEN_ENCRYPTION_KEY: secrets.TOKEN_ENCRYPTION_KEY,
    SESSION_SECRET: secrets.SESSION_SECRET,
    CRON_SECRET: secrets.CRON_SECRET,
    DATABASE_URL: "",
  };
}

function findStandaloneDir() {
  const roots = [];
  if (app.isPackaged) roots.push(path.join(process.resourcesPath, "standalone"));
  roots.push(path.join(__dirname, "..", ".next", "standalone"));
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    if (fs.existsSync(path.join(root, "server.js"))) return root;
    const nested = path.join(root, "playlist-sync");
    if (fs.existsSync(path.join(nested, "server.js"))) return nested;
  }
  return null;
}

function startLocalhostAlias() {
  localhostProxy = http.createServer((req, res) => {
    const proxyReq = http.request(
      {
        hostname: "127.0.0.1",
        port: PORT,
        path: req.url,
        method: req.method,
        headers: req.headers,
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
        proxyRes.pipe(res);
      },
    );
    proxyReq.on("error", () => {
      res.statusCode = 502;
      res.end("localhost proxy error");
    });
    req.pipe(proxyReq);
  });
  localhostProxy.on("error", (err) => {
    console.warn("localhost alias:", err.message);
  });
  localhostProxy.listen(PORT, "::1");
}

function spawnNext() {
  const env = desktopEnv();
  fs.mkdirSync(env.PLAYLIST_SYNC_DATA_DIR, { recursive: true });

  if (!app.isPackaged) {
    nextProcess = spawn("npx", ["next", "dev", "-H", "127.0.0.1", "-p", String(PORT)], {
      cwd: path.join(__dirname, ".."),
      env,
      stdio: "inherit",
      shell: true,
    });
    return;
  }

  const standaloneDir = findStandaloneDir();
  if (!standaloneDir) {
    throw new Error("Standalone Next.js server is missing from the app bundle.");
  }
  const serverJs = path.join(standaloneDir, "server.js");
  // utilityProcess stays out of the Dock. Spawning the app binary as Node
  // shows a second bouncing icon named "exec".
  nextProcess = utilityProcess.fork(serverJs, [], {
    cwd: standaloneDir,
    env,
    stdio: "inherit",
    serviceName: "Playlist Sync Server",
    allowLoadingUnsignedLibraries: true,
  });
  nextProcess.on("exit", (code) => {
    if (!quitting) console.error("Next.js server exited", { code });
  });
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => {
    if (char === "&") return "&amp;";
    if (char === "<") return "&lt;";
    if (char === ">") return "&gt;";
    if (char === '"') return "&quot;";
    return "&#39;";
  });
}

function splashPage(message) {
  const safe = escapeHtml(message);
  return `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html>
<html lang="de">
<head>
  <meta charset="utf-8" />
  <title>Playlist Sync</title>
  <style>
    html, body { height: 100%; margin: 0; background: #05070a; color: #f2f4f7; font-family: system-ui, sans-serif; }
    body { display: grid; place-items: center; }
    .wrap { text-align: center; max-width: 28rem; padding: 2rem; }
    .logo { width: 56px; height: 56px; border-radius: 16px; margin: 0 auto 16px;
      background: linear-gradient(135deg, #1ed760, #00d4ff); }
    h1 { font-size: 1.4rem; margin: 0 0 8px; }
    p { color: #8b95a5; margin: 0; line-height: 1.45; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="logo"></div>
    <h1>Playlist Sync</h1>
    <p>${safe}</p>
  </div>
</body>
</html>`)}`;
}

async function waitForServer() {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${APP_ORIGIN}/api/health`, { cache: "no-store" });
      if (res.ok) return;
    } catch {
      // still booting
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error("Playlist Sync server did not start in time.");
}

function isOAuthUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.pathname.includes("/callback")) return false;
    if (
      parsed.hostname === "accounts.spotify.com" ||
      parsed.hostname === "login.tidal.com" ||
      parsed.hostname === "auth.tidal.com"
    ) {
      return true;
    }
    if (parsed.origin === APP_ORIGIN || parsed.hostname === "localhost") {
      return parsed.pathname === "/api/auth/spotify" || parsed.pathname === "/api/auth/tidal";
    }
  } catch {
    return false;
  }
  return false;
}

function showWindow() {
  if (!mainWindow) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createWindow() {
  const icon = trayIcon();
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 640,
    title: "Playlist Sync",
    backgroundColor: "#05070a",
    icon,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.loadURL(splashPage("Startet lokalen Server…"));

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });

  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (isOAuthUrl(url)) {
      event.preventDefault();
      shell.openExternal(url);
      return;
    }
    if (!url.startsWith(APP_ORIGIN) && !url.startsWith(`http://localhost:${PORT}`)) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });

  mainWindow.on("close", (event) => {
    if (quitting) return;
    event.preventDefault();
    mainWindow.hide();
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

function trayIcon() {
  const candidates = [
    path.join(__dirname, "tray.png"),
    path.join(__dirname, "icon.png"),
    app.isPackaged ? path.join(process.resourcesPath, "icon.png") : "",
  ].filter(Boolean);
  for (const file of candidates) {
    if (fs.existsSync(file)) {
      const image = nativeImage.createFromPath(file);
      if (!image.isEmpty()) return image.resize({ width: 32, height: 32 });
    }
  }
  return nativeImage.createEmpty();
}

function createTray() {
  tray = new Tray(trayIcon());
  tray.setToolTip("Playlist Sync");
  const menu = Menu.buildFromTemplate([
    { label: "Playlist Sync öffnen", click: () => showWindow() },
    { label: "Jetzt synchronisieren", click: () => runDailySync() },
    { type: "separator" },
    {
      label: "Beim Anmelden starten",
      type: "checkbox",
      checked: app.getLoginItemSettings().openAtLogin,
      click: (item) => setOpenAtLogin(item.checked),
    },
    { type: "separator" },
    {
      label: "Beenden",
      click: () => {
        quitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
  tray.on("click", () => showWindow());
}

function schedulePath() {
  return userData("schedule.json");
}

function utcStamp(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

async function runDailySync() {
  try {
    const res = await fetch(`${APP_ORIGIN}/api/pairs/sync-all`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (!res.ok) {
      console.error("Daily sync failed", res.status, await res.text());
      return false;
    }
    writeJson(schedulePath(), { lastDailyDate: utcStamp() });
    return true;
  } catch (err) {
    console.error("Daily sync error", err);
    return false;
  }
}

function maybeRunDailySync() {
  const now = new Date();
  // Only the 04:00 UTC hour — do not catch up the rest of the day on launch.
  if (now.getUTCHours() !== DAILY_HOUR_UTC) return;
  const state = readJson(schedulePath(), {});
  if (state.lastDailyDate === utcStamp(now)) return;
  void runDailySync();
}

function setOpenAtLogin(openAtLogin) {
  app.setLoginItemSettings({
    openAtLogin,
    openAsHidden: true,
  });
}

function registerProtocol() {
  if (process.defaultApp) {
    if (process.argv.length >= 2) {
      app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [path.resolve(process.argv[1])]);
    }
  } else {
    app.setAsDefaultProtocolClient(PROTOCOL);
  }
}

function focusFromProtocol() {
  showWindow();
  if (mainWindow) {
    void mainWindow.loadURL(`${APP_ORIGIN}/settings`);
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    const proto = argv.find((arg) => arg.startsWith(`${PROTOCOL}://`));
    if (proto) focusFromProtocol();
    else showWindow();
  });

  app.on("open-url", (event, url) => {
    event.preventDefault();
    if (url.startsWith(`${PROTOCOL}://`)) focusFromProtocol();
  });

  app.whenReady().then(async () => {
    registerProtocol();
    createWindow();
    createTray();
    spawnNext();
    startLocalhostAlias();
    try {
      await waitForServer();
      if (mainWindow) await mainWindow.loadURL(`${APP_ORIGIN}/dashboard`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (mainWindow) mainWindow.loadURL(splashPage(message));
      else console.error(message);
    }
    dailyTimer = setInterval(maybeRunDailySync, 60_000);
  });
}

ipcMain.handle("desktop:getOpenAtLogin", () => app.getLoginItemSettings().openAtLogin);
ipcMain.handle("desktop:setOpenAtLogin", (_event, value) => {
  setOpenAtLogin(Boolean(value));
  return app.getLoginItemSettings().openAtLogin;
});
ipcMain.handle("desktop:runDailyNow", () => runDailySync());

app.on("activate", () => showWindow());

app.on("before-quit", () => {
  quitting = true;
  if (dailyTimer) clearInterval(dailyTimer);
  if (localhostProxy) localhostProxy.close();
  if (nextProcess) nextProcess.kill();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin" && quitting) app.quit();
});
