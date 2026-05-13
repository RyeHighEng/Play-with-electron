import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';

import { chromium } from 'playwright';

import type { BrowserPreference, ExecutionView, RunStepMetric, TestRunRecord } from '../../shared/types.js';
import { parseUserBaseUrl } from '../../shared/url.js';

export interface PlaywrightPaths {
  appRoot: string;
  browsersPath: string;
  artifactsRoot: string;
}

type RunUpdate =
  | { kind: 'progress'; message: string; currentStep?: string; stepMetrics?: RunStepMetric[]; terminalOutput?: string }
  | { kind: 'complete'; run: TestRunRecord };

export class PlaywrightWorkspace {
  private readonly appRoot: string;
  private readonly browsersPath: string;
  private readonly artifactsRoot: string;
  private browserPreference: BrowserPreference = 'chromium';
  private readonly activeRuns = new Map<string, ChildProcessWithoutNullStreams>();

  constructor(paths: PlaywrightPaths) {
    this.appRoot = paths.appRoot;
    this.browsersPath = paths.browsersPath;
    this.artifactsRoot = paths.artifactsRoot;
  }

  setBrowserPreference(browserPreference: BrowserPreference): void {
    this.browserPreference = browserPreference;
  }

  async capturePageContext(targetUrl: string): Promise<string> {
    const safeUrl = requireValidUrl(targetUrl);
    const browser = await chromium.launch({
      headless: true,
      channel: this.browserPreference === 'msedge' ? 'msedge' : undefined,
      env: this.getPlaywrightEnv(),
    });

    try {
      const page = await browser.newPage();
      await page.goto(safeUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      const title = await page.title().catch(() => '');
      const bodyText = await page.locator('body').innerText({ timeout: 5_000 }).catch(() => '');
      const landmarks = await page
        .locator('a, button, input, textarea, select, [role], label, h1, h2, h3')
        .evaluateAll((elements) =>
          elements.slice(0, 80).map((element) => {
            const htmlElement = element as {
              innerText?: string;
              id?: string;
              tagName: string;
              getAttribute(name: string): string | null;
            };
            return {
              tag: element.tagName.toLowerCase(),
              role: element.getAttribute('role') ?? '',
              text: (htmlElement.innerText || htmlElement.getAttribute('aria-label') || htmlElement.getAttribute('placeholder') || '')
                .replace(/\s+/g, ' ')
                .trim()
                .slice(0, 160),
              name: htmlElement.getAttribute('name') ?? '',
              id: htmlElement.id ?? '',
              testId: htmlElement.getAttribute('data-testid') ?? '',
            };
          }),
        )
        .catch(() => []);

      return [
        `URL: ${page.url()}`,
        title ? `Title: ${title}` : '',
        'Interactive elements:',
        JSON.stringify(landmarks, null, 2),
        'Visible body text:',
        bodyText.replace(/\s+/g, ' ').trim().slice(0, 5000),
      ]
        .filter(Boolean)
        .join('\n\n');
    } catch (error) {
      return `Playwright could not capture page context for ${targetUrl}: ${(error as Error).message}`;
    } finally {
      await browser.close().catch(() => undefined);
    }
  }

  async openVisibleBrowser(targetUrl?: string): Promise<ChildProcess> {
    const safeUrl = requireValidUrl(targetUrl);
    return this.spawnPlaywright(['open', ...this.getBrowserCliArgs(), safeUrl], { stdio: 'ignore' });
  }

  async startRecorder(outputPath: string, targetUrl: string): Promise<ChildProcess> {
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    const safeUrl = requireValidUrl(targetUrl);

    return this.spawnPlaywright(['codegen', ...this.getBrowserCliArgs(), safeUrl, '--target', 'playwright-test', '--output', outputPath], {
      stdio: 'ignore',
    });
  }

  async runTest(input: {
    sessionId: string;
    specPath: string;
    executionView: ExecutionView;
    visibleDelayMs?: number;
    repeatCount?: number;
    llmLatencyMs?: number;
    onUpdate: (update: RunUpdate) => void;
  }): Promise<void> {
    const runId = `${input.sessionId}-${Date.now()}`;
    const runRoot = path.join(this.artifactsRoot, input.sessionId, 'runs', runId);
    const htmlReportPath = path.join(runRoot, 'html-report');
    const jsonReportPath = path.join(runRoot, 'results.json');

    await fs.mkdir(runRoot, { recursive: true });

    const run: TestRunRecord = {
      id: runId,
      status: 'running',
      executionView: input.executionView,
      repeatCount: input.repeatCount ?? 1,
      browserName: this.browserPreference === 'msedge' ? 'Microsoft Edge' : 'Bundled Chromium',
      startedAt: new Date().toISOString(),
      currentStep: 'Queueing Playwright runner',
      diagnostics: [],
      stepMetrics: [],
      llmLatencyMs: input.llmLatencyMs,
      specPath: input.specPath,
      htmlReportPath,
      jsonReportPath,
      terminalOutput: '',
    };

    input.onUpdate({
      kind: 'progress',
      message: `Running ${path.basename(input.specPath)} in ${input.executionView} mode.`,
      currentStep: run.currentStep,
      stepMetrics: run.stepMetrics,
      terminalOutput: run.terminalOutput,
    });

    const child = this.spawnPlaywright(
      [
        'test',
        path.basename(input.specPath),
        '--config',
        path.join(this.appRoot, 'playwright.config.ts'),
        '--workers=1',
        '--max-failures=0',
        `--repeat-each=${input.repeatCount ?? 1}`,
        ...(input.executionView === 'visible' ? ['--headed'] : []),
      ],
      {
        env: {
          PW_JSON_REPORT: jsonReportPath,
          PW_HTML_REPORT_DIR: htmlReportPath,
          PW_CUSTOM_REPORTER: path.join(this.appRoot, 'runtime', 'playwright-chat-reporter.cjs'),
          PW_TEST_DIR: path.dirname(input.specPath),
          PW_SLOW_MO_MS: input.executionView === 'visible' ? String(input.visibleDelayMs ?? 1000) : '0',
          PW_BROWSER_CHANNEL: this.browserPreference === 'msedge' ? 'msedge' : '',
        },
        stdio: 'pipe',
      },
    );
    this.activeRuns.set(input.sessionId, child);

    const stderrLines: string[] = [];
    const outputLines: string[] = [];
    const stepMetrics = new Map<string, RunStepMetric>();

    const appendTerminalOutput = (line: string): string => {
      outputLines.push(cleanDiagnostic(line));
      if (outputLines.length > 80) {
        outputLines.shift();
      }
      run.terminalOutput = outputLines.filter(Boolean).join('\n');
      return run.terminalOutput;
    };

    consumeLines(child.stdout, (line) => {
      if (!line.startsWith('PW_EVT:')) {
        const terminalOutput = appendTerminalOutput(line);
        input.onUpdate({
          kind: 'progress',
          message: 'Executing test…',
          currentStep: run.currentStep,
          stepMetrics: run.stepMetrics,
          terminalOutput,
        });
        return;
      }

      if (!line.startsWith('PW_EVT:')) {
        return;
      }

      const payload = JSON.parse(line.slice('PW_EVT:'.length)) as {
        type: string;
        title?: string;
        testTitle?: string;
        repeatEachIndex?: number;
        status?: 'passed' | 'failed';
        durationMs?: number;
        error?: string;
      };
      const stepTitle = payload.title ?? '';
      const repeatIndex = payload.repeatEachIndex ?? 0;
      const metricTitle = formatMetricTitle(stepTitle, repeatIndex, input.repeatCount ?? 1);
      const metricKey = `${repeatIndex}:${stepTitle}`;

      if (payload.type === 'step-begin' && stepTitle) {
        stepMetrics.set(metricKey, {
          title: metricTitle,
          status: 'running',
          repeatIndex,
          testTitle: payload.testTitle,
        });
        run.currentStep = metricTitle;
      }

      if (payload.type === 'step-end' && stepTitle) {
        stepMetrics.set(metricKey, {
          title: metricTitle,
          status: payload.status === 'failed' ? 'failed' : 'passed',
          repeatIndex,
          testTitle: payload.testTitle,
          durationMs: payload.durationMs,
          error: payload.error,
        });
      }

      run.stepMetrics = [...stepMetrics.values()];
      input.onUpdate({
        kind: 'progress',
        message: 'Executing test…',
        currentStep: run.currentStep,
        stepMetrics: run.stepMetrics,
        terminalOutput: run.terminalOutput,
      });
    });

    consumeLines(child.stderr, (line) => {
      if (
        line.includes("The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.") ||
        line.includes('Use `node --trace-warnings')
      ) {
        return;
      }
      stderrLines.push(line);
      appendTerminalOutput(line);
      if (stderrLines.length > 30) {
        stderrLines.shift();
      }
    });

    const exitCode = await waitForChild(child);
    this.activeRuns.delete(input.sessionId);
    run.completedAt = new Date().toISOString();
    run.durationMs = new Date(run.completedAt).getTime() - new Date(run.startedAt).getTime();
    run.status = exitCode === 0 ? 'passed' : 'failed';
    run.diagnostics = await collectDiagnostics(jsonReportPath, stderrLines);
    run.terminalOutput = outputLines.filter(Boolean).join('\n');

    input.onUpdate({
      kind: 'complete',
      run,
    });
  }

  async stopRun(sessionId: string): Promise<boolean> {
    const child = this.activeRuns.get(sessionId);
    if (!child) {
      return false;
    }

    this.activeRuns.delete(sessionId);
    try {
      child.kill('SIGTERM');
      return true;
    } catch {
      return false;
    }
  }

  private spawnPlaywright(
    args: string[],
    options: {
      stdio?: 'ignore' | 'pipe';
      env?: Record<string, string>;
    } = {},
  ): ChildProcessWithoutNullStreams {
    const cliPath = path.join(this.appRoot, 'node_modules', 'playwright', 'cli.js');
    return spawn(process.execPath, [cliPath, ...args], {
      cwd: this.appRoot,
      env: {
        ...this.getPlaywrightEnv(),
        ...options.env,
      },
      stdio: options.stdio ?? 'pipe',
    }) as ChildProcessWithoutNullStreams;
  }

  private getPlaywrightEnv(): Record<string, string> {
    return {
      ...sanitizeEnv(process.env),
      ELECTRON_RUN_AS_NODE: '1',
      NODE_PATH: path.join(this.appRoot, 'node_modules'),
      PLAYWRIGHT_BROWSERS_PATH: this.browsersPath,
      PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '0',
    };
  }

  private getBrowserCliArgs(): string[] {
    return this.browserPreference === 'msedge' ? ['--browser', 'chromium', '--channel', 'msedge'] : ['--browser', 'chromium'];
  }
}

function consumeLines(stream: NodeJS.ReadableStream, onLine: (line: string) => void): void {
  let buffer = '';
  stream.on('data', (chunk: Buffer | string) => {
    buffer += chunk.toString();
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (line.trim()) {
        onLine(line);
      }
    }
  });
}

function waitForChild(child: ChildProcessWithoutNullStreams): Promise<number | null> {
  return new Promise((resolve) => {
    child.on('exit', (code) => resolve(code));
  });
}

async function collectDiagnostics(jsonReportPath: string, stderrLines: string[]): Promise<string[]> {
  const diagnostics = summarizeDiagnostics(stderrLines);

  try {
    const raw = await fs.readFile(jsonReportPath, 'utf8');
    const report = JSON.parse(raw) as Record<string, unknown>;
    extractStrings(report).slice(0, 8).forEach((value) => diagnostics.push(value));
  } catch {
    if (diagnostics.length === 0) {
      diagnostics.push('No JSON report was generated.');
    }
  }

  return [...new Set(diagnostics.map(cleanDiagnostic).filter(Boolean))].slice(0, 10);
}

function extractStrings(input: unknown): string[] {
  const results: string[] = [];

  if (typeof input === 'string') {
    if (
      input.length > 12 &&
      (input.toLowerCase().includes('error') ||
        input.toLowerCase().includes('expect') ||
        input.toLowerCase().includes('timeout') ||
        input.toLowerCase().includes('failed'))
    ) {
      results.push(input);
    }
    return results;
  }

  if (Array.isArray(input)) {
    for (const item of input) {
      results.push(...extractStrings(item));
    }
    return results;
  }

  if (input && typeof input === 'object') {
    for (const value of Object.values(input)) {
      results.push(...extractStrings(value));
    }
  }

  return results;
}

function sanitizeEnv(source: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(source).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );
}

function requireValidUrl(targetUrl?: string): string {
  const result = parseUserBaseUrl(targetUrl ?? '');
  if (!result.ok || !result.normalized) {
    throw new Error(result.error ?? 'Enter a valid URL.');
  }
  return result.normalized;
}

function summarizeDiagnostics(stderrLines: string[]): string[] {
  const raw = stderrLines.join('\n');
  const diagnostics: string[] = [];

  if (raw.includes("Cannot find module '@playwright/test'")) {
    diagnostics.push(
      'Playwright test dependency could not be resolved for the generated spec. The app will re-save drafts into its local workspace before running.',
    );
  }

  if (raw.includes('Error: No tests found.')) {
    diagnostics.push('Playwright did not discover a runnable test in the generated spec.');
  }

  if (raw.toLowerCase().includes('timeout')) {
    diagnostics.push('The Playwright run timed out before it finished.');
  }

  if (raw.toLowerCase().includes('expect')) {
    diagnostics.push('An assertion failed during test execution.');
  }

  if (diagnostics.length === 0) {
    return stderrLines;
  }

  return diagnostics;
}

function formatMetricTitle(title: string, repeatIndex: number, repeatCount: number): string {
  if (repeatCount <= 1) {
    return title;
  }

  return `Repeat ${repeatIndex + 1}: ${title}`;
}

function cleanDiagnostic(value: string): string {
  const cleaned = value
    .replace(/\u001b\[[0-9;]*m/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    return '';
  }

  if (cleaned.includes("The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.")) {
    return '';
  }

  if (cleaned.includes('Use `node --trace-warnings')) {
    return '';
  }

  return cleaned;
}
