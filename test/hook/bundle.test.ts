import { readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * M3-AD-19 (spec §11.4, §15.3; ADR-0005 D8): the bootstrap bundle is
 * dependency-free CommonJS requiring only Node built-ins and contains the
 * static fallback data of the adapters.
 */
describe('hook bootstrap bundle', () => {
  it('dist/hook-bootstrap.cjs requires only Node built-ins and bundles fallback table', () => {
    const root = path.resolve(import.meta.dirname, '..', '..');
    const bundle = readFileSync(path.join(root, 'dist', 'hook-bootstrap.cjs'), 'utf8');
    const builtins = new Set([
      ...builtinModules,
      ...builtinModules.map((name) => `node:${name}`),
    ]);

    const literalRequires = [...bundle.matchAll(/require\((['"])([^'"]+)\1\)/g)].map(
      (match) => match[2]!,
    );
    expect(literalRequires.length).toBeGreaterThan(0);
    for (const name of literalRequires) {
      expect(builtins.has(name), `unexpected require(${name})`).toBe(true);
    }
    // No dynamic require other than the lazily-loaded main bundle path.
    const allRequires = [...bundle.matchAll(/require\(([^)]*)\)/g)].map((match) => match[1]!);
    for (const arg of allRequires) {
      const trimmed = arg.trim();
      if (trimmed.startsWith("'") || trimmed.startsWith('"')) continue;
      expect(trimmed, `unexpected dynamic require(${trimmed})`).toMatch(/mainPath/);
    }
    expect(bundle).not.toMatch(/\bfrom\s+['"]zod['"]/);
    expect(bundle).not.toMatch(/require\(['"]zod['"]\)/);
    expect(bundle).not.toMatch(/require\(['"]commander['"]\)/);

    // Static fallback data for every adapter is baked in.
    for (const needle of [
      'tool.execute.before',
      'tool.execute.after',
      'session.experimental.idle',
      'commit.pre',
      'recognized-low-risk-tool',
      'completion-unverified',
      'peek-failed',
      'block',
    ]) {
      expect(bundle).toContain(needle);
    }
    expect(bundle).toMatch(/lowRiskTools:\s*\[\s*["']read["']\s*\]/);
    // The bundle is CommonJS (conservative syntax; no ESM import/export).
    expect(bundle).not.toMatch(/^\s*(?:import|export)\s/m);
    expect(bundle).toContain('module.exports');
  });
});
