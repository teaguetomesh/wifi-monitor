const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("wifiMonitor", {
  getSnapshot: () => ipcRenderer.invoke("wifi:getSnapshot")
});
