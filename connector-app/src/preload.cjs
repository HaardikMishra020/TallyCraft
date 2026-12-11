// The only bridge between the window's page and the app. The page gets these few calls and nothing else.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('connector', {
  view: () => ipcRenderer.invoke('view'),
  paste: () => ipcRenderer.invoke('paste'),
  pair: (key) => ipcRenderer.invoke('pair', String(key)),
  unpair: () => ipcRenderer.invoke('unpair'),
  reconnect: () => ipcRenderer.invoke('reconnect'),
  startWithWindows: (on) => ipcRenderer.invoke('start-with-windows', on === true),
  openSite: () => ipcRenderer.invoke('open-site'),
  setPort: (port) => ipcRenderer.invoke('set-port', Number(port)),
  setSite: (site) => ipcRenderer.invoke('set-site', String(site)),
  checkTally: () => ipcRenderer.invoke('check-tally'),
  onView: (fn) => { ipcRenderer.on('view', (_e, v) => fn(v)); },
});
