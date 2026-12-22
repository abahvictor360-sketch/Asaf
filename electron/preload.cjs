const { contextBridge, ipcRenderer } = require('electron')

// Preload scripts also run in the preview iframe's process; only the app itself gets the bridge.
if (window.top === window && location.protocol === 'asaf:') {
  contextBridge.exposeInMainWorld('asafDesktop', {
    loadSecrets: () => ipcRenderer.invoke('secrets:load'),
    saveSecrets: (json) => ipcRenderer.invoke('secrets:save', json),
    ws: (method, ...args) => ipcRenderer.invoke('ws', method, ...args),
    onWs: (fn) => {
      const listen = (_e, event) => fn(event)
      ipcRenderer.on('ws:event', listen)
      return () => ipcRenderer.off('ws:event', listen)
    },
  })
}
