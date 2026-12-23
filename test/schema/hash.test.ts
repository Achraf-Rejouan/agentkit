import { describe, expect, it } from 'vitest';
import { canonicalize } from '../../src/schema/index.js';
import {
  createSha256Hasher,
  hash,
  hashBytesHex,
  randomBytes,
  randomHex,
  sha256Bytes,
  sha256Hex,
} from '../../src/schema/hash.js';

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

describe('sha256 over bytes and streaming hasher', () => {
  it('matches sha256sum constants for bytes', () => {
    expect(sha256Bytes(Buffer.from('hello world'))).toBe(
      'sha256:b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9',
    );
    expect(sha256Bytes(new Uint8Array(0))).toBe(
      'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(sha256Hex(Buffer.from('aGVsbG8='))).toBe(
      '333d6b3a3c1f5db6c9bdda5939b136986d170f4649172a68368d54ecb44c2ff2',
    );
  });

  it('streaming hasher equals the one-shot hash across chunk boundaries', () => {
    const data = Buffer.from('hello world');
    const hasher = createSha256Hasher();
    hasher.update(data.subarray(0, 3));
    hasher.update(data.subarray(3, 7));
    hasher.update(data.subarray(7));
    expect(hasher.digest()).toBe(sha256Bytes(data));
  });

  it('streaming hasher handles strings and empty input and refuses reuse', () => {
    expect(createSha256Hasher().update('hello world').digest()).toBe(
      sha256Bytes(Buffer.from('hello world')),
    );
    expect(createSha256Hasher().digest()).toBe(sha256Bytes(new Uint8Array(0)));
    const finalized = createSha256Hasher();
    finalized.digest();
    expect(() => finalized.update('x')).toThrow(/finalized/);
    expect(() => finalized.digest()).toThrow(/finalized/);
  });

  it('sha256Hasher.copy() forks an independent state without finalizing the original', () => {
    const base = createSha256Hasher();
    base.update('hello ');
    const fork = base.copy();
    base.update('world');
    expect(base.digest()).toBe(sha256Bytes(Buffer.from('hello world')));
    expect(fork.digest()).toBe(sha256Bytes(Buffer.from('hello ')));
    const multi = createSha256Hasher();
    multi.update('abc');
    const forkA = multi.copy();
    const forkB = multi.copy();
    forkA.update('def');
    expect(forkA.digest()).toBe(sha256Bytes(Buffer.from('abcdef')));
    expect(forkB.digest()).toBe(sha256Bytes(Buffer.from('abc')));
    expect(multi.digest()).toBe(sha256Bytes(Buffer.from('abc')));
    const finalized = createSha256Hasher();
    finalized.digest();
    expect(() => finalized.copy()).toThrow(/finalized/);
    const forkOfFork = createSha256Hasher().copy();
    expect(forkOfFork.digest()).toBe(sha256Bytes(Buffer.from('')));
  });

  it('computes sha1 and sha256 hex for git blob oids', () => {
    // printf 'hello world' | sha1sum; printf 'hello world' | sha256sum
    const bytes = Buffer.from('hello world');
    expect(hashBytesHex('sha1', bytes)).toBe('2aae6c35c94fcfb415dbe95f408b9ce91ee846ed');
    expect(hashBytesHex('sha256', bytes)).toBe(
      'b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9',
    );
  });

  it('hashes the canonical UTF-8 bytes identically to hash()', () => {
    const value = { b: 1, a: [true, null, 'x'] };
    expect(sha256Bytes(Buffer.from(canonicalize(value), 'utf8'))).toBe(hash(value));
  });
});

describe('random bytes', () => {
  it('returns requested byte counts as buffers and lowercase hex', () => {
    expect(randomBytes(32)).toHaveLength(32);
    expect(randomBytes(0)).toHaveLength(0);
    expect(randomHex(16)).toMatch(/^[0-9a-f]{32}$/);
    expect(randomHex(16)).not.toBe(randomHex(16));
  });

  it('rejects invalid sizes', () => {
    expect(() => randomBytes(-1)).toThrow(RangeError);
    expect(() => randomBytes(1.5)).toThrow(RangeError);
  });
});
