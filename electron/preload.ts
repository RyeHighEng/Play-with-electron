import { contextBridge, ipcRenderer } from 'electron';

import type {
  BootstrapPayload,
  BrowserPreferenceUpdateRequest,
  BrowserPreviewRequest,
  LlmSettingsUpdateRequest,
  ModeUpdateRequest,
  RecordingRequest,
  RunTestRequest,
  SessionTitleUpdateRequest,
  SendMessageRequest,
  StudioEvent,
  StudioState,
  TargetUrlUpdateRequest,
} from '../shared/types.js';
import { STUDIO_EVENT_CHANNEL } from '../shared/types.js';

const api = {
  bootstrap: () => ipcRenderer.invoke('studio:bootstrap') as Promise<BootstrapPayload>,
  updateLlmSettings: (request: LlmSettingsUpdateRequest) => ipcRenderer.invoke('studio:update-llm-settings', request) as Promise<BootstrapPayload>,
  updateBrowserPreference: (request: BrowserPreferenceUpdateRequest) =>
    ipcRenderer.invoke('studio:update-browser-preference', request) as Promise<BootstrapPayload>,
  createSession: () => ipcRenderer.invoke('studio:create-session') as Promise<StudioState>,
  setActiveSession: (sessionId: string) => ipcRenderer.invoke('studio:set-active-session', sessionId) as Promise<StudioState>,
  updateSessionTitle: (request: SessionTitleUpdateRequest) => ipcRenderer.invoke('studio:update-session-title', request) as Promise<StudioState>,
  updateMode: (request: ModeUpdateRequest) => ipcRenderer.invoke('studio:update-mode', request) as Promise<StudioState>,
  updateTargetUrl: (request: TargetUrlUpdateRequest) => ipcRenderer.invoke('studio:update-target-url', request) as Promise<StudioState>,
  sendMessage: (request: SendMessageRequest) => ipcRenderer.invoke('studio:send-message', request) as Promise<StudioState>,
  openPreview: (request: BrowserPreviewRequest) => ipcRenderer.invoke('studio:open-preview', request) as Promise<StudioState>,
  startRecording: (request: RecordingRequest) => ipcRenderer.invoke('studio:start-recording', request) as Promise<StudioState>,
  stopRecording: (sessionId: string) => ipcRenderer.invoke('studio:stop-recording', sessionId) as Promise<StudioState>,
  importRecording: (sessionId: string) => ipcRenderer.invoke('studio:import-recording', sessionId) as Promise<StudioState>,
  troubleshootLatestFailure: (sessionId: string) =>
    ipcRenderer.invoke('studio:troubleshoot-latest-failure', sessionId) as Promise<StudioState>,
  runTest: (request: RunTestRequest) => ipcRenderer.invoke('studio:run-test', request) as Promise<StudioState>,
  stopTest: (sessionId: string) => ipcRenderer.invoke('studio:stop-test', sessionId) as Promise<StudioState>,
  deleteDraft: (sessionId: string) => ipcRenderer.invoke('studio:delete-draft', sessionId) as Promise<StudioState>,
  deleteSession: (sessionId: string) => ipcRenderer.invoke('studio:delete-session', sessionId) as Promise<StudioState>,
  openPath: (targetPath: string) => ipcRenderer.invoke('studio:open-path', targetPath) as Promise<void>,
  onEvent: (callback: (event: StudioEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: StudioEvent) => callback(payload);
    ipcRenderer.on(STUDIO_EVENT_CHANNEL, listener);
    return () => ipcRenderer.removeListener(STUDIO_EVENT_CHANNEL, listener);
  },
};

contextBridge.exposeInMainWorld('studio', api);
