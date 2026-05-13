import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';

import PDFDocument from 'pdfkit';

import type { ChatSession, RunStepMetric, TestRunRecord } from '../../shared/types.js';

type PdfDoc = InstanceType<typeof PDFDocument>;

interface StepAggregate {
  title: string;
  passed: number;
  failed: number;
}

interface ErrorAggregate {
  label: string;
  count: number;
  percentOfTests: number;
}

interface ReportStats {
  testName: string;
  targetUrl: string;
  browser: string;
  testCount: number;
  stepsPerTest: number;
  passedSteps: number;
  failedSteps: number;
  errorRate: number;
  p95LatencyMs?: number;
  p99LatencyMs?: number;
  stepAggregates: StepAggregate[];
  errorAggregates: ErrorAggregate[];
}

const COLORS = {
  text: '#111827',
  muted: '#4b5563',
  line: '#d1d5db',
  panel: '#f8fafc',
  green: '#16a34a',
  red: '#dc2626',
  redSoft: '#fee2e2',
  blue: '#2563eb',
};

export async function createPdfReport(session: ChatSession, run: TestRunRecord, outputPath: string): Promise<void> {
  await fsPromises.mkdir(path.dirname(outputPath), { recursive: true });

  const stats = buildReportStats(session, run);

  await new Promise<void>((resolve, reject) => {
    const doc = new PDFDocument({ margin: 44, size: 'LETTER' });
    const stream = doc.pipe(fs.createWriteStream(outputPath));

    stream.on('finish', () => resolve());
    stream.on('error', reject);

    renderTitle(doc, run, stats);
    renderOverallStats(doc, stats);
    renderResultsGraph(doc, stats);
    renderErrorBreakdown(doc, stats);
    renderArtifacts(doc, run);

    doc.end();
  });
}

function renderTitle(doc: PdfDoc, run: TestRunRecord, stats: ReportStats): void {
  const statusLabel = run.status === 'passed' ? 'Success' : run.status === 'failed' ? 'Fail' : titleCase(run.status);
  const title = `${stats.testName} - ${formatDateTime(run.startedAt)} - ${statusLabel}`;

  doc.fillColor(COLORS.text).fontSize(22).text(title, { lineGap: 4 });
  doc.moveDown(0.8);
  doc.fontSize(11).fillColor(COLORS.muted).text(`Target URL: ${stats.targetUrl}`);
  doc.text(`Browser: ${stats.browser}`);
  doc.text(`Completed: ${run.completedAt ? formatDateTime(run.completedAt) : 'Still running'}`);
}

function renderOverallStats(doc: PdfDoc, stats: ReportStats): void {
  addSectionHeading(doc, 'Overall Stats');

  const rows = [
    ['Number of tests performed', String(stats.testCount)],
    ['Total steps per test', String(stats.stepsPerTest)],
    ['Number of successful steps (overall)', String(stats.passedSteps)],
    ['Number of failed steps (overall)', String(stats.failedSteps)],
    ['Error rate (overall)', `${stats.errorRate.toFixed(2)}%`],
    ['P95 latency', formatMs(stats.p95LatencyMs)],
    ['P99 latency', formatMs(stats.p99LatencyMs)],
  ];

  const startX = contentLeft(doc);
  const valueWidth = 150;
  const labelWidth = contentWidth(doc) - valueWidth;
  for (const [label, value] of rows) {
    ensureSpace(doc, 22);
    const y = doc.y;
    doc
      .roundedRect(startX, y, labelWidth + valueWidth, 20, 5)
      .fillAndStroke(COLORS.panel, COLORS.line)
      .fillColor(COLORS.text)
      .fontSize(9.5)
      .text(label, startX + 8, y + 6, { width: labelWidth - 16 })
      .fillColor(COLORS.blue)
      .text(value, startX + labelWidth + 8, y + 6, { width: valueWidth - 16 });
    doc.y = y + 24;
  }
  doc.x = contentLeft(doc);
}

function renderResultsGraph(doc: PdfDoc, stats: ReportStats): void {
  addSectionHeading(doc, 'Test Results Graph');

  if (stats.stepAggregates.length === 0) {
    doc.fontSize(10).fillColor(COLORS.muted).text('No step telemetry was captured.');
    return;
  }

  ensureSpace(doc, 210);

  const left = contentLeft(doc) + 24;
  const top = doc.y + 8;
  const chartWidth = contentWidth(doc) - 42;
  const chartHeight = 120;
  const axisBottom = top + chartHeight;
  const maxTests = Math.max(stats.testCount, 1);
  const slotWidth = chartWidth / stats.stepAggregates.length;
  const barWidth = Math.max(5, Math.min(54, slotWidth * 0.52));

  doc
    .strokeColor(COLORS.line)
    .lineWidth(1)
    .moveTo(left, top)
    .lineTo(left, axisBottom)
    .lineTo(left + chartWidth, axisBottom)
    .stroke();

  for (const tick of [0, Math.ceil(maxTests / 2), maxTests]) {
    const y = axisBottom - (tick / maxTests) * chartHeight;
    doc.strokeColor(COLORS.line).moveTo(left - 4, y).lineTo(left + chartWidth, y).stroke();
    doc.fillColor(COLORS.muted).fontSize(8).text(String(tick), left - 24, y - 4, { width: 18, align: 'right' });
  }

  stats.stepAggregates.forEach((step, index) => {
    const x = left + index * slotWidth + (slotWidth - barWidth) / 2;
    const passedHeight = (step.passed / maxTests) * chartHeight;
    const failedHeight = (step.failed / maxTests) * chartHeight;
    const failedY = axisBottom - passedHeight - failedHeight;
    const passedY = axisBottom - passedHeight;

    doc.rect(x, passedY, barWidth, passedHeight || 0.5).fill(COLORS.green);
    doc.rect(x, failedY, barWidth, failedHeight || 0).fill(COLORS.red);
    doc
      .fillColor(COLORS.text)
      .fontSize(7)
      .text(truncate(step.title, Math.max(6, Math.floor(slotWidth / 5))), left + index * slotWidth, axisBottom + 8, {
        width: slotWidth,
        align: 'center',
      });
  });

  doc
    .rect(left + chartWidth - 126, top - 24, 10, 10)
    .fill(COLORS.green)
    .fillColor(COLORS.muted)
    .fontSize(8)
    .text('Success', left + chartWidth - 112, top - 25)
    .rect(left + chartWidth - 62, top - 24, 10, 10)
    .fill(COLORS.red)
    .fillColor(COLORS.muted)
    .text('Failure', left + chartWidth - 48, top - 25);

  doc.x = contentLeft(doc);
  doc.y = axisBottom + 34;
}

function renderErrorBreakdown(doc: PdfDoc, stats: ReportStats): void {
  addSectionHeading(doc, 'Error Breakdown');

  if (stats.errorAggregates.length === 0) {
    doc.fontSize(10).fillColor(COLORS.muted).text('No step errors were recorded.');
    return;
  }

  renderTableHeader(doc, ['Error', 'Count', '% of failed'], tableWidths(doc));
  for (const error of stats.errorAggregates) {
    renderTableRow(doc, [error.label, String(error.count), `${error.percentOfTests.toFixed(2)}%`], tableWidths(doc), error.count > 0);
  }
  doc.x = contentLeft(doc);
}

function renderArtifacts(doc: PdfDoc, run: TestRunRecord): void {
  addSectionHeading(doc, 'Artifacts');
  const artifacts = [
    ['Spec', run.specPath ?? 'Unavailable'],
    ['HTML report', run.htmlReportPath ?? 'Unavailable'],
    ['JSON report', run.jsonReportPath ?? 'Unavailable'],
  ];

  for (const [label, value] of artifacts) {
    ensureSpace(doc, 26);
    doc.fillColor(COLORS.muted).fontSize(9).text(`${label}: `, { continued: true }).fillColor(COLORS.text).text(value);
  }
}

function renderTableHeader(doc: PdfDoc, labels: string[], widths: number[]): void {
  ensureSpace(doc, 24);
  const x = contentLeft(doc);
  const y = doc.y;
  let cursor = x;
  doc.roundedRect(x, y, widths.reduce((sum, width) => sum + width, 0), 22, 5).fill(COLORS.text);
  labels.forEach((label, index) => {
    doc.fillColor('#ffffff').fontSize(9).text(label, cursor + 8, y + 7, { width: widths[index] - 16 });
    cursor += widths[index];
  });
  doc.y = y + 24;
  doc.x = contentLeft(doc);
}

function renderTableRow(doc: PdfDoc, cells: string[], widths: number[], highlight: boolean): void {
  ensureSpace(doc, 34);
  const x = contentLeft(doc);
  const y = doc.y;
  const rowHeight = Math.max(28, doc.heightOfString(cells[0], { width: widths[0] - 16 }) + 14);
  let cursor = x;

  doc.roundedRect(x, y, widths.reduce((sum, width) => sum + width, 0), rowHeight, 5).fillAndStroke(highlight ? COLORS.redSoft : COLORS.panel, COLORS.line);
  cells.forEach((cell, index) => {
    doc.fillColor(index === 0 ? COLORS.text : COLORS.red).fontSize(9).text(cell, cursor + 8, y + 8, { width: widths[index] - 16 });
    cursor += widths[index];
  });
  doc.y = y + rowHeight + 4;
  doc.x = contentLeft(doc);
}

function addSectionHeading(doc: PdfDoc, label: string): void {
  doc.x = contentLeft(doc);
  ensureSpace(doc, 48);
  doc.moveDown(1.2);
  doc.fillColor(COLORS.text).fontSize(15).text(label);
  doc.moveDown(0.4);
  doc.x = contentLeft(doc);
}

function buildReportStats(session: ChatSession, run: TestRunRecord): ReportStats {
  const metrics = run.stepMetrics.filter((metric) => metric.status === 'passed' || metric.status === 'failed');
  const testCount = resolveTestCount(run, metrics);
  const orderedStepNames = resolveStepNames(session, metrics);
  const stepAggregates = orderedStepNames.map((title) => {
    const matching = metrics.filter((metric) => baseStepTitle(metric.title) === title);
    return {
      title,
      passed: matching.filter((metric) => metric.status === 'passed').length,
      failed: matching.filter((metric) => metric.status === 'failed').length,
    };
  });
  const passedSteps = metrics.filter((metric) => metric.status === 'passed').length;
  const failedSteps = metrics.filter((metric) => metric.status === 'failed').length;
  const durations = metrics.map((metric) => metric.durationMs).filter((value): value is number => typeof value === 'number' && Number.isFinite(value));

  return {
    testName: session.draft?.testName || session.title || 'Playwright Test',
    targetUrl: session.targetUrl || session.draft?.targetUrl || 'Not set',
    browser: run.browserName ?? 'Bundled Chromium',
    testCount,
    stepsPerTest: orderedStepNames.length,
    passedSteps,
    failedSteps,
    errorRate: passedSteps + failedSteps === 0 ? 0 : (failedSteps / (passedSteps + failedSteps)) * 100,
    p95LatencyMs: percentile(durations, 0.95),
    p99LatencyMs: percentile(durations, 0.99),
    stepAggregates,
    errorAggregates: buildErrorAggregates(metrics, run.diagnostics, testCount),
  };
}

function resolveTestCount(run: TestRunRecord, metrics: RunStepMetric[]): number {
  if (run.repeatCount && run.repeatCount > 0) {
    return run.repeatCount;
  }

  const repeatIndexes = new Set(metrics.map((metric) => metric.repeatIndex).filter((value): value is number => typeof value === 'number'));
  return Math.max(repeatIndexes.size, 1);
}

function resolveStepNames(session: ChatSession, metrics: RunStepMetric[]): string[] {
  const names = new Set<string>();
  for (const step of session.draft?.steps ?? []) {
    names.add(step.title);
  }
  for (const metric of metrics) {
    names.add(baseStepTitle(metric.title));
  }
  return [...names];
}

function buildErrorAggregates(metrics: RunStepMetric[], diagnostics: string[], testCount: number): ErrorAggregate[] {
  const errors = new Map<string, number>();
  for (const metric of metrics) {
    if (metric.status !== 'failed') {
      continue;
    }
    const label = `${baseStepTitle(metric.title)}: ${cleanError(metric.error ?? 'Step failed')}`;
    errors.set(label, (errors.get(label) ?? 0) + 1);
  }

  if (errors.size === 0) {
    for (const diagnostic of diagnostics) {
      errors.set(cleanError(diagnostic), (errors.get(cleanError(diagnostic)) ?? 0) + 1);
    }
  }

  return [...errors.entries()]
    .map(([label, count]) => ({
      label,
      count,
      percentOfTests: (count / Math.max(testCount, 1)) * 100,
    }))
    .sort((left, right) => right.count - left.count || left.label.localeCompare(right.label));
}

function tableWidths(doc: PdfDoc): number[] {
  const totalWidth = contentWidth(doc);
  return [totalWidth - 140, 58, 82];
}

function contentLeft(doc: PdfDoc): number {
  return doc.page.margins.left;
}

function contentWidth(doc: PdfDoc): number {
  return doc.page.width - doc.page.margins.left - doc.page.margins.right;
}

function percentile(values: number[], rank: number): number | undefined {
  if (values.length === 0) {
    return undefined;
  }
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * rank) - 1);
  return sorted[index];
}

function baseStepTitle(value: string): string {
  return value.replace(/^Repeat \d+:\s*/, '');
}

function cleanError(value: string): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, 180);
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

function formatMs(value?: number): string {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    return 'n/a';
  }
  return `${Math.round(value)} ms`;
}

function titleCase(value: string): string {
  return value.slice(0, 1).toUpperCase() + value.slice(1);
}

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}...` : value;
}

function ensureSpace(doc: PdfDoc, needed: number): void {
  if (doc.y + needed > doc.page.height - doc.page.margins.bottom) {
    doc.addPage();
  }
}
