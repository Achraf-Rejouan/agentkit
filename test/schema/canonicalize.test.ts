import { describe, expect, it } from 'vitest';
import { CanonicalizationError, canonicalize } from '../../src/schema/index.js';

function captureError(value: unknown): CanonicalizationError {
  try {
    canonicalize(value);
  } catch (error) {
    expect(error).toBeInstanceOf(CanonicalizationError);
    return error as CanonicalizationError;
  }
  throw new Error('expected canonicalize to throw');
}

describe('canonicalize', () => {
  it('serializes primitives without whitespace', () => {
    expect(canonicalize(null)).toBe('null');
    expect(canonicalize(true)).toBe('true');
    expect(canonicalize(false)).toBe('false');
    expect(canonicalize(0)).toBe('0');
    expect(canonicalize(-42)).toBe('-42');
    expect(canonicalize('x')).toBe('"x"');
  });

  it('escapes strings as JSON.stringify would', () => {
    expect(canonicalize('a\nb\t"c"\\d\u0000')).toBe('"a\\nb\\t\\"c\\"\\\\d\\u0000"');
  });

  it('sorts object keys by UTF-16 code units and omits whitespace', () => {
    const input = {
      b: 1,
      a: 2,
      '10': 3,
      '2': 4,
      ä: 5,
      '😀': 6,
    };
    expect(canonicalize(input)).toBe('{"10":3,"2":4,"a":2,"b":1,"ä":5,"😀":6}');
  });

  it('preserves Unicode without normalization', () => {
    expect(canonicalize('é')).not.toBe(canonicalize('e\u0301'));
  });

  it('handles arrays and nested values', () => {
    expect(canonicalize({ b: [true, null, 'x'], a: 1 })).toBe(
      '{"a":1,"b":[true,null,"x"]}',
    );
  });

  it('handles own __proto__ keys as data', () => {
    const input = JSON.parse('{"__proto__":{"polluted":true},"a":1}') as unknown;
    expect(canonicalize(input)).toBe('{"__proto__":{"polluted":true},"a":1}');
    expect((Object.prototype as unknown as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('accepts null-prototype objects', () => {
    const input = Object.create(null) as Record<string, unknown>;
    input.a = 1;
    expect(canonicalize(input)).toBe('{"a":1}');
  });

  it.each([
    [Number.NaN, 'NON_FINITE_NUMBER', '$'],
    [Number.POSITIVE_INFINITY, 'NON_FINITE_NUMBER', '$'],
    [Number.NEGATIVE_INFINITY, 'NON_FINITE_NUMBER', '$'],
    [1.5, 'NON_INTEGER_NUMBER', '$'],
    [-0, 'NEGATIVE_ZERO', '$'],
    [Number.MAX_SAFE_INTEGER + 1, 'UNSAFE_INTEGER', '$'],
    [undefined, 'UNDEFINED_VALUE', '$'],
    [1n, 'BIGINT_VALUE', '$'],
    [Symbol('secret-symbol'), 'SYMBOL_VALUE', '$'],
    [function secretFn() {}, 'FUNCTION_VALUE', '$'],
    [new Date(0), 'DATE_VALUE', '$'],
    [new Map(), 'NON_PLAIN_OBJECT', '$'],
    [/x/, 'NON_PLAIN_OBJECT', '$'],
    [new (class SecretClass {})(), 'NON_PLAIN_OBJECT', '$'],
  ])('rejects forbidden value %#', (value, code, path) => {
    const error = captureError(value);
    expect(error.code).toBe(code);
    expect(error.path).toBe(path);
    expect(error.message).not.toContain('secret');
  });

  it('rejects undefined and forbidden values as object or array members', () => {
    expect(captureError({ a: undefined })).toMatchObject({
      code: 'UNDEFINED_VALUE',
      path: '$["a"]',
    });
    expect(captureError([1, Number.NaN])).toMatchObject({
      code: 'NON_FINITE_NUMBER',
      path: '$[1]',
    });
  });

  it('rejects sparse arrays', () => {
    const sparse: unknown[] = [];
    sparse[1] = 'x';
    expect(captureError(sparse)).toMatchObject({
      code: 'SPARSE_ARRAY',
      path: '$[0]',
    });
  });

  it('rejects symbol keys without leaking their description', () => {
    const input: Record<PropertyKey, unknown> = { a: 1 };
    input[Symbol('secret-key')] = 1;
    const error = captureError(input);
    expect(error).toMatchObject({ code: 'SYMBOL_KEY', path: '$' });
    expect(error.message).not.toContain('secret-key');
  });

  it('rejects accessors without invoking them', () => {
    const input = {};
    Object.defineProperty(input, 'x', {
      enumerable: true,
      get() {
        throw new Error('accessor invoked');
      },
    });
    expect(captureError(input)).toMatchObject({
      code: 'ACCESSOR_PROPERTY',
      path: '$["x"]',
    });
  });

  it('rejects cycles but accepts shared non-cyclic references', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(captureError(cyclic)).toMatchObject({
      code: 'CYCLIC_REFERENCE',
      path: '$["self"]',
    });

    const shared = { value: 1 };
    expect(canonicalize({ a: shared, b: shared })).toBe(
      '{"a":{"value":1},"b":{"value":1}}',
    );
  });

  it('enforces the documented depth cap', () => {
    const nested = (levels: number): unknown => {
      let value: unknown = 0;
      for (let index = 0; index < levels; index += 1) {
        value = [value];
      }
      return value;
    };

    expect(() => canonicalize(nested(512))).not.toThrow();
    expect(captureError(nested(513))).toMatchObject({
      code: 'MAX_DEPTH_EXCEEDED',
    });
  });
});
