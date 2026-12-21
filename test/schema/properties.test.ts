import { describe, expect, it } from 'vitest';
import { CanonicalizationError, canonicalize, hash } from '../../src/schema/index.js';

const DEFAULT_SEED = 0x51a7c0de;

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function randomJson(random: () => number, depth = 0): unknown {
  const choice = depth >= 3 ? Math.floor(random() * 5) : Math.floor(random() * 7);
  switch (choice) {
    case 0:
      return null;
    case 1:
      return random() < 0.5;
    case 2:
      return Math.floor(random() * 2_000_000) - 1_000_000;
    case 3:
      return `s${Math.floor(random() * 10_000)}`;
    case 4:
      return null;
    case 5: {
      const length = Math.floor(random() * 5);
      const array: unknown[] = [];
      for (let index = 0; index < length; index += 1) {
        array.push(randomJson(random, depth + 1));
      }
      return array;
    }
    default: {
      const size = Math.floor(random() * 5);
      const object: Record<string, unknown> = {};
      for (let index = 0; index < size; index += 1) {
        const key = `${String.fromCharCode(97 + Math.floor(random() * 26))}${index}`;
        object[key] = randomJson(random, depth + 1);
      }
      return object;
    }
  }
}

function assertWithSeed(seed: number, label: string, action: () => void): void {
  try {
    action();
  } catch (error) {
    throw new Error(`property failed (${label}, seed=${seed})`, { cause: error });
  }
}

function shuffleKeys(value: unknown, random: () => number): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => shuffleKeys(item, random));
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value);
    for (let index = entries.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(random() * (index + 1));
      const current = entries[index];
      const other = entries[swap];
      if (current !== undefined && other !== undefined) {
        entries[index] = other;
        entries[swap] = current;
      }
    }
    return Object.fromEntries(
      entries.map(([key, item]) => [key, shuffleKeys(item, random)]),
    );
  }
  return value;
}

function wrapValue(value: unknown, levels: number, random: () => number): unknown {
  let wrapped = value;
  for (let index = 0; index < levels; index += 1) {
    wrapped = random() < 0.5 ? [wrapped] : { nested: wrapped };
  }
  return wrapped;
}

describe('canonicalization properties', () => {
  it('is idempotent after JSON round-trip', () => {
    const seed = DEFAULT_SEED;
    assertWithSeed(seed, 'idempotence', () => {
      const random = mulberry32(seed);
      for (let iteration = 0; iteration < 200; iteration += 1) {
        const value = randomJson(random);
        const canonical = canonicalize(value);
        expect(canonicalize(JSON.parse(canonical))).toBe(canonical);
      }
    });
  });

  it('is invariant to object key insertion order', () => {
    const seed = DEFAULT_SEED + 1;
    assertWithSeed(seed, 'key-permutation', () => {
      const random = mulberry32(seed);
      for (let iteration = 0; iteration < 200; iteration += 1) {
        const value = randomJson(random);
        const permuted = shuffleKeys(value, random);
        expect(canonicalize(permuted)).toBe(canonicalize(value));
        expect(hash(permuted)).toBe(hash(value));
      }
    });
  });

  it('keeps hash stability across canonical round-trips', () => {
    const seed = DEFAULT_SEED + 2;
    assertWithSeed(seed, 'hash-stability', () => {
      const random = mulberry32(seed);
      for (let iteration = 0; iteration < 200; iteration += 1) {
        const value = randomJson(random);
        const canonical = canonicalize(value);
        expect(hash(JSON.parse(canonical))).toBe(hash(value));
        expect(hash(value)).toBe(hash(value));
      }
    });
  });

  it('rejects any forbidden value inserted at any nesting level', () => {
    const seed = DEFAULT_SEED + 3;
    const forbiddenValues: [string, unknown][] = [
      ['NaN', Number.NaN],
      ['Infinity', Number.POSITIVE_INFINITY],
      ['-0', -0],
      ['float', 0.5],
      ['unsafe', Number.MAX_SAFE_INTEGER + 1],
      ['undefined', undefined],
      ['bigint', 1n],
      ['symbol', Symbol('forbidden')],
      ['function', () => 1],
      ['date', new Date(0)],
      ['map', new Map()],
    ];

    assertWithSeed(seed, 'forbidden-anywhere', () => {
      const random = mulberry32(seed);
      for (const [label, forbidden] of forbiddenValues) {
        for (let iteration = 0; iteration < 20; iteration += 1) {
          const candidate = wrapValue(forbidden, iteration % 8, random);
          try {
            canonicalize(candidate);
          } catch (error) {
            expect(error).toBeInstanceOf(CanonicalizationError);
            continue;
          }
          throw new Error(`accepted forbidden value ${label} at iteration ${iteration}`);
        }
      }
    });
  });
});
