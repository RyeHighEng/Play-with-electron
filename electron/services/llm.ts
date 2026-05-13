import type { ChatSession, LlmProvider, LlmSettings, ProviderSettings, TestDraft } from '../../shared/types.js';

type DraftAgentResponse = {
  responseMode: 'clarify' | 'plan' | 'draft';
  shouldWriteDraft: boolean;
  assistantReply: string;
  title: string;
  readiness: string;
  openQuestions: string[];
  strategyNotes: string[];
  targetUrl: string;
  testName: string;
  summary: string;
  steps: unknown[];
  selectorNotes: unknown[];
  testCode: string;
};

export interface DraftRequest {
  prompt: string;
  session: ChatSession;
  pageContext?: string;
  recordedCode?: string;
}

export interface DraftResult {
  assistantReply: string;
  sessionTitle: string;
  responseMode: 'clarify' | 'plan' | 'draft';
  draft?: Omit<TestDraft, 'updatedAt' | 'filePath'>;
  llmLatencyMs: number;
}

const DEFAULT_BASE_URLS: Record<LlmProvider, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
  gemini: 'https://generativelanguage.googleapis.com',
  'openai-compatible': '',
};

const SYSTEM_PROMPT = `
You are an expert assistant helping a human author design durable Playwright tests through a collaborative conversation.
Rules:
- Prefer accessible selectors like getByRole, getByLabel, getByPlaceholder, getByText, getByTestId.
- Do not use brittle CSS chains, nth-child selectors, or XPath unless there is no better option.
- Wrap meaningful sections in test.step so execution progress can be surfaced to the UI.
- If the flow navigates, redirects, submits, or opens a new page state, add durable waits so the next step only runs after the destination is ready. Prefer load-state, URL, or visible-page assertions over arbitrary sleeps.
- When troubleshooting a failed test, use the failure diagnostics and live page context to challenge weak assumptions. If a "button" is actually a link, menu item, or other accessible control, update the strategy instead of forcing the original locator shape.
- This is not a one-shot code generation task. First understand the goal, then pressure-test the approach, then write code only after the user is ready.
- If requirements are ambiguous or the workflow is not hardened yet, ask concise clarifying questions or propose a plan instead of generating code.
- Only set shouldWriteDraft=true when the user explicitly asks you to write/update the Playwright test now, or clearly approves the proposed plan.
- When shouldWriteDraft=false, leave testCode empty and keep steps and selectorNotes at planning level.
- Keep assistantReply concise. Prefer short replies like "Test is ready.", "Can you confirm X?", or "Do you want me to generate it now?".
- Return valid JSON matching the requested schema exactly.
- Output Playwright test code in TypeScript using @playwright/test.
`;

export const DEFAULT_LLM_SETTINGS: LlmSettings = {
  activeProvider: 'openai',
  providers: {
    openai: {
      apiKey: '',
      model: '',
      baseUrl: DEFAULT_BASE_URLS.openai,
      organization: '',
      project: '',
    },
    anthropic: {
      apiKey: '',
      model: '',
      baseUrl: DEFAULT_BASE_URLS.anthropic,
    },
    gemini: {
      apiKey: '',
      model: '',
      baseUrl: DEFAULT_BASE_URLS.gemini,
    },
    'openai-compatible': {
      apiKey: '',
      model: '',
      baseUrl: '',
    },
  },
};

export class LlmDraftService {
  private readonly appRoot: string;

  constructor(appRoot: string) {
    this.appRoot = appRoot;
  }

  getStatus(settings: LlmSettings): {
    isConfigured: boolean;
    activeModel: string;
    providerLabel: string;
    settings: LlmSettings;
  } {
    const normalized = this.normalizeSettings(settings);
    const provider = normalized.activeProvider;
    const providerSettings = normalized.providers[provider];
    const isConfigured = this.isProviderConfigured(provider, providerSettings);
    const activeModel = providerSettings.model.trim();

    return {
      isConfigured,
      activeModel,
      providerLabel: isConfigured ? activeModel : 'Set up an LLM',
      settings: normalized,
    };
  }

  normalizeSettings(settings?: LlmSettings): LlmSettings {
    const fallback = structuredClone(DEFAULT_LLM_SETTINGS);
    if (!settings) {
      return fallback;
    }

    const activeProvider = isProvider(settings.activeProvider) ? settings.activeProvider : fallback.activeProvider;
    const providers = { ...fallback.providers };

    for (const provider of Object.keys(providers) as LlmProvider[]) {
      const incoming = settings.providers?.[provider];
      providers[provider] = {
        ...providers[provider],
        apiKey: typeof incoming?.apiKey === 'string' ? incoming.apiKey.trim() : providers[provider].apiKey,
        model: typeof incoming?.model === 'string' ? incoming.model.trim() : providers[provider].model,
        baseUrl:
          typeof incoming?.baseUrl === 'string'
            ? incoming.baseUrl.trim()
            : providers[provider].baseUrl,
        organization:
          typeof incoming?.organization === 'string' ? incoming.organization.trim() : providers[provider].organization,
        project: typeof incoming?.project === 'string' ? incoming.project.trim() : providers[provider].project,
      };
    }

    return {
      activeProvider,
      providers,
    };
  }

  async generateDraft(request: DraftRequest, settings: LlmSettings): Promise<DraftResult> {
    const normalizedSettings = this.normalizeSettings(settings);
    const provider = normalizedSettings.activeProvider;
    const providerSettings = normalizedSettings.providers[provider];
    const startedAt = Date.now();

    if (!this.isProviderConfigured(provider, providerSettings)) {
      throw new Error(`Configure ${providerDisplayName(provider)} before sending a prompt.`);
    }

    const rawResponse = await this.callProvider(provider, providerSettings, this.buildPrompt(request));
    const parsed = normalizeDraftAgentResponse(JSON.parse(extractJsonObject(rawResponse)));
    return this.toDraftResult(parsed, Date.now() - startedAt);
  }

  private isProviderConfigured(provider: LlmProvider, settings: ProviderSettings): boolean {
    if (!settings.apiKey.trim() || !settings.model.trim()) {
      return false;
    }

    if (provider === 'openai-compatible') {
      return Boolean(settings.baseUrl.trim());
    }

    return true;
  }

  private async callProvider(provider: LlmProvider, settings: ProviderSettings, prompt: string): Promise<string> {
    switch (provider) {
      case 'openai':
      case 'openai-compatible':
        return this.callOpenAiCompatible(provider, settings, prompt);
      case 'anthropic':
        return this.callAnthropic(settings, prompt);
      case 'gemini':
        return this.callGemini(settings, prompt);
      default:
        throw new Error('The selected LLM provider is not supported.');
    }
  }

  private async callOpenAiCompatible(provider: LlmProvider, settings: ProviderSettings, prompt: string): Promise<string> {
    const baseUrl = normalizeBaseUrl(settings.baseUrl || DEFAULT_BASE_URLS[provider]);
    if (!baseUrl) {
      throw new Error('Enter a base URL for the OpenAI-compatible provider.');
    }

    const response = await fetch(joinUrl(baseUrl, '/chat/completions'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.apiKey}`,
        ...(provider === 'openai' && settings.organization ? { 'OpenAI-Organization': settings.organization } : {}),
        ...(provider === 'openai' && settings.project ? { 'OpenAI-Project': settings.project } : {}),
      },
      body: JSON.stringify({
        model: settings.model,
        temperature: 0.2,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: prompt },
        ],
      }),
    });

    const payload = (await parseJsonSafe(response)) as {
      error?: { message?: string };
      choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> } }>;
    };

    if (!response.ok) {
      throw new Error(payload.error?.message || summarizeHttpError(providerDisplayName(provider), response.status));
    }

    const content = payload.choices?.[0]?.message?.content;
    if (typeof content === 'string') {
      return content;
    }

    if (Array.isArray(content)) {
      return content.map((item) => item.text ?? '').join('\n').trim();
    }

    throw new Error(`${providerDisplayName(provider)} returned an empty response.`);
  }

  private async callAnthropic(settings: ProviderSettings, prompt: string): Promise<string> {
    const baseUrl = normalizeBaseUrl(settings.baseUrl || DEFAULT_BASE_URLS.anthropic);
    const response = await fetch(joinUrl(baseUrl, '/v1/messages'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': settings.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: settings.model,
        system: SYSTEM_PROMPT,
        max_tokens: 4000,
        temperature: 0.2,
        messages: [{ role: 'user', content: prompt }],
      }),
    });

    const payload = (await parseJsonSafe(response)) as {
      error?: { message?: string };
      content?: Array<{ type?: string; text?: string }>;
    };

    if (!response.ok) {
      throw new Error(payload.error?.message || summarizeHttpError('Anthropic', response.status));
    }

    const content = payload.content?.map((item) => item.text ?? '').join('\n').trim();
    if (!content) {
      throw new Error('Anthropic returned an empty response.');
    }

    return content;
  }

  private async callGemini(settings: ProviderSettings, prompt: string): Promise<string> {
    const baseUrl = normalizeBaseUrl(settings.baseUrl || DEFAULT_BASE_URLS.gemini);
    const endpoint = joinUrl(baseUrl, `/v1beta/models/${encodeURIComponent(settings.model)}:generateContent`);
    const response = await fetch(`${endpoint}?key=${encodeURIComponent(settings.apiKey)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: SYSTEM_PROMPT }],
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: prompt }],
          },
        ],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json',
        },
      }),
    });

    const payload = (await parseJsonSafe(response)) as {
      error?: { message?: string };
      candidates?: Array<{
        content?: {
          parts?: Array<{ text?: string }>;
        };
      }>;
    };

    if (!response.ok) {
      throw new Error(payload.error?.message || summarizeHttpError('Gemini', response.status));
    }

    const content = payload.candidates?.[0]?.content?.parts?.map((item) => item.text ?? '').join('\n').trim();
    if (!content) {
      throw new Error('Gemini returned an empty response.');
    }

    return content;
  }

  private buildPrompt(request: DraftRequest): string {
    const currentDraft = request.session.draft?.code?.slice(0, 2500) ?? 'No current draft yet.';
    const currentSummary = request.session.draft?.summary ?? 'No summary yet.';
    const pageContext = request.pageContext?.slice(0, 2000) ?? 'No page context was captured.';
    const recordedCode = request.recordedCode?.slice(0, 6000) ?? 'No recording was imported.';
    const conversation = request.session.messages
      .filter((message) => message.role === 'user' || message.role === 'assistant')
      .slice(-12)
      .map((message) => `${message.role.toUpperCase()}: ${message.text}`)
      .join('\n\n');

    return `Working directory: ${this.appRoot}

Session title: ${request.session.title}
Mode: ${request.session.mode}
Target URL: ${request.session.targetUrl || 'Unknown'}

Latest user message:
${request.prompt}

Recent conversation:
${conversation || 'No prior conversation yet.'}

Current draft summary:
${currentSummary}

Current draft code:
${currentDraft}

Latest browser page context:
${pageContext}

Recorded Playwright code:
${recordedCode}

If recorded code is present, preserve the business flow but refactor it into a durable test. When the recording changes page or triggers navigation, inject waits so the next action starts only after the destination page is fully ready.

Workflow:
1. Chat with the user and understand the goal.
2. Propose the most robust approach and ask for missing details.
3. When the user approves, generate the hardened Playwright test.

If the user has not approved test generation yet, respond with responseMode=clarify or responseMode=plan and shouldWriteDraft=false.
If the user explicitly asks to generate or update the test now, respond with responseMode=draft and shouldWriteDraft=true.

Return JSON only using this exact shape:
{
  "responseMode": "clarify | plan | draft",
  "shouldWriteDraft": true,
  "assistantReply": "string",
  "title": "string",
  "readiness": "string",
  "openQuestions": ["string"],
  "strategyNotes": ["string"],
  "targetUrl": "string",
  "testName": "string",
  "summary": "string",
  "steps": [{"title": "string", "instruction": "string", "selectorStrategy": "string"}],
  "selectorNotes": [{"selector": "string", "rationale": "string", "risk": "low | medium | high"}],
  "testCode": "string"
}`;
  }

  private toDraftResult(parsed: DraftAgentResponse, llmLatencyMs: number): DraftResult {
    const hasDraft = parsed.shouldWriteDraft && Boolean(parsed.testCode.trim());

    return {
      assistantReply: buildAssistantReply(parsed, hasDraft),
      sessionTitle: parsed.title,
      responseMode: parsed.responseMode,
      draft: hasDraft
        ? {
            testName: parsed.testName || `${parsed.title} flow`,
            targetUrl: parsed.targetUrl,
            summary: parsed.summary,
            code: parsed.testCode,
            source: 'llm',
            steps: normalizeSteps(parsed.steps),
            selectorNotes: normalizeSelectorNotes(parsed.selectorNotes),
          }
        : undefined,
      llmLatencyMs,
    };
  }
}

function isProvider(value: unknown): value is LlmProvider {
  return value === 'openai' || value === 'anthropic' || value === 'gemini' || value === 'openai-compatible';
}

function providerDisplayName(provider: LlmProvider): string {
  switch (provider) {
    case 'openai':
      return 'OpenAI';
    case 'anthropic':
      return 'Anthropic';
    case 'gemini':
      return 'Gemini';
    case 'openai-compatible':
      return 'OpenAI-compatible';
    default:
      return 'LLM';
  }
}

function normalizeBaseUrl(value: string): string {
  return value.replace(/\/+$/, '');
}

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
}

async function parseJsonSafe(response: Response): Promise<unknown> {
  const raw = await response.text();
  try {
    return raw ? (JSON.parse(raw) as unknown) : {};
  } catch {
    return { error: { message: raw.trim() } };
  }
}

function summarizeHttpError(providerLabel: string, status: number): string {
  if (status === 401 || status === 403) {
    return `${providerLabel} rejected the API key or project settings.`;
  }

  if (status === 429) {
    return `${providerLabel} rate-limited this request.`;
  }

  if (status >= 500) {
    return `${providerLabel} is having trouble right now.`;
  }

  return `${providerLabel} returned HTTP ${status}.`;
}

function extractJsonObject(raw: string): string {
  const fenced = raw.match(/```json\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    return fenced[1].trim();
  }

  for (let start = raw.indexOf('{'); start !== -1; start = raw.indexOf('{', start + 1)) {
    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let index = start; index < raw.length; index += 1) {
      const char = raw[index];

      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (char === '\\') {
          escaped = true;
        } else if (char === '"') {
          inString = false;
        }
        continue;
      }

      if (char === '"') {
        inString = true;
        continue;
      }

      if (char === '{') {
        depth += 1;
      } else if (char === '}') {
        depth -= 1;
        if (depth === 0) {
          const candidate = raw.slice(start, index + 1);
          try {
            JSON.parse(candidate);
            return candidate;
          } catch {
            break;
          }
        }
      }
    }
  }

  return raw.trim();
}

function normalizeDraftAgentResponse(input: unknown): DraftAgentResponse {
  const value = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const responseMode: DraftAgentResponse['responseMode'] =
    value.responseMode === 'clarify' || value.responseMode === 'plan' || value.responseMode === 'draft'
      ? value.responseMode
      : 'clarify';

  return {
    responseMode,
    shouldWriteDraft: Boolean(value.shouldWriteDraft),
    assistantReply: stringValue(value.assistantReply, 'Can you confirm the next detail?'),
    title: stringValue(value.title, 'New Playwright chat').slice(0, 80),
    readiness: stringValue(value.readiness, responseMode === 'draft' ? 'draft_ready' : 'needs_details'),
    openQuestions: arrayOfStrings(value.openQuestions),
    strategyNotes: arrayOfStrings(value.strategyNotes),
    targetUrl: stringValue(value.targetUrl, ''),
    testName: stringValue(value.testName, ''),
    summary: stringValue(value.summary, ''),
    steps: Array.isArray(value.steps) ? value.steps : [],
    selectorNotes: Array.isArray(value.selectorNotes) ? value.selectorNotes : [],
    testCode: stringValue(value.testCode, ''),
  };
}

function stringValue(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

function arrayOfStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => String(item)).filter(Boolean) : [];
}

function normalizeSteps(steps: unknown[]): TestDraft['steps'] {
  return steps.map((step, index) => {
    if (step && typeof step === 'object' && !Array.isArray(step)) {
      const record = step as Record<string, unknown>;
      return {
        title: stringValue(record.title, `Step ${index + 1}`),
        instruction: stringValue(record.instruction, ''),
        selectorStrategy: stringValue(
          record.selectorStrategy,
          'Prefer role, label, placeholder, visible text, or test id selectors before brittle locators.',
        ),
      };
    }

    return {
      title: `Step ${index + 1}`,
      instruction: String(step),
      selectorStrategy:
        'Prefer role, label, placeholder, visible text, or test id selectors before brittle locators.',
    };
  });
}

function normalizeSelectorNotes(selectorNotes: unknown[]): TestDraft['selectorNotes'] {
  return selectorNotes.map((note) => {
    if (note && typeof note === 'object' && !Array.isArray(note)) {
      const record = note as Record<string, unknown>;
      const risk = record.risk === 'low' || record.risk === 'medium' || record.risk === 'high' ? record.risk : 'medium';
      return {
        selector: stringValue(record.selector, ''),
        rationale: stringValue(record.rationale, 'The assistant flagged this as a selector consideration.'),
        risk,
      };
    }

    return {
      selector: String(note),
      rationale: 'The assistant flagged this as a selector consideration.',
      risk: 'medium',
    };
  });
}

function buildAssistantReply(parsed: DraftAgentResponse, hasDraft: boolean): string {
  const concise = parsed.assistantReply.replace(/\s+/g, ' ').trim();

  if (hasDraft) {
    return concise || 'Test is ready.';
  }

  if (parsed.openQuestions.length > 0) {
    return concise || `Can you confirm ${parsed.openQuestions[0]}?`;
  }

  if (parsed.readiness.toLowerCase().includes('ready')) {
    return concise || 'Plan is ready. Do you want me to generate the test now?';
  }

  return concise || 'Can you confirm the next detail?';
}
