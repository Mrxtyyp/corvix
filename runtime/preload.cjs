const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('workbench', {
  platform: process.platform,
  onTerminal: callback => {
    const listener = (_, chunk) => callback(chunk)
    ipcRenderer.on('terminal-output', listener)
    return () => ipcRenderer.removeListener('terminal-output', listener)
  },
  pickCli: () => ipcRenderer.invoke('pick-cli'),
  command: (request) => ipcRenderer.send('command', request),
  onCanvasFlush: (save) => {
    const listener = (_, id) => save().then((ok) => ok === true, () => false).then((ok) => ipcRenderer.send('canvas-flushed', id, ok))
    ipcRenderer.on('canvas-flush', listener)
    return () => ipcRenderer.removeListener('canvas-flush', listener)
  },
  update: (op, input) => ipcRenderer.invoke('update', op, input),
  onUpdate: (callback) => {
    const listener = (_, value) => callback(value)
    ipcRenderer.on('update', listener)
    ipcRenderer.send('update-read')
    return () => ipcRenderer.removeListener('update', listener)
  },
  account: (op, input) => ipcRenderer.invoke('account', op, input),
  subscribe: (callback) => {
    const listener = (_, msg) => callback(msg)
    ipcRenderer.on('projection', listener)
    return () => ipcRenderer.removeListener('projection', listener)
  },
})
