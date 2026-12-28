import type { HookMainRequest, HookMainResult } from './bootstrap.js';

/**
 * Main hook bundle entry (phase C/D fills this in). Kept separate from the
 * dependency-free bootstrap so main can use zod/adapters and is loaded lazily
 * only for recognized classifications.
 */
export async function runHookMain(_request: HookMainRequest): Promise<HookMainResult> {
  void _request;
  throw new Error('hook main not implemented yet');
}
