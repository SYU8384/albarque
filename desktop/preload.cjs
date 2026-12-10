// The window's only bridge to the desktop shell: read and change the desktop
// settings, show the unread count on the app icon, and save a page
// that prints itself (the Diary's book) as a PDF. Runs sandboxed; the main process checks that each call comes from
// the app's own page.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("albarqueDesktop", {
  getSettings: () => ipcRenderer.invoke("albarque:settings:get"),
  setSettings: (patch) => ipcRenderer.invoke("albarque:settings:set", patch),
  checkForUpdates: () => ipcRenderer.invoke("albarque:updates:check"),
  installUpdate: () => ipcRenderer.invoke("albarque:updates:install"),
  openDataFolder: () => ipcRenderer.invoke("albarque:data-folder:open"),
  setUnreadBadge: (count) => ipcRenderer.invoke("albarque:badge:set", count),
  savePdf: (request) => ipcRenderer.invoke("albarque:pdf:save", request)
});
