const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('workbench', {
  // 上次选的界面主题，首次绘制前就能用上
  theme: process.argv.find((a) => a.startsWith('--corvix-theme='))?.slice(15),
  command: (request) => ipcRenderer.send('command', request),
  account: (op, input) => ipcRenderer.invoke('account', op, input),
  subscribe: (callback) => {
    const listener = (_, msg) => callback(msg)
    ipcRenderer.on('projection', listener)
    return () => ipcRenderer.removeListener('projection', listener)
  },
})
