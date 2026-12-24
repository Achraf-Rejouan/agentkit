import { describe, expect, it } from 'vitest';
import { redact } from '../../src/schema/redact.js';

interface CorpusCase {
  name: string;
  input: string;
  leaks: string[];
}

// Synthetic-secret corpus (spec §13.5: redaction regressions are tested
// against a synthetic-secret corpus; D2: pure redactor in src/schema).
const corpus: CorpusCase[] = [
  {
    name: 'authorization header',
    input: 'Authorization: Bearer syntheticBearerValue123',
    leaks: ['syntheticBearerValue123'],
  },
  {
    name: 'proxy-authorization header',
    input: 'proxy-authorization: Basic c3ludGhldGljOmNyZWRz',
    leaks: ['c3ludGhldGljOmNyZWRz'],
  },
  {
    name: '--password flag',
    input: 'psql --password synthPassw0rd! --host db',
    leaks: ['synthPassw0rd!'],
  },
  {
    name: 'token= assignment',
    input: 'export TOKEN=syntheticTokenValue42; run',
    leaks: ['syntheticTokenValue42'],
  },
  {
    name: 'URL with credentials',
    input: 'git push https://syntheticUser:syntheticPass@example.test/repo.git',
    leaks: ['syntheticUser', 'syntheticPass'],
  },
  {
    name: 'env assignment with secret name',
    input: 'MY_SECRET_KEY=syntheticKeyValue99 loaded into env',
    leaks: ['syntheticKeyValue99'],
  },
  {
    name: 'private key block',
    input: '-----BEGIN PRIVATE KEY-----\nsyntheticKeyMaterial\n-----END PRIVATE KEY-----',
    leaks: ['syntheticKeyMaterial'],
  },
  {
    name: 'GitHub-style token',
    input: 'found ghp_syntheticghptoken0123456789abcdef in log',
    leaks: ['ghp_syntheticghptoken0123456789abcdef'],
  },
  {
    name: 'Slack token',
    input: 'xoxb-syntheticSlackTokenValue-0123456789abcdef',
    leaks: ['xoxb-syntheticSlackTokenValue'],
  },
  {
    name: 'AWS access key id',
    input: 'key AKIASYNTHETICKEY0123 uses IAM',
    leaks: ['AKIASYNTHETICKEY0123'],
  },
  {
    name: 'OpenAI-style key',
    input: 'sk-syntheticOpenAiKey0123456789abcdefABCD',
    leaks: ['sk-syntheticOpenAiKey0123456789abcdefABCD'],
  },
  {
    name: 'JWT',
    input: 'jwt eyJhbGciOiJIUzI1NiJ9.eyJzeW50aGV0aWMiOiJ2YWx1ZSJ9.c2lnbmF0dXJl',
    leaks: ['eyJhbGciOiJIUzI1NiJ9'],
  },
  {
    name: 'Bearer scheme anywhere',
    input: 'header: Bearer syntheticBearerToken987',
    leaks: ['syntheticBearerToken987'],
  },
  {
    name: 'home directory path',
    input: 'wrote /home/syntheticuser/project/dist/out.js',
    leaks: ['/home/syntheticuser'],
  },
];

describe('pure redactor (spec §13.5, ADR-0004 D2)', () => {
  for (const { name, input, leaks } of corpus) {
    it(`redacts ${name} from the synthetic-secret corpus`, () => {
      const output = redact(input);
      for (const secret of leaks) {
        expect(output).not.toContain(secret);
      }
    });
  }

  it('leaves benign text untouched', () => {
    const benign =
      'typecheck passed in 3.2s; 42 files; the token count is 5; pass rate 100%';
    expect(redact(benign)).toBe(benign);
  });

  it('is idempotent (redacting twice equals redacting once)', () => {
    for (const { input } of corpus) {
      const once = redact(input);
      expect(redact(once)).toBe(once);
    }
  });

  it('stays linear on adversarial inputs (no catastrophic backtracking)', () => {
    const adversarial = `${'a'.repeat(50_000)}: ${'='.repeat(50_000)}`;
    const started = Date.now();
    redact(adversarial);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
