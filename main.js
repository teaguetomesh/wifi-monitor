const path = require("node:path");
const { app, BrowserWindow, ipcMain } = require("electron");
const { getWifiSnapshot } = require("./src/wifi/wifi-service");

async function createWindow() {
  const window = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 1100,
    minHeight: 760,
    backgroundColor: "#ece6d8",
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  let shown = false;
  const showWindow = () => {
    if (!shown && !window.isDestroyed()) {
      shown = true;
      window.show();
    }
  };

  window.once("ready-to-show", showWindow);
  window.setMenuBarVisibility(false);
  window.webContents.on("did-fail-load", (_event, errorCode, errorDescription) => {
    console.error(`Window failed to load (${errorCode}): ${errorDescription}`);
    showWindow();
  });
  await window.loadFile(path.join(__dirname, "index.html"));
  showWindow();
}

ipcMain.handle("wifi:getSnapshot", async () => getWifiSnapshot());

app.whenReady().then(async () => {
  await createWindow();

  app.on("activate", async () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      await createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
