// macOS shell for the assistant. It does not bundle the app: it opens the
// deployed web app, so the Mac and web versions are always the same thing.
//
// The address comes from the APP_URL environment variable, or from
// electron/config.json ({ "appUrl": "https://..." }) in a packaged build.
const { app, BrowserWindow, Tray, Menu, globalShortcut, nativeImage, shell, session } = require("electron");
const path = require("path");
const fs = require("fs");

function resolveAppUrl() {
  if (process.env.APP_URL) return process.env.APP_URL;
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, "config.json"), "utf8"));
    if (cfg.appUrl) return cfg.appUrl;
  } catch {
    // no config file
  }
  return "http://localhost:3000";
}

const APP_URL = resolveAppUrl();
const APP_ORIGIN = new URL(APP_URL).origin;
// Google sign-in runs inside the window, so these must be allowed to load.
const AUTH_HOSTS = ["accounts.google.com", "accounts.youtube.com"];

let mainWindow = null;
let tray = null;
let quitting = false;

function isAllowed(url) {
  try {
    const u = new URL(url);
    return u.origin === APP_ORIGIN || AUTH_HOSTS.includes(u.hostname);
  } catch {
    return false;
  }
}

function showWindow() {
  if (!mainWindow) return createWindow();
  mainWindow.show();
  mainWindow.focus();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    backgroundColor: "#faf9f7",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.loadURL(APP_URL);

  // Anything that is not the app or Google sign-in opens in the real browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!isAllowed(url)) {
      event.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });

  // Closing the window keeps the assistant running in the menu bar.
  mainWindow.on("close", (event) => {
    if (!quitting && process.platform === "darwin") {
      event.preventDefault();
      mainWindow.hide();
    }
  });
  mainWindow.on("closed", () => { mainWindow = null; });
}

function createTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, "tray-icon.png"));
  if (icon.isEmpty()) return;
  tray = new Tray(icon.resize({ width: 18, height: 18 }));
  tray.setToolTip("Personal Assistant");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Open Assistant", click: showWindow },
      { type: "separator" },
      { label: "Quit", click: () => { quitting = true; app.quit(); } },
    ])
  );
}

app.whenReady().then(() => {
  // Google refuses sign-in from user agents that identify as an embedded
  // browser, so present as the Chrome that Electron is built on.
  app.userAgentFallback = app.userAgentFallback
    .replace(/\sElectron\/\S+/, "")
    .replace(new RegExp(`\\s${app.getName()}/\\S+`), "");

  // Only the app itself may use the microphone.
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const fromApp = new URL(webContents.getURL()).origin === APP_ORIGIN;
    callback(fromApp && permission === "media");
  });

  createWindow();
  createTray();
  globalShortcut.register("CommandOrControl+Shift+A", showWindow);
});

app.on("before-quit", () => { quitting = true; });
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
app.on("activate", showWindow);
app.on("will-quit", () => globalShortcut.unregisterAll());
