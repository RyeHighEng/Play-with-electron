import fs from 'node:fs/promises';
import path from 'node:path';

import { safeStorage } from 'electron';
import { v4 as uuid } from 'uuid';

import type {
  BootstrapPayload,
  BrowserPreference,
  BrowserPreferenceUpdateRequest,
  BrowserPreviewRequest,
  ChatMessage,
  ChatSession,
  LlmProvider,
  LlmSettings,
  LlmSettingsUpdateRequest,
  ModeUpdateRequest,
  ProviderSettings,
  RecordingRequest,
  RunTestRequest,
  SessionTitleUpdateRequest,
  StudioEvent,
  StudioState,
  TargetUrlUpdateRequest,
  TestRunRecord,
} from '../../shared/types.js';
import { parseUserBaseUrl } from '../../shared/url.js';
import { DEFAULT_LLM_SETTINGS, LlmDraftService } from './llm.js';
import { PlaywrightWorkspace } from './playwright.js';
import { createPdfReport } from './reporting.js';

interface StudioServiceOptions {
  appRoot: string;
  browsersPath: string;
  dataDir: string;
  emit: (event: StudioEvent) => void;
}

interface PersistedState {
  activeSessionId: string;
  sessions: ChatSession[];
}

type PersistedProviderSettings = Omit<ProviderSettings, 'apiKey'> & {
  apiKey?: string;
  encryptedApiKey?: string;
  keyStorage?: 'safeStorage';
};

interface PersistedLlmSettings {
  activeProvider?: LlmProvider;
  providers?: Partial<Record<LlmProvider, PersistedProviderSettings>>;
}

export class StudioService {
  private readonly appRoot: string;
  private readonly dataDir: string;
  private readonly emitEvent: (event: StudioEvent) => void;
  private readonly llm: LlmDraftService;
  private readonly playwright: PlaywrightWorkspace;
  private readonly sessionsFile: string;
  private readonly llmSettingsFile: string;
  private readonly browserSettingsFile: string;
  private readonly artifactRoot: string;
  private readonly workspaceTestsRoot: string;
  private readonly recorderProcesses = new Map<string, import('node:child_process').ChildProcess>();
  private readonly recorderFinalizing = new Set<string>();
  private readonly browserProcesses = new Map<string, import('node:child_process').ChildProcess>();

  private state: StudioState = {
    sessions: [],
    activeSessionId: '',
  };
  private llmSettings: LlmSettings = structuredClone(DEFAULT_LLM_SETTINGS);
  private browserPreference: BrowserPreference = 'chromium';

  constructor(options: StudioServiceOptions) {
    this.appRoot = options.appRoot;
    this.dataDir = options.dataDir;
    this.emitEvent = options.emit;
    this.llm = new LlmDraftService(this.appRoot);
    this.sessionsFile = path.join(this.dataDir, 'sessions.json');
    this.llmSettingsFile = path.join(this.dataDir, 'llm-settings.json');
    this.browserSettingsFile = path.join(this.dataDir, 'browser-settings.json');
    this.artifactRoot = path.join(this.dataDir, 'artifacts');
    this.workspaceTestsRoot = path.join(this.appRoot, '.studio-tests');
    this.playwright = new PlaywrightWorkspace({
      appRoot: this.appRoot,
      browsersPath: options.browsersPath,
      artifactsRoot: this.artifactRoot,
    });
    this.playwright.setBrowserPreference(this.browserPreference);
  }

  async init(): Promise<void> {
    await fs.mkdir(this.artifactRoot, { recursive: true });
    await this.loadLlmSettings();
    await this.loadBrowserSettings();
    this.playwright.setBrowserPreference(this.browserPreference);

    try {
      const raw = await fs.readFile(this.sessionsFile, 'utf8');
      const parsed = JSON.parse(raw) as PersistedState;
      this.state = parsed;
    } catch {
      const session = this.createSessionObject();
      this.state = {
        activeSessionId: session.id,
        sessions: [session],
      };
      await this.persist();
    }
  }

  getBootstrapPayload(): BootstrapPayload {
    const llmStatus = this.llm.getStatus(this.llmSettings);
    return {
      state: structuredClone(this.state),
      appInfo: {
        dataDir: this.dataDir,
        llmConfigured: llmStatus.isConfigured,
        activeModel: llmStatus.activeModel,
        providerLabel: llmStatus.providerLabel,
        llmSettings: llmStatus.settings,
        browserPreference: this.browserPreference,
      },
    };
  }

  async updateLlmSettings(input: LlmSettingsUpdateRequest): Promise<BootstrapPayload> {
    this.llmSettings = this.llm.normalizeSettings(input.settings);
    await this.persistLlmSettings();
    return this.getBootstrapPayload();
  }

  async updateBrowserPreference(input: BrowserPreferenceUpdateRequest): Promise<BootstrapPayload> {
    this.browserPreference = normalizeBrowserPreference(input.browserPreference);
    this.playwright.setBrowserPreference(this.browserPreference);
    await this.persistBrowserSettings();
    return this.getBootstrapPayload();
  }

  async createSession(): Promise<StudioState> {
    const session = this.createSessionObject();
    this.state.sessions.unshift(session);
    this.state.activeSessionId = session.id;
    await this.persistAndBroadcast();
    return structuredClone(this.state);
  }

  async setActiveSession(sessionId: string): Promise<StudioState> {
    this.state.activeSessionId = sessionId;
    await this.persistAndBroadcast();
    return structuredClone(this.state);
  }

  async updateSessionTitle(input: SessionTitleUpdateRequest): Promise<StudioState> {
    const session = this.mustGetSession(input.sessionId);
    const title = input.title.trim();
    if (!title) {
      throw new Error('Enter a chat name.');
    }
    session.title = title.slice(0, 80);
    session.customTitle = true;
    session.updatedAt = new Date().toISOString();
    await this.persistAndBroadcast();
    return structuredClone(this.state);
  }

  async updateMode(input: ModeUpdateRequest): Promise<StudioState> {
    const session = this.mustGetSession(input.sessionId);
    session.mode = input.mode;
    session.updatedAt = new Date().toISOString();
    await this.persistAndBroadcast();
    return structuredClone(this.state);
  }

  async updateTargetUrl(input: TargetUrlUpdateRequest): Promise<StudioState> {
    const session = this.mustGetSession(input.sessionId);
    const result = parseUserBaseUrl(input.targetUrl);
    if (!result.ok || !result.normalized) {
      throw new Error(result.error ?? 'Enter a valid URL.');
    }
    session.targetUrl = result.normalized;
    session.updatedAt = new Date().toISOString();
    await this.persistAndBroadcast();
    return structuredClone(this.state);
  }

  async sendMessage(input: {
    sessionId: string;
    prompt: string;
    targetUrl?: string;
    usePageContext: boolean;
  }): Promise<StudioState> {
    const session = this.mustGetSession(input.sessionId);
    if (input.targetUrl?.trim()) {
      const result = parseUserBaseUrl(input.targetUrl);
      if (!result.ok || !result.normalized) {
        throw new Error(result.error ?? 'Enter a valid URL.');
      }
      session.targetUrl = result.normalized;
    }
    this.addMessage(session, 'user', input.prompt);
    session.updatedAt = new Date().toISOString();
    await this.persistAndBroadcast();

    let pageContext = session.mcpLastSnapshot;
    if (input.usePageContext && session.targetUrl) {
      try {
        pageContext = await this.playwright.capturePageContext(session.targetUrl);
        session.mcpConnected = true;
        session.mcpLastSnapshot = pageContext;
      } catch (error) {
        this.notify('error', `Could not capture live page context from Playwright MCP: ${(error as Error).message}`, session.id);
      }
    }

    const recordingCode = await this.readRecording(session);
    const draftResult = await this.llm.generateDraft(
      {
        prompt: input.prompt,
        session,
        pageContext,
        recordedCode: recordingCode,
      },
      this.llmSettings,
    );
    if (!session.customTitle) {
      session.title = draftResult.sessionTitle;
    }
    session.lastLlmLatencyMs = draftResult.llmLatencyMs;
    session.updatedAt = new Date().toISOString();

    await this.applyDraftResult(session, draftResult);

    this.addMessage(session, 'assistant', draftResult.assistantReply);
    await this.persistAndBroadcast();
    return structuredClone(this.state);
  }

  async openPreview(input: BrowserPreviewRequest): Promise<StudioState> {
    const session = this.mustGetSession(input.sessionId);
    const result = parseUserBaseUrl(input.targetUrl);
    if (!result.ok || !result.normalized) {
      throw new Error(result.error ?? 'Enter a valid URL.');
    }
    session.targetUrl = result.normalized;
    const browser = await this.playwright.openVisibleBrowser(session.targetUrl);
    this.browserProcesses.set(session.id, browser);

    browser.on('exit', () => {
      if (this.browserProcesses.get(session.id) === browser) {
        this.browserProcesses.delete(session.id);
      }
    });

    if (session.targetUrl) {
      const snapshot = await this.playwright.capturePageContext(session.targetUrl);
      session.mcpConnected = true;
      session.mcpLastSnapshot = snapshot;
    }

    await this.persistAndBroadcast();
    return structuredClone(this.state);
  }

  async startRecording(input: RecordingRequest): Promise<StudioState> {
    const session = this.mustGetSession(input.sessionId);
    if (this.recorderProcesses.has(session.id)) {
      return structuredClone(this.state);
    }

    const sessionPaths = this.getSessionPaths(session.id);
    const result = parseUserBaseUrl(input.targetUrl);
    if (!result.ok || !result.normalized) {
      throw new Error(result.error ?? 'Enter a valid URL.');
    }
    const targetUrl = result.normalized;
    const outputPath = path.join(sessionPaths.root, 'recorded.spec.ts');
    const process = await this.playwright.startRecorder(outputPath, targetUrl);

    this.recorderProcesses.set(session.id, process);
    session.targetUrl = targetUrl;
    session.recording = {
      status: 'recording',
      url: targetUrl,
      outputPath,
      startedAt: new Date().toISOString(),
      pid: process.pid ?? undefined,
    };
    process.on('exit', () => {
      this.recorderProcesses.delete(session.id);
      if (this.recorderFinalizing.has(session.id)) {
        return;
      }
      void this.finalizeRecording(session.id, false);
    });

    await this.persistAndBroadcast();
    return structuredClone(this.state);
  }

  async deleteDraft(sessionId: string): Promise<StudioState> {
    const session = this.mustGetSession(sessionId);
    const sessionPaths = this.getSessionPaths(session.id);
    await fs.rm(sessionPaths.root, { recursive: true, force: true });
    await fs.rm(sessionPaths.workspaceRoot, { recursive: true, force: true });

    session.draft = undefined;
    session.latestRun = undefined;
    session.runHistory = [];
    session.lastLlmLatencyMs = undefined;
    session.recording = {
      status: 'idle',
      url: '',
      outputPath: '',
    };
    session.mcpConnected = false;
    session.mcpLastSnapshot = undefined;
    await this.persistAndBroadcast();
    return structuredClone(this.state);
  }

  async deleteSession(sessionId: string): Promise<StudioState> {
    const session = this.mustGetSession(sessionId);
    await fs.rm(this.getSessionPaths(session.id).root, { recursive: true, force: true });
    await fs.rm(this.getSessionPaths(session.id).workspaceRoot, { recursive: true, force: true });
    this.recorderProcesses.get(sessionId)?.kill();
    this.browserProcesses.get(sessionId)?.kill();
    this.recorderProcesses.delete(sessionId);
    this.browserProcesses.delete(sessionId);

    this.state.sessions = this.state.sessions.filter((item) => item.id !== sessionId);
    if (this.state.sessions.length === 0) {
      const fresh = this.createSessionObject();
      this.state.sessions = [fresh];
      this.state.activeSessionId = fresh.id;
    } else if (this.state.activeSessionId === sessionId) {
      this.state.activeSessionId = this.state.sessions[0].id;
    }

    await this.persistAndBroadcast();
    return structuredClone(this.state);
  }

  async stopRecording(sessionId: string): Promise<StudioState> {
    const process = this.recorderProcesses.get(sessionId);
    if (!process) {
      await this.finalizeRecording(sessionId, true);
      return structuredClone(this.state);
    }

    this.recorderFinalizing.add(sessionId);
    try {
      process.kill('SIGINT');
      await waitForExit(process, 5000);
    } finally {
      this.recorderProcesses.delete(sessionId);
      this.recorderFinalizing.delete(sessionId);
    }

    await this.finalizeRecording(sessionId, true);
    return structuredClone(this.state);
  }

  async importRecording(sessionId: string): Promise<StudioState> {
    const session = this.mustGetSession(sessionId);
    const recordedCode = await this.readRecording(session);
    if (!recordedCode) {
      throw new Error('No recorded script was found for this session yet.');
    }

    let pageContext = session.mcpLastSnapshot;
    if (session.targetUrl) {
      try {
        pageContext = await this.playwright.capturePageContext(session.targetUrl);
        session.mcpConnected = true;
        session.mcpLastSnapshot = pageContext;
      } catch (error) {
        this.notify('error', `Could not capture live page context from Playwright MCP: ${(error as Error).message}`, session.id);
      }
    }

    const draftResult = await this.llm.generateDraft(
      {
        prompt:
          'Use the recorded Playwright script to generate the hardened Playwright test now. Keep the business flow, improve selectors, and add waits after navigation or redirects so each next step only starts after the destination page is fully ready.',
        session,
        pageContext,
        recordedCode,
      },
      this.llmSettings,
    );
    session.lastLlmLatencyMs = draftResult.llmLatencyMs;
    if (!session.customTitle) {
      session.title = draftResult.sessionTitle;
    }

    await this.applyDraftResult(session, draftResult);

    const updatedSession = this.mustGetSession(sessionId);
    updatedSession.recording.status = 'imported';
    this.addMessage(updatedSession, 'assistant', draftResult.draft ? 'Recording imported. Test is ready.' : draftResult.assistantReply);
    await this.persistAndBroadcast();
    return structuredClone(this.state);
  }

  async troubleshootLatestFailure(sessionId: string): Promise<StudioState> {
    const session = this.mustGetSession(sessionId);
    const latestRun = session.latestRun;
    if (!latestRun || latestRun.status !== 'failed') {
      throw new Error('The latest run has not failed.');
    }

    let pageContext = session.mcpLastSnapshot;
    if (session.targetUrl) {
      try {
        pageContext = await this.playwright.capturePageContext(session.targetUrl);
        session.mcpConnected = true;
        session.mcpLastSnapshot = pageContext;
      } catch (error) {
        this.notify('error', `Could not capture live page context from Playwright MCP: ${(error as Error).message}`, session.id);
      }
    }

    const failedStepTitle = stripRepeatPrefix(latestRun.currentStep);
    const relatedStep = session.draft?.steps.find((step) => step.title === failedStepTitle);
    const troubleshootingPrompt = [
      'The latest Playwright run failed. Troubleshoot it now and update the draft if you can improve it safely.',
      `Failed step: ${latestRun.currentStep ?? 'Unknown step'}.`,
      relatedStep ? `Planned instruction for that step: ${relatedStep.instruction}.` : '',
      latestRun.diagnostics.length > 0 ? `Diagnostics:\n${latestRun.diagnostics.join('\n')}` : '',
      latestRun.terminalOutput ? `Terminal output:\n${latestRun.terminalOutput.slice(-3000)}` : '',
      'Use the live page context to challenge weak assumptions. If the expected control is not actually a button, prefer the correct accessible role such as link, menu item, tab, or textbox.',
      'If you can make the test more robust, write the updated Playwright test now and keep the reply concise.',
    ]
      .filter(Boolean)
      .join('\n\n');

    const draftResult = await this.llm.generateDraft(
      {
        prompt: troubleshootingPrompt,
        session,
        pageContext,
        recordedCode: await this.readRecording(session),
      },
      this.llmSettings,
    );
    session.lastLlmLatencyMs = draftResult.llmLatencyMs;
    if (!session.customTitle) {
      session.title = draftResult.sessionTitle;
    }

    await this.applyDraftResult(session, draftResult);
    this.addMessage(session, 'assistant', draftResult.draft ? 'I found a likely fix and updated the test.' : draftResult.assistantReply);
    await this.persistAndBroadcast();
    return structuredClone(this.state);
  }

  async runTest(input: RunTestRequest): Promise<StudioState> {
    const session = this.mustGetSession(input.sessionId);
    if (!session.draft?.filePath) {
      throw new Error('Create a draft test before running it.');
    }

    const repeatCount = normalizeRepeatCount(input.repeatCount);
    session.draft.filePath = await this.ensureRunnableSpecPath(session);

    const queuedRun: TestRunRecord = {
      id: uuid(),
      status: 'queued',
      executionView: input.executionView,
      repeatCount,
      browserName: this.browserPreference === 'msedge' ? 'Microsoft Edge' : 'Bundled Chromium',
      startedAt: new Date().toISOString(),
      diagnostics: [],
      stepMetrics: [],
      llmLatencyMs: session.lastLlmLatencyMs,
      specPath: session.draft.filePath,
      terminalOutput: '',
    };

    session.latestRun = queuedRun;
    await this.persistAndBroadcast();

    void this.playwright.runTest({
      sessionId: session.id,
      specPath: session.draft.filePath,
      executionView: input.executionView,
      visibleDelayMs: input.visibleDelayMs,
      repeatCount,
      llmLatencyMs: queuedRun.llmLatencyMs,
      onUpdate: async (update) => {
        if (update.kind === 'progress') {
          session.latestRun = {
            ...(session.latestRun ?? queuedRun),
            status: 'running',
            currentStep: update.currentStep,
            stepMetrics: update.stepMetrics ?? session.latestRun?.stepMetrics ?? [],
            terminalOutput: update.terminalOutput ?? session.latestRun?.terminalOutput ?? '',
          };
          await this.persistAndBroadcast();
          return;
        }

        const completedRun = update.run;
        const pdfPath = path.join(this.getSessionPaths(session.id).root, `${sanitizeFileName(session.title)}-report.pdf`);
        await createPdfReport(session, completedRun, pdfPath);
        completedRun.pdfReportPath = pdfPath;
        session.latestRun = completedRun;
        session.runHistory = [completedRun, ...session.runHistory].slice(0, 10);
        this.addMessage(
          session,
          'assistant',
          completedRun.status === 'passed' ? 'Test completed successfully.' : 'Test failed.',
          completedRun.status === 'passed' ? 'success' : 'warning',
        );
        await this.persistAndBroadcast();
      },
    });

    return structuredClone(this.state);
  }

  async stopTest(sessionId: string): Promise<StudioState> {
    const session = this.mustGetSession(sessionId);
    const stopped = await this.playwright.stopRun(sessionId);

    if (!stopped) {
      this.notify('info', 'No test is currently running.', sessionId);
      return structuredClone(this.state);
    }

    if (session.latestRun) {
      session.latestRun = {
        ...session.latestRun,
        status: 'failed',
        completedAt: new Date().toISOString(),
        currentStep: 'Stopped by user',
        diagnostics: [...(session.latestRun.diagnostics ?? []), 'Execution stopped by user.'],
      };
      if (session.latestRun.startedAt && session.latestRun.completedAt) {
        session.latestRun.durationMs =
          new Date(session.latestRun.completedAt).getTime() - new Date(session.latestRun.startedAt).getTime();
      }
      session.runHistory = [session.latestRun, ...session.runHistory].slice(0, 10);
    }

    this.addMessage(session, 'assistant', 'Test stopped.', 'warning');
    await this.persistAndBroadcast();
    return structuredClone(this.state);
  }

  async openPath(targetPath: string): Promise<void> {
    const { shell } = await import('electron');
    const error = await shell.openPath(targetPath);
    if (error) {
      throw new Error(`Could not open ${targetPath}: ${error}`);
    }
  }

  private createSessionObject(): ChatSession {
    const createdAt = new Date().toISOString();
    return {
      id: uuid(),
      title: 'New Playwright chat',
      customTitle: false,
      mode: 'development',
      targetUrl: '',
      createdAt,
      updatedAt: createdAt,
      messages: [
        {
          id: uuid(),
          role: 'assistant',
          text:
            'Describe the test. I’ll help plan it, confirm it, and generate the Playwright test when you’re ready.',
          createdAt,
        },
      ],
      recording: {
        status: 'idle',
        url: '',
        outputPath: '',
      },
      runHistory: [],
      mcpConnected: false,
    };
  }

  private mustGetSession(sessionId: string): ChatSession {
    const session = this.state.sessions.find((item) => item.id === sessionId);
    if (!session) {
      throw new Error(`Unknown session: ${sessionId}`);
    }
    return session;
  }

  private getSessionPaths(sessionId: string): { root: string; workspaceRoot: string } {
    return {
      root: path.join(this.artifactRoot, sessionId),
      workspaceRoot: path.join(this.workspaceTestsRoot, sessionId),
    };
  }

  private addMessage(session: ChatSession, role: ChatMessage['role'], text: string, tone?: ChatMessage['tone']): void {
    session.messages.push({
      id: uuid(),
      role,
      text,
      tone,
      createdAt: new Date().toISOString(),
    });
    session.updatedAt = new Date().toISOString();
  }

  private async readRecording(session: ChatSession): Promise<string | undefined> {
    if (!session.recording.outputPath) {
      return undefined;
    }

    try {
      return await fs.readFile(session.recording.outputPath, 'utf8');
    } catch {
      return undefined;
    }
  }

  private async finalizeRecording(sessionId: string, notifyOnSaved: boolean): Promise<void> {
    const session = this.mustGetSession(sessionId);
    const recordedCode = await this.readRecording(session);
    session.recording.status = 'idle';
    session.updatedAt = new Date().toISOString();
    await this.persistAndBroadcast();

    if (notifyOnSaved) {
      if (recordedCode?.trim()) {
        this.notify('info', 'Recording saved. You can import it now.', sessionId);
      } else {
        this.notify('error', 'No recording file was saved. Keep the Playwright codegen window open a little longer before stopping.', sessionId);
      }
    }
  }

  private async ensureRunnableSpecPath(session: ChatSession): Promise<string> {
    if (!session.draft) {
      throw new Error('Create a draft test before running it.');
    }

    const sessionPaths = this.getSessionPaths(session.id);
    const expectedPath = path.join(sessionPaths.workspaceRoot, `${sanitizeFileName(session.title)}.spec.ts`);
    const currentPath = session.draft.filePath;

    await fs.mkdir(sessionPaths.workspaceRoot, { recursive: true });

    if (currentPath === expectedPath) {
      try {
        await fs.access(expectedPath);
        return expectedPath;
      } catch {
        await fs.writeFile(expectedPath, session.draft.code, 'utf8');
        return expectedPath;
      }
    }

    try {
      const existingCode = await fs.readFile(currentPath, 'utf8');
      await fs.writeFile(expectedPath, existingCode, 'utf8');
    } catch {
      await fs.writeFile(expectedPath, session.draft.code, 'utf8');
    }

    return expectedPath;
  }

  private async persistAndBroadcast(): Promise<void> {
    await this.persist();
    this.emitEvent({
      type: 'state-changed',
      state: structuredClone(this.state),
    });
  }

  private notify(level: 'info' | 'error', message: string, sessionId?: string): void {
    this.emitEvent({
      type: 'notification',
      level,
      message,
      sessionId,
    });
  }

  private async persist(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
    await fs.writeFile(this.sessionsFile, JSON.stringify(this.state, null, 2), 'utf8');
  }

  private async loadLlmSettings(): Promise<void> {
    try {
      const raw = await fs.readFile(this.llmSettingsFile, 'utf8');
      const { settings, needsMigration } = this.deserializeLlmSettings(JSON.parse(raw) as PersistedLlmSettings);
      this.llmSettings = settings;
      if (needsMigration && safeStorage.isEncryptionAvailable()) {
        await this.persistLlmSettings();
      } else if (needsMigration) {
        this.notify('error', 'Secure API key storage is not available on this system. Existing API keys were loaded but not migrated.', undefined);
      }
    } catch {
      this.llmSettings = this.llm.normalizeSettings(DEFAULT_LLM_SETTINGS);
      await this.persistLlmSettings();
    }
  }

  private async persistLlmSettings(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
    await fs.writeFile(this.llmSettingsFile, JSON.stringify(this.serializeLlmSettings(this.llmSettings), null, 2), 'utf8');
  }

  private deserializeLlmSettings(parsed: PersistedLlmSettings): {
    settings: LlmSettings;
    needsMigration: boolean;
  } {
    const restored = this.llm.normalizeSettings(parsed as LlmSettings);
    let needsMigration = false;

    for (const provider of Object.keys(restored.providers) as LlmProvider[]) {
      const persisted = parsed.providers?.[provider];
      const encryptedApiKey = persisted?.encryptedApiKey;
      if (typeof encryptedApiKey === 'string' && encryptedApiKey.trim()) {
        restored.providers[provider].apiKey = this.decryptApiKey(encryptedApiKey, provider);
      }

      if (typeof persisted?.apiKey === 'string' && persisted.apiKey.trim()) {
        needsMigration = true;
      }
    }

    return {
      settings: this.llm.normalizeSettings(restored),
      needsMigration,
    };
  }

  private serializeLlmSettings(settings: LlmSettings): PersistedLlmSettings {
    const normalized = this.llm.normalizeSettings(settings);
    const providers = {} as Record<LlmProvider, PersistedProviderSettings>;

    for (const provider of Object.keys(normalized.providers) as LlmProvider[]) {
      const { apiKey, ...providerSettings } = normalized.providers[provider];
      providers[provider] = {
        ...providerSettings,
        ...(apiKey ? { encryptedApiKey: this.encryptApiKey(apiKey), keyStorage: 'safeStorage' as const } : {}),
      };
    }

    return {
      activeProvider: normalized.activeProvider,
      providers,
    };
  }

  private encryptApiKey(apiKey: string): string {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('Secure API key storage is not available on this system.');
    }

    return safeStorage.encryptString(apiKey).toString('base64');
  }

  private decryptApiKey(encryptedApiKey: string, provider: LlmProvider): string {
    if (!safeStorage.isEncryptionAvailable()) {
      this.notify('error', 'Secure API key storage is not available on this system. Re-enter the provider API key.', undefined);
      return '';
    }

    try {
      return safeStorage.decryptString(Buffer.from(encryptedApiKey, 'base64'));
    } catch {
      this.notify('error', `Could not unlock the saved ${provider} API key. Re-enter it in settings.`, undefined);
      return '';
    }
  }

  private async loadBrowserSettings(): Promise<void> {
    try {
      const raw = await fs.readFile(this.browserSettingsFile, 'utf8');
      const parsed = JSON.parse(raw) as { browserPreference?: BrowserPreference };
      this.browserPreference = normalizeBrowserPreference(parsed.browserPreference);
    } catch {
      this.browserPreference = 'chromium';
      await this.persistBrowserSettings();
    }
  }

  private async persistBrowserSettings(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
    await fs.writeFile(this.browserSettingsFile, JSON.stringify({ browserPreference: this.browserPreference }, null, 2), 'utf8');
  }

  private async applyDraftResult(
    session: ChatSession,
    draftResult: Awaited<ReturnType<LlmDraftService['generateDraft']>>,
  ): Promise<void> {
    if (!draftResult.draft) {
      return;
    }

    const sessionArtifacts = this.getSessionPaths(session.id);
    await fs.mkdir(sessionArtifacts.root, { recursive: true });
    const specPath = path.join(sessionArtifacts.root, `${sanitizeFileName(session.title)}.spec.ts`);
    const runnableSpecPath = path.join(sessionArtifacts.workspaceRoot, `${sanitizeFileName(session.title)}.spec.ts`);
    await fs.writeFile(specPath, draftResult.draft.code, 'utf8');
    await fs.mkdir(sessionArtifacts.workspaceRoot, { recursive: true });
    await fs.writeFile(runnableSpecPath, draftResult.draft.code, 'utf8');

    session.draft = {
      ...draftResult.draft,
      targetUrl: draftResult.draft.targetUrl || session.targetUrl,
      updatedAt: new Date().toISOString(),
      filePath: runnableSpecPath,
    };
    if (session.draft.targetUrl) {
      session.targetUrl = session.draft.targetUrl;
    }
  }
}

function sanitizeFileName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
}

function waitForExit(child: import('node:child_process').ChildProcess, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;

    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      resolve();
    };

    const timer = setTimeout(finish, timeoutMs);

    child.once('exit', () => {
      clearTimeout(timer);
      finish();
    });

    child.once('close', () => {
      clearTimeout(timer);
      finish();
    });
  });
}

function normalizeBrowserPreference(value: unknown): BrowserPreference {
  return value === 'msedge' ? 'msedge' : 'chromium';
}

function normalizeRepeatCount(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(String(value ?? '1'), 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    return 1;
  }

  return Math.min(Math.floor(parsed), 100);
}

function stripRepeatPrefix(value?: string): string | undefined {
  return value?.replace(/^Repeat \d+:\s*/, '');
}
