import { describe, expect, it } from 'vitest';
import { hash } from '../../src/schema/index.js';

describe('hash', () => {
  it('matches independently computed sha256 constants', () => {
    expect(hash({ b: 1, a: [true, null, 'x'] })).toBe(
      'sha256:54a65415ad370228851a1da4b31b6fd42dc58b19a50d35cae759325f7388ce64',
    );
    expect(hash(null)).toBe(
      'sha256:74234e98afe7498fb5daf1f36ac2d78acc339464f950703b8c019892f982b90b',
    );
    expect(hash({ '2': 'two', '10': 'ten', a: 'é' })).toBe(
      'sha256:f61f3e735d6ec2dc2908e0988914e8f5245b2db6c4d99ed5da24ec38b513943e',
    );
  });

  it('does not normalize Unicode before hashing', () => {
    expect(hash('é')).not.toBe(hash('e\u0301'));
  });

  it('returns lowercase sha256-prefixed hashes', () => {
    expect(hash('value')).toMatch(/^sha256:[0-9a-f]{64}$/);
  });
});
