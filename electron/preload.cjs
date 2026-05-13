const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('studio', {
  bootstrap: () => ipcRenderer.invoke('studio:bootstrap'),
  updateLlmSettings: (request) => ipcRenderer.invoke('studio:update-llm-settings', request),
  updateBrowserPreference: (request) => ipcRenderer.invoke('studio:update-browser-preference', request),
  createSession: () => ipcRenderer.invoke('studio:create-session'),
  setActiveSession: (sessionId) => ipcRenderer.invoke('studio:set-active-session', sessionId),
  updateSessionTitle: (request) => ipcRenderer.invoke('studio:update-session-title', request),
  updateMode: (request) => ipcRenderer.invoke('studio:update-mode', request),
  updateTargetUrl: (request) => ipcRenderer.invoke('studio:update-target-url', request),
  sendMessage: (request) => ipcRenderer.invoke('studio:send-message', request),
  openPreview: (request) => ipcRenderer.invoke('studio:open-preview', request),
  startRecording: (request) => ipcRenderer.invoke('studio:start-recording', request),
  stopRecording: (sessionId) => ipcRenderer.invoke('studio:stop-recording', sessionId),
  importRecording: (sessionId) => ipcRenderer.invoke('studio:import-recording', sessionId),
  troubleshootLatestFailure: (sessionId) => ipcRenderer.invoke('studio:troubleshoot-latest-failure', sessionId),
  runTest: (request) => ipcRenderer.invoke('studio:run-test', request),
  stopTest: (sessionId) => ipcRenderer.invoke('studio:stop-test', sessionId),
  deleteDraft: (sessionId) => ipcRenderer.invoke('studio:delete-draft', sessionId),
  deleteSession: (sessionId) => ipcRenderer.invoke('studio:delete-session', sessionId),
  openPath: (targetPath) => ipcRenderer.invoke('studio:open-path', targetPath),
  onEvent: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('studio:event', listener);
    return () => ipcRenderer.removeListener('studio:event', listener);
  },
});
