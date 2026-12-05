// 설정 화면(settings.html) 전용 브릿지 — 앱 페이지에는 영향 없음
const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("veDesktop", {
  nvidiaKey: input => ipcRenderer.invoke("ve:nvidiaKey",input),
  geminiReview: (input) => ipcRenderer.invoke("ve:geminiReview", input),
  getConfig: () => ipcRenderer.invoke("ve:getConfig"),
  openReplay: () => ipcRenderer.invoke("ve:openReplay"),
  connectionInfo: (url) => ipcRenderer.invoke("ve:connectionInfo", url),
  test: (url) => ipcRenderer.invoke("ve:test", url),
  save: (url) => ipcRenderer.invoke("ve:save", url),
  chooseDirectory: (title) => ipcRenderer.invoke("ve:chooseDirectory", title),
  codexLogin: () => ipcRenderer.invoke("ve:codexLogin"),
  claudeLogin: () => ipcRenderer.invoke("ve:claudeLogin"),
  startOpenClaw: () => ipcRenderer.invoke("ve:startOpenClaw"),
  openclawOnboard: () => ipcRenderer.invoke("ve:openclawOnboard"),
  openclawSecrets: () => ipcRenderer.invoke("ve:openclawSecrets"),
  protectOpenClawSecrets: () => ipcRenderer.invoke("ve:protectOpenClawSecrets"),
  auditOpenClawSecrets: () => ipcRenderer.invoke("ve:auditOpenClawSecrets"),
  ollamaPull: (model) => ipcRenderer.invoke("ve:ollamaPull", model),
  exportSupportReport: () => ipcRenderer.invoke("ve:exportSupportReport"),
  hashSelectedInstaller: (file) => ipcRenderer.invoke("ve:hashSelectedInstaller", webUtils.getPathForFile(file)),
  getUpdateState: () => ipcRenderer.invoke("ve:getUpdateState"),
  checkForUpdates: () => ipcRenderer.invoke("ve:checkForUpdates"),
});
