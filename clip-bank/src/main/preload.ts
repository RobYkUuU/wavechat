import { contextBridge, ipcRenderer, webUtils } from 'electron';
contextBridge.exposeInMainWorld('clipbank', {
  call: (method: string, params: unknown) => ipcRenderer.invoke('engine', method, params),
  shell: (action: string, params: unknown) => ipcRenderer.invoke('shell', action, params),
  on: (fn: (event: string, data: unknown) => void) => { const l = (_: unknown, e: string, d: unknown) => fn(e, d); ipcRenderer.on('event', l); return () => ipcRenderer.removeListener('event', l); },
  pathOf: (f: File) => webUtils.getPathForFile(f),
});
