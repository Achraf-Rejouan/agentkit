export const CANONICAL_MAX_DEPTH = 512;

export type CanonicalizationErrorCode =
  | 'NON_FINITE_NUMBER'
  | 'NON_INTEGER_NUMBER'
  | 'UNSAFE_INTEGER'
  | 'NEGATIVE_ZERO'
  | 'UNDEFINED_VALUE'
  | 'BIGINT_VALUE'
  | 'SYMBOL_VALUE'
  | 'FUNCTION_VALUE'
  | 'DATE_VALUE'
  | 'NON_PLAIN_OBJECT'
  | 'SPARSE_ARRAY'
  | 'SYMBOL_KEY'
  | 'ACCESSOR_PROPERTY'
  | 'CYCLIC_REFERENCE'
  | 'MAX_DEPTH_EXCEEDED';

export class CanonicalizationError extends Error {
  readonly code: CanonicalizationErrorCode;
  readonly path: string;

  constructor(code: CanonicalizationErrorCode, path: string) {
    super(`Canonicalization failed: ${code} at ${path}`);
    this.name = 'CanonicalizationError';
    this.code = code;
    this.path = path;
  }
}

function propertyPath(path: string, key: string): string {
  return `${path}[${JSON.stringify(key)}]`;
}

function serialize(
  value: unknown,
  path: string,
  depth: number,
  active: WeakSet<object>,
): string {
  if (value === null) {
    return 'null';
  }

  switch (typeof value) {
    case 'string':
      return JSON.stringify(value) as string;
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) {
        throw new CanonicalizationError('NON_FINITE_NUMBER', path);
      }
      if (Object.is(value, -0)) {
        throw new CanonicalizationError('NEGATIVE_ZERO', path);
      }
      if (!Number.isInteger(value)) {
        throw new CanonicalizationError('NON_INTEGER_NUMBER', path);
      }
      if (!Number.isSafeInteger(value)) {
        throw new CanonicalizationError('UNSAFE_INTEGER', path);
      }
      return String(value);
    case 'undefined':
      throw new CanonicalizationError('UNDEFINED_VALUE', path);
    case 'bigint':
      throw new CanonicalizationError('BIGINT_VALUE', path);
    case 'symbol':
      throw new CanonicalizationError('SYMBOL_VALUE', path);
    case 'function':
      throw new CanonicalizationError('FUNCTION_VALUE', path);
    case 'object':
      break;
  }

  if (value instanceof Date) {
    throw new CanonicalizationError('DATE_VALUE', path);
  }

  if (depth >= CANONICAL_MAX_DEPTH) {
    throw new CanonicalizationError('MAX_DEPTH_EXCEEDED', path);
  }

  if (active.has(value)) {
    throw new CanonicalizationError('CYCLIC_REFERENCE', path);
  }

  if (Array.isArray(value)) {
    if (Object.getOwnPropertySymbols(value).length > 0) {
      throw new CanonicalizationError('SYMBOL_KEY', path);
    }

    active.add(value);
    try {
      const parts: string[] = [];
      for (let index = 0; index < value.length; index += 1) {
        const childPath = `${path}[${index}]`;
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (descriptor === undefined) {
          throw new CanonicalizationError('SPARSE_ARRAY', childPath);
        }
        if (!('value' in descriptor)) {
          throw new CanonicalizationError('ACCESSOR_PROPERTY', childPath);
        }
        parts.push(serialize(descriptor.value, childPath, depth + 1, active));
      }
      return `[${parts.join(',')}]`;
    } finally {
      active.delete(value);
    }
  }

  const prototype = Object.getPrototypeOf(value) as object | null;
  if (prototype !== Object.prototype && prototype !== null) {
    throw new CanonicalizationError('NON_PLAIN_OBJECT', path);
  }

  if (Object.getOwnPropertySymbols(value).length > 0) {
    throw new CanonicalizationError('SYMBOL_KEY', path);
  }

  active.add(value);
  try {
    const keys = Object.keys(value).sort();
    const parts: string[] = [];
    for (const key of keys) {
      const childPath = propertyPath(path, key);
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined) {
        continue;
      }
      if (!('value' in descriptor)) {
        throw new CanonicalizationError('ACCESSOR_PROPERTY', childPath);
      }
      const serializedValue = serialize(descriptor.value, childPath, depth + 1, active);
      parts.push(`${JSON.stringify(key)}:${serializedValue}`);
    }
    return `{${parts.join(',')}}`;
  } finally {
    active.delete(value);
  }
}

export function canonicalize(value: unknown): string {
  return serialize(value, '$', 0, new WeakSet<object>());
}
