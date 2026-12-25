import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { stringify } from 'yaml';
import { CONFIG_RELATIVE_PATH } from './config.js';
import { planHook, applyHook, type HookPlan, type HookAction } from './hook.js';

/**
 * `init` (spec §14, §9.1 line "init may suggest checks from manifests";
 * ADR-0004 D9): detect toolchains, suggest check definitions, build a pure
 * plan (no writes), then apply — config, pre-commit hook, store dirs.
 * Only checks listed in config ever run (§9.1).
 */

export interface SuggestedCheck {
  id: string;
  run: string[];
  tools: string[];
  /** Source manifest that justified the suggestion (diagnostic only). */
  source: string;
}

export interface InitPlan {
  repoDir: string;
  configPath: string;
  /** Existing config content, if any (init never overwrites a config). */
  existingConfig?: string;
  /** YAML that apply would write (undefined when a config already exists). */
  nextConfig?: string;
  suggested: SuggestedCheck[];
  hook: HookPlan;
  /** Store directories apply would create. */
  storeInit: boolean;
  /** Pure preview lines; apply performs exactly these steps. */
  preview: string[];
}

function readJson(file: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Missing or invalid manifest: no suggestions from it.
  }
  return undefined;
}

function packageManager(repoDir: string): string {
  if (existsSync(path.join(repoDir, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(path.join(repoDir, 'yarn.lock'))) return 'yarn';
  return 'npm';
}

/** Node suggestion: package.json scripts (lint/typecheck/test/build). */
function suggestNode(repoDir: string): SuggestedCheck[] {
  const manifest = readJson(path.join(repoDir, 'package.json'));
  const scripts = manifest?.scripts;
  if (typeof scripts !== 'object' || scripts === null || Array.isArray(scripts)) {
    return [];
  }
  const names = Object.keys(scripts as Record<string, unknown>).filter((name) =>
    ['lint', 'typecheck', 'test', 'build'].includes(name),
  );
  const pm = packageManager(repoDir);
  return names.map((name) => ({
    id: name,
    run: [pm, 'run', name],
    tools: ['node', pm],
    source: 'package.json',
  }));
}

/** JVM suggestion: Maven (pom.xml) or Gradle (build.gradle / gradlew). */
function suggestJvm(repoDir: string): SuggestedCheck[] {
  const suggestions: SuggestedCheck[] = [];
  if (existsSync(path.join(repoDir, 'pom.xml'))) {
    const mvnw = existsSync(path.join(repoDir, 'mvnw'));
    suggestions.push({
      id: 'test',
      run: mvnw ? ['./mvnw', '-q', 'test'] : ['mvn', '-q', 'test'],
      tools: ['java', mvnw ? 'mvnw' : 'mvn'],
      source: 'pom.xml',
    });
  }
  const gradle =
    existsSync(path.join(repoDir, 'build.gradle')) ||
    existsSync(path.join(repoDir, 'build.gradle.kts'));
  if (gradle) {
    const wrapper = existsSync(path.join(repoDir, 'gradlew'));
    suggestions.push({
      id: 'gradle-test',
      run: wrapper ? ['./gradlew', 'test'] : ['gradle', 'test'],
      tools: ['java', wrapper ? 'gradlew' : 'gradle'],
      source: 'build.gradle',
    });
  }
  return suggestions;
}

/** Detect Node/JVM manifests and suggest checks (D9; nothing runs here). */
export function suggestChecks(repoDir: string): SuggestedCheck[] {
  return [...suggestNode(repoDir), ...suggestJvm(repoDir)];
}

function renderConfig(suggested: readonly SuggestedCheck[]): string {
  const document: Record<string, unknown> = {
    version: 1,
    checks: Object.fromEntries(
      suggested.map((check) => [check.id, { run: check.run, tools: check.tools }]),
    ),
    requirements: {
      completion: suggested.map((check) => ({
        check: check.id,
        minCoverage: 'full',
      })),
    },
  };
  return stringify(document);
}

/**
 * Pure plan: everything `init` would do, with no writes (spec §14:
 * "preview diff (pure plan)"). Apply performs exactly the previewed steps.
 */
export function planInit(options: {
  repoDir: string;
  hookPath: string;
  storeExists: boolean;
  nodePath: string;
  cliPath: string;
}): InitPlan {
  const configPath = path.join(options.repoDir, CONFIG_RELATIVE_PATH);
  const existing = existsSync(configPath) ? readFileSync(configPath, 'utf8') : undefined;
  const suggested = suggestChecks(options.repoDir);
  const hook = planHook(options.hookPath, {
    nodePath: options.nodePath,
    cliPath: options.cliPath,
  });

  const preview: string[] = [];
  if (existing !== undefined) {
    preview.push('= .agentkit/config.yml already exists (never overwritten)');
  } else if (suggested.length > 0) {
    preview.push('+ write .agentkit/config.yml with suggested checks:');
    for (const check of suggested) {
      preview.push(`  + ${check.id}: ${check.run.join(' ')} (${check.source})`);
    }
  } else {
    preview.push('= no manifests detected; no config written');
  }
  preview.push(
    hook.action === 'install'
      ? `+ install pre-commit hook at ${path.basename(options.hookPath)}`
      : hook.action === 'update'
        ? `~ update agentkit block in ${path.basename(options.hookPath)}`
        : hook.action === 'already'
          ? '= pre-commit hook already installed'
          : `! pre-commit hook: ${hook.diff}`,
  );
  preview.push(
    options.storeExists ? '= store already initialized' : '+ initialize store directories',
  );

  return {
    repoDir: options.repoDir,
    configPath,
    ...(existing !== undefined ? { existingConfig: existing } : {}),
    ...(existing === undefined && suggested.length > 0
      ? { nextConfig: renderConfig(suggested) }
      : {}),
    suggested,
    hook,
    storeInit: !options.storeExists,
    preview,
  };
}

export interface ApplyInitResult {
  configWritten: boolean;
  hookAction: HookAction;
  storeCreated: boolean;
}

/** Apply a plan: write config, install hook, create store dirs (idempotent). */
export function applyInit(
  plan: InitPlan,
  options: { ensureStoreDirs: () => void },
): ApplyInitResult {
  let configWritten = false;
  if (plan.nextConfig !== undefined && !existsSync(plan.configPath)) {
    mkdirSync(path.dirname(plan.configPath), { recursive: true });
    writeFileSync(plan.configPath, plan.nextConfig, { mode: 0o644 });
    configWritten = true;
  }
  const hookAction = applyHook(plan.hook);
  let storeCreated = false;
  if (plan.storeInit) {
    options.ensureStoreDirs();
    storeCreated = true;
  }
  return { configWritten, hookAction, storeCreated };
}
