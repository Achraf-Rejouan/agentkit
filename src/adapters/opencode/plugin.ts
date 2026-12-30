import type { GeneratedFile, PluginOpts } from '../../schema/adapters.js';

/**
 * Generated OpenCode V2 in-process plugin (spec §11.2, ADR-0005 D3–D5).
 * One self-contained plain-JS ESM file: the only import is a Node built-in,
 * the node executable and hook bootstrap paths are absolute and baked in.
 * There are no environment-variable disable switches.
 *
 * Behaviour (from Phase 0 recorder probes):
 * - `tool.execute.before`: pre-tool Guard gate (M4 D5); a deny decision throws
 *   `Error(short reason)`, and a hook launch failure/timeout fails closed for
 *   this gate class.
 * - `tool.execute.after`: edit/write feedback appended to result.output and
 *   result.content when the hook returns a non-allow decision (P3 observed).
 * - `experimental.idle` session hook and `session.idle` event backstop:
 *   completion gate re-prompts via `ctx.session.prompt` at most `maxBlocks`
 *   times (P2 observed); events after a plugin re-prompt carry
 *   `continuation: true`.
 * - `session.created` observe: assumed, fires the hook without blocking.
 */

export const OPENCODE_PLUGIN_RELATIVE_PATH = 'plugins/agentkit.js';
export const PLUGIN_BEGIN_MARKER =
  '// agentkit plugin begin (managed by agentkit; do not edit)';
export const PLUGIN_END_MARKER = '// agentkit plugin end';

export const DEFAULT_PLUGIN_HOOK_TIMEOUT_MS = 9000;
export const DEFAULT_PLUGIN_MAX_BLOCKS = 2;

function renderBody(opts: PluginOpts): string {
  const timeout = opts.hookTimeoutMs ?? DEFAULT_PLUGIN_HOOK_TIMEOUT_MS;
  const maxBlocks = opts.maxBlocks ?? DEFAULT_PLUGIN_MAX_BLOCKS;
  return `import { spawn } from 'node:child_process';

const NODE_PATH = ${JSON.stringify(opts.nodePath)};
const BOOTSTRAP_PATH = ${JSON.stringify(opts.bootstrapPath)};
const HOOK_TIMEOUT_MS = ${JSON.stringify(timeout)};
const MAX_BLOCKS = ${JSON.stringify(maxBlocks)};
const STATIC_ARGS = [BOOTSTRAP_PATH, '--agent', 'opencode'];
const MAX_STDOUT_BYTES = 256 * 1024;

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pickDecision(stdout) {
  const lines = String(stdout || '').split(/\\r?\\n/);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim();
    if (!line.startsWith('{') || !line.endsWith('}')) continue;
    try {
      const parsed = JSON.parse(line);
      if (isObject(parsed) && typeof parsed.verdict === 'string') return parsed;
    } catch {
      // Ignore polluted stdout lines.
    }
  }
  return null;
}

function invoke(nativeEvent, payload, directory) {
  return new Promise((resolve) => {
    let child;
    let timer;
    let settled = false;
    const failed = { ok: false, code: null, decision: null, report: '' };
    const done = (value) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve(value);
    };
    try {
      child = spawn(NODE_PATH, STATIC_ARGS.concat(['--event', nativeEvent]), {
        cwd: typeof directory === 'string' && directory.length > 0 ? directory : undefined,
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
      });
    } catch {
      done(failed);
      return;
    }
    const out = [];
    let outBytes = 0;
    timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Already gone.
      }
      done(failed);
    }, HOOK_TIMEOUT_MS);
    child.on('error', () => done(failed));
    if (child.stdout) {
      child.stdout.on('data', (chunk) => {
        if (outBytes >= MAX_STDOUT_BYTES) return;
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
        const remaining = MAX_STDOUT_BYTES - outBytes;
        out.push(buffer.length > remaining ? buffer.subarray(0, remaining) : buffer);
        outBytes += Math.min(buffer.length, remaining);
      });
    }
    if (child.stderr) child.stderr.on('data', () => undefined);
    child.on('close', (code) => {
      const decision = pickDecision(Buffer.concat(out).toString('utf8'));
      if (decision === null) {
        done({ ok: false, code: typeof code === 'number' ? code : null, decision: null, report: '' });
        return;
      }
      done({
        ok: true,
        code: typeof code === 'number' ? code : null,
        decision,
        report: typeof decision.report === 'string' ? decision.report : '',
      });
    });
    try {
      if (child.stdin) {
        child.stdin.on('error', () => undefined);
        child.stdin.end(JSON.stringify(payload));
      }
    } catch {
      done(failed);
    }
  });
}

function shortDenyReason(decision) {
  const report = typeof decision.report === 'string' ? decision.report : '';
  const lines = report
    .split(/\\r?\\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const finding = lines.find((line) => line.startsWith('finding '));
  let reason = finding || lines[0] || 'denied';
  if (finding && reason.length > 180) reason = reason.slice(0, 180);
  else if (!finding) {
    const second = lines[1];
    if (second && reason.length < 80) reason = reason + '; ' + second;
  }
  reason = reason.replace(/[^\\x20-\\x7e]/g, '?').slice(0, 200);
  return reason.startsWith('agentkit:') ? reason : 'agentkit: denied: ' + reason;
}

function isEditTool(name) {
  return /^(edit|write|multiedit|patch|apply_patch|edit_file|write_file)$/i.test(String(name || ''));
}

function appendFeedback(event, report) {
  if (typeof report !== 'string' || report.length === 0) return;
  if (!isObject(event) || !isObject(event.result)) return;
  const text = '\\n[agentkit]\\n' + report;
  const result = event.result;
  if (typeof result.output === 'string') result.output = result.output + text;
  else if (result.output === undefined) result.output = text.trim();
  else result.output = String(result.output) + text;
  if (typeof result.content === 'string') result.content = result.content + text;
  else if (Array.isArray(result.content)) {
    result.content = result.content.concat([{ type: 'text', text }]);
  } else {
    result.content = text.trim();
  }
}

function createSessionState() {
  const sessions = new Map();
  return {
    get(sessionID) {
      let state = sessions.get(sessionID);
      if (state === undefined) {
        state = { blocks: 0, afterReprompt: false, inFlight: false };
        sessions.set(sessionID, state);
      }
      return state;
    },
  };
}

const plugin = {
  id: 'agentkit',
  setup(ctx) {
    const context = isObject(ctx) ? ctx : {};
    const location = isObject(context.location) ? context.location : {};
    const directory =
      typeof location.directory === 'string' && location.directory.length > 0
        ? location.directory
        : typeof location.worktree === 'string' && location.worktree.length > 0
          ? location.worktree
          : process.cwd();
    const state = createSessionState();
    const controller = new AbortController();

    async function handleIdle(nativeEvent, event, sessionID) {
      const sid = typeof sessionID === 'string' && sessionID.length > 0 ? sessionID : 'opencode';
      const entry = state.get(sid);
      if (entry.inFlight) return;
      entry.inFlight = true;
      try {
        const payload = Object.assign({}, isObject(event) ? event : {}, { sessionID: sid });
        if (entry.afterReprompt) payload.continuation = true;
        const outcome = await invoke(nativeEvent, payload, directory);
        if (!outcome.ok || outcome.decision === null) return;
        if (outcome.decision.verdict === 'deny') {
          if (entry.blocks >= MAX_BLOCKS) return;
          if (!isObject(context.session) || typeof context.session.prompt !== 'function') return;
          const text =
            outcome.report.length > 0
              ? outcome.report
              : 'agentkit: completion checks are not satisfied';
          entry.blocks += 1;
          entry.afterReprompt = true;
          try {
            await context.session.prompt({ sessionID: sid, text });
          } catch {
            entry.blocks = Math.max(0, entry.blocks - 1);
          }
          return;
        }
        entry.blocks = 0;
        entry.afterReprompt = false;
      } finally {
        entry.inFlight = false;
      }
    }

    if (isObject(context.tool) && typeof context.tool.hook === 'function') {
      void context.tool.hook('execute.before', async (event) => {
        if (!isObject(event)) return;
        const outcome = await invoke('tool.execute.before', event, directory);
        // Launch failure, timeout or malformed output fails closed for the
        // gate class: the agent must not proceed on an unavailable Guard.
        if (!outcome.ok || outcome.decision === null) {
          throw new Error('agentkit: guard unavailable (fail-closed)');
        }
        if (outcome.decision.verdict === 'deny') {
          throw new Error(shortDenyReason(outcome.decision));
        }
      });
      void context.tool.hook('execute.after', async (event) => {
        if (!isObject(event) || !isEditTool(event.tool)) return;
        const outcome = await invoke('tool.execute.after', event, directory);
        if (!outcome.ok || outcome.decision === null) return;
        if (outcome.decision.verdict !== 'allow' && outcome.report.length > 0) {
          appendFeedback(event, outcome.report);
        }
      });
    }

    if (isObject(context.session) && typeof context.session.hook === 'function') {
      void context.session.hook('experimental.idle', async (event) => {
        const sessionID =
          (isObject(event) && event.sessionID) ||
          (isObject(event) && isObject(event.data) && event.data.sessionID);
        await handleIdle('session.experimental.idle', event, sessionID);
      });
    }

    if (isObject(context.event) && typeof context.event.subscribe === 'function') {
      void (async () => {
        try {
          for await (const event of context.event.subscribe({ signal: controller.signal })) {
            if (!isObject(event)) continue;
            if (event.type === 'session.idle') {
              const data = isObject(event.data) ? event.data : {};
              const properties = isObject(event.properties) ? event.properties : {};
              const sessionID =
                event.sessionID || data.sessionID || data.sessionId || properties.sessionID;
              await handleIdle('session.idle', event, sessionID);
            } else if (event.type === 'session.created') {
              await invoke('session.created', event, directory);
            }
          }
        } catch {
          // Subscription aborted on cleanup or agent shutdown.
        }
      })();
    }

    return () => {
      controller.abort();
    };
  },
};

export default plugin;`;
}

/** Render the single managed OpenCode plugin file. Pure. */
export function renderOpenCodePlugin(opts: PluginOpts): GeneratedFile[] {
  const body = renderBody(opts);
  return [
    {
      path: OPENCODE_PLUGIN_RELATIVE_PATH,
      content: `${PLUGIN_BEGIN_MARKER}\n${body}\n${PLUGIN_END_MARKER}\n`,
      mode: 0o644,
    },
  ];
}
