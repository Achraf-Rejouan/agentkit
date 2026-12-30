import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  collectAgentConfigSubjects,
  evaluateAgentConfigTamper,
} from '../../../src/modules/guard/tamper.js';
import { appendTrustRecord } from '../../../src/modules/verify/trust.js';
import { createGuardModule } from '../../../src/modules/guard/module.js';
import { runPipeline } from '../../../src/pipeline/pipeline.js';
import { makeCliFixture, makeCtx, git, runCli } from '../../helpers/cli-helpers.js';
import { makeEvent } from '../../pipeline/helpers.js';

/**
 * M4-TG-8/10, M4-R-5: agent-config tamper subjects and digests (relative
 * labels, never absolute paths or contents), first-seen TOFU skip, change
 * detection at session.start, turn.end and doctor.
 */

const CONFIG = `version: 1
checks:
  ok:
    run: [node, -e, process.exit(0)]
    tools: [node]
requirements:
  completion:
    - { check: ok, minCoverage: full }
`;

function setup(prefix: string) {
  const fx = makeCliFixture(prefix, {
    files: {
      '.agentkit/config.yml': CONFIG,
      'opencode.json': '{"plugin":[]}\n',
    },
  });
  const projectPlugin = path.join(fx.repoDir, '.opencode', 'plugins', 'agentkit.js');
  mkdirSync(path.dirname(projectPlugin), { recursive: true });
  writeFileSync(projectPlugin, '// managed plugin v1\n');
  const userPlugin = path.join(fx.home, '.config', 'opencode', 'plugins', 'agentkit.js');
  mkdirSync(path.dirname(userPlugin), { recursive: true });
  writeFileSync(userPlugin, '// user plugin v1\n');
  const hook = path.join(fx.repoDir, '.git', 'hooks', 'pre-commit');
  mkdirSync(path.dirname(hook), { recursive: true });
  writeFileSync(hook, '#!/bin/sh\necho ok\n', { mode: 0o755 });
  git(fx, ['add', '.agentkit/config.yml', 'opencode.json']);
  git(fx, ['commit', '-q', '-m', 'init']);
  return { fx, projectPlugin, userPlugin, hook };
}

function subjects(options: {
  repoDir: string;
  homeDir: string;
  configHome?: string;
}) {
  return collectAgentConfigSubjects({
    repoDir: options.repoDir,
    homeDir: options.homeDir,
    ...(options.configHome !== undefined ? { configHome: options.configHome } : {}),
  });
}

describe('agent-config tamper detection (M4-TG-8/10)', () => {
  it('subjects use relative labels and content digests only (no absolute paths or contents)', () => {
    const { fx } = setup('guard-tamper-subjects-');
    const collected = subjects({ repoDir: fx.repoDir, homeDir: fx.home });
    const labels = collected.map((entry) => entry.label);
    expect(labels).toEqual([
      'git-hook:pre-commit',
      'opencode.json',
      'plugin:project',
      'plugin:user',
    ]);
    for (const entry of collected) {
      expect(entry.subject.kind).toBe('agent-config');
      expect(entry.subject.path).toBe(entry.label);
      expect(entry.subject.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    }
    const serialized = JSON.stringify(collected);
    expect(serialized).not.toContain(fx.root);
    expect(serialized).not.toContain(fx.repoDir);
    expect(serialized).not.toContain(fx.home);
    expect(serialized).not.toContain('managed plugin v1');
    expect(serialized).not.toContain('user plugin v1');
    expect(serialized).not.toContain('echo ok');
  });

  it('first-seen is skipped; changed plugin/config digest is found at session.start, turn.end and doctor', async () => {
    const { fx, projectPlugin } = setup('guard-tamper-detect-');
    const options = {
      repoDir: fx.repoDir,
      homeDir: fx.home,
      layout: fx.layout,
      repoId: fx.repoId,
      env: fx.env,
    };
    // First-seen: no finding, no approval prompt.
    const first = evaluateAgentConfigTamper(options);
    expect(first.verdict).toBe('allow');
    expect(first.findings).toEqual([]);
    expect(first.needsApproval).toBeUndefined();

    // Approve the current project plugin digest.
    const approved = collectAgentConfigSubjects({
      repoDir: fx.repoDir,
      homeDir: fx.home,
      env: fx.env,
    }).find((entry) => entry.label === 'plugin:project')!;
    await appendTrustRecord(fx.layout, fx.repoId, makeCtx(fx), {
      v: 1,
      subject: approved.subject,
      decision: 'approved',
      at: '2026-12-29T12:00:00.000Z',
      via: 'tty-prompt',
    });

    // Unchanged: trusted, no finding.
    expect(evaluateAgentConfigTamper(options).verdict).toBe('allow');

    // Change the managed plugin: detected as untrusted: changed.
    writeFileSync(projectPlugin, '// managed plugin v2 (tampered)\n');
    const changed = evaluateAgentConfigTamper(options);
    expect(changed.verdict).toBe('warn');
    expect(changed.findings).toEqual([
      expect.objectContaining({
        rule: 'agent-config-trust',
        message: expect.stringContaining('plugin:project: untrusted: changed'),
        path: 'plugin:project',
      }),
    ]);
    expect(changed.findings[0]?.message).not.toContain(fx.repoDir);
    expect(changed.needsApproval).toEqual([
      expect.objectContaining({
        kind: 'agent-config',
        subject: 'plugin:project',
        digest: expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
      }),
    ]);
    const strict = evaluateAgentConfigTamper({ ...options, profile: 'strict' });
    expect(strict.verdict).toBe('deny');

    // Hook pipeline: session.start and turn.end both detect the drift.
    const guard = createGuardModule({
      repoDir: fx.repoDir,
      repoId: fx.repoId,
      layout: fx.layout,
      homeDir: fx.home,
      env: fx.env,
    });
    for (const kind of ['session.start', 'turn.end'] as const) {
      const result = await runPipeline({
        event: makeEvent({ kind, tool: undefined }),
        guard,
        policy: { profile: 'default', hookTimeoutMs: 500 },
      });
      expect(result.decision.guard, kind).toBe('evaluated');
      expect(result.decision.verdict, kind).toBe('warn');
      expect(result.decision.findings.some((f) => f.rule === 'agent-config-trust'), kind).toBe(true);
      expect(result.decision.needsApproval?.some((n) => n.kind === 'agent-config'), kind).toBe(true);
      expect(result.report, kind).toContain('plugin:project');
    }

    // Doctor reports the same untrusted: changed state and flags it.
    const doctor = runCli(fx, ['doctor']);
    expect(doctor.status, doctor.stderr).toBe(0);
    const line = doctor.stdout
      .split('\n')
      .find((candidate) => candidate.startsWith('agent-config plugin:project:'));
    expect(line).toContain('state=untrusted reason=changed');
    expect(line).toContain('digest=sha256:');
    expect(doctor.stdout).toContain('flags:');
    expect(doctor.stdout.split('\n').find((l) => l.startsWith('flags:'))).toContain('agent-config-changed');
  });

  it('detects changed git hook configuration and tracked project config', async () => {
    const { fx, hook } = setup('guard-tamper-hook-');
    const collected = collectAgentConfigSubjects({
      repoDir: fx.repoDir,
      homeDir: fx.home,
      env: fx.env,
    });
    const hookSubject = collected.find((entry) => entry.label === 'git-hook:pre-commit')!;
    const configSubject = collected.find((entry) => entry.label === 'opencode.json')!;
    await appendTrustRecord(fx.layout, fx.repoId, makeCtx(fx), {
      v: 1,
      subject: hookSubject.subject,
      decision: 'approved',
      at: '2026-12-29T12:00:00.000Z',
      via: 'tty-prompt',
    });
    await appendTrustRecord(fx.layout, fx.repoId, makeCtx(fx), {
      v: 1,
      subject: configSubject.subject,
      decision: 'approved',
      at: '2026-12-29T12:00:01.000Z',
      via: 'tty-prompt',
    });
    writeFileSync(hook, '#!/bin/sh\necho tampered\n', { mode: 0o755 });
    writeFileSync(path.join(fx.repoDir, 'opencode.json'), '{"plugin":["evil"]}\n');
    const tamper = evaluateAgentConfigTamper({
      repoDir: fx.repoDir,
      homeDir: fx.home,
      layout: fx.layout,
      repoId: fx.repoId,
      env: fx.env,
    });
    expect(tamper.findings.some((f) => f.path === 'git-hook:pre-commit')).toBe(true);
    expect(tamper.findings.some((f) => f.path === 'opencode.json')).toBe(true);
    expect(tamper.verdict).toBe('warn');
  });
});
