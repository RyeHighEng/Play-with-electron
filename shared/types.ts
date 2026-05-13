export type StudioMode = 'development' | 'execution';
export type MessageRole = 'user' | 'assistant' | 'system' | 'progress';
export type ExecutionView = 'background' | 'visible';
export type RunStatus = 'idle' | 'queued' | 'running' | 'passed' | 'failed';
export type RecorderStatus = 'idle' | 'recording' | 'imported';
export type LlmProvider = 'openai' | 'anthropic' | 'gemini' | 'openai-compatible';
export type BrowserPreference = 'chromium' | 'msedge';

export interface ChatMessage {
  id: string;
  role: MessageRole;
  text: string;
  createdAt: string;
  tone?: 'default' | 'success' | 'warning';
}

export interface TestStepPlan {
  title: string;
  instruction: string;
  selectorStrategy: string;
}

export interface SelectorNote {
  selector: string;
  rationale: string;
  risk: 'low' | 'medium' | 'high';
}

export interface TestDraft {
  testName: string;
  targetUrl: string;
  summary: string;
  code: string;
  source: 'llm' | 'fallback' | 'recording';
  steps: TestStepPlan[];
  selectorNotes: SelectorNote[];
  updatedAt: string;
  filePath: string;
}

export interface RecorderState {
  status: RecorderStatus;
  url: string;
  outputPath: string;
  startedAt?: string;
  pid?: number;
}

export interface RunStepMetric {
  title: string;
  status: 'pending' | 'running' | 'passed' | 'failed';
  repeatIndex?: number;
  testTitle?: string;
  durationMs?: number;
  error?: string;
}

export interface TestRunRecord {
  id: string;
  status: RunStatus;
  executionView: ExecutionView;
  repeatCount?: number;
  browserName?: string;
  startedAt: string;
  completedAt?: string;
  durationMs?: number;
  currentStep?: string;
  diagnostics: string[];
  stepMetrics: RunStepMetric[];
  llmLatencyMs?: number;
  specPath?: string;
  htmlReportPath?: string;
  jsonReportPath?: string;
  pdfReportPath?: string;
  terminalOutput?: string;
}

export interface ChatSession {
  id: string;
  title: string;
  customTitle?: boolean;
  mode: StudioMode;
  targetUrl: string;
  lastLlmLatencyMs?: number;
  createdAt: string;
  updatedAt: string;
  messages: ChatMessage[];
  draft?: TestDraft;
  recording: RecorderState;
  latestRun?: TestRunRecord;
  runHistory: TestRunRecord[];
  mcpConnected: boolean;
  mcpLastSnapshot?: string;
}

export interface ProviderSettings {
  apiKey: string;
  model: string;
  baseUrl: string;
  organization?: string;
  project?: string;
}

export interface LlmSettings {
  activeProvider: LlmProvider;
  providers: Record<LlmProvider, ProviderSettings>;
}

export interface AppInfo {
  dataDir: string;
  llmConfigured: boolean;
  activeModel: string;
  providerLabel: string;
  llmSettings: LlmSettings;
  browserPreference: BrowserPreference;
}

export interface StudioState {
  sessions: ChatSession[];
  activeSessionId: string;
}

export interface BootstrapPayload {
  state: StudioState;
  appInfo: AppInfo;
}

export interface SendMessageRequest {
  sessionId: string;
  prompt: string;
  targetUrl?: string;
  usePageContext: boolean;
}

export interface TargetUrlUpdateRequest {
  sessionId: string;
  targetUrl: string;
}

export interface SessionTitleUpdateRequest {
  sessionId: string;
  title: string;
}

export interface ModeUpdateRequest {
  sessionId: string;
  mode: StudioMode;
}

export interface BrowserPreviewRequest {
  sessionId: string;
  targetUrl: string;
}

export interface RecordingRequest {
  sessionId: string;
  targetUrl: string;
}

export interface RunTestRequest {
  sessionId: string;
  executionView: ExecutionView;
  visibleDelayMs?: number;
  repeatCount?: number;
}

export interface LlmSettingsUpdateRequest {
  settings: LlmSettings;
}

export interface BrowserPreferenceUpdateRequest {
  browserPreference: BrowserPreference;
}

export type StudioEvent =
  | {
      type: 'state-changed';
      state: StudioState;
    }
  | {
      type: 'notification';
      level: 'info' | 'error';
      message: string;
      sessionId?: string;
    };

export const STUDIO_EVENT_CHANNEL = 'studio:event';
