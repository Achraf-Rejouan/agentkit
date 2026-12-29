import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { makeTempDir } from './harness.js';
import { renderOpenCodePlugin } from '../../src/adapters/opencode/plugin.js';

/** Shared generated-plugin test harness for integration tests. */

export type ToolEventHandler = (event: Record<string, unknown>) => Promise<void> | void;

export interface PluginShape {
  id: string;
  setup(ctx: unknown): (() => void) | void;
}

export interface PluginTestHarness {
  tools: Map<string, ToolEventHandler>;
  sessionHooks: Map<string, ToolEventHandler>;
  prompts: Array<{ sessionID: string; text: string }>;
  subscribeCalls: number;
  cleanup: () => void;
}

let counter = 0;

export async function loadGeneratedPlugin(options: {
  nodePath: string;
  bootstrapPath: string;
  hookTimeoutMs?: number;
  maxBlocks?: number;
}): Promise<PluginShape> {
  const generated = renderOpenCodePlugin(options);
  const dir = makeTempDir('m3-plugin-');
  const file = path.join(dir, `agentkit-${counter++}.mjs`);
  writeFileSync(file, generated[0]!.content);
  const module = (await import(pathToFileURL(file).href)) as { default: PluginShape };
  return module.default;
}

export function setupGeneratedPlugin(
  plugin: PluginShape,
  options: { directory: string },
): PluginTestHarness {
  const tools = new Map<string, ToolEventHandler>();
  const sessionHooks = new Map<string, ToolEventHandler>();
  const prompts: Array<{ sessionID: string; text: string }> = [];
  let subscribeCalls = 0;
  const ctx = {
    location: { directory: options.directory },
    tool: {
      hook(name: string, handler: ToolEventHandler) {
        tools.set(name, handler);
      },
    },
    session: {
      hook(name: string, handler: ToolEventHandler) {
        sessionHooks.set(name, handler);
      },
      async prompt(input: { sessionID: string; text: string }) {
        prompts.push(input);
      },
    },
    event: {
      subscribe(opts: { signal: AbortSignal }) {
        subscribeCalls += 1;
        return (async function* empty() {
          await new Promise<void>((resolve) => {
            opts.signal.addEventListener('abort', () => resolve(), { once: true });
          });
        })();
      },
    },
  };
  const result = plugin.setup(ctx);
  return {
    tools,
    sessionHooks,
    prompts,
    get subscribeCalls() {
      return subscribeCalls;
    },
    cleanup: () => {
      if (typeof result === 'function') result();
    },
  };
}

/** Run fn with temporary process env overrides (plugin child inherits it). */
export async function withProcessEnv<T>(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<T>,
): Promise<T> {
  const previous = new Map<string, string | undefined>();
  for (const key of Object.keys(overrides)) {
    previous.set(key, process.env[key]);
    const value = overrides[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

export function readStreamRecords(
  streamPath: string,
): Array<{ type: string; data: Record<string, unknown> }> {
  if (!existsSync(streamPath)) return [];
  return readFileSync(streamPath, 'utf8')
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as { type: string; data: Record<string, unknown> });
}
