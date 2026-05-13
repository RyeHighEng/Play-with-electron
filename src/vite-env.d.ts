/// <reference types="vite/client" />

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
} from '@shared/types.js';

declare global {
  interface Window {
    studio: {
      bootstrap(): Promise<BootstrapPayload>;
      updateLlmSettings(request: LlmSettingsUpdateRequest): Promise<BootstrapPayload>;
      updateBrowserPreference(request: BrowserPreferenceUpdateRequest): Promise<BootstrapPayload>;
      createSession(): Promise<StudioState>;
      setActiveSession(sessionId: string): Promise<StudioState>;
      updateSessionTitle(request: SessionTitleUpdateRequest): Promise<StudioState>;
      updateMode(request: ModeUpdateRequest): Promise<StudioState>;
      updateTargetUrl(request: TargetUrlUpdateRequest): Promise<StudioState>;
      sendMessage(request: SendMessageRequest): Promise<StudioState>;
      openPreview(request: BrowserPreviewRequest): Promise<StudioState>;
      startRecording(request: RecordingRequest): Promise<StudioState>;
      stopRecording(sessionId: string): Promise<StudioState>;
      importRecording(sessionId: string): Promise<StudioState>;
      troubleshootLatestFailure(sessionId: string): Promise<StudioState>;
      runTest(request: RunTestRequest): Promise<StudioState>;
      stopTest(sessionId: string): Promise<StudioState>;
      deleteDraft(sessionId: string): Promise<StudioState>;
      deleteSession(sessionId: string): Promise<StudioState>;
      openPath(targetPath: string): Promise<void>;
      onEvent(callback: (event: StudioEvent) => void): () => void;
    };
  }
}

export {};
