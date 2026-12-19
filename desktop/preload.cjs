const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("playlistSyncDesktop", {
  isDesktop: true,
  getOpenAtLogin: () => ipcRenderer.invoke("desktop:getOpenAtLogin"),
  setOpenAtLogin: (value) => ipcRenderer.invoke("desktop:setOpenAtLogin", value),
  runDailyNow: () => ipcRenderer.invoke("desktop:runDailyNow"),
});
