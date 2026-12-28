const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('workbench', {
  command: (request) => ipcRenderer.send('command', request),
  account: (op, input) => ipcRenderer.invoke('account', op, input),
  subscribe: (callback) => {
    const listener = (_, msg) => callback(msg)
    ipcRenderer.on('projection', listener)
    return () => ipcRenderer.removeListener('projection', listener)
  },
})
