import { redact, stripAnsi } from '../schema/redact.js';
import type { Decision } from '../schema/events.js';
import type { VerifyReport } from '../modules/verify/report.js';

/**
 * Report rendering (spec §9.5, §12.5, §15.2 "Failure, fallback and planning"):
 * short structured ≤ 2000 chars, ANSI-stripped/redacted untrusted excerpts
 * (≤ 40 lines) quoted, and the exact provenance labels. Reports never change
 * verdicts; rendering failure falls back to fixed plain text.
 */

export const REPORT_MAX_CHARS = 2000;
export const REPORT_EXCERPT_MAX_LINES = 40;

export type ProvenanceLabel = string;

export function provenanceLabel(
  decision: Pick<Decision, 'verdict' | 'guard'> & { flags?: readonly string[] },
): ProvenanceLabel {
  if (decision.guard === 'degraded') {
    return decision.verdict === 'deny'
      ? 'degraded: denied (Guard unavailable)'
      : 'degraded: allowed (Guard unavailable)';
  }
  switch (decision.verdict) {
    case 'allow':
      return 'evaluated: allowed';
    case 'deny':
      return 'evaluated: denied';
    case 'warn':
      return 'evaluated: warn';
    case 'ask':
      return 'evaluated: ask';
  }
}

export interface ReportFragment {
  label: string;
  lines: readonly string[];
}

export interface RenderReportOptions {
  verifyReport?: VerifyReport;
  fragments?: readonly ReportFragment[];
  excerpts?: readonly string[];
  label?: 'UNVERIFIED' | 'UNRESOLVED';
  maxChars?: number;
}

/** Quote untrusted excerpts: ANSI-stripped, redacted, ≤ 40 lines. */
export function quoteUntrusted(text: string): string[] {
  const cleaned = redact(stripAnsi(text))
    .split(/\r?\n/)
    .slice(0, REPORT_EXCERPT_MAX_LINES)
    .map((line) => `| ${line}`);
  return cleaned;
}

function cleanLine(line: string): string {
  return redact(stripAnsi(line)).replace(/[\r\n]+/g, ' ');
}

export function renderReport(decision: Decision, options: RenderReportOptions = {}): string {
  const maxChars = options.maxChars ?? REPORT_MAX_CHARS;
  const lines: string[] = [];
  const head = [
    provenanceLabel(decision),
    `risk=${decision.risk}`,
    ...(options.label !== undefined ? [options.label] : []),
  ];
  lines.push(head.join(' '));
  for (const finding of decision.findings.slice(0, 20)) {
    lines.push(
      cleanLine(
        `finding ${finding.severity} ${finding.class} [${finding.id}] ${finding.message}${
          finding.path !== undefined ? ` (${finding.path})` : ''
        }`,
      ),
    );
  }
  for (const degradation of decision.degradations) {
    lines.push(cleanLine(`degraded ${degradation.from}->${degradation.to}: ${degradation.reason}`));
  }
  if (decision.flags.length > 0) {
    lines.push(`flags: ${decision.flags.join(', ')}`);
  }
  if (options.verifyReport !== undefined) {
    const report = options.verifyReport;
    lines.push(`verify: verdict=${report.verdict}`);
    if (report.trust !== undefined) lines.push(cleanLine(`trust: ${report.trust}`));
    if (report.stagedMatchesWorktree !== undefined) {
      lines.push(
        cleanLine(
          `staged-worktree: differs (checks ran on the working tree) paths=${report.stagedMatchesWorktree.differs.join(',')}`,
        ),
      );
    }
    for (const item of report.items) {
      const parts = [`check ${item.checkId}:`, `source=${item.source}`];
      if (item.status !== undefined) parts.push(`status=${item.status}`);
      if (item.reason !== undefined) parts.push(`reason=${item.reason}`);
      lines.push(cleanLine(parts.join(' ')));
    }
  }
  for (const fragment of options.fragments ?? []) {
    lines.push(cleanLine(fragment.label));
    for (const line of fragment.lines) lines.push(cleanLine(line));
  }
  if (options.excerpts !== undefined && options.excerpts.length > 0) {
    lines.push('quoted untrusted output:');
    for (const excerpt of options.excerpts) {
      for (const quoted of quoteUntrusted(excerpt)) lines.push(quoted);
    }
  }
  let output = '';
  for (const line of lines) {
    const next = output.length === 0 ? line : `${output}\n${line}`;
    if (next.length > maxChars) {
      const suffix = '\n…(truncated)';
      const room = Math.max(0, maxChars - suffix.length);
      output = `${output.slice(0, room)}${suffix}`.slice(0, maxChars);
      break;
    }
    output = next;
  }
  return output;
}

/** Fixed plain-text fallback when report rendering itself fails. */
export function fixedFallbackReport(decision: Decision): string {
  const lines = [
    provenanceLabel(decision),
    `risk=${decision.risk}`,
    `findings=${decision.findings.length}`,
    `flags=${decision.flags.join(',') || 'none'}`,
  ];
  return lines.join('\n').slice(0, REPORT_MAX_CHARS);
}
