export interface HookMessage {
  type: 'hook';
  name: string;
  data?: unknown;
}

export interface ResumeMessage {
  type: 'resume';
}

export interface ResultMessage {
  type: 'result';
  value: unknown;
}

export interface ErrorMessage {
  type: 'error';
  message: string;
  stack?: string;
}

export type ChildMessage = HookMessage | ResumeMessage | ResultMessage | ErrorMessage;

type Incoming = ResumeMessage;

const waiters: Array<{ name: string; resolve: () => void }> = [];

if (typeof process.send === 'function') {
  process.on('message', (message: Incoming) => {
    if (message.type === 'resume') {
      const waiter = waiters.shift();
      waiter?.resolve();
    }
  });
}

export function barrierPoint(name: string, data?: unknown): Promise<void> {
  return new Promise((resolve) => {
    waiters.push({ name, resolve });
    const message: HookMessage = { type: 'hook', name };
    if (data !== undefined) {
      message.data = data;
    }
    process.send?.(message);
  });
}

export function sendResult(value: unknown): void {
  const message: ResultMessage = { type: 'result', value };
  process.send?.(message, () => {
    process.exit(0);
  });
}

export function sendError(error: unknown): void {
  const err = error instanceof Error ? error : new Error(String(error));
  const message: ErrorMessage = { type: 'error', message: err.message, stack: err.stack };
  process.send?.(message, () => {
    process.exit(1);
  });
}

export function runChild(fn: () => Promise<unknown> | unknown): void {
  Promise.resolve()
    .then(fn)
    .then((value) => sendResult(value))
    .catch((error: unknown) => sendError(error));
}

export function barrierPointNotify(name: string, data?: unknown): void {
  const message: HookMessage = { type: 'hook', name };
  if (data !== undefined) {
    message.data = data;
  }
  process.send?.(message);
}
