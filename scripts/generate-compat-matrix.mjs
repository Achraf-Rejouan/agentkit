// Generate docs/compat-matrix.md from the compiled OpenCode capability records.
// Run after `pnpm build`: `node scripts/generate-compat-matrix.mjs > docs/compat-matrix.md`
import { opencodeCapabilities } from '../dist/adapters/opencode/capabilities.js';

const versions = [
  { label: '2.6.6', probe: '2.6.6', note: 'recorded probe/acceptance evidence' },
  { label: '2.7.0', probe: '2.7.0', note: 'recorded manual acceptance + M4 live canary' },
  { label: '2.7.1 (unrecorded example)', probe: '2.7.1', note: 'any unrecorded version' },
];

const notes = [];
const lines = [
  '# Compatibility matrix',
  '',
  'Generated from the OpenCode capability records in',
  '`src/adapters/opencode/capabilities.ts` (`opencodeCapabilities`) for',
  'OpenCode `2.6.6` and `2.7.0`, plus one unrecorded version (`2.7.1`) to show',
  'the all-`assumed` fallback. Regenerate after building with:',
  '',
  '```sh',
  'pnpm build && node scripts/generate-compat-matrix.mjs > docs/compat-matrix.md',
  '```',
  '',
  '`observed` means the hook behavior was recorded on that exact OpenCode',
  'version (probe or acceptance evidence); `assumed` means it was not observed',
  'on that version. Confidence is not a promise that the agent honors a block:',
  'pre-tool enforcement is only `verified` after a matching live canary records',
  'a `BlockStatus` for the installed version, and becomes `stale` after an',
  'agent upgrade. `session.created` (`session.start`) is assumed on every',
  'version because it was never observed. See `docs/M3-manual-acceptance.md`',
  'and `docs/M4-manual-acceptance.md` for the recorded runs.',
  '',
  '| Agent | Version | Event kind | Native hook | Effects | Sync | Fail mode | Confidence |',
  '|---|---|---|---|---|---|---|---|',
];

for (const { label, probe, note } of versions) {
  const caps = await opencodeCapabilities({
    homeDir: '/tmp/agentkit-home',
    repoDir: '/tmp/agentkit-repo',
    env: {},
    platform: 'linux',
    now: () => new Date('2026-12-31T00:00:00.000Z'),
    agentVersion: probe,
  });
  for (const event of caps.events) {
    lines.push(
      `| ${caps.agent} | ${label} | ${event.kind} | ${event.native} | ${event.effects.join(', ')} | ${event.sync ? 'yes' : 'no'} | ${event.failMode} | ${event.confidence} |`,
    );
  }
  notes.push(`- **${label}**: ${note}.`);
}

lines.push(
  '',
  ...notes,
  '',
  'Adapter facts for these versions: `trust=fingerprint`;',
  '`configScopes=user, project`; `hookTimeoutBehavior=unknown`;',
  '`runsViaShell=false`; `file.edited` is omitted (not supported).',
  'Every other OpenCode version returns `versionRange=*` and `assumed` for all',
  'hooks (planner/doctor surface the per-version confidence).',
  '',
);

process.stdout.write(lines.join('\n'));
