import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Finding, NeedsApproval } from '../../schema/events.js';
import type { Hash } from '../../schema/hash.js';
import type { TrustDecision, TrustSubject } from '../../schema/trust.js';
import type { Verdict } from '../../schema/primitives.js';
import { runGit } from '../../store/git.js';
import type { StoreLayout } from '../../store/paths.js';
import { decideTrustSubject, readGuardTrustEntries, sha256Digest } from './trust.js';

/**
 * Agent/hook configuration tamper detection (spec §10.1, M4 D4).
 * Subjects carry only stable non-absolute labels and content digests; file
 * contents and absolute paths are never stored in trust records or findings.
 */

export interface AgentConfigSubject {
  subject: Extract<TrustSubject, { kind: 'agent-config' }>;
  /** Stable label equal to subject.path (relative or `plugin:scope`). */
  label: string;
}

export interface AgentConfigSubjectOptions {
  agent?: string;
  repoDir: string;
  homeDir: string;
  configHome?: string;
  env?: NodeJS.ProcessEnv;
}

const MAX_CONFIG_BYTES = 1024 * 1024;

function pluginPath(scope: 'user' | 'project', options: AgentConfigSubjectOptions): string {
  if (scope === 'project') {
    return path.join(options.repoDir, '.opencode', 'plugins', 'agentkit.js');
  }
  const configHome =
    options.configHome ??
    options.env?.XDG_CONFIG_HOME ??
    path.join(options.homeDir, '.config');
  return path.join(configHome, 'opencode', 'plugins', 'agentkit.js');
}

function fileDigest(file: string): Hash | undefined {
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > MAX_CONFIG_BYTES) return undefined;
    return sha256Digest(readFileSync(file));
  } catch {
    return undefined;
  }
}

function trackedProjectConfigFiles(repoDir: string): string[] {
  const result = runGit(
    ['ls-files', '-z', '--', '.opencode', 'opencode.json', 'opencode.jsonc'],
    { cwd: repoDir, allowFailure: true, timeoutMs: 5000 },
  );
  if (result.status !== 0) return [];
  return result.stdout
    .toString('utf8')
    .split('\0')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/**
 * Compute the current agent-config subjects. Deterministic ordering by label.
 */
export function collectAgentConfigSubjects(
  options: AgentConfigSubjectOptions,
): AgentConfigSubject[] {
  const agent = options.agent ?? 'opencode';
  const byLabel = new Map<string, AgentConfigSubject>();
  const add = (label: string, digest: Hash): void => {
    byLabel.set(label, {
      label,
      subject: { kind: 'agent-config', agent, path: label, digest },
    });
  };

  for (const scope of ['user', 'project'] as const) {
    const target = pluginPath(scope, options);
    const digest = fileDigest(target);
    if (digest !== undefined) add(`plugin:${scope}`, digest);
  }

  for (const relative of trackedProjectConfigFiles(options.repoDir)) {
    if (relative === '.opencode/plugins/agentkit.js') continue;
    const digest = fileDigest(path.join(options.repoDir, relative));
    if (digest !== undefined) add(relative, digest);
  }

  // Project git hooks are hook configuration; include non-sample hooks.
  const hooksDir = path.join(options.repoDir, '.git', 'hooks');
  try {
    const names = existsSync(hooksDir) ? readdirSync(hooksDir) : [];
    for (const name of names.sort()) {
      if (name.endsWith('.sample') || name.startsWith('.')) continue;
      const file = path.join(hooksDir, name);
      const digest = fileDigest(file);
      if (digest !== undefined) add(`git-hook:${name}`, digest);
    }
  } catch {
    // Missing/unreadable hooks directory: no hook subjects.
  }

  return [...byLabel.values()].sort((a, b) => a.label.localeCompare(b.label));
}

export interface AgentConfigTrustStatus {
  label: string;
  subject: TrustSubject;
  decision: TrustDecision;
}

export interface TamperEvaluation {
  verdict: Verdict;
  findings: Finding[];
  needsApproval?: NeedsApproval[];
  statuses: AgentConfigTrustStatus[];
  integrityError?: string;
}

function verdictRank(a: Verdict, b: Verdict): boolean {
  const rank: Record<Verdict, number> = { allow: 0, warn: 1, ask: 2, deny: 3 };
  return rank[b] > rank[a];
}

export function evaluateAgentConfigTamper(options: {
  repoDir: string;
  homeDir: string;
  configHome?: string;
  env?: NodeJS.ProcessEnv;
  layout: StoreLayout;
  repoId: string;
  profile?: 'default' | 'strict';
}): TamperEvaluation {
  const profile = options.profile ?? 'default';
  const subjects = collectAgentConfigSubjects({
    repoDir: options.repoDir,
    homeDir: options.homeDir,
    ...(options.configHome !== undefined ? { configHome: options.configHome } : {}),
    ...(options.env !== undefined ? { env: options.env } : {}),
  });
  const findings: Finding[] = [];
  const needsApproval: NeedsApproval[] = [];
  const statuses: AgentConfigTrustStatus[] = [];
  let verdict: Verdict = 'allow';

  let entries;
  try {
    entries = readGuardTrustEntries(options.layout, options.repoId);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    findings.push({
      id: 'trust-store-integrity',
      class: 'detect',
      severity: 'high',
      message: `trust store tampered or unreadable: ${message}`,
      rule: 'trust-store-integrity',
    });
    verdict = profile === 'strict' ? 'deny' : 'warn';
    return {
      verdict,
      findings,
      statuses,
      integrityError: message,
    };
  }

  for (const entry of subjects) {
    const decision = decideTrustSubject(entries, entry.subject);
    statuses.push({ label: entry.label, subject: entry.subject, decision });
    if (decision.state === 'trusted') continue;
    // First-seen is the normal TOFU state until a human approves; drift
    // (changed/revoked) is the actionable tamper signal.
    if (decision.reason === 'first-seen') continue;
    const changed = decision.reason === 'changed';
    findings.push({
      id: changed ? 'agent-config-changed' : `agent-config-${decision.reason}`,
      class: 'detect',
      severity: changed ? 'high' : 'medium',
      message:
        decision.reason === 'changed' && decision.previous !== undefined
          ? `agent-config ${entry.label}: untrusted: changed (previous=${decision.previous})`
          : `agent-config ${entry.label}: untrusted: ${decision.reason}`,
      path: entry.label,
      rule: 'agent-config-trust',
    });
    needsApproval.push({
      kind: 'agent-config',
      subject: entry.label,
      digest: entry.subject.digest,
      message: `approve agent-config ${entry.label} ${entry.subject.digest}`,
    });
    const next: Verdict = profile === 'strict' ? 'deny' : 'warn';
    if (verdictRank(verdict, next)) verdict = next;
  }

  return {
    verdict,
    findings,
    ...(needsApproval.length > 0 ? { needsApproval } : {}),
    statuses,
  };
}
